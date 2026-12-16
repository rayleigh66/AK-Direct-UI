/**
 * Notification outbox worker (P16).
 *
 * Pure-DB worker: claims due `domain_outbox` rows one at a time in their own
 * transaction (`FOR UPDATE SKIP LOCKED`), resolves recipients against CURRENT
 * state, renders templates, materialises in-app `notifications` and
 * `notification_deliveries(in_app, delivered)` rows, and aggregates the outbox
 * status. It also drains the legacy 4B-05 `order_notifications` queue into the
 * new in-app bell. It performs NO external network calls and sends no real
 * messages; external channels (email / WeCom webhook / WebSocket alerts) are
 * P33/P34 and extend this module via delivery rows + `recomputeOutboxStatus`.
 *
 * Idempotency:
 *  - a row is locked while being processed; a crash rolls the transaction back
 *    and the row stays `pending`/`retry` for the next tick (no lost event, no
 *    duplicate notification: `notifications` dedupe index + delivery
 *    `dedupe_key` UNIQUE protect against replays);
 *  - recipient eligibility is evaluated at delivery time, so a reassigned
 *    former owner never receives a notification created before/after transfer;
 *  - mandatory events bypass `notification_preferences`; optional events respect
 *    the recipient's category `in_app_enabled` switch;
 *  - template/data/config errors dead-letter the event with `config_error`
 *    (mandatory events never silently disappear); zero eligible recipients
 *    cancel optional events and dead-letter mandatory ones.
 */

import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { withTransaction } from '../db/transaction.js';
import type { DbPool } from '../db/pool.js';
import {
  buildOutboxDedupeKey,
  computeBackoffDelayMs,
  deriveOutboxStatus,
  type DeliveryErrorClass,
  type OutboxStatus,
} from './outboxPolicy.js';
import {
  DEFAULT_OUTBOX_RECIPIENTS,
  type OutboxCustomerChannels,
  type OutboxRecipientHints,
} from './outbox.js';
import {
  NotificationTemplateError,
  buildOrderDeepLink,
  getInternalNotificationCategory,
  isCustomerNotificationEvent,
  isInternalNotificationEvent,
  isMandatoryNotification,
  isWeComGroupEvent,
  renderCustomerInAppNotification,
  renderInternalNotification,
  type CustomerLocale,
  type CustomerNotificationData,
  type InternalNotificationData,
  type InternalNotificationEvent,
  type InternalNotificationLocale,
  type NotificationCategory,
  type WeComGroupEvent,
} from './messages.js';
import { redactErrorForLog, redactSensitiveText } from './security.js';
import { isUuid } from './validation.js';

const MAX_TITLE_LENGTH = 200;
const MAX_BODY_LENGTH = 2000;
const IN_APP_DELIVERY_MAX_ATTEMPTS = 6;

const TERMINAL_OUTBOX_STATUSES = new Set<OutboxStatus>(['delivered', 'dead_letter', 'cancelled']);

export interface NotificationWorkerLogger {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}

import { evaluateAlertProducers, type AlertProducerSummary } from './alertProducers.js';
import { runFollowupReminderScan, type FollowupReminderSummary } from '../intelligence/followupReminders.js';

export interface NotificationWorkerOptions {
  /** Max outbox rows processed per tick (default 25). */
  batchSize?: number;
  /** Max legacy order_notifications rows processed per tick (default 50). */
  legacyBatchSize?: number;
  logger?: NotificationWorkerLogger;
  /** Injectable RNG for deterministic backoff when recovering unexpected failures. */
  random?: () => number;
  /** Max due follow-ups scanned for reminders per tick (default 100). */
  followupBatchSize?: number;
  /** Set false to skip P31 follow-up reminder scanning (default true). */
  followupReminders?: boolean;
  /** Set false to skip P34 alert producer evaluation (default true). */
  alertProducers?: boolean;
}

export interface OutboxRunSummary {
  scanned: number;
  delivered: number;
  cancelled: number;
  deadLettered: number;
  retried: number;
  failed: number;
}

export interface LegacyRunSummary {
  scanned: number;
  sent: number;
  cancelled: number;
  failed: number;
  notificationsCreated: number;
}

export interface WorkerRunSummary {
  outbox: OutboxRunSummary;
  legacy: LegacyRunSummary;
  followups: FollowupReminderSummary;
  alerts: AlertProducerSummary & { errors: number };
  durationMs: number;
}

interface OutboxRow {
  id: string;
  event_type: string;
  category_id: string;
  aggregate_type: string;
  aggregate_id: string;
  order_id: string | null;
  company_id: string | null;
  payload: unknown;
  mandatory: boolean;
  status: OutboxStatus;
  attempts: number;
  max_attempts: number;
  db_now: Date;
}

interface NormalizedPayload {
  data: Record<string, unknown>;
  hints: OutboxRecipientHints;
  customer: OutboxCustomerChannels;
  wecomGroupEvent?: WeComGroupEvent;
}

interface InternalRecipient {
  id: string;
}

interface CustomerRecipient {
  id: string;
  locale: CustomerLocale;
}

interface ResolvedRecipients {
  companyId: string | null;
  internal: InternalRecipient[];
  customer: CustomerRecipient[];
}

interface PlannedNotification {
  recipientType: 'internal' | 'customer';
  recipientId: string;
  locale: InternalNotificationLocale | CustomerLocale;
  title: string;
  body: string;
  deepLink: string;
  templateKey: string;
  templateVersion: number;
}

class OutboxConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OutboxConfigError';
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function toStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0);
}

function normalizeStoredPayload(raw: unknown, eventType: InternalNotificationEvent): NormalizedPayload {
  const record = asRecord(raw) ?? {};
  const explicitHints = asRecord(record.recipients);
  if (explicitHints) {
    const data = asRecord(record.data) ?? {};
    const customer = asRecord(record.customer) ?? {};
    const group = record.wecomGroupEvent;
    const hints: OutboxRecipientHints = {
      internalUserIds: toStringList(explicitHints.internalUserIds),
      permissionKeys: toStringList(explicitHints.permissionKeys),
      currentSales: explicitHints.currentSales === true,
      admins: explicitHints.admins === true,
      customerUserIds: toStringList(explicitHints.customerUserIds),
      customerCompany: explicitHints.customerCompany === true,
    };
    const hasTarget =
      (hints.internalUserIds?.length ?? 0) > 0 ||
      (hints.permissionKeys?.length ?? 0) > 0 ||
      hints.currentSales === true ||
      hints.admins === true ||
      (hints.customerUserIds?.length ?? 0) > 0 ||
      hints.customerCompany === true;
    // Compatibility with the thin P09–P11 wrapper (`security/outbox.ts`), which
    // writes `recipients: {}` when the caller relies on event defaults.
    const fallback = hasTarget ? undefined : DEFAULT_OUTBOX_RECIPIENTS[eventType];
    if (!hasTarget && !fallback) {
      throw new OutboxConfigError('Outbox payload is missing recipient hints.');
    }
    return {
      data,
      hints: fallback ?? hints,
      customer: {
        ...(customer.inApp === true ? { inApp: true } : {}),
        ...(customer.email === true ? { email: true } : {}),
      },
      ...(isWeComGroupEvent(group) ? { wecomGroupEvent: group } : {}),
    };
  }
  // Tolerate a raw SQL caller that stored template data directly: default
  // recipient hints for the event are used and the payload is treated as data.
  const fallbackHints = DEFAULT_OUTBOX_RECIPIENTS[eventType];
  if (!fallbackHints) {
    throw new OutboxConfigError('Outbox payload is missing recipient hints.');
  }
  return { data: { ...record }, hints: fallbackHints, customer: {} };
}

// ---------------------------------------------------------------------------
// Recipient resolution (current state)
// ---------------------------------------------------------------------------

async function activeInternalUserIds(
  client: PoolClient,
  ids: readonly string[]
): Promise<string[]> {
  if (ids.length === 0) return [];
  const result = await client.query<{ id: string }>(
    `SELECT id FROM internal_users WHERE id = ANY($1::uuid[]) AND status = 'active' ORDER BY id`,
    [ids]
  );
  return result.rows.map(row => row.id.toLowerCase());
}

async function permissionHolderIds(
  client: PoolClient,
  permissionKeys: readonly string[]
): Promise<string[]> {
  if (permissionKeys.length === 0) return [];
  const result = await client.query<{ id: string }>(
    `SELECT DISTINCT iu.id
     FROM internal_users iu
     WHERE iu.status = 'active' AND (
       EXISTS (
         SELECT 1 FROM internal_user_roles ur
         JOIN role_permissions rp ON rp.role_id = ur.role_id
         WHERE ur.internal_user_id = iu.id AND rp.permission_id = ANY($1::text[])
       )
       OR EXISTS (
         SELECT 1 FROM internal_user_permissions up
         WHERE up.internal_user_id = iu.id AND up.permission_id = ANY($1::text[])
       )
     )
     ORDER BY iu.id`,
    [permissionKeys]
  );
  return result.rows.map(row => row.id.toLowerCase());
}

async function adminUserIds(client: PoolClient): Promise<string[]> {
  const result = await client.query<{ id: string }>(
    `SELECT DISTINCT iu.id
     FROM internal_users iu
     JOIN internal_user_roles ur ON ur.internal_user_id = iu.id
     WHERE iu.status = 'active' AND ur.role_id = 'admin'
     ORDER BY iu.id`
  );
  return result.rows.map(row => row.id.toLowerCase());
}

async function resolveCompany(
  client: PoolClient,
  row: Pick<OutboxRow, 'company_id' | 'order_id'>
): Promise<{ id: string; status: string; assignedSalesUserId: string | null } | null> {
  if (row.company_id) {
    const result = await client.query<{
      id: string;
      status: string;
      assigned_sales_user_id: string | null;
    }>('SELECT id, status, assigned_sales_user_id FROM customer_companies WHERE id = $1', [
      row.company_id,
    ]);
    const company = result.rows[0];
    return company
      ? {
          id: company.id,
          status: company.status,
          assignedSalesUserId: company.assigned_sales_user_id,
        }
      : null;
  }
  if (row.order_id) {
    const result = await client.query<{
      id: string;
      status: string;
      assigned_sales_user_id: string | null;
    }>(
      `SELECT c.id, c.status, c.assigned_sales_user_id
       FROM orders o JOIN customer_companies c ON c.id = o.company_id
       WHERE o.id = $1`,
      [row.order_id]
    );
    const company = result.rows[0];
    return company
      ? {
          id: company.id,
          status: company.status,
          assignedSalesUserId: company.assigned_sales_user_id,
        }
      : null;
  }
  return null;
}

async function resolveCustomerRecipients(
  client: PoolClient,
  companyId: string | null,
  companyStatus: string | null,
  hints: OutboxRecipientHints
): Promise<CustomerRecipient[]> {
  if (!companyId || companyStatus !== 'active') return [];
  const explicit = (hints.customerUserIds ?? []).filter(id => isUuid(id));
  if (hints.customerCompany === true) {
    const result = await client.query<{ id: string; preferred_locale: string | null }>(
      `SELECT id, preferred_locale FROM customer_users
       WHERE company_id = $1 AND status = 'active' ORDER BY id`,
      [companyId]
    );
    return result.rows.map(row => ({
      id: row.id.toLowerCase(),
      locale: isCustomerLocaleValue(row.preferred_locale) ? row.preferred_locale : 'en',
    }));
  }
  if (explicit.length === 0) return [];
  const result = await client.query<{ id: string; preferred_locale: string | null }>(
    `SELECT id, preferred_locale FROM customer_users
     WHERE id = ANY($1::uuid[]) AND company_id = $2 AND status = 'active' ORDER BY id`,
    [explicit, companyId]
  );
  return result.rows.map(row => ({
    id: row.id.toLowerCase(),
    locale: isCustomerLocaleValue(row.preferred_locale) ? row.preferred_locale : 'en',
  }));
}

function isCustomerLocaleValue(
  value: unknown
): value is CustomerLocale {
  return value === 'en' || value === 'zh-CN' || value === 'es' || value === 'fr';
}

async function resolveRecipients(
  client: PoolClient,
  row: OutboxRow,
  payload: NormalizedPayload
): Promise<ResolvedRecipients> {
  const hints = payload.hints;
  const company = await resolveCompany(client, row);
  const internal = new Set<string>();

  const explicitIds = (hints.internalUserIds ?? []).filter(id => isUuid(id));
  for (const id of await activeInternalUserIds(client, explicitIds)) internal.add(id);

  if (hints.permissionKeys && hints.permissionKeys.length > 0) {
    for (const id of await permissionHolderIds(client, hints.permissionKeys)) internal.add(id);
  }
  if (hints.admins === true) {
    for (const id of await adminUserIds(client)) internal.add(id);
  }
  if (hints.currentSales === true && company?.assignedSalesUserId) {
    const current = await activeInternalUserIds(client, [company.assignedSalesUserId]);
    for (const id of current) internal.add(id);
  }

  // A transferred-away salesperson must not be notified "out" if they are the
  // current assignee again (rapid reassignment), and explicit recipients for
  // the outbound transfer event are validated against the current assignment.
  if (row.event_type === 'CUSTOMER_TRANSFERRED_OUT' && company) {
    if (company.assignedSalesUserId) internal.delete(company.assignedSalesUserId.toLowerCase());
  }

  const customer =
    payload.customer.inApp === true
      ? await resolveCustomerRecipients(
          client,
          company?.id ?? null,
          company?.status ?? null,
          hints
        )
      : [];

  return {
    companyId: company?.id ?? null,
    internal: [...internal].sort().map(id => ({ id })),
    customer,
  };
}

async function inAppPreferenceEnabled(
  client: PoolClient,
  internalUserId: string,
  category: string,
  mandatory: boolean
): Promise<boolean> {
  if (mandatory) return true;
  const result = await client.query<{ in_app_enabled: boolean }>(
    `SELECT in_app_enabled FROM notification_preferences
     WHERE internal_user_id = $1 AND category_id = $2`,
    [internalUserId, category]
  );
  return result.rows[0]?.in_app_enabled !== false;
}

// ---------------------------------------------------------------------------
// Outbox finalisation helpers
// ---------------------------------------------------------------------------

interface DeliverySnapshot {
  status: OutboxStatus;
  next_attempt_at: Date | null;
  last_error_code: string | null;
  last_error_summary: string | null;
}

function boundedSummary(summary: string): string {
  const cleaned = redactSensitiveText(summary).replace(/\s+/g, ' ').trim();
  return cleaned.length > 500 ? `${cleaned.slice(0, 499)}…` : cleaned || 'Notification delivery failed.';
}

async function aggregateOutboxFromDeliveries(
  client: PoolClient,
  outboxId: string,
  now: Date,
  options: { incrementAttempts: boolean }
): Promise<OutboxStatus> {
  const deliveries = await client.query<DeliverySnapshot>(
    `SELECT status, next_attempt_at, last_error_code, last_error_summary
     FROM notification_deliveries WHERE outbox_id = $1
     ORDER BY created_at, id`,
    [outboxId]
  );
  const rows = deliveries.rows;
  if (rows.length === 0) {
    // Caller should have used finalizeOutboxWithoutDeliveries; default to cancelled.
    await client.query(
      `UPDATE domain_outbox
       SET status = 'cancelled', cancelled_at = COALESCE(cancelled_at, $2), completed_at = $2,
           next_attempt_at = $2, last_attempt_at = $2,
           last_error_code = 'cancelled',
           last_error_summary = 'No eligible recipients at delivery time.',
           attempts = attempts + $3, updated_at = $2
       WHERE id = $1`,
      [outboxId, now, options.incrementAttempts ? 1 : 0]
    );
    return 'cancelled';
  }

  const statuses = rows.map(row => row.status);
  const aggregate = deriveOutboxStatus(statuses);
  const terminal = TERMINAL_OUTBOX_STATUSES.has(aggregate);
  const nonTerminal = rows.filter(row => !TERMINAL_OUTBOX_STATUSES.has(row.status));
  const nextAttempt = nonTerminal
    .map(row => (row.next_attempt_at ? new Date(row.next_attempt_at).getTime() : Number.POSITIVE_INFINITY))
    .reduce((min, value) => Math.min(min, value), Number.POSITIVE_INFINITY);
  const nextAttemptAt =
    !terminal && Number.isFinite(nextAttempt) ? new Date(nextAttempt) : now;
  const errorRow =
    rows.find(row => row.status === 'dead_letter') ??
    rows.find(row => row.status === 'uncertain') ??
    rows.find(row => row.status === 'retry') ??
    rows.find(row => row.status === 'cancelled') ??
    null;
  const lastErrorCode = errorRow?.last_error_code ?? null;
  const lastErrorSummary = errorRow?.last_error_summary
    ? boundedSummary(errorRow.last_error_summary)
    : null;
  const completedAt = terminal ? now : null;

  await client.query(
    `UPDATE domain_outbox
     SET status = $2,
         attempts = attempts + $3,
         next_attempt_at = $4,
         last_attempt_at = $5,
         delivered_at = CASE WHEN $2 = 'delivered' THEN COALESCE(delivered_at, $5) ELSE delivered_at END,
         completed_at = $6,
         cancelled_at = CASE WHEN $2 = 'cancelled' THEN COALESCE(cancelled_at, $5) ELSE cancelled_at END,
         last_error_code = $7,
         last_error_summary = $8,
         updated_at = $5
     WHERE id = $1`,
    [
      outboxId,
      aggregate,
      options.incrementAttempts ? 1 : 0,
      nextAttemptAt,
      now,
      completedAt,
      lastErrorCode,
      lastErrorSummary,
    ]
  );
  return aggregate;
}

async function finalizeOutboxWithoutDeliveries(
  client: PoolClient,
  row: OutboxRow,
  now: Date,
  status: 'dead_letter' | 'cancelled',
  errorCode: DeliveryErrorClass,
  summary: string
): Promise<'dead_letter' | 'cancelled'> {
  await client.query(
    `UPDATE domain_outbox
     SET status = $2,
         attempts = attempts + 1,
         last_attempt_at = $3,
         next_attempt_at = $3,
         completed_at = $3,
         cancelled_at = CASE WHEN $2 = 'cancelled' THEN COALESCE(cancelled_at, $3) ELSE cancelled_at END,
         last_error_code = $4,
         last_error_summary = $5,
         updated_at = $3
     WHERE id = $1`,
    [row.id, status, now, errorCode, boundedSummary(summary)]
  );
  return status;
}

// ---------------------------------------------------------------------------
// Outbox dispatch
// ---------------------------------------------------------------------------

async function insertNotificationRow(
  client: PoolClient,
  input: {
    outboxId: string | null;
    recipientType: 'internal' | 'customer';
    recipientId: string;
    companyId: string | null;
    orderId: string | null;
    categoryId: string;
    eventType: string;
    title: string;
    body: string;
    deepLink: string;
    dedupeKey: string;
  }
): Promise<string> {
  const inserted = await client.query<{ id: string }>(
    `INSERT INTO notifications
      (id, outbox_id, recipient_type, recipient_id, internal_user_id, customer_user_id,
       company_id, order_id, category_id, event_type, title, body, deep_link, dedupe_key, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, now())
     ON CONFLICT DO NOTHING
     RETURNING id`,
    [
      randomUUID(),
      input.outboxId,
      input.recipientType,
      input.recipientId,
      input.recipientType === 'internal' ? input.recipientId : null,
      input.recipientType === 'customer' ? input.recipientId : null,
      input.companyId,
      input.orderId,
      input.categoryId,
      input.eventType,
      input.title.slice(0, MAX_TITLE_LENGTH),
      input.body.slice(0, MAX_BODY_LENGTH),
      input.deepLink,
      input.dedupeKey,
    ]
  );
  if (inserted.rows[0]) return inserted.rows[0].id;
  const existing = await client.query<{ id: string }>(
    input.recipientType === 'internal'
      ? 'SELECT id FROM notifications WHERE internal_user_id = $1 AND dedupe_key = $2'
      : 'SELECT id FROM notifications WHERE customer_user_id = $1 AND dedupe_key = $2',
    [input.recipientId, input.dedupeKey]
  );
  const id = existing.rows[0]?.id;
  if (!id) throw new OutboxConfigError('Notification row could not be created or found.');
  return id.toLowerCase();
}

async function insertInAppDelivery(
  client: PoolClient,
  input: {
    outboxId: string | null;
    notificationId: string;
    recipientType: 'internal' | 'customer';
    recipientId: string;
    templateKey: string | null;
    templateVersion: number | null;
    locale: string;
    dedupeKey: string;
    now: Date;
  }
): Promise<void> {
  await client.query(
    `INSERT INTO notification_deliveries
      (id, outbox_id, notification_id, channel, channel_id, recipient_type, recipient_id,
       internal_user_id, customer_user_id, destination, template_key, template_version, locale,
       dedupe_key, status, attempts, max_attempts, next_attempt_at, last_attempt_at,
       delivered_at, created_at, updated_at)
     VALUES ($1, $2, $3, 'in_app', NULL, $4, $5, $6, $7, $8, $9, $10, $11, $12,
             'delivered', 1, $13, $14, $14, $14, $14, $14)
     ON CONFLICT (dedupe_key) DO NOTHING`,
    [
      randomUUID(),
      input.outboxId,
      input.notificationId,
      input.recipientType,
      input.recipientId,
      input.recipientType === 'internal' ? input.recipientId : null,
      input.recipientType === 'customer' ? input.recipientId : null,
      `in_app:${input.recipientId}`,
      input.templateKey,
      input.templateVersion,
      input.locale,
      input.dedupeKey,
      IN_APP_DELIVERY_MAX_ATTEMPTS,
      input.now,
    ]
  );
}

async function deliverInApp(
  client: PoolClient,
  row: OutboxRow,
  payload: NormalizedPayload,
  now: Date,
  eventType: InternalNotificationEvent
): Promise<OutboxStatus> {
  const category = row.category_id;
  const mandatory = row.mandatory === true || isMandatoryNotification(eventType);
  const recipients = await resolveRecipients(client, row, payload);
  const data: Record<string, unknown> = { ...payload.data };
  if (row.order_id && data.orderId === undefined) data.orderId = row.order_id;

  const planned: PlannedNotification[] = [];

  // Internal in-app messages: rendered once in the stored default locale (en);
  // the API re-renders in the reader's current internal language.
  if (recipients.internal.length > 0) {
    let renderedInternal: ReturnType<typeof renderInternalNotification>;
    try {
      renderedInternal = renderInternalNotification({
        event: eventType,
        locale: 'en',
        data: data as InternalNotificationData,
      });
    } catch (error) {
      const message =
        error instanceof NotificationTemplateError
          ? `Template data error for ${eventType}: ${error.message}`
          : 'Template data error.';
      return finalizeOutboxWithoutDeliveries(client, row, now, 'dead_letter', 'config_error', message);
    }
    for (const recipient of recipients.internal) {
      const enabled = await inAppPreferenceEnabled(client, recipient.id, category, mandatory);
      if (!enabled) continue; // preference suppression: no notification row
      planned.push({
        recipientType: 'internal',
        recipientId: recipient.id,
        locale: 'en',
        title: renderedInternal.title,
        body: renderedInternal.body,
        deepLink: renderedInternal.deepLink,
        templateKey: renderedInternal.templateKey,
        templateVersion: renderedInternal.templateVersion,
      });
    }
  }

  // Customer in-app messages (public key-node events only, current locale).
  if (recipients.customer.length > 0) {
    if (!isCustomerNotificationEvent(eventType)) {
      // Customer recipients are not defined for this event; ignore the hint.
    } else {
      for (const recipient of recipients.customer) {
        let renderedCustomer: ReturnType<typeof renderCustomerInAppNotification>;
        try {
          renderedCustomer = renderCustomerInAppNotification({
            event: eventType,
            locale: recipient.locale,
            data: data as unknown as CustomerNotificationData,
          });
        } catch (error) {
          const message =
            error instanceof NotificationTemplateError
              ? `Customer template data error for ${eventType}: ${error.message}`
              : 'Customer template data error.';
          return finalizeOutboxWithoutDeliveries(
            client,
            row,
            now,
            'dead_letter',
            'config_error',
            message
          );
        }
        planned.push({
          recipientType: 'customer',
          recipientId: recipient.id,
          locale: recipient.locale,
          title: renderedCustomer.title,
          body: renderedCustomer.body,
          deepLink: renderedCustomer.deepLink,
          templateKey: renderedCustomer.templateKey,
          templateVersion: renderedCustomer.templateVersion,
        });
      }
    }
  }

  if (planned.length === 0) {
    if (mandatory) {
      return finalizeOutboxWithoutDeliveries(
        client,
        row,
        now,
        'dead_letter',
        'config_error',
        'No eligible recipients were resolved for a mandatory notification.'
      );
    }
    return finalizeOutboxWithoutDeliveries(
      client,
      row,
      now,
      'cancelled',
      'cancelled',
      'No eligible recipients at delivery time.'
    );
  }

  for (const item of planned) {
    const dedupeKey = buildOutboxDedupeKey({
      eventId: row.id,
      recipientType: item.recipientType,
      recipientId: item.recipientId,
      channel: 'in_app',
    });
    const notificationId = await insertNotificationRow(client, {
      outboxId: row.id,
      recipientType: item.recipientType,
      recipientId: item.recipientId,
      companyId: recipients.companyId ?? row.company_id,
      orderId: row.order_id,
      categoryId: category,
      eventType,
      title: item.title,
      body: item.body,
      deepLink: item.deepLink,
      dedupeKey,
    });
    await insertInAppDelivery(client, {
      outboxId: row.id,
      notificationId,
      recipientType: item.recipientType,
      recipientId: item.recipientId,
      templateKey: item.templateKey,
      templateVersion: item.templateVersion,
      locale: item.locale,
      dedupeKey,
      now,
    });
  }

  return aggregateOutboxFromDeliveries(client, row.id, now, { incrementAttempts: true });
}

async function dispatchOutboxRow(
  client: PoolClient,
  row: OutboxRow
): Promise<OutboxStatus> {
  const now = new Date(row.db_now);
  if (!isInternalNotificationEvent(row.event_type)) {
    return finalizeOutboxWithoutDeliveries(
      client,
      row,
      now,
      'dead_letter',
      'config_error',
      'Unregistered notification event type; add it to the message registry.'
    );
  }
  const eventType = row.event_type;
  let payload: NormalizedPayload;
  try {
    payload = normalizeStoredPayload(row.payload, eventType);
  } catch (error) {
    return finalizeOutboxWithoutDeliveries(
      client,
      row,
      now,
      'dead_letter',
      'config_error',
      error instanceof Error ? error.message : 'Outbox payload is invalid.'
    );
  }
  return deliverInApp(client, row, payload, now, eventType);
}

async function markUnexpectedOutboxFailure(
  pool: DbPool,
  outboxId: string,
  error: unknown,
  options: NotificationWorkerOptions
): Promise<'retried' | 'dead_letter'> {
  return withTransaction(pool, async client => {
    const result = await client.query<OutboxRow>(
      `SELECT id, event_type, category_id, aggregate_type, aggregate_id, order_id, company_id,
              payload, mandatory, status, attempts, max_attempts, now() AS db_now
       FROM domain_outbox WHERE id = $1 FOR UPDATE`,
      [outboxId]
    );
    const row = result.rows[0];
    if (!row) return 'retried';
    const now = new Date(row.db_now);
    const attempts = row.attempts + 1;
    const summary = 'Unexpected worker error while materialising the notification; event requeued.';
    if (attempts >= row.max_attempts) {
      await client.query(
        `UPDATE domain_outbox
         SET status = 'dead_letter', attempts = $2, last_attempt_at = $3, next_attempt_at = $3,
             completed_at = $3, last_error_code = 'config_error', last_error_summary = $4,
             updated_at = $3
         WHERE id = $1`,
        [row.id, attempts, now, summary]
      );
      return 'dead_letter';
    }
    const delay = computeBackoffDelayMs(attempts, { maxAttempts: row.max_attempts }, options.random);
    const nextAttemptAt = new Date(now.getTime() + delay);
    await client.query(
      `UPDATE domain_outbox
       SET status = 'retry', attempts = $2, last_attempt_at = $3, next_attempt_at = $4,
           last_error_code = 'provider_unavailable', last_error_summary = $5, updated_at = $3
       WHERE id = $1`,
      [row.id, attempts, now, nextAttemptAt, summary]
    );
    if (error instanceof Error) {
      options.logger?.warn(
        `[outbox-worker] requeued ${row.id}: ${redactErrorForLog(error, { includeStack: false }).message}`
      );
    }
    return 'retried';
  });
}

/** Process due outbox rows once. */
export async function dispatchDueOutbox(
  pool: DbPool,
  options: NotificationWorkerOptions = {}
): Promise<OutboxRunSummary> {
  const batchSize = Math.max(1, Math.min(200, options.batchSize ?? 25));
  const summary: OutboxRunSummary = {
    scanned: 0,
    delivered: 0,
    cancelled: 0,
    deadLettered: 0,
    retried: 0,
    failed: 0,
  };
  const failedIds: string[] = [];

  while (summary.scanned + summary.failed < batchSize) {
    let claimedId: string | null = null;
    try {
      const outcome = await withTransaction(pool, async client => {
        const claimed = await client.query<OutboxRow>(
          `SELECT id, event_type, category_id, aggregate_type, aggregate_id, order_id, company_id,
                  payload, mandatory, status, attempts, max_attempts, now() AS db_now
           FROM domain_outbox
           WHERE status IN ('pending', 'retry')
             AND next_attempt_at <= now()
             AND NOT (id = ANY($1::uuid[]))
           ORDER BY next_attempt_at ASC, created_at ASC
           LIMIT 1
           FOR UPDATE SKIP LOCKED`,
          [failedIds]
        );
        const row = claimed.rows[0];
        if (!row) return null;
        claimedId = row.id;
        const status = await dispatchOutboxRow(client, row);
        return status;
      });
      if (outcome === null) break;
      summary.scanned += 1;
      if (outcome === 'delivered') summary.delivered += 1;
      else if (outcome === 'cancelled') summary.cancelled += 1;
      else if (outcome === 'dead_letter') summary.deadLettered += 1;
      else summary.retried += 1;
    } catch (error) {
      summary.failed += 1;
      if (claimedId) {
        failedIds.push(claimedId);
        try {
          const result = await markUnexpectedOutboxFailure(pool, claimedId, error, options);
          if (result === 'retried') summary.retried += 1;
          else summary.deadLettered += 1;
        } catch {
          // The row remains pending/retry; the next tick will retry it.
        }
      }
      options.logger?.error(
        `[outbox-worker] dispatch failure: ${redactErrorForLog(error, { includeStack: false }).message}`
      );
    }
  }
  return summary;
}

/**
 * Recompute `domain_outbox` status from all delivery rows. Exported for
 * P33/P34 external channel workers: after creating/advancing email, WeCom
 * webhook or WebSocket-alert deliveries they call this to aggregate the outbox
 * status (delivered only when every non-cancelled delivery is delivered).
 */
export async function recomputeOutboxStatus(
  client: PoolClient,
  outboxId: string,
  now: Date = new Date()
): Promise<OutboxStatus> {
  if (!isUuid(outboxId)) throw new TypeError('outboxId must be a valid UUID.');
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) {
    throw new TypeError('now must be a valid Date.');
  }
  return aggregateOutboxFromDeliveries(client, outboxId, now, { incrementAttempts: false });
}

// ---------------------------------------------------------------------------
// Legacy order_notifications drain (4B-05 compatibility queue)
// ---------------------------------------------------------------------------

interface LegacyRow {
  id: string;
  order_id: string;
  company_id: string;
  audience: 'customer' | 'sales';
  internal_user_id: string | null;
  event_type: string;
  title: string;
  message: string;
  status: string;
  created_at: Date;
}

async function updateLegacyStatus(
  client: PoolClient,
  id: string,
  status: 'sent' | 'failed' | 'cancelled'
): Promise<void> {
  if (status === 'cancelled') {
    await client.query(
      `UPDATE order_notifications SET status = 'cancelled', cancelled_at = now()
       WHERE id = $1 AND status = 'pending'`,
      [id]
    );
    return;
  }
  if (status === 'sent') {
    // Lead's provisioner grants UPDATE(status, sent_at, cancelled_at); fall back
    // to a status-only update if sent_at has not been granted yet. A SAVEPOINT
    // is required because a failed statement aborts the enclosing transaction.
    await client.query('SAVEPOINT legacy_sent');
    try {
      await client.query(
        `UPDATE order_notifications SET status = 'sent', sent_at = now()
         WHERE id = $1 AND status = 'pending'`,
        [id]
      );
      await client.query('RELEASE SAVEPOINT legacy_sent');
      return;
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code !== '42501') throw error;
      await client.query('ROLLBACK TO SAVEPOINT legacy_sent');
      await client.query('RELEASE SAVEPOINT legacy_sent');
    }
  }
  await client.query(`UPDATE order_notifications SET status = $2 WHERE id = $1 AND status = 'pending'`, [
    id,
    status,
  ]);
}

function legacyCategorySafe(eventType: string): NotificationCategory {
  return isInternalNotificationEvent(eventType)
    ? getInternalNotificationCategory(eventType)
    : 'order';
}

async function materializeLegacyNotification(
  client: PoolClient,
  input: {
    legacyId: string;
    recipientType: 'internal' | 'customer';
    recipientId: string;
    companyId: string;
    orderId: string;
    eventType: string;
    title: string;
    body: string;
    deepLink: string;
    locale: string;
    now: Date;
  }
): Promise<boolean> {
  const dedupeKey = buildOutboxDedupeKey({
    eventId: input.legacyId,
    recipientType: input.recipientType,
    recipientId: input.recipientId,
    channel: 'in_app',
  });
  const notificationId = await insertNotificationRow(client, {
    outboxId: null,
    recipientType: input.recipientType,
    recipientId: input.recipientId,
    companyId: input.companyId,
    orderId: input.orderId,
    categoryId: legacyCategorySafe(input.eventType),
    eventType: input.eventType,
    title: input.title,
    body: input.body,
    deepLink: input.deepLink,
    dedupeKey,
  });
  const before = await client.query<{ id: string }>(
    'SELECT id FROM notification_deliveries WHERE dedupe_key = $1',
    [dedupeKey]
  );
  await insertInAppDelivery(client, {
    outboxId: null,
    notificationId,
    recipientType: input.recipientType,
    recipientId: input.recipientId,
    templateKey: null,
    templateVersion: null,
    locale: input.locale,
    dedupeKey,
    now: input.now,
  });
  return before.rows.length === 0;
}

async function drainOneLegacyRow(
  client: PoolClient,
  row: LegacyRow
): Promise<{ outcome: 'sent' | 'cancelled' | 'failed'; created: number }> {
  const order = await client.query<{
    order_id: string;
    order_no: string;
    company_id: string;
    assigned_sales_user_id: string | null;
    company_status: string;
  }>(
    `SELECT o.id AS order_id, o.order_no, o.company_id,
            c.assigned_sales_user_id, c.status AS company_status
     FROM orders o JOIN customer_companies c ON c.id = o.company_id
     WHERE o.id = $1`,
    [row.order_id]
  );
  const orderRow = order.rows[0];
  if (!orderRow) {
    await updateLegacyStatus(client, row.id, 'cancelled');
    return { outcome: 'cancelled', created: 0 };
  }
  let deepLink: string;
  try {
    deepLink = buildOrderDeepLink(orderRow.order_id);
  } catch {
    deepLink = '/?tab=orders';
  }
  const now = new Date();
  const title = redactSensitiveText(row.title).slice(0, MAX_TITLE_LENGTH) || `Order ${orderRow.order_no}`;
  const body =
    redactSensitiveText(row.message).slice(0, MAX_BODY_LENGTH) ||
    `Order ${orderRow.order_no} was updated.`;
  let created = 0;

  if (row.audience === 'sales') {
    const userId = row.internal_user_id?.toLowerCase();
    if (!userId) {
      await updateLegacyStatus(client, row.id, 'cancelled');
      return { outcome: 'cancelled', created: 0 };
    }
    const active = await client.query<{ id: string }>(
      `SELECT id FROM internal_users WHERE id = $1 AND status = 'active'`,
      [userId]
    );
    const stillOwner = orderRow.assigned_sales_user_id?.toLowerCase() === userId;
    if (!active.rows[0] || !stillOwner) {
      await updateLegacyStatus(client, row.id, 'cancelled');
      return { outcome: 'cancelled', created: 0 };
    }
    if (
      await materializeLegacyNotification(client, {
        legacyId: row.id,
        recipientType: 'internal',
        recipientId: userId,
        companyId: orderRow.company_id,
        orderId: orderRow.order_id,
        eventType: row.event_type,
        title,
        body,
        deepLink,
        locale: 'en',
        now,
      })
    ) {
      created += 1;
    }
    await updateLegacyStatus(client, row.id, 'sent');
    return { outcome: 'sent', created };
  }

  // audience === 'customer': fan out to active customer users of the company.
  if (orderRow.company_status !== 'active') {
    // Suspended company: no new customer notifications; consume the legacy row.
    await updateLegacyStatus(client, row.id, 'sent');
    return { outcome: 'sent', created: 0 };
  }
  const users = await client.query<{ id: string; preferred_locale: string | null }>(
    `SELECT id, preferred_locale FROM customer_users
     WHERE company_id = $1 AND status = 'active' ORDER BY id`,
    [orderRow.company_id]
  );
  for (const user of users.rows) {
    const createdRow = await materializeLegacyNotification(client, {
      legacyId: row.id,
      recipientType: 'customer',
      recipientId: user.id.toLowerCase(),
      companyId: orderRow.company_id,
      orderId: orderRow.order_id,
      eventType: row.event_type,
      title,
      body,
      deepLink,
      locale: 'en',
      now,
    });
    if (createdRow) created += 1;
  }
  await updateLegacyStatus(client, row.id, 'sent');
  return { outcome: 'sent', created };
}

/** Drain pending legacy `order_notifications` rows into the new in-app bell. */
export async function drainLegacyOrderNotifications(
  pool: DbPool,
  options: NotificationWorkerOptions = {}
): Promise<LegacyRunSummary> {
  const batchSize = Math.max(1, Math.min(500, options.legacyBatchSize ?? 50));
  const summary: LegacyRunSummary = {
    scanned: 0,
    sent: 0,
    cancelled: 0,
    failed: 0,
    notificationsCreated: 0,
  };
  const failedIds: string[] = [];

  while (summary.scanned < batchSize) {
    let claimedId: string | null = null;
    try {
      const result = await withTransaction(pool, async client => {
        const claimed = await client.query<LegacyRow>(
          `SELECT id, order_id, company_id, audience, internal_user_id, event_type, title, message,
                  status, created_at
           FROM order_notifications
           WHERE status = 'pending' AND NOT (id = ANY($1::uuid[]))
           ORDER BY created_at ASC, id ASC
           LIMIT 1
           FOR UPDATE SKIP LOCKED`,
          [failedIds]
        );
        const row = claimed.rows[0];
        if (!row) return null;
        claimedId = row.id;
        return drainOneLegacyRow(client, row);
      });
      if (result === null) break;
      summary.scanned += 1;
      if (result.outcome === 'sent') summary.sent += 1;
      else if (result.outcome === 'cancelled') summary.cancelled += 1;
      else summary.failed += 1;
      summary.notificationsCreated += result.created;
    } catch (error) {
      summary.scanned += 1;
      summary.failed += 1;
      if (claimedId) {
        failedIds.push(claimedId);
        try {
          await withTransaction(pool, client => updateLegacyStatus(client, claimedId!, 'failed'));
        } catch {
          // Row remains pending; next tick retries.
        }
      }
      options.logger?.error(
        `[outbox-worker] legacy drain failure: ${redactErrorForLog(error, { includeStack: false }).message}`
      );
    }
  }
  return summary;
}

// ---------------------------------------------------------------------------
// Entry points
// ---------------------------------------------------------------------------

/**
 * Run one full worker tick: follow-up reminders scan → outbox dispatch →
 * legacy drain → alert producers (outbox lag / backup age).
 *
 * Reminders are enqueued before dispatch so a due reminder can be delivered in
 * the same tick. Alert producers run after dispatch so a successfully drained
 * backlog does not raise a transient lag incident. All stages are isolated:
 * a producer/reminder failure never blocks outbox delivery.
 */
export async function runNotificationWorkerOnce(
  pool: DbPool,
  options: NotificationWorkerOptions = {}
): Promise<WorkerRunSummary> {
  const started = Date.now();
  const followups: FollowupReminderSummary =
    options.followupReminders === false
      ? { scanned: 0, enqueued: 0, skipped: 0, failed: 0 }
      : await runFollowupReminderScan(pool, {
          batchSize: options.followupBatchSize,
          logger: options.logger,
        }).catch(error => {
          options.logger?.error(
            `[outbox-worker] follow-up scan failed: ${redactErrorForLog(error, { includeStack: false }).message}`
          );
          return { scanned: 0, enqueued: 0, skipped: 0, failed: 1 };
        });
  const outbox = await dispatchDueOutbox(pool, options);
  const legacy = await drainLegacyOrderNotifications(pool, options);
  const alerts: AlertProducerSummary & { errors: number } =
    options.alertProducers === false
      ? {
          raised: 0,
          resolved: 0,
          errors: 0,
          checked: {
            outboxLag: { key: 'ops:outbox_lag', breach: false, raised: 0, resolved: 0, incidentId: null, summary: 'skipped' },
            backupAge: { key: 'ops:backup_age', breach: false, raised: 0, resolved: 0, incidentId: null, summary: 'skipped' },
          },
        }
      : await evaluateAlertProducers(pool, { logger: options.logger });
  return { outbox, legacy, followups, alerts, durationMs: Date.now() - started };
}

export interface WorkerLoopOptions extends NotificationWorkerOptions {
  intervalMs?: number;
  signal?: AbortSignal;
  onTick?: (summary: WorkerRunSummary) => void;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    const timer = setTimeout(resolve, ms);
    if (signal) {
      const onAbort = () => {
        clearTimeout(timer);
        resolve();
      };
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

/** Persistent loop used by the worker process; failures never crash the loop. */
export async function runNotificationWorkerLoop(
  pool: DbPool,
  options: WorkerLoopOptions = {}
): Promise<void> {
  const intervalMs = Math.max(250, options.intervalMs ?? 5_000);
  const logger = options.logger;
  while (!options.signal?.aborted) {
    try {
      const summary = await runNotificationWorkerOnce(pool, options);
      options.onTick?.(summary);
      if (
        summary.outbox.scanned > 0 ||
        summary.legacy.scanned > 0 ||
        summary.followups.scanned > 0 ||
        summary.alerts.raised > 0 ||
        summary.alerts.resolved > 0
      ) {
        logger?.info(
          `[outbox-worker] tick ${JSON.stringify({
            outbox: summary.outbox,
            legacy: summary.legacy,
            followups: summary.followups,
            alerts: { raised: summary.alerts.raised, resolved: summary.alerts.resolved },
            durationMs: summary.durationMs,
          })}`
        );
      }
    } catch (error) {
      logger?.error(
        `[outbox-worker] tick failed: ${redactErrorForLog(error, { includeStack: false }).message}`
      );
    }
    await sleep(intervalMs, options.signal);
  }
}

export { IN_APP_DELIVERY_MAX_ATTEMPTS };
export type { OutboxRow, LegacyRow };
