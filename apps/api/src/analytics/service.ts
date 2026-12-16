/**
 * P30/P31 business analytics and CRM service (real SQL aggregation).
 *
 * Scope is enforced BEFORE aggregation:
 *  - `analytics.read` is required by the route; all-scope requires
 *    `orders.read_all` or `sales.read_all` (admin/manager);
 *  - sales users are restricted to their own performance ledger rows and the
 *    companies currently assigned to them; team ranking exposes only
 *    rank + display name + net amount (never another salesperson's customer
 *    or order details);
 *  - confirmed-order amount is the confirmed goods amount (not accounting
 *    revenue); performance follows the 012 ledger (settlement/refund period);
 *    targets are computed from the same ledger over the target period;
 *  - follow-ups/notes visibility follows the customer's CURRENT owner
 *    (reassigned-away sales lose access); notes are INTERNAL or CUSTOMER;
 *    every note update appends an immutable version.
 */

import { randomUUID } from 'node:crypto';
import type { AuthContext } from '../auth/types.js';
import { writeAudit } from '../audit/audit.js';
import type { DbPool } from '../db/pool.js';
import { withTransaction } from '../db/transaction.js';
import { HttpError } from '../http/errors.js';
import { isUuid, parseLimit, toIso } from '../notifications/validation.js';

const PERIOD_TYPES = ['MONTH', 'QUARTER', 'YEAR'] as const;
type PeriodType = (typeof PERIOD_TYPES)[number];
const BUSINESS_THRESHOLD_CATEGORIES = ['SALES', 'INVENTORY', 'CUSTOMER', 'FULFILLMENT', 'PRICING'] as const;
const ADMIN_THRESHOLD_CATEGORIES = ['FINANCE', 'SECURITY', 'OPS'] as const;

export function hasReadAll(auth: AuthContext): boolean {
  const permissions = auth.user.permissions;
  return permissions.includes('orders.read_all') || permissions.includes('sales.read_all');
}

function bad(code: string, message: string): HttpError {
  return new HttpError(400, code, message);
}

function conflict(code: string, message: string): HttpError {
  return new HttpError(409, code, message);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function isoDate(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(value);
  return date.toISOString().slice(0, 10);
}

function parseDateParam(raw: unknown, field: string): string | null {
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(raw.trim())) {
    throw bad('invalid_period', `${field} must be YYYY-MM-DD.`);
  }
  const parsed = new Date(`${raw.trim()}T00:00:00.000Z`);
  if (!Number.isFinite(parsed.getTime())) throw bad('invalid_period', `${field} is not a valid date.`);
  return raw.trim();
}

export interface PeriodRange {
  from: string;
  to: string;
  fromTimestamp: string;
  toTimestamp: string;
}

/** Resolve an explicit [from, to) range or default to the current UTC month. */
export function resolvePeriod(rawFrom: unknown, rawTo: unknown): PeriodRange {
  const from = parseDateParam(rawFrom, 'from');
  const to = parseDateParam(rawTo, 'to');
  let start: Date;
  let end: Date;
  if (from && to) {
    start = new Date(`${from}T00:00:00.000Z`);
    end = new Date(`${to}T00:00:00.000Z`);
    if (end.getTime() <= start.getTime()) throw bad('invalid_period', 'to must be after from.');
    if (end.getTime() - start.getTime() > 366 * 24 * 3600 * 1000 * 3) {
      throw bad('invalid_period', 'Period range is too large.');
    }
  } else {
    const now = new Date();
    start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  }
  return {
    from: isoDate(start),
    to: isoDate(end),
    fromTimestamp: start.toISOString(),
    toTimestamp: end.toISOString(),
  };
}

const SCOPE_NOTE =
  'Scope is enforced before aggregation: admin/manager = all business scope; sales = own ledger rows and currently assigned companies; team ranking shows only rank, display name and net amount. Confirmed-order amount is confirmed goods value, not accounting revenue; performance follows the settlement/refund ledger period.';

function parsePeriodType(raw: unknown): PeriodType {
  if (raw === undefined || raw === null || raw === '') return 'MONTH';
  if (typeof raw !== 'string' || !(PERIOD_TYPES as readonly string[]).includes(raw)) {
    throw bad('invalid_period_type', 'periodType must be MONTH, QUARTER or YEAR.');
  }
  return raw as PeriodType;
}

function periodEndFor(type: PeriodType, start: string): string {
  const date = new Date(`${start}T00:00:00.000Z`);
  if (!Number.isFinite(date.getTime())) throw bad('invalid_period', 'periodStart is invalid.');
  if (isoDate(date) !== start) throw bad('invalid_period', 'periodStart is invalid.');
  const month = type === 'MONTH' ? 1 : type === 'QUARTER' ? 3 : 12;
  if (type === 'QUARTER' && date.getUTCMonth() % 3 !== 0) {
    throw bad('invalid_period', 'QUARTER targets must start on a quarter boundary.');
  }
  if (type === 'YEAR' && (date.getUTCMonth() !== 0 || date.getUTCDate() !== 1)) {
    throw bad('invalid_period', 'YEAR targets must start on January 1.');
  }
  const end = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + month, date.getUTCDate() - 1));
  return isoDate(end);
}

// ---------------------------------------------------------------------------
// P30 overview / performance
// ---------------------------------------------------------------------------

export interface AnalyticsOverview {
  scope: 'self' | 'all';
  period: PeriodRange;
  orders: {
    total: number;
    pendingConfirmation: number;
    confirmed: number;
    shipped: number;
    completed: number;
    cancelled: number;
    /** Confirmed goods value (order_final_lines) of confirmed/shipped/completed orders in period. */
    confirmedOrderAmountCents: number;
    /** Sum of confirmed order totals (order_confirmations.total_cents) in period. */
    confirmedTotalCents: number;
  };
  finance: {
    receiptsRecordedCents: number;
    /** Net sales performance ledger amount in period (positive receipts/offline, negative refunds/reversals). */
    netPerformanceCents: number;
    orderNetReceiptCents: number;
    offlinePurchaseCents: number;
    refundReversalCents: number;
  };
  generatedAt: string;
  notes: string[];
}

export async function getAnalyticsOverview(
  pool: DbPool,
  auth: AuthContext,
  input: { from?: unknown; to?: unknown }
): Promise<AnalyticsOverview> {
  const all = hasReadAll(auth);
  const period = resolvePeriod(input.from, input.to);
  const scopeOrders = '($2::boolean OR c.assigned_sales_user_id = $1)';
  const now = new Date();

  const orders = await pool.query<{
    total: number;
    pending_confirmation: number;
    confirmed: number;
    shipped: number;
    completed: number;
    cancelled: number;
  }>(
    `SELECT COUNT(*)::int AS total,
            COUNT(*) FILTER (WHERE o.status = 'PENDING_CONFIRMATION')::int AS pending_confirmation,
            COUNT(*) FILTER (WHERE o.status = 'CONFIRMED')::int AS confirmed,
            COUNT(*) FILTER (WHERE o.status = 'SHIPPED')::int AS shipped,
            COUNT(*) FILTER (WHERE o.status = 'COMPLETED')::int AS completed,
            COUNT(*) FILTER (WHERE o.status = 'CANCELLED')::int AS cancelled
     FROM orders o JOIN customer_companies c ON c.id = o.company_id
     WHERE o.soft_deleted_at IS NULL AND o.archived_at IS NULL
       AND ${scopeOrders}
       AND o.submitted_at >= $3::timestamptz AND o.submitted_at < $4::timestamptz`,
    [auth.user.id, all, period.fromTimestamp, period.toTimestamp]
  );

  // Confirmed goods amount: final lines of orders confirmed in [from, to).
  // Uses orders.confirmed_at (+ final_total_cents) so the definition matches
  // the SKU/customer reports and needs no confirmation-chain join.
  const confirmed = await pool.query<{ goods: string; total: string }>(
    `SELECT COALESCE(SUM(goods), 0)::text AS goods, COALESCE(SUM(total), 0)::text AS total
     FROM (
       SELECT COALESCE((SELECT SUM(ofl.line_total_cents) FROM order_final_lines ofl WHERE ofl.order_id = o.id), 0) AS goods,
              COALESCE(o.final_total_cents, o.reference_total_cents) AS total
       FROM orders o
       JOIN customer_companies c ON c.id = o.company_id
       WHERE o.soft_deleted_at IS NULL AND o.archived_at IS NULL
         AND o.confirmed_at IS NOT NULL
         AND ${scopeOrders}
         AND o.confirmed_at >= $3::timestamptz AND o.confirmed_at < $4::timestamptz
     ) confirmed_orders`,
    [auth.user.id, all, period.fromTimestamp, period.toTimestamp]
  );

  const finance = await pool.query<{
    net_performance: string;
    order_net: string;
    offline: string;
    refund_reversal: string;
  }>(
    `SELECT COALESCE(SUM(l.amount_cents), 0)::text AS net_performance,
            COALESCE(SUM(l.amount_cents) FILTER (WHERE l.entry_kind = 'ORDER_NET_RECEIPT'), 0)::text AS order_net,
            COALESCE(SUM(l.amount_cents) FILTER (WHERE l.entry_kind = 'OFFLINE_PURCHASE'), 0)::text AS offline,
            COALESCE(SUM(l.amount_cents) FILTER (WHERE l.entry_kind IN ('ORDER_REFUND', 'ORDER_REVERSAL')), 0)::text AS refund_reversal
     FROM sales_performance_ledger l
     WHERE ($2::boolean OR l.sales_user_id = $1)
       AND l.effective_at >= $3::timestamptz AND l.effective_at < $4::timestamptz`,
    [auth.user.id, all, period.fromTimestamp, period.toTimestamp]
  );

  const receipts = await pool.query<{ amount: string }>(
    `SELECT COALESCE(SUM(r.amount_cents), 0)::text AS amount
     FROM receipts r JOIN orders o ON o.id = r.order_id JOIN customer_companies c ON c.id = o.company_id
     WHERE r.status = 'ACTIVE' AND ${scopeOrders}
       AND r.received_at >= $3::timestamptz AND r.received_at < $4::timestamptz`,
    [auth.user.id, all, period.fromTimestamp, period.toTimestamp]
  );

  const orderRow = orders.rows[0];
  return {
    scope: all ? 'all' : 'self',
    period,
    orders: {
      total: Number(orderRow?.total ?? 0),
      pendingConfirmation: Number(orderRow?.pending_confirmation ?? 0),
      confirmed: Number(orderRow?.confirmed ?? 0),
      shipped: Number(orderRow?.shipped ?? 0),
      completed: Number(orderRow?.completed ?? 0),
      cancelled: Number(orderRow?.cancelled ?? 0),
      confirmedOrderAmountCents: Number(confirmed.rows[0]?.goods ?? 0),
      confirmedTotalCents: Number(confirmed.rows[0]?.total ?? 0),
    },
    finance: {
      receiptsRecordedCents: Number(receipts.rows[0]?.amount ?? 0),
      netPerformanceCents: Number(finance.rows[0]?.net_performance ?? 0),
      orderNetReceiptCents: Number(finance.rows[0]?.order_net ?? 0),
      offlinePurchaseCents: Number(finance.rows[0]?.offline ?? 0),
      refundReversalCents: Number(finance.rows[0]?.refund_reversal ?? 0),
    },
    generatedAt: now.toISOString(),
    notes: [SCOPE_NOTE, 'N/A is returned as null when no target exists or a denominator is zero.'],
  };
}

export interface PerformanceRow {
  salesUserId: string;
  salesName: string;
  netPerformanceCents: number;
  orderNetReceiptCents: number;
  offlinePurchaseCents: number;
  refundReversalCents: number;
  rank: number;
}

export interface PerformanceResponse {
  scope: 'self' | 'all';
  period: PeriodRange;
  rows: PerformanceRow[];
  teamRanking: Array<{ rank: number; salesName: string; netPerformanceCents: number; isSelf: boolean }>;
  generatedAt: string;
  notes: string[];
}

export async function getPerformance(
  pool: DbPool,
  auth: AuthContext,
  input: { from?: unknown; to?: unknown; limit?: unknown }
): Promise<PerformanceResponse> {
  const all = hasReadAll(auth);
  const period = resolvePeriod(input.from, input.to);
  const limit = parseLimit(input.limit, { fallback: 100, max: 200, code: 'invalid_limit', field: 'limit' });
  const rows = await pool.query<{
    sales_user_id: string;
    name: string;
    net: string;
    order_net: string;
    offline: string;
    refund_reversal: string;
  }>(
    `SELECT l.sales_user_id, iu.name,
            COALESCE(SUM(l.amount_cents), 0)::text AS net,
            COALESCE(SUM(l.amount_cents) FILTER (WHERE l.entry_kind = 'ORDER_NET_RECEIPT'), 0)::text AS order_net,
            COALESCE(SUM(l.amount_cents) FILTER (WHERE l.entry_kind = 'OFFLINE_PURCHASE'), 0)::text AS offline,
            COALESCE(SUM(l.amount_cents) FILTER (WHERE l.entry_kind IN ('ORDER_REFUND', 'ORDER_REVERSAL')), 0)::text AS refund_reversal
     FROM sales_performance_ledger l
     JOIN internal_users iu ON iu.id = l.sales_user_id
     WHERE l.effective_at >= $1::timestamptz AND l.effective_at < $2::timestamptz
     GROUP BY l.sales_user_id, iu.name
     ORDER BY SUM(l.amount_cents) DESC, iu.name ASC
     LIMIT $3`,
    [period.fromTimestamp, period.toTimestamp, limit]
  );
  const ranking = rows.rows.map((row, index) => ({
    rank: index + 1,
    salesUserId: row.sales_user_id,
    salesName: row.name,
    net: Number(row.net),
    orderNet: Number(row.order_net),
    offline: Number(row.offline),
    refundReversal: Number(row.refund_reversal),
  }));

  if (!all) {
    // Sales: own row + team ranking aggregate (rank / display name / net only).
    const own = ranking.find(row => row.salesUserId === auth.user.id);
    return {
      scope: 'self',
      period,
      rows: own
        ? [
            {
              salesUserId: own.salesUserId,
              salesName: own.salesName,
              netPerformanceCents: own.net,
              orderNetReceiptCents: own.orderNet,
              offlinePurchaseCents: own.offline,
              refundReversalCents: own.refundReversal,
              rank: own.rank,
            },
          ]
        : [],
      teamRanking: ranking.map(row => ({
        rank: row.rank,
        salesName: row.salesName,
        netPerformanceCents: row.net,
        isSelf: row.salesUserId === auth.user.id,
      })),
      generatedAt: new Date().toISOString(),
      notes: [SCOPE_NOTE, 'Team ranking never includes other salespeople\'s customers or orders.'],
    };
  }

  return {
    scope: 'all',
    period,
    rows: ranking.map(row => ({
      salesUserId: row.salesUserId,
      salesName: row.salesName,
      netPerformanceCents: row.net,
      orderNetReceiptCents: row.orderNet,
      offlinePurchaseCents: row.offline,
      refundReversalCents: row.refundReversal,
      rank: row.rank,
    })),
    teamRanking: ranking.map(row => ({
      rank: row.rank,
      salesName: row.salesName,
      netPerformanceCents: row.net,
      isSelf: row.salesUserId === auth.user.id,
    })),
    generatedAt: new Date().toISOString(),
    notes: [SCOPE_NOTE],
  };
}

// ---------------------------------------------------------------------------
// P31 sales targets
// ---------------------------------------------------------------------------

export interface SalesTargetDto {
  id: string;
  salesUserId: string;
  salesName: string;
  periodType: PeriodType;
  periodStart: string;
  periodEnd: string;
  targetAmountCents: number;
  currency: 'USD';
  note: string;
  netPerformanceCents: number;
  achievementPercent: number | null;
  remainingCents: number | null;
}

interface TargetRow {
  id: string;
  sales_user_id: string;
  name: string;
  period_type: PeriodType;
  period_start: Date;
  period_end: Date;
  target_amount_cents: string;
  note: string;
}

async function targetRows(
  pool: DbPool,
  where: string,
  params: unknown[]
): Promise<SalesTargetDto[]> {
  const result = await pool.query<TargetRow>(
    `SELECT t.id, t.sales_user_id, iu.name, t.period_type, t.period_start, t.period_end,
            t.target_amount_cents::text, t.note
     FROM sales_targets t JOIN internal_users iu ON iu.id = t.sales_user_id
     WHERE ${where}
     ORDER BY t.period_start DESC, iu.name ASC, t.id`,
    params
  );
  const rows: SalesTargetDto[] = [];
  for (const row of result.rows) {
    const start = isoDate(row.period_start);
    const end = isoDate(row.period_end);
    const net = await pool.query<{ net: string }>(
      `SELECT COALESCE(SUM(amount_cents), 0)::text AS net FROM sales_performance_ledger
       WHERE sales_user_id = $1 AND effective_at >= $2::date::timestamptz
         AND effective_at < ($3::date + 1)::timestamptz`,
      [row.sales_user_id, start, end]
    );
    const target = Number(row.target_amount_cents);
    const netCents = Number(net.rows[0]?.net ?? 0);
    rows.push({
      id: row.id,
      salesUserId: row.sales_user_id,
      salesName: row.name,
      periodType: row.period_type,
      periodStart: start,
      periodEnd: end,
      targetAmountCents: target,
      currency: 'USD',
      note: row.note,
      netPerformanceCents: netCents,
      achievementPercent: target > 0 ? Math.round((netCents / target) * 10000) / 100 : null,
      remainingCents: Math.max(0, target - netCents),
    });
  }
  return rows;
}

export async function listSalesTargets(
  pool: DbPool,
  auth: AuthContext,
  filters: { periodType?: unknown; salesUserId?: unknown; all?: boolean }
): Promise<SalesTargetDto[]> {
  const all = filters.all === true && hasReadAll(auth);
  const periodType = filters.periodType === undefined ? null : parsePeriodType(filters.periodType);
  const clauses: string[] = ['TRUE'];
  const params: unknown[] = [];
  if (!all) {
    params.push(auth.user.id);
    clauses.push(`t.sales_user_id = $${params.length}`);
  } else if (filters.salesUserId !== undefined) {
    if (!isUuid(filters.salesUserId)) throw bad('invalid_sales_user', 'salesUserId must be a UUID.');
    params.push(filters.salesUserId.toLowerCase());
    clauses.push(`t.sales_user_id = $${params.length}`);
  }
  if (periodType) {
    params.push(periodType);
    clauses.push(`t.period_type = $${params.length}`);
  }
  return targetRows(pool, clauses.join(' AND '), params);
}

export async function upsertSalesTarget(
  pool: DbPool,
  auth: AuthContext,
  body: unknown
): Promise<SalesTargetDto> {
  const input = asRecord(body);
  if (!input) throw bad('invalid_request', 'Request body must be an object.');
  const salesUserId = typeof input.salesUserId === 'string' ? input.salesUserId.trim().toLowerCase() : '';
  if (!isUuid(salesUserId)) throw bad('invalid_sales_user', 'salesUserId must be a UUID.');
  const periodType = input.periodType === undefined ? 'MONTH' : parsePeriodType(input.periodType);
  const periodStart = parseDateParam(input.periodStart, 'periodStart');
  if (!periodStart) throw bad('invalid_period', 'periodStart is required.');
  const periodEnd = periodEndFor(periodType, periodStart);
  if (periodType === 'MONTH' && new Date(`${periodStart}T00:00:00Z`).getUTCDate() !== 1) {
    throw bad('invalid_period', 'MONTH targets must start on the first day of a month.');
  }
  const targetAmountCents = Number(input.targetAmountCents);
  if (!Number.isInteger(targetAmountCents) || targetAmountCents <= 0 || targetAmountCents > 9_000_000_000_000) {
    throw bad('invalid_target_amount', 'targetAmountCents must be a positive integer (USD cents).');
  }
  const note = typeof input.note === 'string' ? input.note.trim() : '';
  if (note.length > 500) throw bad('invalid_note', 'note must be at most 500 characters.');
  return withTransaction(pool, async client => {
    const user = await client.query<{ id: string }>(
      `SELECT id FROM internal_users WHERE id = $1 AND status = 'active'`,
      [salesUserId]
    );
    if (!user.rows[0]) throw bad('invalid_sales_user', 'Target user must be an active internal user.');
    const upserted = await client.query<{ id: string }>(
      `INSERT INTO sales_targets
        (id, sales_user_id, period_type, period_start, period_end, target_amount_cents, currency,
         note, set_by_user_id, set_by_label)
       VALUES ($1, $2, $3, $4::date, $5::date, $6, 'USD', $7, $8, $9)
       ON CONFLICT (sales_user_id, period_type, period_start) DO UPDATE SET
         period_end = EXCLUDED.period_end, target_amount_cents = EXCLUDED.target_amount_cents,
         note = EXCLUDED.note, set_by_user_id = EXCLUDED.set_by_user_id,
         set_by_label = EXCLUDED.set_by_label, updated_at = now()
       RETURNING id`,
      [randomUUID(), salesUserId, periodType, periodStart, periodEnd, targetAmountCents, note, auth.user.id, auth.user.username]
    );
    const id = upserted.rows[0].id;
    await writeAudit(client, {
      actorType: 'internal',
      actorId: auth.user.id,
      actorLabel: auth.user.username,
      action: 'SALES_TARGET_SET',
      targetType: 'sales_target',
      targetId: id,
      details: { salesUserId, periodType, periodStart, periodEnd, targetAmountCents },
    });
    const rows = await targetRows(client as unknown as DbPool, 't.id = $1', [id]);
    return rows[0];
  });
}

// ---------------------------------------------------------------------------
// P31 customer follow-ups + notes (current-owner visibility)
// ---------------------------------------------------------------------------

async function assertCompanyAccess(
  client: Pick<DbPool, 'query'>,
  auth: AuthContext,
  companyId: string,
  options: { requireOwner?: boolean } = {}
): Promise<{ assignedSalesUserId: string | null }> {
  if (!isUuid(companyId)) throw new HttpError(404, 'company_not_found', 'Customer company not found.');
  const result = await client.query<{ assigned_sales_user_id: string | null; status: string }>(
    'SELECT assigned_sales_user_id, status FROM customer_companies WHERE id = $1',
    [companyId.toLowerCase()]
  );
  const company = result.rows[0];
  if (!company) throw new HttpError(404, 'company_not_found', 'Customer company not found.');
  const readAll = hasReadAll(auth);
  if (!readAll && company.assigned_sales_user_id !== auth.user.id) {
    // Old owner after reassignment must not see follow-ups/notes (404, no leak).
    throw new HttpError(404, 'company_not_found', 'Customer company not found.');
  }
  if (!readAll && options.requireOwner !== false && company.status !== 'active') {
    throw new HttpError(403, 'account_inactive', 'The customer company is not active.');
  }
  return { assignedSalesUserId: company.assigned_sales_user_id };
}

export interface FollowupDto {
  id: string;
  companyId: string;
  salesUserId: string;
  salesName: string;
  followupType: string;
  content: string;
  nextContactAt: string | null;
  status: string;
  completedAt: string | null;
  createdByLabel: string;
  createdAt: string | null;
  updatedAt: string | null;
}

interface FollowupRow {
  id: string;
  company_id: string;
  sales_user_id: string;
  sales_name: string;
  followup_type: string;
  content: string;
  next_contact_at: Date | null;
  status: string;
  completed_at: Date | null;
  created_by_label: string;
  created_at: Date;
  updated_at: Date;
}

function toFollowupDto(row: FollowupRow): FollowupDto {
  return {
    id: row.id,
    companyId: row.company_id,
    salesUserId: row.sales_user_id,
    salesName: row.sales_name,
    followupType: row.followup_type,
    content: row.content,
    nextContactAt: toIso(row.next_contact_at),
    status: row.status,
    completedAt: toIso(row.completed_at),
    createdByLabel: row.created_by_label,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

const FOLLOWUP_SELECT = `SELECT f.id, f.company_id, f.sales_user_id, iu.name AS sales_name, f.followup_type,
  f.content, f.next_contact_at, f.status, f.completed_at, f.created_by_label, f.created_at, f.updated_at
  FROM customer_followups f JOIN internal_users iu ON iu.id = f.sales_user_id`;

export async function listCustomerFollowups(
  pool: DbPool,
  auth: AuthContext,
  companyId: string,
  input: { status?: unknown }
): Promise<FollowupDto[]> {
  await assertCompanyAccess(pool, auth, companyId);
  const status = typeof input.status === 'string' && input.status.trim() ? input.status.trim() : null;
  if (status && !['OPEN', 'DONE', 'CANCELLED'].includes(status)) {
    throw bad('invalid_status', 'status must be OPEN, DONE or CANCELLED.');
  }
  const params: unknown[] = [companyId.toLowerCase()];
  let statusSql = '';
  if (status) {
    params.push(status);
    statusSql = ` AND f.status = $${params.length}`;
  }
  const result = await pool.query<FollowupRow>(
    `${FOLLOWUP_SELECT} WHERE f.company_id = $1${statusSql}
     ORDER BY (f.status = 'OPEN') DESC, f.next_contact_at ASC NULLS LAST, f.created_at DESC`,
    params
  );
  return result.rows.map(toFollowupDto);
}

export async function createCustomerFollowup(
  pool: DbPool,
  auth: AuthContext,
  companyId: string,
  body: unknown
): Promise<FollowupDto> {
  const input = asRecord(body);
  if (!input) throw bad('invalid_request', 'Request body must be an object.');
  const followupType = typeof input.followupType === 'string' ? input.followupType : '';
  if (!['CALL', 'EMAIL', 'VISIT', 'MESSAGE', 'OTHER'].includes(followupType)) {
    throw bad('invalid_followup_type', 'followupType must be CALL, EMAIL, VISIT, MESSAGE or OTHER.');
  }
  const content = typeof input.content === 'string' ? input.content.trim() : '';
  if (content.length === 0 || content.length > 2000) {
    throw bad('invalid_content', 'content must be 1..2000 characters.');
  }
  let nextContactAt: string | null = null;
  if (input.nextContactAt !== undefined && input.nextContactAt !== null && input.nextContactAt !== '') {
    if (typeof input.nextContactAt !== 'string') throw bad('invalid_next_contact_at', 'nextContactAt must be an ISO timestamp.');
    const parsed = new Date(input.nextContactAt);
    if (!Number.isFinite(parsed.getTime())) throw bad('invalid_next_contact_at', 'nextContactAt must be an ISO timestamp.');
    nextContactAt = parsed.toISOString();
  }
  return withTransaction(pool, async client => {
    const company = await assertCompanyAccess(client, auth, companyId);
    const salesUserId = company.assignedSalesUserId;
    if (!salesUserId) throw bad('sales_unassigned', 'The customer has no assigned salesperson for the follow-up.');
    const id = randomUUID();
    await client.query(
      `INSERT INTO customer_followups
        (id, company_id, sales_user_id, followup_type, content, next_contact_at, status,
         created_by_user_id, created_by_label)
       VALUES ($1, $2, $3, $4, $5, $6::timestamptz, 'OPEN', $7, $8)`,
      [id, companyId.toLowerCase(), salesUserId, followupType, content, nextContactAt, auth.user.id, auth.user.username]
    );
    await writeAudit(client, {
      actorType: 'internal',
      actorId: auth.user.id,
      actorLabel: auth.user.username,
      action: 'CUSTOMER_FOLLOWUP_CREATED',
      targetType: 'customer_followup',
      targetId: id,
      details: { companyId: companyId.toLowerCase(), followupType, nextContactAt },
    });
    const row = await client.query<FollowupRow>(`${FOLLOWUP_SELECT} WHERE f.id = $1`, [id]);
    return toFollowupDto(row.rows[0]);
  });
}

export async function updateCustomerFollowup(
  pool: DbPool,
  auth: AuthContext,
  followupId: string,
  body: unknown
): Promise<FollowupDto> {
  if (!isUuid(followupId)) throw new HttpError(404, 'followup_not_found', 'Follow-up not found.');
  const input = asRecord(body);
  if (!input) throw bad('invalid_request', 'Request body must be an object.');
  return withTransaction(pool, async client => {
    const existing = await client.query<{ id: string; company_id: string; status: string }>(
      'SELECT id, company_id, status FROM customer_followups WHERE id = $1 FOR UPDATE',
      [followupId.toLowerCase()]
    );
    const row = existing.rows[0];
    if (!row) throw new HttpError(404, 'followup_not_found', 'Follow-up not found.');
    await assertCompanyAccess(client, auth, row.company_id);
    if (row.status !== 'OPEN') throw conflict('followup_closed', 'Only OPEN follow-ups can be edited.');
    const followupType = input.followupType === undefined ? undefined : String(input.followupType);
    if (followupType !== undefined && !['CALL', 'EMAIL', 'VISIT', 'MESSAGE', 'OTHER'].includes(followupType)) {
      throw bad('invalid_followup_type', 'followupType must be CALL, EMAIL, VISIT, MESSAGE or OTHER.');
    }
    const content = input.content === undefined ? undefined : String(input.content).trim();
    if (content !== undefined && (content.length === 0 || content.length > 2000)) {
      throw bad('invalid_content', 'content must be 1..2000 characters.');
    }
    let nextContactAt: string | null | undefined;
    if (input.nextContactAt !== undefined) {
      if (input.nextContactAt === null || input.nextContactAt === '') {
        nextContactAt = null;
      } else if (typeof input.nextContactAt === 'string') {
        const parsed = new Date(input.nextContactAt);
        if (!Number.isFinite(parsed.getTime())) throw bad('invalid_next_contact_at', 'nextContactAt must be an ISO timestamp.');
        nextContactAt = parsed.toISOString();
      } else {
        throw bad('invalid_next_contact_at', 'nextContactAt must be an ISO timestamp.');
      }
    }
    await client.query(
      `UPDATE customer_followups SET
         followup_type = COALESCE($2, followup_type),
         content = COALESCE($3, content),
         next_contact_at = CASE WHEN $4::boolean THEN $5::timestamptz ELSE next_contact_at END,
         updated_by_user_id = $6, updated_at = now()
       WHERE id = $1`,
      [followupId.toLowerCase(), followupType ?? null, content ?? null, nextContactAt !== undefined, nextContactAt ?? null, auth.user.id]
    );
    await writeAudit(client, {
      actorType: 'internal',
      actorId: auth.user.id,
      actorLabel: auth.user.username,
      action: 'CUSTOMER_FOLLOWUP_UPDATED',
      targetType: 'customer_followup',
      targetId: followupId.toLowerCase(),
      details: { fields: Object.keys(input) },
    });
    const updated = await client.query<FollowupRow>(`${FOLLOWUP_SELECT} WHERE f.id = $1`, [followupId.toLowerCase()]);
    return toFollowupDto(updated.rows[0]);
  });
}

export async function completeCustomerFollowup(
  pool: DbPool,
  auth: AuthContext,
  followupId: string
): Promise<FollowupDto> {
  if (!isUuid(followupId)) throw new HttpError(404, 'followup_not_found', 'Follow-up not found.');
  return withTransaction(pool, async client => {
    const existing = await client.query<{ id: string; company_id: string; status: string }>(
      'SELECT id, company_id, status FROM customer_followups WHERE id = $1 FOR UPDATE',
      [followupId.toLowerCase()]
    );
    const row = existing.rows[0];
    if (!row) throw new HttpError(404, 'followup_not_found', 'Follow-up not found.');
    await assertCompanyAccess(client, auth, row.company_id);
    if (row.status === 'DONE') {
      const done = await client.query<FollowupRow>(`${FOLLOWUP_SELECT} WHERE f.id = $1`, [row.id]);
      return toFollowupDto(done.rows[0]);
    }
    if (row.status !== 'OPEN') throw conflict('followup_closed', 'Only OPEN follow-ups can be completed.');
    await client.query(
      `UPDATE customer_followups SET status = 'DONE', completed_at = now(), updated_by_user_id = $2, updated_at = now()
       WHERE id = $1`,
      [row.id, auth.user.id]
    );
    await writeAudit(client, {
      actorType: 'internal',
      actorId: auth.user.id,
      actorLabel: auth.user.username,
      action: 'CUSTOMER_FOLLOWUP_COMPLETED',
      targetType: 'customer_followup',
      targetId: row.id,
      details: { companyId: row.company_id },
    });
    const done = await client.query<FollowupRow>(`${FOLLOWUP_SELECT} WHERE f.id = $1`, [row.id]);
    return toFollowupDto(done.rows[0]);
  });
}

export interface NoteDto {
  id: string;
  companyId: string;
  orderId: string | null;
  visibility: 'INTERNAL' | 'CUSTOMER';
  content: string;
  version: number;
  createdByLabel: string;
  updatedByLabel: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

interface NoteRow {
  id: string;
  company_id: string;
  order_id: string | null;
  visibility: 'INTERNAL' | 'CUSTOMER';
  content: string;
  version: number;
  created_by_label: string;
  updated_by_label: string | null;
  created_at: Date;
  updated_at: Date;
}

function toNoteDto(row: NoteRow): NoteDto {
  return {
    id: row.id,
    companyId: row.company_id,
    orderId: row.order_id,
    visibility: row.visibility,
    content: row.content,
    version: Number(row.version),
    createdByLabel: row.created_by_label,
    updatedByLabel: row.updated_by_label,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

export async function listCustomerNotes(
  pool: DbPool,
  auth: AuthContext,
  companyId: string,
  input: { visibility?: unknown } = {}
): Promise<NoteDto[]> {
  await assertCompanyAccess(pool, auth, companyId);
  const visibility =
    typeof input.visibility === 'string' && input.visibility.trim() ? input.visibility.trim().toUpperCase() : null;
  if (visibility && !['INTERNAL', 'CUSTOMER'].includes(visibility)) {
    throw bad('invalid_visibility', 'visibility must be INTERNAL or CUSTOMER.');
  }
  const params: unknown[] = [companyId.toLowerCase()];
  let visSql = '';
  if (visibility) {
    params.push(visibility);
    visSql = ` AND visibility = $${params.length}`;
  }
  const result = await pool.query<NoteRow>(
    `SELECT * FROM customer_notes WHERE company_id = $1${visSql} ORDER BY created_at DESC, id DESC`,
    params
  );
  return result.rows.map(toNoteDto);
}

export async function createCustomerNote(
  pool: DbPool,
  auth: AuthContext,
  companyId: string,
  body: unknown
): Promise<NoteDto> {
  const input = asRecord(body);
  if (!input) throw bad('invalid_request', 'Request body must be an object.');
  const visibility = typeof input.visibility === 'string' ? input.visibility : '';
  if (!['INTERNAL', 'CUSTOMER'].includes(visibility)) {
    throw bad('invalid_visibility', 'visibility must be INTERNAL or CUSTOMER.');
  }
  const content = typeof input.content === 'string' ? input.content.trim() : '';
  if (content.length === 0 || content.length > 5000) throw bad('invalid_content', 'content must be 1..5000 characters.');
  let orderId: string | null = null;
  if (input.orderId !== undefined && input.orderId !== null && input.orderId !== '') {
    if (!isUuid(input.orderId)) throw bad('invalid_order', 'orderId must be a UUID.');
    orderId = input.orderId.toLowerCase();
  }
  const changeNote = typeof input.changeNote === 'string' ? input.changeNote.trim().slice(0, 500) : null;
  return withTransaction(pool, async client => {
    await assertCompanyAccess(client, auth, companyId);
    if (orderId) {
      const order = await client.query<{ id: string }>(
        'SELECT id FROM orders WHERE id = $1 AND company_id = $2',
        [orderId, companyId.toLowerCase()]
      );
      if (!order.rows[0]) throw bad('invalid_order', 'orderId does not belong to this customer.');
    }
    const id = randomUUID();
    await client.query(
      `INSERT INTO customer_notes
        (id, company_id, order_id, visibility, content, version, created_by_user_id, created_by_label, updated_by_user_id, updated_by_label)
       VALUES ($1, $2, $3, $4, $5, 1, $6, $7, $6, $7)`,
      [id, companyId.toLowerCase(), orderId, visibility, content, auth.user.id, auth.user.username]
    );
    await client.query(
      `INSERT INTO customer_note_versions (id, note_id, version, content, change_note, changed_by_user_id, changed_by_label)
       VALUES ($1, $2, 1, $3, $4, $5, $6)`,
      [randomUUID(), id, content, changeNote ?? 'created', auth.user.id, auth.user.username]
    );
    await writeAudit(client, {
      actorType: 'internal',
      actorId: auth.user.id,
      actorLabel: auth.user.username,
      action: 'CUSTOMER_NOTE_CREATED',
      targetType: 'customer_note',
      targetId: id,
      details: { companyId: companyId.toLowerCase(), visibility, orderId },
    });
    const row = await client.query<NoteRow>('SELECT * FROM customer_notes WHERE id = $1', [id]);
    return toNoteDto(row.rows[0]);
  });
}

export async function updateCustomerNote(
  pool: DbPool,
  auth: AuthContext,
  noteId: string,
  body: unknown
): Promise<NoteDto> {
  if (!isUuid(noteId)) throw new HttpError(404, 'note_not_found', 'Note not found.');
  const input = asRecord(body);
  if (!input) throw bad('invalid_request', 'Request body must be an object.');
  const content = typeof input.content === 'string' ? input.content.trim() : '';
  if (content.length === 0 || content.length > 5000) throw bad('invalid_content', 'content must be 1..5000 characters.');
  const changeNote = typeof input.changeNote === 'string' ? input.changeNote.trim().slice(0, 500) : null;
  return withTransaction(pool, async client => {
    const existing = await client.query<NoteRow>('SELECT * FROM customer_notes WHERE id = $1 FOR UPDATE', [noteId.toLowerCase()]);
    const row = existing.rows[0];
    if (!row) throw new HttpError(404, 'note_not_found', 'Note not found.');
    await assertCompanyAccess(client, auth, row.company_id);
    const nextVersion = Number(row.version) + 1;
    await client.query(
      `UPDATE customer_notes SET content = $2, version = $3, updated_by_user_id = $4,
         updated_by_label = $5, updated_at = now() WHERE id = $1`,
      [row.id, content, nextVersion, auth.user.id, auth.user.username]
    );
    await client.query(
      `INSERT INTO customer_note_versions (id, note_id, version, content, change_note, changed_by_user_id, changed_by_label)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [randomUUID(), row.id, nextVersion, content, changeNote ?? 'updated', auth.user.id, auth.user.username]
    );
    await writeAudit(client, {
      actorType: 'internal',
      actorId: auth.user.id,
      actorLabel: auth.user.username,
      action: 'CUSTOMER_NOTE_UPDATED',
      targetType: 'customer_note',
      targetId: row.id,
      details: { companyId: row.company_id, version: nextVersion, visibility: row.visibility },
    });
    const updated = await client.query<NoteRow>('SELECT * FROM customer_notes WHERE id = $1', [row.id]);
    return toNoteDto(updated.rows[0]);
  });
}

export interface NoteVersionDto {
  version: number;
  content: string;
  changeNote: string | null;
  changedByLabel: string;
  createdAt: string | null;
}

export async function listCustomerNoteVersions(
  pool: DbPool,
  auth: AuthContext,
  noteId: string
): Promise<NoteVersionDto[]> {
  if (!isUuid(noteId)) throw new HttpError(404, 'note_not_found', 'Note not found.');
  const result = await pool.query<{
    note_id: string;
    company_id: string;
    version: number;
    content: string;
    change_note: string | null;
    changed_by_label: string;
    created_at: Date;
  }>(
    `SELECT v.note_id, n.company_id, v.version, v.content, v.change_note, v.changed_by_label, v.created_at
     FROM customer_note_versions v JOIN customer_notes n ON n.id = v.note_id
     WHERE v.note_id = $1 ORDER BY v.version DESC`,
    [noteId.toLowerCase()]
  );
  if (result.rows.length === 0) throw new HttpError(404, 'note_not_found', 'Note not found.');
  await assertCompanyAccess(pool, auth, result.rows[0].company_id);
  return result.rows.map(row => ({
    version: Number(row.version),
    content: row.content,
    changeNote: row.change_note,
    changedByLabel: row.changed_by_label,
    createdAt: toIso(row.created_at),
  }));
}

export { BUSINESS_THRESHOLD_CATEGORIES, ADMIN_THRESHOLD_CATEGORIES, parsePeriodType, asRecord, bad, conflict };
