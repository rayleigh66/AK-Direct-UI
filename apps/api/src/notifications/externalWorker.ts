/**
 * P33/P34 external delivery worker (WeCom group webhook) — STUB MODE ONLY.
 *
 * This build never performs a real external send:
 *  - only channels with `transport: 'stub'` can be enabled, and only outside
 *    production (P33 config gate); the worker additionally refuses anything
 *    that is not a stub channel (production channels are forced disabled);
 *  - every delivery outcome is recorded honestly: audit
 *    `NOTIFICATION_DELIVERY_STUBBED` with `externalSent: false`, provider id
 *    `stub-wecom:<deliveryId>:<nonce>`, and the `/channels/:id/test` endpoint
 *    returns `externalSent: false`. The real HTTP adapter
 *    (`adapters.ts#sendWeComGroupWebhook`) is unit-tested with injected fetch
 *    only and is not wired to any live tenant.
 *
 * Delivery rules (R09-S01/AT39):
 *  - fan-out happens only for delivered outbox events that carry a
 *    `wecomGroupEvent` and for enabled `wecom_group_webhook` channels whose
 *    `eventTypes` include the event; the recipient is the customer's CURRENT
 *    salesperson at fan-out time;
 *  - at dispatch the recipient is revalidated (still current owner, active
 *    company, active mapping). Missing/invalid mapping → `dead_letter`
 *    (`config_error`) + a mandatory `CHANNEL_CONFIG_PROBLEM` in-app notice to
 *    admins; **no group message is sent**; the recipient's in-app copy is
 *    unaffected;
 *  - no longer eligible (reassigned/suspended/disabled channel) → `cancelled`
 *    before send (no attempt counted);
 *  - the message is the fixed minimal summary from `buildWeComGroupSummary`
 *    (`mentioned_list: [currentWeComUserId]`, never `@all`, no order/customer/
 *    amount/SKU/free-text data); the group link is the authorised workspace
 *    tab only;
 *  - retry/backoff/dead-letter/uncertain follow `outboxPolicy.planDeliveryAttempt`;
 *    the aggregate outbox status is recomputed in the same transaction.
 */

import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { writeAudit } from '../audit/audit.js';
import type { DbPool } from '../db/pool.js';
import { withTransaction } from '../db/transaction.js';
import {
  buildWeComGroupSummary,
  GROUP_TEMPLATE_VERSION,
  groupTemplateKey,
  isWeComGroupEvent,
} from './messages.js';
import {
  planDeliveryAttempt,
  planDeliveryCancellation,
  type DeliveryAttemptResult,
} from './outboxPolicy.js';
import { redactErrorForLog } from './security.js';
import { recomputeOutboxStatus } from './worker.js';

export interface ExternalWorkerOptions {
  now?: Date;
  batchSize?: number;
  appBaseUrl?: string;
  fanOutBatchSize?: number;
  logger?: { info(message: string): void; warn?(message: string): void; error(message: string): void };
}

export interface ExternalDispatchSummary {
  scanned: number;
  delivered: number;
  cancelled: number;
  retried: number;
  deadLettered: number;
  failed: number;
}

export interface ExternalFanOutSummary {
  scanned: number;
  created: number;
}

export interface ExternalWorkerSummary extends ExternalDispatchSummary {
  fanOut: ExternalFanOutSummary;
  externalSent: 0;
}

interface DeliveryRow {
  id: string;
  outbox_id: string | null;
  channel: 'email' | 'wecom_group_webhook' | 'wecom_ws_alert' | 'in_app';
  channel_id: string | null;
  recipient_type: 'internal' | 'customer';
  recipient_id: string;
  internal_user_id: string | null;
  destination: string;
  attempts: number;
  max_attempts: number;
  status: string;
}

interface ChannelRow {
  id: string;
  channel_type: string;
  name: string;
  status: string;
  config: Record<string, unknown>;
  event_types: string[];
}

interface OutboxRow {
  id: string;
  event_type: string;
  company_id: string | null;
  payload: {
    wecomGroupEvent?: unknown;
  } | null;
  status: string;
}

function addMs(date: Date, ms: number): Date {
  return new Date(date.getTime() + ms);
}

function clampBatch(value: number | undefined, fallback: number, max: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(1, Math.floor(value)));
}

/**
 * Create pending WeCom-group deliveries for delivered outbox events that carry
 * a `wecomGroupEvent`, for every enabled group channel subscribed to the event.
 * Idempotent (deterministic dedupe key). Returns how many rows were created.
 */
export async function fanOutWeComGroupDeliveries(
  pool: DbPool,
  options: ExternalWorkerOptions = {}
): Promise<ExternalFanOutSummary> {
  const now = options.now ?? new Date();
  const batchSize = clampBatch(options.fanOutBatchSize, 50, 200);
  const events = await pool.query<OutboxRow>(
    `SELECT o.id, o.event_type, o.company_id, o.payload, o.status
     FROM domain_outbox o
     WHERE o.status = 'delivered'
       AND o.payload ? 'wecomGroupEvent'
       AND o.delivered_at IS NOT NULL
       AND o.delivered_at >= $1::timestamptz - interval '48 hours'
       AND EXISTS (
         SELECT 1 FROM notification_channels ch
         WHERE ch.channel_type = 'wecom_group_webhook' AND ch.status = 'enabled'
           AND (o.payload->>'wecomGroupEvent') = ANY(ch.event_types)
       )
     ORDER BY o.delivered_at ASC, o.id ASC
     LIMIT $2`,
    [now, batchSize]
  );
  let created = 0;
  for (const outbox of events.rows) {
    const companyId = outbox.company_id;
    if (!companyId) continue;
    const company = await pool.query<{ assigned_sales_user_id: string | null; status: string }>(
      'SELECT assigned_sales_user_id, status FROM customer_companies WHERE id = $1',
      [companyId]
    );
    const salesUserId = company.rows[0]?.assigned_sales_user_id ?? null;
    if (!company.rows[0] || company.rows[0].status !== 'active' || !salesUserId) continue;
    const groupEvent = typeof outbox.payload?.wecomGroupEvent === 'string' ? outbox.payload.wecomGroupEvent : '';
    if (!groupEvent) continue;
    const channels = await pool.query<ChannelRow>(
      `SELECT id, channel_type, name, status, config, event_types FROM notification_channels
       WHERE channel_type = 'wecom_group_webhook' AND status = 'enabled'
         AND $1 = ANY(event_types)
       ORDER BY id`,
      [groupEvent]
    );
    for (const channel of channels.rows) {
      const dedupeKey = `outbox:v1:${outbox.id}:internal:${salesUserId}:wecom_group_webhook:${channel.id}`;
      const inserted = await pool.query(
        `INSERT INTO notification_deliveries
          (id, outbox_id, notification_id, channel, channel_id, recipient_type, recipient_id,
           internal_user_id, customer_user_id, destination, template_key, template_version,
           locale, dedupe_key, status, attempts, max_attempts, next_attempt_at)
         VALUES ($1, $2, NULL, 'wecom_group_webhook', $3, 'internal', $4, $4, NULL, $5, $6, $7,
                 'zh-CN', $8, 'pending', 0, 6, $9)
         ON CONFLICT (dedupe_key) DO NOTHING
         RETURNING id`,
        [
          randomUUID(),
          outbox.id,
          channel.id,
          salesUserId,
          `wecom_group:${channel.id}`.slice(0, 500),
          groupTemplateKey(groupEvent as never),
          GROUP_TEMPLATE_VERSION,
          dedupeKey,
          now,
        ]
      );
      if (inserted.rows[0]) created += 1;
    }
  }
  return { scanned: events.rows.length, created };
}

interface ChannelHealthUpdate {
  success: boolean;
  errorCode: string | null;
  now: Date;
}

async function updateChannelHealth(
  client: PoolClient,
  channelId: string,
  update: ChannelHealthUpdate
): Promise<void> {
  await client.query(
    `INSERT INTO channel_health (channel_id, last_success_at, last_failure_at, last_error_code, consecutive_failures, last_checked_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $6)
     ON CONFLICT (channel_id) DO UPDATE SET
       last_success_at = COALESCE(EXCLUDED.last_success_at, channel_health.last_success_at),
       last_failure_at = COALESCE(EXCLUDED.last_failure_at, channel_health.last_failure_at),
       last_error_code = CASE WHEN $5 = 0 THEN NULL ELSE EXCLUDED.last_error_code END,
       consecutive_failures = CASE WHEN $5 = 0 THEN 0 ELSE channel_health.consecutive_failures + 1 END,
       last_checked_at = EXCLUDED.last_checked_at,
       updated_at = EXCLUDED.updated_at`,
    [
      channelId,
      update.success ? update.now : null,
      update.success ? null : update.now,
      update.errorCode,
      update.success ? 0 : 1,
      update.now,
    ]
  );
}

async function notifyChannelConfigProblem(
  client: PoolClient,
  channel: ChannelRow,
  problem: string
): Promise<void> {
  const { enqueueOutbox } = await import('./outbox.js');
  await enqueueOutbox(client, {
    eventType: 'CHANNEL_CONFIG_PROBLEM',
    aggregateType: 'notification_channel',
    aggregateId: channel.id,
    data: {
      channelName: channel.name.slice(0, 120),
      problem: problem.slice(0, 600),
    },
    dedupeSeed: `channel-config:${channel.id}:${problem.slice(0, 80)}`,
  });
}

async function applyPlan(
  client: PoolClient,
  delivery: DeliveryRow,
  plan: {
    status: string;
    attempts: number;
    nextAttemptAt: Date | null;
    lastAttemptAt: Date | null;
    deliveredAt: Date | null;
    lastErrorCode: string | null;
    lastErrorSummary: string | null;
    responseCode: number | null;
  },
  now: Date,
  providerMessageId: string | null
): Promise<void> {
  await client.query(
    `UPDATE notification_deliveries
     SET status = $2, attempts = $3, next_attempt_at = $4, last_attempt_at = $5, delivered_at = $6,
         last_error_code = $7, last_error_summary = $8, response_code = $9, provider_message_id = $10,
         locked_at = NULL, locked_by = NULL, lease_expires_at = NULL, updated_at = $11
     WHERE id = $1`,
    [
      delivery.id,
      plan.status,
      plan.attempts,
      plan.nextAttemptAt ?? now,
      plan.lastAttemptAt,
      plan.deliveredAt,
      plan.lastErrorCode,
      plan.lastErrorSummary,
      plan.responseCode,
      providerMessageId,
      now,
    ]
  );
}

/**
 * Dispatch due external deliveries (WeCom group webhook stub).
 * One transaction per delivery row; failures are isolated and counted.
 */
export async function dispatchExternalDeliveries(
  pool: DbPool,
  options: ExternalWorkerOptions = {}
): Promise<ExternalDispatchSummary> {
  const now = options.now ?? new Date();
  const batchSize = clampBatch(options.batchSize, 25, 200);
  const summary: ExternalDispatchSummary = {
    scanned: 0,
    delivered: 0,
    cancelled: 0,
    retried: 0,
    deadLettered: 0,
    failed: 0,
  };
  for (let index = 0; index < batchSize; index += 1) {
    let outcome: 'delivered' | 'cancelled' | 'dead_letter' | 'none' = 'none';
    try {
      outcome = await withTransaction(pool, async client => {
        const claimed = await client.query<DeliveryRow>(
          `SELECT id, outbox_id, channel, channel_id, recipient_type, recipient_id, internal_user_id,
                  destination, attempts, max_attempts, status
           FROM notification_deliveries
           WHERE channel <> 'in_app' AND status IN ('pending', 'retry') AND next_attempt_at <= $1
           ORDER BY next_attempt_at ASC, id ASC
           LIMIT 1 FOR UPDATE SKIP LOCKED`,
          [now]
        );
        const delivery = claimed.rows[0];
        if (!delivery) return 'none';
        const attempt = Number(delivery.attempts) + 1;
        const cancel = async (reason: string): Promise<'cancelled'> => {
          const plan = planDeliveryCancellation({ attempts: Number(delivery.attempts), now, summary: reason });
          await applyPlan(client, delivery, plan, now, null);
          if (delivery.outbox_id) await recomputeOutboxStatus(client, delivery.outbox_id, now);
          return 'cancelled';
        };
        const permanent = async (
          detailCode: string,
          errorSummary: string
        ): Promise<'dead_letter'> => {
          const result: DeliveryAttemptResult = {
            outcome: 'permanent',
            errorClass: 'config_error',
            detailCode,
            errorSummary,
            httpStatus: null,
            providerCode: null,
            retryAfterSeconds: null,
          };
          const plan = planDeliveryAttempt({ attempt, result, now });
          await applyPlan(client, delivery, plan, now, null);
          if (delivery.channel_id) {
            await updateChannelHealth(client, delivery.channel_id, {
              success: false,
              errorCode: 'config_error',
              now,
            });
          }
          if (delivery.outbox_id) await recomputeOutboxStatus(client, delivery.outbox_id, now);
          return 'dead_letter';
        };

        // Only the stub WeCom group path is implemented in this build.
        if (delivery.channel !== 'wecom_group_webhook') {
          return cancel('No external transport is implemented for this channel in this build.');
        }
        if (!delivery.channel_id) return cancel('Delivery has no channel.');
        const channelResult = await client.query<ChannelRow>(
          'SELECT id, channel_type, name, status, config, event_types FROM notification_channels WHERE id = $1',
          [delivery.channel_id]
        );
        const channel = channelResult.rows[0];
        if (!channel) return cancel('Channel no longer exists.');
        if (channel.status !== 'enabled') return cancel('Channel is disabled before send.');
        if (channel.config?.transport !== 'stub') {
          return cancel('Channel transport is not stub; real external delivery is Owner/Environment gate pending.');
        }
        if (!delivery.outbox_id) return cancel('Delivery has no outbox event.');
        const outboxResult = await client.query<OutboxRow>(
          'SELECT id, event_type, company_id, payload, status FROM domain_outbox WHERE id = $1',
          [delivery.outbox_id]
        );
        const outbox = outboxResult.rows[0];
        if (!outbox) return cancel('Outbox event no longer exists.');
        const groupEventRaw = outbox.payload?.wecomGroupEvent;
        if (!isWeComGroupEvent(groupEventRaw)) {
          return cancel('Event has no WeCom group summary.');
        }
        if (!channel.event_types.includes(groupEventRaw)) {
          return cancel('WeCom group event is no longer configured for this channel.');
        }
        // Revalidate current recipient/owner state before sending.
        if (!outbox.company_id) return cancel('Event has no customer company.');
        const company = await client.query<{ assigned_sales_user_id: string | null; status: string }>(
          'SELECT assigned_sales_user_id, status FROM customer_companies WHERE id = $1',
          [outbox.company_id]
        );
        if (!company.rows[0] || company.rows[0].status !== 'active') {
          return cancel('Customer company is no longer active.');
        }
        if (company.rows[0].assigned_sales_user_id !== delivery.recipient_id) {
          return cancel('Recipient is no longer the current salesperson.');
        }
        // Mapping: missing/invalid → dead_letter config_error + admin config notice; never broadcast.
        const mapping = await client.query<{ wecom_userid: string; active: boolean }>(
          'SELECT wecom_userid, active FROM wecom_user_mappings WHERE internal_user_id = $1 AND active = true',
          [delivery.recipient_id]
        );
        if (!mapping.rows[0]) {
          await notifyChannelConfigProblem(
            client,
            channel,
            'WeCom mapping missing for the current salesperson; no group message was sent.'
          );
          return permanent('MISSING_WECOM_MAPPING', 'No active WeCom user mapping for the current salesperson; no group message was sent.');
        }
        const appBaseUrl = (options.appBaseUrl ?? process.env.APP_BASE_URL ?? process.env.PUBLIC_APP_URL ?? '').trim();
        if (!appBaseUrl) {
          await notifyChannelConfigProblem(client, channel, 'APP_BASE_URL is not configured; group summary link cannot be built.');
          return permanent('APP_BASE_URL_MISSING', 'APP_BASE_URL is not configured; no group message was sent.');
        }
        let summaryBuilt;
        try {
          summaryBuilt = buildWeComGroupSummary({
            event: groupEventRaw,
            wecomUserId: mapping.rows[0].wecom_userid,
            appBaseUrl,
          });
        } catch {
          await notifyChannelConfigProblem(client, channel, 'APP_BASE_URL is invalid; group summary link cannot be built.');
          return permanent('APP_BASE_URL_INVALID', 'APP_BASE_URL is invalid; no group message was sent.');
        }
        if (summaryBuilt.kind === 'blocked') {
          await notifyChannelConfigProblem(
            client,
            channel,
            `WeCom mapping invalid (${summaryBuilt.reason}); no group message was sent.`
          );
          return permanent('INVALID_WECOM_MAPPING', 'WeCom mapping invalid; no group message was sent.');
        }
        // Stub mode: no network call. Record the would-be payload summary hash only.
        const stubProviderId = `stub-wecom:${delivery.id}:${randomUUID()}`;
        const result: DeliveryAttemptResult = {
          outcome: 'delivered',
          errorClass: null,
          detailCode: 'STUB_TRANSPORT',
          errorSummary: null,
          httpStatus: null,
          providerCode: '0',
          retryAfterSeconds: null,
        };
        const plan = planDeliveryAttempt({ attempt, result, now });
        await applyPlan(client, delivery, plan, now, stubProviderId);
        await updateChannelHealth(client, channel.id, { success: true, errorCode: null, now });
        await writeAudit(client, {
          actorType: 'system',
          actorLabel: 'external-worker',
          action: 'NOTIFICATION_DELIVERY_STUBBED',
          targetType: 'notification_delivery',
          targetId: delivery.id,
          details: {
            channel: 'wecom_group_webhook',
            channelId: channel.id,
            outboxId: delivery.outbox_id,
            eventType: outbox.event_type,
            templateKey: summaryBuilt.templateKey,
            externalSent: false,
            stub: true,
          },
        });
        await recomputeOutboxStatus(client, delivery.outbox_id, now);
        return 'delivered';
      });
    } catch (error) {
      summary.failed += 1;
      options.logger?.error(
        `[external-worker] delivery dispatch failed: ${redactErrorForLog(error, { includeStack: false }).message}`
      );
      break;
    }
    if (outcome === 'none') break;
    summary.scanned += 1;
    if (outcome === 'delivered') summary.delivered += 1;
    else if (outcome === 'cancelled') summary.cancelled += 1;
    else if (outcome === 'dead_letter') summary.deadLettered += 1;
  }
  return summary;
}

/** Run fan-out + dispatch once (used by the worker CLI and tests). */
export async function runExternalWorkerOnce(
  pool: DbPool,
  options: ExternalWorkerOptions = {}
): Promise<ExternalWorkerSummary> {
  const fanOut = await fanOutWeComGroupDeliveries(pool, options);
  const dispatch = await dispatchExternalDeliveries(pool, options);
  return { ...dispatch, fanOut, externalSent: 0 };
}

export { addMs };
