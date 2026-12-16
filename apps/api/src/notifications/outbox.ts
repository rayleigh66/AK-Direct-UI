/**
 * Transactional outbox writer (P16).
 *
 * Business transactions call `enqueueOutbox(client, input)` in the SAME
 * transaction as their state change, audit and ledger writes. The worker
 * (`notifications/worker.ts`) later resolves recipients against current state
 * and materialises in-app notifications and delivery rows. No external call is
 * ever made inside the business transaction.
 *
 * Event id / dedupe:
 *  - pass `dedupeSeed` (deterministic idempotency key for the logical
 *    occurrence, e.g. `settle:<orderId>:<settlementSeq>`), or an explicit
 *    `eventId`, or omit both for a fresh random event id;
 *  - `deriveOutboxEventId(seed)` derives the event UUID from the event type +
 *    seed, so retrying the same business operation yields the same outbox row
 *    (`ON CONFLICT (dedupe_key) DO NOTHING`, `inserted: false`);
 *  - the event-level `domain_outbox.dedupe_key` is
 *    `outbox:v1:<eventId>:event:domain:outbox` (the delivery/notification keys
 *    use `outbox:v1:<eventId>:<recipientType>:<recipientId>:<channel>`).
 */

import { createHash, randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import {
  DEFAULT_RETRY_POLICY,
  buildOutboxDedupeKey,
  isOutboxRecipientType,
  type OutboxRecipientType,
} from './outboxPolicy.js';
import {
  INTERNAL_NOTIFICATION_EVENTS,
  NotificationTemplateError,
  WECOM_GROUP_EVENTS,
  getInternalNotificationCategory,
  isInternalNotificationEvent,
  isMandatoryNotification,
  isWeComGroupEvent,
  type InternalNotificationData,
  type InternalNotificationEvent,
  type NotificationCategory,
  type WeComGroupEvent,
} from './messages.js';
import { isUuid } from './validation.js';

/** Recipient hints stored with the event; resolved against CURRENT state at delivery. */
export interface OutboxRecipientHints {
  /** Explicit internal users; re-validated as active at delivery. */
  internalUserIds?: readonly string[];
  /** Active holders of these permissions at delivery (permission table, not role names). */
  permissionKeys?: readonly string[];
  /** The company's current assigned salesperson at delivery. */
  currentSales?: boolean;
  /** Active internal users holding the admin role (highest-admin oversight). */
  admins?: boolean;
  /** Explicit customer users (customer in-app/email); re-validated active + same company. */
  customerUserIds?: readonly string[];
  /** All active customer users of the event company (customer in-app/email). */
  customerCompany?: boolean;
}

export interface OutboxCustomerChannels {
  /** Materialise customer in-app notifications (only the 7 key customer events). */
  inApp?: boolean;
  /** Reserved for P33 customer email delivery. */
  email?: boolean;
}

export interface OutboxPayload {
  /** Template data rendered by `messages.ts` at delivery time. */
  data: Record<string, unknown>;
  recipients: {
    internalUserIds: string[];
    permissionKeys: string[];
    currentSales: boolean;
    admins: boolean;
    customerUserIds: string[];
    customerCompany: boolean;
  };
  customer?: OutboxCustomerChannels;
  wecomGroupEvent?: WeComGroupEvent;
}

export interface EnqueueOutboxInput {
  eventType: InternalNotificationEvent;
  aggregateType: string;
  aggregateId: string;
  orderId?: string | null;
  companyId?: string | null;
  /** Template data (orderNo, customerName, amountUsd, ...). */
  data?: InternalNotificationData & Record<string, unknown>;
  /** Recipient hints; if omitted the event's default hints are used. */
  recipients?: OutboxRecipientHints;
  customer?: OutboxCustomerChannels;
  wecomGroupEvent?: WeComGroupEvent;
  /** Explicit event UUID (mutually exclusive with dedupeSeed). */
  eventId?: string;
  /** Deterministic idempotency seed; same seed → same event id / outbox row. */
  dedupeSeed?: string;
  mandatory?: boolean;
  category?: NotificationCategory;
  maxAttempts?: number;
}

export interface EnqueueOutboxResult {
  id: string;
  dedupeKey: string;
  inserted: boolean;
}

export const OUTBOX_EVENT_DEDUPE_VERSION = 'v1';
export const OUTBOX_EVENT_MAX_ATTEMPTS = DEFAULT_RETRY_POLICY.maxAttempts;

/** Event-level unique key for `domain_outbox.dedupe_key`. */
export function buildOutboxEventDedupeKey(eventId: string): string {
  if (!isUuid(eventId)) throw new TypeError('eventId must be a valid UUID.');
  return `outbox:${OUTBOX_EVENT_DEDUPE_VERSION}:${eventId.trim().toLowerCase()}:event:domain:outbox`;
}

/**
 * Deterministic UUID (version 5 layout, SHA-256 based) for an outbox event
 * seed. Pure; identical input always yields the same id. Not a secret.
 */
export function deriveOutboxEventId(seed: string): string {
  if (typeof seed !== 'string' || seed.trim().length === 0) {
    throw new TypeError('deriveOutboxEventId requires a non-empty seed.');
  }
  const hash = createHash('sha256').update(`aoking-direct:outbox:v1:${seed}`, 'utf8').digest();
  const bytes = Buffer.from(hash.subarray(0, 16));
  bytes[6] = (bytes[6] & 0x0f) | 0x50; // version 5
  bytes[8] = (bytes[8] & 0x3f) | 0x80; // RFC 4122 variant
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

const CURRENT_SALES: OutboxRecipientHints = Object.freeze({ currentSales: true });
const ADMINS_AND_CURRENT_SALES: OutboxRecipientHints = Object.freeze({
  admins: true,
  currentSales: true,
});
const ADMINS_ONLY: OutboxRecipientHints = Object.freeze({ admins: true });

/**
 * Default recipient hints per event (used only when the caller omits
 * `recipients`). Every hint is re-resolved against current state at delivery.
 * `CUSTOMER_TRANSFERRED_OUT` has no default: the caller must name the previous
 * salesperson explicitly.
 */
export const DEFAULT_OUTBOX_RECIPIENTS: Readonly<
  Partial<Record<InternalNotificationEvent, OutboxRecipientHints>>
> = Object.freeze({
  // Order lifecycle
  ORDER_SUBMITTED: CURRENT_SALES,
  ORDER_MODIFIED: CURRENT_SALES,
  ORDER_CANCELLED: CURRENT_SALES,
  ORDER_CANCELLED_BY_ADMIN: CURRENT_SALES,
  PLAN_READY: CURRENT_SALES,
  PLAN_ACCEPTED: CURRENT_SALES,
  PLAN_REJECTED: CURRENT_SALES,
  ORDER_CONFIRMED: CURRENT_SALES,
  RESERVATION_EXPIRING: CURRENT_SALES,
  RESERVATION_EXPIRED: ADMINS_AND_CURRENT_SALES,
  RESERVATION_EXTENDED: CURRENT_SALES,
  RESERVATION_RELEASED: CURRENT_SALES,
  EXTENSION_REQUESTED: { permissionKeys: ['orders.approve_extension'], admins: true },
  EXTENSION_APPROVED: CURRENT_SALES,
  EXTENSION_DECLINED: CURRENT_SALES,
  RELEASE_REQUESTED: { permissionKeys: ['orders.approve_release'], admins: true },
  RELEASE_APPROVED: ADMINS_AND_CURRENT_SALES,
  RELEASE_DECLINED: ADMINS_AND_CURRENT_SALES,
  CONFIRMED_RESERVATION_EXCEPTION: ADMINS_AND_CURRENT_SALES,
  ORDER_CANCELLED_AFTER_CONFIRMATION: ADMINS_AND_CURRENT_SALES,
  ORDER_SHIPPED: CURRENT_SALES,
  ORDER_SIGNED: CURRENT_SALES,
  SHIPMENT_OVERDUE: ADMINS_AND_CURRENT_SALES,
  CUSTOMER_TRANSFERRED_IN: CURRENT_SALES,
  // CUSTOMER_TRANSFERRED_OUT: caller must pass { internalUserIds: [previousSalesUserId] }
  ORDER_SOFT_DELETED: ADMINS_AND_CURRENT_SALES,
  ORDER_ARCHIVED: ADMINS_AND_CURRENT_SALES,
  // Finance
  PAYMENT_RECORDED: ADMINS_AND_CURRENT_SALES,
  ORDER_SETTLED: ADMINS_AND_CURRENT_SALES,
  OVERPAYMENT_RECORDED: ADMINS_AND_CURRENT_SALES,
  REFUND_REQUESTED: ADMINS_AND_CURRENT_SALES,
  REFUND_APPROVED: ADMINS_AND_CURRENT_SALES,
  REFUND_REJECTED: ADMINS_AND_CURRENT_SALES,
  REFUND_EXECUTED: ADMINS_AND_CURRENT_SALES,
  REVERSAL_REQUESTED: ADMINS_AND_CURRENT_SALES,
  REVERSAL_APPROVED: ADMINS_AND_CURRENT_SALES,
  REVERSAL_REJECTED: ADMINS_AND_CURRENT_SALES,
  REVERSAL_POSTED: ADMINS_AND_CURRENT_SALES,
  // Approvals
  PRICE_APPROVAL_REQUIRED: { permissionKeys: ['orders.approve_price'], admins: true },
  PRICE_APPROVED: CURRENT_SALES,
  PRICE_REJECTED: CURRENT_SALES,
  CUSTOMER_ACCOUNT_REQUESTED: { permissionKeys: ['customers.approve'], admins: true },
  CUSTOMER_ACCOUNT_APPROVED: CURRENT_SALES,
  CUSTOMER_ACCOUNT_REJECTED: CURRENT_SALES,
  ORDER_DELETION_REQUESTED: { permissionKeys: ['orders.delete.approve'], admins: true },
  ORDER_DELETION_APPROVED: CURRENT_SALES,
  ORDER_DELETION_REJECTED: CURRENT_SALES,
  // Inventory
  INVENTORY_CORRECTION_REQUESTED: { permissionKeys: ['inventory.correction.approve'], admins: true },
  INVENTORY_CORRECTION_APPROVED: { permissionKeys: ['inventory.correction.execute'], admins: true },
  INVENTORY_CORRECTION_REJECTED: ADMINS_AND_CURRENT_SALES,
  INVENTORY_CORRECTION_EXECUTED: ADMINS_AND_CURRENT_SALES,
  INVENTORY_LOSS_RECORDED: { permissionKeys: ['inventory.discrepancy.manage'], admins: true },
  // Security
  PRICE_FLOOR_CHANGED: { permissionKeys: ['pricing.floor.write'], admins: true },
  PERMISSION_CHANGED: { permissionKeys: ['rbac.manage'], admins: true },
  SECURITY_2FA_RESET: { permissionKeys: ['security.manage'], admins: true },
  SECURITY_ACCOUNT_LOCKED: { permissionKeys: ['security.manage'], admins: true },
  SECURITY_RECOVERY_USED: { permissionKeys: ['security.manage'], admins: true },
  // Finance operations (fees, offline purchases, anomalies/risk)
  FEE_APPROVAL_REQUESTED: { permissionKeys: ['finance.fee.approve'], admins: true },
  FEE_APPROVED: ADMINS_AND_CURRENT_SALES,
  FEE_REJECTED: ADMINS_AND_CURRENT_SALES,
  FEE_CANCELLED: ADMINS_AND_CURRENT_SALES,
  OFFLINE_PURCHASE_REQUESTED: { permissionKeys: ['offline_purchase.approve'], admins: true },
  OFFLINE_PURCHASE_APPROVED: ADMINS_AND_CURRENT_SALES,
  OFFLINE_PURCHASE_REJECTED: ADMINS_AND_CURRENT_SALES,
  FINANCE_ANOMALY_OPENED: ADMINS_AND_CURRENT_SALES,
  FINANCE_ANOMALY_RESOLVED: ADMINS_AND_CURRENT_SALES,
  FINANCE_RISK_FROZEN: ADMINS_AND_CURRENT_SALES,
  FINANCE_RISK_RELEASED: ADMINS_AND_CURRENT_SALES,
  // After-sales (P28): current owner + liability approvers + admin oversight.
  AFTER_SALES_REGISTERED: { currentSales: true, permissionKeys: ['after_sales.liability.confirm'], admins: true },
  AFTER_SALES_LIABILITY_CONFIRMED: { currentSales: true, permissionKeys: ['after_sales.liability.confirm'], admins: true },
  AFTER_SALES_STATUS_CHANGED: { currentSales: true, permissionKeys: ['after_sales.liability.confirm'], admins: true },
  AFTER_SALES_COMPLETED: { currentSales: true, permissionKeys: ['after_sales.liability.confirm'], admins: true },
  AFTER_SALES_OVERDUE: { currentSales: true, permissionKeys: ['after_sales.liability.confirm'], admins: true },
  // Follow-ups (P31): reminder goes to the customer's current salesperson.
  CUSTOMER_FOLLOWUP_DUE: CURRENT_SALES,
  // System / operations
  SYSTEM_ALERT_RAISED: { permissionKeys: ['alerts.manage'], admins: true },
  SYSTEM_ALERT_RESOLVED: { permissionKeys: ['alerts.manage'], admins: true },
  BACKUP_FAILED: { permissionKeys: ['ops.backup.manage'], admins: true },
  CHANNEL_CONFIG_PROBLEM: ADMINS_ONLY,
});

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function normalizeIdList(
  raw: readonly string[] | undefined,
  field: string
): string[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new TypeError(`${field} must be an array of UUIDs.`);
  const out = new Set<string>();
  for (const entry of raw) {
    if (!nonEmptyString(entry) || !isUuid(entry)) {
      throw new TypeError(`${field} must contain only valid UUIDs.`);
    }
    out.add(entry.trim().toLowerCase());
  }
  return [...out];
}

function normalizeHints(
  eventType: InternalNotificationEvent,
  hints: OutboxRecipientHints | undefined
): OutboxPayload['recipients'] {
  const selected = hints ?? DEFAULT_OUTBOX_RECIPIENTS[eventType];
  if (!selected) {
    throw new TypeError(
      `Recipient hints are required for ${eventType}; pass recipients explicitly.`
    );
  }
  const permissionKeys = [
    ...new Set(
      (selected.permissionKeys ?? []).map(key => {
        if (!nonEmptyString(key)) {
          throw new TypeError('recipients.permissionKeys must contain non-empty permission keys.');
        }
        return key.trim();
      })
    ),
  ];
  const normalized = {
    internalUserIds: normalizeIdList(selected.internalUserIds, 'recipients.internalUserIds'),
    permissionKeys,
    currentSales: selected.currentSales === true,
    admins: selected.admins === true,
    customerUserIds: normalizeIdList(selected.customerUserIds, 'recipients.customerUserIds'),
    customerCompany: selected.customerCompany === true,
  };
  const hasTarget =
    normalized.internalUserIds.length > 0 ||
    normalized.permissionKeys.length > 0 ||
    normalized.currentSales ||
    normalized.admins ||
    normalized.customerUserIds.length > 0 ||
    normalized.customerCompany;
  if (!hasTarget) {
    throw new TypeError(`Recipient hints for ${eventType} must name at least one recipient.`);
  }
  return normalized;
}

/**
 * Insert one domain outbox event inside the caller's transaction. Returns the
 * event id, its event-level dedupe key and whether this call inserted a new row
 * (false when the deterministic dedupe key already existed — idempotent replay).
 */
export async function enqueueOutbox(
  client: Pick<PoolClient, 'query'>,
  input: EnqueueOutboxInput
): Promise<EnqueueOutboxResult> {
  if (!input || typeof input !== 'object') throw new TypeError('enqueueOutbox input is required.');
  if (!isInternalNotificationEvent(input.eventType)) {
    throw new NotificationTemplateError(
      'UNSUPPORTED_EVENT',
      'Unsupported outbox event type; add it to the notification registry first.'
    );
  }
  const eventType = input.eventType;
  const category = input.category ?? getInternalNotificationCategory(eventType);
  const mandatory = isMandatoryNotification(eventType)
    ? true
    : input.mandatory === true;
  const aggregateType = nonEmptyString(input.aggregateType) ? input.aggregateType.trim() : '';
  if (aggregateType.length === 0 || aggregateType.length > 64) {
    throw new TypeError('aggregateType must be 1..64 characters.');
  }
  const aggregateId = nonEmptyString(input.aggregateId) ? input.aggregateId.trim() : '';
  if (aggregateId.length === 0 || aggregateId.length > 128) {
    throw new TypeError('aggregateId must be 1..128 characters.');
  }
  for (const [field, value] of [
    ['orderId', input.orderId],
    ['companyId', input.companyId],
  ] as const) {
    if (value !== undefined && value !== null && value !== '') {
      if (!isUuid(value)) throw new TypeError(`${field} must be a valid UUID or null.`);
    }
  }
  if (input.eventId !== undefined && input.dedupeSeed !== undefined) {
    throw new TypeError('Pass either eventId or dedupeSeed, not both.');
  }
  let eventId: string;
  if (input.eventId !== undefined) {
    if (!isUuid(input.eventId)) throw new TypeError('eventId must be a valid UUID.');
    eventId = input.eventId.trim().toLowerCase();
  } else if (input.dedupeSeed !== undefined) {
    if (!nonEmptyString(input.dedupeSeed) || input.dedupeSeed.length > 200) {
      throw new TypeError('dedupeSeed must be a non-empty string of at most 200 characters.');
    }
    eventId = deriveOutboxEventId(`${eventType}|${input.dedupeSeed.trim()}`);
  } else {
    eventId = randomUUID();
  }
  const dedupeKey = buildOutboxEventDedupeKey(eventId);

  const maxAttempts = input.maxAttempts ?? OUTBOX_EVENT_MAX_ATTEMPTS;
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 20) {
    throw new RangeError('maxAttempts must be an integer between 1 and 20.');
  }
  if (input.data !== undefined && (input.data === null || typeof input.data !== 'object')) {
    throw new TypeError('data must be an object.');
  }
  if (input.wecomGroupEvent !== undefined && !isWeComGroupEvent(input.wecomGroupEvent)) {
    throw new TypeError(`wecomGroupEvent must be one of: ${WECOM_GROUP_EVENTS.join(', ')}.`);
  }
  if (input.customer !== undefined && (input.customer === null || typeof input.customer !== 'object')) {
    throw new TypeError('customer must be an object with optional inApp/email booleans.');
  }

  const payload: OutboxPayload = {
    data: { ...(input.data ?? {}) },
    recipients: normalizeHints(eventType, input.recipients),
  };
  if (input.customer && (input.customer.inApp === true || input.customer.email === true)) {
    payload.customer = {
      ...(input.customer.inApp === true ? { inApp: true } : {}),
      ...(input.customer.email === true ? { email: true } : {}),
    };
  }
  if (input.wecomGroupEvent !== undefined) payload.wecomGroupEvent = input.wecomGroupEvent;

  const inserted = await client.query<{ id: string }>(
    `INSERT INTO domain_outbox
      (id, event_type, category_id, aggregate_type, aggregate_id, order_id, company_id,
       payload, dedupe_key, mandatory, status, attempts, max_attempts, next_attempt_at,
       created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, 'pending', 0, $11, now(), now(), now())
     ON CONFLICT (dedupe_key) DO NOTHING
     RETURNING id`,
    [
      eventId,
      eventType,
      category,
      aggregateType,
      aggregateId,
      input.orderId ?? null,
      input.companyId ?? null,
      JSON.stringify(payload),
      dedupeKey,
      mandatory,
      maxAttempts,
    ]
  );
  if (inserted.rows[0]) {
    return { id: eventId, dedupeKey, inserted: true };
  }
  const existing = await client.query<{ id: string }>(
    'SELECT id FROM domain_outbox WHERE dedupe_key = $1',
    [dedupeKey]
  );
  const existingId = existing.rows[0]?.id;
  if (!existingId) {
    // Extremely unlikely: conflict on another unique constraint (e.g. primary key).
    throw new Error('Outbox event could not be enqueued or found by dedupe key.');
  }
  return { id: existingId.toLowerCase(), dedupeKey, inserted: false };
}

/** All registered outbox event types (mirrors the message registry). */
export const OUTBOX_EVENT_TYPES: readonly InternalNotificationEvent[] = INTERNAL_NOTIFICATION_EVENTS;

export { buildOutboxDedupeKey, isOutboxRecipientType };
export type { InternalNotificationEvent, OutboxRecipientType };
