/**
 * P24/P28 reminder scans (task-25 §4):
 *  - promised-ship-date / pending-dispatch overdue scan → `SHIPMENT_OVERDUE`
 *    outbox reminders to the current salesperson, managers and admin;
 *  - after-sales pending/overdue scan → `AFTER_SALES_OVERDUE` outbox reminders
 *    to the current salesperson, managers and admin.
 *
 * Both scans are idempotent and safe to run repeatedly (cron, API, tests):
 * the outbox dedupe seed is `(entity, due/opened date, UTC run date)`, so a
 * retry on the same day produces exactly one outbox row and the P16 worker
 * produces exactly one in-app notification per recipient. A new day produces a
 * fresh reminder while the condition persists. `dryRun` previews without
 * writing. No external channel is targeted: these are internal in-app events.
 *
 * Thresholds resolve in this order: explicit request override → environment
 * (`FULFILLMENT_OVERDUE_NOTICE_HOURS`, `FULFILLMENT_RECEIPT_OVERDUE_DAYS`,
 * `FULFILLMENT_AFTER_SALES_OVERDUE_DAYS`) → optional `system_settings` rows
 * (`fulfillment.promised_ship_overdue_notice_hours`,
 * `fulfillment.receipt_overdue_days`, `fulfillment.after_sales_overdue_days`)
 * → defaults (0 hours, 7 days, 7 days). No migration is required; operations
 * may insert those settings rows to tune thresholds without a deploy.
 *
 * Customer-confirmation account metric (LEGACY conservative): an order counts
 * as "customer-confirmed" ONLY when it has an explicit
 * `delivery_evidence.evidence_type = 'CUSTOMER_CONFIRMATION'` row (customer
 * self-confirm-receipt). Internal signed evidence (`SIGNED_POD`,
 * `COURIER_PROOF`, `OTHER`) completes the order operationally but is NOT
 * counted as customer confirmation. This is intentionally conservative for
 * account/reporting purposes until business signs off a broader rule.
 */
import { randomUUID } from 'node:crypto';
import type { Request } from 'express';
import type { AuthContext } from '../auth/types.js';
import type { DbPool } from '../db/pool.js';
import { withTransaction } from '../db/transaction.js';
import { HttpError } from '../http/errors.js';
import {
  auditFulfillment,
  canReadAllOrders,
  enqueueFulfillmentOutbox,
  iso,
  metaOf,
  optionalInt,
  optionalTimestamp,
  type ServiceMeta,
} from './shared.js';

const MS_PER_DAY = 86_400_000;
const MS_PER_HOUR = 3_600_000;

export const OVERDUE_DEFAULTS = {
  graceHours: 0,
  receiptOverdueDays: 7,
  afterSalesOverdueDays: 7,
} as const;

/** After-sales notification audience (same as the mutation enqueue hints). */
const AFTER_SALES_NOTIFY_RECIPIENTS = {
  currentSales: true,
  permissionKeys: ['after_sales.liability.confirm'],
  admins: true,
};

/** Shipment-overdue audience: current salesperson + managers + admin. */
const SHIPMENT_OVERDUE_RECIPIENTS = {
  currentSales: true,
  permissionKeys: ['orders.read_all', 'sales.read_all'],
  admins: true,
};

async function readSettingNumber(pool: DbPool, key: string): Promise<number | null> {
  try {
    const result = await pool.query<{ value: unknown }>('SELECT value FROM system_settings WHERE key = $1', [key]);
    const raw = result.rows[0]?.value;
    if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
    if (typeof raw === 'string' && raw.trim() !== '' && Number.isFinite(Number(raw))) return Number(raw);
    if (raw && typeof raw === 'object' && !Array.isArray(raw) && 'value' in (raw as Record<string, unknown>)) {
      const inner = (raw as Record<string, unknown>).value;
      if (typeof inner === 'number' && Number.isFinite(inner)) return inner;
      if (typeof inner === 'string' && inner.trim() !== '' && Number.isFinite(Number(inner))) return Number(inner);
    }
  } catch {
    // Settings table may not exist in a partial test schema; fall back to defaults.
  }
  return null;
}

function envNumber(name: string): number | null {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

function boundedInt(value: number | null, fallback: number, min: number, max: number, field: string): number {
  if (value === null) return fallback;
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new HttpError(400, 'invalid_request', `${field} must be an integer between ${min} and ${max}.`);
  }
  return value;
}

function parseAsOf(value: unknown): Date {
  const parsed = optionalTimestamp(value, 'asOf');
  const date = parsed ?? new Date();
  if (Number.isNaN(date.getTime())) throw new HttpError(400, 'invalid_request', 'asOf must be a valid ISO timestamp.');
  return date;
}

function parseDryRun(value: unknown): boolean {
  if (value === undefined || value === null) return false;
  if (typeof value !== 'boolean') throw new HttpError(400, 'invalid_request', 'dryRun must be a boolean.');
  return value;
}

async function resolveGraceHours(pool: DbPool, override: unknown): Promise<number> {
  const explicit = override === undefined || override === null || override === '' ? null : optionalInt(override, 'graceHours', 0, 720);
  if (explicit !== null) return explicit;
  const env = envNumber('FULFILLMENT_OVERDUE_NOTICE_HOURS');
  if (env !== null) return boundedInt(env, OVERDUE_DEFAULTS.graceHours, 0, 720, 'graceHours');
  const setting = await readSettingNumber(pool, 'fulfillment.promised_ship_overdue_notice_hours');
  return boundedInt(setting, OVERDUE_DEFAULTS.graceHours, 0, 720, 'graceHours');
}

async function resolveDays(
  pool: DbPool,
  override: unknown,
  field: string,
  envName: string,
  settingKey: string,
  fallback: number
): Promise<number> {
  const explicit = override === undefined || override === null || override === '' ? null : optionalInt(override, field, 1, 365);
  if (explicit !== null) return explicit;
  const env = envNumber(envName);
  if (env !== null) return boundedInt(env, fallback, 1, 365, field);
  const setting = await readSettingNumber(pool, settingKey);
  return boundedInt(setting, fallback, 1, 365, field);
}

export interface ShipmentOverdueInput {
  asOf?: unknown;
  graceHours?: unknown;
  receiptOverdueDays?: unknown;
  dryRun?: unknown;
}

export interface ShipmentOverdueOrder {
  orderId: string;
  orderNo: string;
  companyId: string;
  companyName: string;
  status: string;
  financialState: string;
  fulfillmentState: string;
  promisedShipDate: string | null;
  expectedShipDate: string;
  dueDate: string;
  daysOverdue: number;
  hoursOverdue: number;
}

export interface ShipmentOverdueResult {
  asOf: string;
  graceHours: number;
  dryRun: boolean;
  scanned: number;
  enqueued: number;
  deduped: number;
  orders: ShipmentOverdueOrder[];
  customerConfirmation: {
    policy: 'LEGACY_CONSERVATIVE';
    definition: string;
    completedOrders: number;
    customerConfirmedOrders: number;
    internallyConfirmedOrders: number;
    awaitingReceiptOrders: number;
  };
  receiptOverdue: {
    thresholdDays: number;
    count: number;
    orders: Array<{ orderId: string; orderNo: string; shippedAt: string | null; daysSinceShipped: number }>;
  };
}

/**
 * Scans CONFIRMED orders whose promised (or expected) ship date has passed by
 * more than `graceHours` end-of-day and enqueues one daily `SHIPMENT_OVERDUE`
 * reminder per order. Orders already shipped/cancelled/deleted/archived are
 * excluded; the reservation is never released by this scan.
 */
export async function runShipmentOverdueScan(
  pool: DbPool,
  auth: AuthContext,
  input: ShipmentOverdueInput,
  req: Request
): Promise<ShipmentOverdueResult> {
  if (auth.user.type !== 'internal') throw new HttpError(403, 'forbidden', 'An internal session is required.');
  const meta = metaOf(req);
  const asOf = parseAsOf(input.asOf);
  const dryRun = parseDryRun(input.dryRun);
  const graceHours = await resolveGraceHours(pool, input.graceHours);
  const receiptOverdueDays = await resolveDays(
    pool,
    input.receiptOverdueDays,
    'receiptOverdueDays',
    'FULFILLMENT_RECEIPT_OVERDUE_DAYS',
    'fulfillment.receipt_overdue_days',
    OVERDUE_DEFAULTS.receiptOverdueDays
  );
  const allScope = canReadAllOrders(auth);
  const params: unknown[] = [graceHours, asOf];
  const scopeCondition = allScope ? '' : 'AND c.assigned_sales_user_id = $3';
  if (!allScope) params.push(auth.user.id);

  // Overdue once the due date's end-of-day (+ grace hours) has passed. This
  // avoids flagging an order on its own promised date.
  const rows = await pool.query<{
    id: string;
    order_no: string;
    company_id: string;
    company_name: string;
    status: string;
    financial_state: string;
    fulfillment_state: string;
    promised_ship_date: string | null;
    expected_ship_date: string;
    due_date: string;
  }>(
    `SELECT o.id, o.order_no, o.company_id, c.short_name AS company_name,
            o.status, o.financial_state, o.fulfillment_state,
            to_char(o.promised_ship_date, 'YYYY-MM-DD') AS promised_ship_date,
            to_char(o.expected_ship_date, 'YYYY-MM-DD') AS expected_ship_date,
            to_char(COALESCE(o.promised_ship_date, o.expected_ship_date), 'YYYY-MM-DD') AS due_date
       FROM orders o
       JOIN customer_companies c ON c.id = o.company_id
      WHERE o.status = 'CONFIRMED'
        AND o.soft_deleted_at IS NULL
        AND o.archived_at IS NULL
        AND (COALESCE(o.promised_ship_date, o.expected_ship_date)::timestamp
             + interval '1 day' + make_interval(hours => $1::int)) <= $2::timestamptz
        ${scopeCondition}
      ORDER BY due_date ASC, o.id ASC
      LIMIT 500`,
    params
  );

  const dedupeDate = asOf.toISOString().slice(0, 10);
  const orders: ShipmentOverdueOrder[] = [];
  let enqueued = 0;
  let deduped = 0;
  for (const row of rows.rows) {
    const dueEnd = new Date(`${row.due_date}T00:00:00.000Z`).getTime() + MS_PER_DAY + graceHours * MS_PER_HOUR;
    const overdueMs = Math.max(0, asOf.getTime() - dueEnd);
    const daysOverdue = Math.floor(overdueMs / MS_PER_DAY);
    const hoursOverdue = Math.floor(overdueMs / MS_PER_HOUR);
    orders.push({
      orderId: row.id,
      orderNo: row.order_no,
      companyId: row.company_id,
      companyName: row.company_name,
      status: row.status,
      financialState: row.financial_state,
      fulfillmentState: row.fulfillment_state,
      promisedShipDate: row.promised_ship_date,
      expectedShipDate: row.expected_ship_date,
      dueDate: row.due_date,
      daysOverdue,
      hoursOverdue,
    });
    if (dryRun) continue;
    const inserted = await withTransaction(pool, async client => {
      const result = await enqueueFulfillmentOutbox(client, 'SHIPMENT_OVERDUE', {
        aggregateType: 'order',
        aggregateId: row.id,
        orderId: row.id,
        companyId: row.company_id,
        dedupeSeed: `shipment-overdue:${row.id}:${row.due_date}:${dedupeDate}`,
        data: { orderId: row.id, orderNo: row.order_no, promisedShipDate: row.due_date },
        recipients: SHIPMENT_OVERDUE_RECIPIENTS,
      });
      if (result.inserted) {
        await client.query(
          `INSERT INTO order_fulfillment_events
            (id, order_id, company_id, event_type, details, actor_type, actor_id, actor_label, created_at)
           VALUES ($1, $2, $3, 'SHIPMENT_OVERDUE_NOTIFIED', $4::jsonb, 'system', NULL, 'Overdue scan', now())`,
          [
            randomId(),
            row.id,
            row.company_id,
            JSON.stringify({ dueDate: row.due_date, daysOverdue, hoursOverdue, graceHours, dedupeDate }),
          ]
        );
      }
      return result.inserted;
    });
    if (inserted) enqueued += 1;
    else deduped += 1;
  }

  // Customer-confirmation account metric (LEGACY conservative — see header).
  const metricParams: unknown[] = [];
  let metricScope = '';
  if (!allScope) {
    metricParams.push(auth.user.id);
    metricScope = 'AND c.assigned_sales_user_id = $1';
  }
  const metric = await pool.query<{
    completed_orders: number;
    customer_confirmed_orders: number;
    internally_confirmed_orders: number;
    awaiting_receipt_orders: number;
  }>(
    `SELECT
       COUNT(*) FILTER (WHERE o.status = 'COMPLETED')::int AS completed_orders,
       COUNT(*) FILTER (
         WHERE o.status = 'COMPLETED' AND EXISTS (
           SELECT 1 FROM delivery_evidence e
            WHERE e.order_id = o.id AND e.evidence_type = 'CUSTOMER_CONFIRMATION'
         )
       )::int AS customer_confirmed_orders,
       COUNT(*) FILTER (
         WHERE o.status = 'COMPLETED'
           AND NOT EXISTS (
             SELECT 1 FROM delivery_evidence e
              WHERE e.order_id = o.id AND e.evidence_type = 'CUSTOMER_CONFIRMATION'
           )
           AND EXISTS (SELECT 1 FROM delivery_evidence e WHERE e.order_id = o.id)
       )::int AS internally_confirmed_orders,
       COUNT(*) FILTER (WHERE o.status = 'SHIPPED')::int AS awaiting_receipt_orders
     FROM orders o
     JOIN customer_companies c ON c.id = o.company_id
    WHERE o.soft_deleted_at IS NULL AND o.archived_at IS NULL ${metricScope}`,
    metricParams
  );

  // Informational: shipped orders awaiting delivery confirmation beyond the
  // receipt threshold (no automatic completion, no timeout release).
  const receiptParams: unknown[] = [receiptOverdueDays, asOf];
  let receiptScope = '';
  if (!allScope) {
    receiptParams.push(auth.user.id);
    receiptScope = 'AND c.assigned_sales_user_id = $3';
  }
  const receiptRows = await pool.query<{ id: string; order_no: string; shipped_at: Date | null; days_since: number }>(
    `SELECT o.id, o.order_no, o.shipped_at,
            GREATEST(0, FLOOR(EXTRACT(EPOCH FROM ($2::timestamptz - o.shipped_at)) / 86400))::int AS days_since
       FROM orders o
       JOIN customer_companies c ON c.id = o.company_id
      WHERE o.status = 'SHIPPED'
        AND o.soft_deleted_at IS NULL
        AND o.archived_at IS NULL
        AND o.shipped_at IS NOT NULL
        AND o.shipped_at + make_interval(days => $1::int) <= $2::timestamptz
        ${receiptScope}
      ORDER BY o.shipped_at ASC, o.id ASC
      LIMIT 200`,
    receiptParams
  );

  const result: ShipmentOverdueResult = {
    asOf: asOf.toISOString(),
    graceHours,
    dryRun,
    scanned: rows.rows.length,
    enqueued,
    deduped,
    orders,
    customerConfirmation: {
      policy: 'LEGACY_CONSERVATIVE',
      definition:
        'Only orders with an explicit CUSTOMER_CONFIRMATION delivery evidence row count as customer-confirmed; internal signed/POD completion evidence is excluded.',
      completedOrders: Number(metric.rows[0]?.completed_orders ?? 0),
      customerConfirmedOrders: Number(metric.rows[0]?.customer_confirmed_orders ?? 0),
      internallyConfirmedOrders: Number(metric.rows[0]?.internally_confirmed_orders ?? 0),
      awaitingReceiptOrders: Number(metric.rows[0]?.awaiting_receipt_orders ?? 0),
    },
    receiptOverdue: {
      thresholdDays: receiptOverdueDays,
      count: receiptRows.rows.length,
      orders: receiptRows.rows.map(row => ({
        orderId: row.id,
        orderNo: row.order_no,
        shippedAt: iso(row.shipped_at),
        daysSinceShipped: Number(row.days_since ?? 0),
      })),
    },
  };

  if (!dryRun) {
    await auditFulfillment(pool, auth, meta, 'SHIPMENT_OVERDUE_SCAN', 'fulfillment_scan', 'shipment-overdue', {
      details: {
        asOf: result.asOf,
        graceHours,
        receiptOverdueDays,
        scanned: result.scanned,
        enqueued,
        deduped,
        orderIds: orders.slice(0, 100).map(order => order.orderId),
        customerConfirmedOrders: result.customerConfirmation.customerConfirmedOrders,
      },
    });
  }
  return result;
}

export interface AfterSalesOverdueInput {
  asOf?: unknown;
  olderThanDays?: unknown;
  dryRun?: unknown;
}

export interface AfterSalesOverdueCase {
  caseId: string;
  orderId: string;
  orderNo: string;
  companyId: string;
  companyName: string;
  status: string;
  ageDays: number;
  openedAt: string | null;
  summary: string;
}

export interface AfterSalesOverdueResult {
  asOf: string;
  olderThanDays: number;
  dryRun: boolean;
  scanned: number;
  enqueued: number;
  deduped: number;
  cases: AfterSalesOverdueCase[];
}

/**
 * Scans open after-sales cases older than `olderThanDays` and enqueues one
 * daily `AFTER_SALES_OVERDUE` reminder per case to the current salesperson,
 * managers and admin. A system `NOTE_ADDED` case event records each reminder
 * only when the outbox row is actually inserted (dedupe-safe).
 */
export async function runAfterSalesOverdueScan(
  pool: DbPool,
  auth: AuthContext,
  input: AfterSalesOverdueInput,
  req: Request
): Promise<AfterSalesOverdueResult> {
  if (auth.user.type !== 'internal') throw new HttpError(403, 'forbidden', 'An internal session is required.');
  const meta = metaOf(req);
  const asOf = parseAsOf(input.asOf);
  const dryRun = parseDryRun(input.dryRun);
  const olderThanDays = await resolveDays(
    pool,
    input.olderThanDays,
    'olderThanDays',
    'FULFILLMENT_AFTER_SALES_OVERDUE_DAYS',
    'fulfillment.after_sales_overdue_days',
    OVERDUE_DEFAULTS.afterSalesOverdueDays
  );
  const allScope = canReadAllOrders(auth);
  const params: unknown[] = [olderThanDays, asOf];
  const scopeCondition = allScope ? '' : 'AND co.assigned_sales_user_id = $3';
  if (!allScope) params.push(auth.user.id);
  const rows = await pool.query<{
    id: string;
    order_id: string;
    order_no: string;
    company_id: string;
    company_name: string;
    status: string;
    summary: string;
    opened_at: Date;
  }>(
    `SELECT c.id, c.order_id, o.order_no, c.company_id, co.short_name AS company_name,
            c.status, c.summary, c.opened_at
       FROM after_sales_cases c
       JOIN orders o ON o.id = c.order_id
       JOIN customer_companies co ON co.id = c.company_id
      WHERE c.status IN ('OPEN', 'IN_REVIEW', 'LIABILITY_CONFIRMED', 'IN_PROGRESS')
        AND c.closed_at IS NULL
        AND c.opened_at + make_interval(days => $1::int) <= $2::timestamptz
        ${scopeCondition}
      ORDER BY c.opened_at ASC, c.id ASC
      LIMIT 500`,
    params
  );

  const dedupeDate = asOf.toISOString().slice(0, 10);
  const cases: AfterSalesOverdueCase[] = [];
  let enqueued = 0;
  let deduped = 0;
  for (const row of rows.rows) {
    const ageDays = Math.max(olderThanDays, Math.floor((asOf.getTime() - new Date(row.opened_at).getTime()) / MS_PER_DAY));
    cases.push({
      caseId: row.id,
      orderId: row.order_id,
      orderNo: row.order_no,
      companyId: row.company_id,
      companyName: row.company_name,
      status: row.status,
      ageDays,
      openedAt: iso(row.opened_at),
      summary: row.summary,
    });
    if (dryRun) continue;
    const inserted = await withTransaction(pool, async client => {
      const result = await enqueueFulfillmentOutbox(client, 'AFTER_SALES_OVERDUE', {
        aggregateType: 'after_sales_case',
        aggregateId: row.id,
        orderId: row.order_id,
        companyId: row.company_id,
        dedupeSeed: `after-sales:overdue:${row.id}:${dedupeDate}`,
        data: {
          orderId: row.order_id,
          orderNo: row.order_no,
          ageDays,
          summary: row.summary.replace(/\s+/g, ' ').trim().slice(0, 600),
        },
        recipients: AFTER_SALES_NOTIFY_RECIPIENTS,
      });
      if (result.inserted) {
        await client.query(
          `INSERT INTO after_sales_case_events
            (id, case_id, event_type, details, actor_type, actor_id, actor_label, created_at)
           VALUES ($1, $2, 'NOTE_ADDED', $3::jsonb, 'system', NULL, 'Overdue scan', now())`,
          [randomId(), row.id, JSON.stringify({ systemReminder: 'AFTER_SALES_OVERDUE', ageDays, dedupeDate })]
        );
      }
      return result.inserted;
    });
    if (inserted) enqueued += 1;
    else deduped += 1;
  }

  const result: AfterSalesOverdueResult = {
    asOf: asOf.toISOString(),
    olderThanDays,
    dryRun,
    scanned: rows.rows.length,
    enqueued,
    deduped,
    cases,
  };
  if (!dryRun) {
    await auditFulfillment(pool, auth, meta, 'AFTER_SALES_OVERDUE_SCAN', 'fulfillment_scan', 'after-sales-overdue', {
      details: {
        asOf: result.asOf,
        olderThanDays,
        scanned: result.scanned,
        enqueued,
        deduped,
        caseIds: cases.slice(0, 100).map(item => item.caseId),
      },
    });
  }
  return result;
}

function randomId(): string {
  return randomUUID();
}

export type { ServiceMeta };
