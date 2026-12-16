/**
 * Sales / manager / admin workbench and derived to-dos (P16).
 *
 * To-dos are NOT notifications: every item is derived from the real business
 * state at query time, so reading a notification never completes a task and a
 * task disappears only when its underlying state changes. Reassignment changes
 * the `self` scope immediately; aggregate/manager scope requires
 * `orders.read_all` or `sales.read_all` (enforced by the route).
 *
 * Scopes:
 *  - `self`: orders of companies currently assigned to the caller
 *    (`customer_companies.assigned_sales_user_id`) + the caller's own follow-ups;
 *  - `all`: manager/admin business scope (all orders/follow-ups) plus admin
 *    approval queues when `includeApprovals` is set.
 *
 * Counts are exact; items are capped by `limit` (counts always full). The
 * `dispatch_overdue` count is a subset of `pending_dispatch` and is excluded
 * from `counts.total` to avoid double counting.
 */

import type { DbPool } from '../db/pool.js';
import { HttpError } from '../http/errors.js';
import {
  buildInternalDeepLink,
  buildOrderDeepLink,
  type InternalTab,
} from '../notifications/messages.js';

export const SALES_TODO_KINDS = [
  'pending_confirmation',
  'price_approval',
  'pending_payment',
  'reservation_expiring',
  'reservation_overdue',
  'pending_dispatch',
  'dispatch_overdue',
  'customer_followup',
] as const;

export const ADMIN_TODO_KINDS = [
  ...SALES_TODO_KINDS,
  'order_delete_approval',
  'customer_account_approval',
  'inventory_correction_approval',
] as const;

export type SalesTodoKind = (typeof SALES_TODO_KINDS)[number];
export type AdminTodoKind = (typeof ADMIN_TODO_KINDS)[number];
export type TodoKind = AdminTodoKind;

export type TodoUrgency = 'overdue' | 'due_soon' | 'normal';

export interface TodoItem {
  id: string;
  kind: TodoKind;
  title: string;
  titleZh: string;
  orderId: string | null;
  orderNo: string | null;
  customerName: string | null;
  /** ISO timestamp, `YYYY-MM-DD` promised ship date, or null. */
  dueAt: string | null;
  urgency: TodoUrgency;
  link: string;
}

export interface WorkbenchCounts {
  pending_confirmation: number;
  price_approval: number;
  pending_payment: number;
  reservation_expiring: number;
  reservation_overdue: number;
  pending_dispatch: number;
  dispatch_overdue: number;
  customer_followup: number;
  order_delete_approval: number;
  customer_account_approval: number;
  inventory_correction_approval: number;
  total: number;
}

export interface WorkbenchResponse {
  scope: 'self' | 'all';
  generatedAt: string;
  counts: WorkbenchCounts;
  items: TodoItem[];
  hasMore: boolean;
}

export interface WorkbenchOptions {
  userId: string;
  scope: 'self' | 'all';
  includeApprovals: boolean;
  /** Restrict returned items to these kinds; counts remain complete. */
  kinds?: readonly TodoKind[];
  limit: number;
  timeZone: string;
  now?: Date;
}

interface RawTodoRow {
  entity_id: string;
  order_id: string | null;
  order_no: string | null;
  customer_name: string | null;
  due_at: string | null;
}

interface KindLoadResult {
  count: number;
  rows: RawTodoRow[];
}

interface QueryContext {
  userId: string;
  all: boolean;
  now: Date;
  today: string;
  limit: number;
  expiringWindowHours: number;
}

const ORDER_TASK_FILTER = 'o.soft_deleted_at IS NULL AND o.archived_at IS NULL';
const ORDER_SCOPE = '($2::boolean OR c.assigned_sales_user_id = $1)';
const RESERVATION_SCOPE = '($2::boolean OR c.assigned_sales_user_id = $1)';
const ALLOWED_SCOPE: Array<'self' | 'all'> = ['self', 'all'];

function emptyCounts(): WorkbenchCounts {
  return {
    pending_confirmation: 0,
    price_approval: 0,
    pending_payment: 0,
    reservation_expiring: 0,
    reservation_overdue: 0,
    pending_dispatch: 0,
    dispatch_overdue: 0,
    customer_followup: 0,
    order_delete_approval: 0,
    customer_account_approval: 0,
    inventory_correction_approval: 0,
    total: 0,
  };
}

export function parseWorkbenchKinds(
  raw: unknown,
  allowed: readonly TodoKind[]
): TodoKind[] | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  const text = Array.isArray(raw) ? raw.join(',') : typeof raw === 'string' ? raw : null;
  if (text === null) throw new HttpError(400, 'invalid_kind', 'kind is invalid.');
  const requested = text
    .split(',')
    .map(entry => entry.trim())
    .filter(entry => entry.length > 0);
  if (requested.length === 0) return undefined;
  const allowedSet = new Set<string>(allowed);
  const result: TodoKind[] = [];
  for (const kind of requested) {
    if (!allowedSet.has(kind)) {
      throw new HttpError(400, 'invalid_kind', 'kind is not a valid workbench to-do kind.');
    }
    if (!result.includes(kind as TodoKind)) result.push(kind as TodoKind);
  }
  return result;
}

function isoUtc(expression: string): string {
  return `to_char(${expression} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`;
}

async function loadKind(
  pool: DbPool,
  kind: TodoKind,
  ctx: QueryContext
): Promise<KindLoadResult> {
  switch (kind) {
    case 'pending_confirmation': {
      const where = `FROM orders o JOIN customer_companies c ON c.id = o.company_id
        WHERE o.status = 'PENDING_CONFIRMATION' AND ${ORDER_TASK_FILTER} AND ${ORDER_SCOPE}`;
      const params = [ctx.userId, ctx.all];
      const count = await pool.query<{ count: number }>(`SELECT COUNT(*)::int AS count ${where}`, params);
      const rows = await pool.query<RawTodoRow>(
        `SELECT o.id AS entity_id, o.id AS order_id, o.order_no, c.short_name AS customer_name,
                ${isoUtc('o.submitted_at')} AS due_at
         ${where} ORDER BY o.submitted_at ASC, o.id ASC LIMIT $3`,
        [...params, ctx.limit + 1]
      );
      return { count: Number(count.rows[0]?.count ?? 0), rows: rows.rows };
    }
    case 'price_approval': {
      const where = `FROM orders o JOIN customer_companies c ON c.id = o.company_id
        WHERE o.status IN ('PENDING_CONFIRMATION', 'CONFIRMED') AND ${ORDER_TASK_FILTER} AND ${ORDER_SCOPE}
          AND EXISTS (
            SELECT 1 FROM order_price_approvals a
            WHERE a.order_id = o.id AND a.status = 'PENDING'
          )`;
      const params = [ctx.userId, ctx.all];
      const count = await pool.query<{ count: number }>(`SELECT COUNT(*)::int AS count ${where}`, params);
      const rows = await pool.query<RawTodoRow>(
        `SELECT o.id AS entity_id, o.id AS order_id, o.order_no, c.short_name AS customer_name,
                ${isoUtc('(SELECT min(a.requested_at) FROM order_price_approvals a WHERE a.order_id = o.id AND a.status = \'PENDING\')')} AS due_at
         ${where} ORDER BY due_at ASC NULLS LAST, o.id ASC LIMIT $3`,
        [...params, ctx.limit + 1]
      );
      return { count: Number(count.rows[0]?.count ?? 0), rows: rows.rows };
    }
    case 'pending_payment': {
      const where = `FROM orders o JOIN customer_companies c ON c.id = o.company_id
        WHERE o.status = 'CONFIRMED' AND ${ORDER_TASK_FILTER} AND ${ORDER_SCOPE}
          AND o.financial_state IN ('UNPAID', 'PARTIALLY_PAID', 'PAID_PENDING_RECONCILE')`;
      const params = [ctx.userId, ctx.all];
      const count = await pool.query<{ count: number }>(`SELECT COUNT(*)::int AS count ${where}`, params);
      const rows = await pool.query<RawTodoRow>(
        `SELECT o.id AS entity_id, o.id AS order_id, o.order_no, c.short_name AS customer_name,
                ${isoUtc('o.financial_state_updated_at')} AS due_at
         ${where} ORDER BY o.financial_state_updated_at ASC, o.id ASC LIMIT $3`,
        [...params, ctx.limit + 1]
      );
      return { count: Number(count.rows[0]?.count ?? 0), rows: rows.rows };
    }
    case 'reservation_expiring': {
      const where = `FROM order_reservations r
        JOIN orders o ON o.id = r.order_id
        JOIN customer_companies c ON c.id = o.company_id
        WHERE r.status = 'ACTIVE' AND o.status = 'CONFIRMED' AND ${ORDER_TASK_FILTER}
          AND ${RESERVATION_SCOPE}
          AND r.expires_at > $3::timestamptz
          AND r.expires_at <= $3::timestamptz + ($4::int * interval '1 hour')`;
      const params = [ctx.userId, ctx.all, ctx.now, ctx.expiringWindowHours];
      const count = await pool.query<{ count: number }>(`SELECT COUNT(*)::int AS count ${where}`, params);
      const rows = await pool.query<RawTodoRow>(
        `SELECT r.id AS entity_id, o.id AS order_id, o.order_no, c.short_name AS customer_name,
                ${isoUtc('r.expires_at')} AS due_at
         ${where} ORDER BY r.expires_at ASC, r.id ASC LIMIT $5`,
        [...params, ctx.limit + 1]
      );
      return { count: Number(count.rows[0]?.count ?? 0), rows: rows.rows };
    }
    case 'reservation_overdue': {
      const where = `FROM order_reservations r
        JOIN orders o ON o.id = r.order_id
        JOIN customer_companies c ON c.id = o.company_id
        WHERE r.status IN ('ACTIVE', 'EXPIRED') AND o.status = 'CONFIRMED' AND ${ORDER_TASK_FILTER}
          AND ${RESERVATION_SCOPE}
          AND r.expires_at <= $3::timestamptz`;
      const params = [ctx.userId, ctx.all, ctx.now];
      const count = await pool.query<{ count: number }>(`SELECT COUNT(*)::int AS count ${where}`, params);
      const rows = await pool.query<RawTodoRow>(
        `SELECT r.id AS entity_id, o.id AS order_id, o.order_no, c.short_name AS customer_name,
                ${isoUtc('r.expires_at')} AS due_at
         ${where} ORDER BY r.expires_at ASC, r.id ASC LIMIT $4`,
        [...params, ctx.limit + 1]
      );
      return { count: Number(count.rows[0]?.count ?? 0), rows: rows.rows };
    }
    case 'pending_dispatch': {
      const where = `FROM orders o JOIN customer_companies c ON c.id = o.company_id
        WHERE o.status = 'CONFIRMED' AND ${ORDER_TASK_FILTER} AND ${ORDER_SCOPE}
          AND o.financial_state = 'SETTLED' AND o.risk_state = 'NORMAL'
          AND o.inventory_state IN ('FULFILLMENT_LOCKED', 'PARTIALLY_DISPATCHED')
          AND o.fulfillment_state IN ('READY', 'PACKING', 'PARTIALLY_DISPATCHED')`;
      const params = [ctx.userId, ctx.all];
      const count = await pool.query<{ count: number }>(`SELECT COUNT(*)::int AS count ${where}`, params);
      const rows = await pool.query<RawTodoRow>(
        `SELECT o.id AS entity_id, o.id AS order_id, o.order_no, c.short_name AS customer_name,
                to_char(o.promised_ship_date, 'YYYY-MM-DD') AS due_at
         ${where} ORDER BY o.promised_ship_date ASC NULLS LAST, o.id ASC LIMIT $3`,
        [...params, ctx.limit + 1]
      );
      return { count: Number(count.rows[0]?.count ?? 0), rows: rows.rows };
    }
    case 'dispatch_overdue': {
      const where = `FROM orders o JOIN customer_companies c ON c.id = o.company_id
        WHERE o.status = 'CONFIRMED' AND ${ORDER_TASK_FILTER} AND ${ORDER_SCOPE}
          AND o.financial_state = 'SETTLED' AND o.risk_state = 'NORMAL'
          AND o.inventory_state IN ('FULFILLMENT_LOCKED', 'PARTIALLY_DISPATCHED')
          AND o.fulfillment_state IN ('READY', 'PACKING', 'PARTIALLY_DISPATCHED')
          AND o.promised_ship_date IS NOT NULL AND o.promised_ship_date < $3::date`;
      const params = [ctx.userId, ctx.all, ctx.today];
      const count = await pool.query<{ count: number }>(`SELECT COUNT(*)::int AS count ${where}`, params);
      const rows = await pool.query<RawTodoRow>(
        `SELECT o.id AS entity_id, o.id AS order_id, o.order_no, c.short_name AS customer_name,
                to_char(o.promised_ship_date, 'YYYY-MM-DD') AS due_at
         ${where} ORDER BY o.promised_ship_date ASC, o.id ASC LIMIT $4`,
        [...params, ctx.limit + 1]
      );
      return { count: Number(count.rows[0]?.count ?? 0), rows: rows.rows };
    }
    case 'customer_followup': {
      // Follow-up visibility follows the customer's CURRENT owner (014): the
      // reassigned-away salesperson loses the task, the new owner inherits it.
      const scopeSql = '($2::boolean OR c.assigned_sales_user_id = $1)';
      const where = `FROM customer_followups f JOIN customer_companies c ON c.id = f.company_id
        WHERE f.status = 'OPEN' AND f.next_contact_at IS NOT NULL AND f.next_contact_at <= $3::timestamptz
          AND ${scopeSql}`;
      const params = [ctx.userId, ctx.all, ctx.now];
      const count = await pool.query<{ count: number }>(`SELECT COUNT(*)::int AS count ${where}`, params);
      const rows = await pool.query<RawTodoRow>(
        `SELECT f.id AS entity_id, NULL::uuid AS order_id, NULL::text AS order_no,
                c.short_name AS customer_name, ${isoUtc('f.next_contact_at')} AS due_at
         ${where} ORDER BY f.next_contact_at ASC, f.id ASC LIMIT $4`,
        [...params, ctx.limit + 1]
      );
      return { count: Number(count.rows[0]?.count ?? 0), rows: rows.rows };
    }
    case 'order_delete_approval': {
      const where = `FROM order_delete_requests r
        JOIN orders o ON o.id = r.order_id
        JOIN customer_companies c ON c.id = o.company_id
        WHERE r.status = 'PENDING'`;
      const count = await pool.query<{ count: number }>(`SELECT COUNT(*)::int AS count ${where}`);
      const rows = await pool.query<RawTodoRow>(
        `SELECT r.id AS entity_id, o.id AS order_id, o.order_no, c.short_name AS customer_name,
                ${isoUtc('r.requested_at')} AS due_at
         ${where} ORDER BY r.requested_at ASC, r.id ASC LIMIT $1`,
        [ctx.limit + 1]
      );
      return { count: Number(count.rows[0]?.count ?? 0), rows: rows.rows };
    }
    case 'customer_account_approval': {
      const where = `FROM customer_account_requests r
        JOIN customer_companies c ON c.id = r.company_id
        WHERE r.status = 'PENDING'`;
      const count = await pool.query<{ count: number }>(`SELECT COUNT(*)::int AS count ${where}`);
      const rows = await pool.query<RawTodoRow>(
        `SELECT r.id AS entity_id, NULL::uuid AS order_id, NULL::text AS order_no,
                c.short_name AS customer_name, ${isoUtc('r.requested_at')} AS due_at
         ${where} ORDER BY r.requested_at ASC, r.id ASC LIMIT $1`,
        [ctx.limit + 1]
      );
      return { count: Number(count.rows[0]?.count ?? 0), rows: rows.rows };
    }
    case 'inventory_correction_approval': {
      const where = `FROM inventory_correction_requests r
        LEFT JOIN orders o ON o.id = r.order_id
        LEFT JOIN customer_companies c ON c.id = COALESCE(o.company_id, r.company_id)
        WHERE r.status = 'PENDING'`;
      const count = await pool.query<{ count: number }>(`SELECT COUNT(*)::int AS count ${where}`);
      const rows = await pool.query<RawTodoRow>(
        `SELECT r.id AS entity_id, o.id AS order_id, o.order_no, c.short_name AS customer_name,
                ${isoUtc('r.requested_at')} AS due_at
         ${where} ORDER BY r.requested_at ASC, r.id ASC LIMIT $1`,
        [ctx.limit + 1]
      );
      return { count: Number(count.rows[0]?.count ?? 0), rows: rows.rows };
    }
    default: {
      const exhaustive: never = kind;
      throw new Error(`Unsupported todo kind: ${String(exhaustive)}`);
    }
  }
}

function linkFor(kind: TodoKind, row: RawTodoRow): string {
  const orderId = row.order_id;
  const orderTab: InternalTab = 'orders';
  switch (kind) {
    case 'customer_followup':
      return buildInternalDeepLink('followups');
    case 'order_delete_approval':
      return orderId ? buildInternalDeepLink('approvals', { order: orderId }) : buildInternalDeepLink('approvals');
    case 'customer_account_approval':
    case 'inventory_correction_approval':
      return buildInternalDeepLink('approvals');
    default:
      return orderId ? buildOrderDeepLink(orderId, orderTab) : buildInternalDeepLink('approvals');
  }
}

function titlesFor(kind: TodoKind, row: RawTodoRow): { title: string; titleZh: string } {
  const orderNo = row.order_no ?? '';
  const customer = row.customer_name ?? 'customer';
  switch (kind) {
    case 'pending_confirmation':
      return {
        title: `Order ${orderNo} awaiting confirmation`,
        titleZh: `订单 ${orderNo} 待确认`,
      };
    case 'price_approval':
      return {
        title: `Price change for order ${orderNo} awaiting approval`,
        titleZh: `订单 ${orderNo} 改价待审批`,
      };
    case 'pending_payment':
      return {
        title: `Payment pending for order ${orderNo}`,
        titleZh: `订单 ${orderNo} 待收款/待核销`,
      };
    case 'reservation_expiring':
      return {
        title: `Reservation for order ${orderNo} expiring soon`,
        titleZh: `订单 ${orderNo} 预留即将到期`,
      };
    case 'reservation_overdue':
      return {
        title: `Reservation for order ${orderNo} overdue`,
        titleZh: `订单 ${orderNo} 预留已超期`,
      };
    case 'pending_dispatch':
      return {
        title: `Order ${orderNo} awaiting dispatch`,
        titleZh: `订单 ${orderNo} 待发货`,
      };
    case 'dispatch_overdue':
      return {
        title: `Order ${orderNo} past promised ship date`,
        titleZh: `订单 ${orderNo} 出货超期`,
      };
    case 'customer_followup':
      return {
        title: `Customer ${customer} follow-up due`,
        titleZh: `客户 ${customer} 跟进到期`,
      };
    case 'order_delete_approval':
      return {
        title: `Order ${orderNo} deletion/archive awaiting approval`,
        titleZh: `订单 ${orderNo} 删除/归档待审批`,
      };
    case 'customer_account_approval':
      return {
        title: `Customer account request for ${customer} awaiting approval`,
        titleZh: `客户 ${customer} 开户申请待审批`,
      };
    case 'inventory_correction_approval':
      return {
        title: 'Inventory correction awaiting approval',
        titleZh: '库存更正待审批',
      };
  }
}

function urgencyFor(kind: TodoKind, row: RawTodoRow, ctx: { today: string; now: Date }): TodoUrgency {
  switch (kind) {
    case 'reservation_expiring':
      return 'due_soon';
    case 'reservation_overdue':
    case 'dispatch_overdue':
    case 'customer_followup':
      return 'overdue';
    case 'pending_dispatch':
      return row.due_at !== null && row.due_at < ctx.today ? 'overdue' : 'normal';
    default:
      return 'normal';
  }
}

function buildItem(kind: TodoKind, row: RawTodoRow, ctx: { today: string; now: Date }): TodoItem {
  const titles = titlesFor(kind, row);
  return {
    id: `${kind}:${row.entity_id}`,
    kind,
    title: titles.title,
    titleZh: titles.titleZh,
    orderId: row.order_id,
    orderNo: row.order_no,
    customerName: row.customer_name,
    dueAt: row.due_at,
    urgency: urgencyFor(kind, row, ctx),
    link: linkFor(kind, row),
  };
}

async function expiringWindowHours(pool: DbPool): Promise<number> {
  const result = await pool.query<{ value: unknown }>(
    `SELECT value FROM threshold_settings
     WHERE category = 'FULFILLMENT' AND threshold_key = 'reservation_expiring_notice_hours'`
  );
  const raw = result.rows[0]?.value;
  const value = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : NaN;
  if (!Number.isFinite(value) || value < 0) return 12;
  return Math.min(168, Math.floor(value));
}

/**
 * Derive workbench counts and to-do items from real business state.
 * `scope`/`includeApprovals`/`kinds` are validated by the route layer.
 */
export async function getWorkbench(pool: DbPool, options: WorkbenchOptions): Promise<WorkbenchResponse> {
  if (!ALLOWED_SCOPE.includes(options.scope)) {
    throw new HttpError(400, 'invalid_scope', 'scope must be self or all.');
  }
  if (!Number.isInteger(options.limit) || options.limit < 1 || options.limit > 100) {
    throw new HttpError(400, 'invalid_limit', 'limit must be between 1 and 100.');
  }
  const allKinds: readonly TodoKind[] = options.includeApprovals ? ADMIN_TODO_KINDS : SALES_TODO_KINDS;
  const requestedKinds = options.kinds && options.kinds.length > 0 ? options.kinds : allKinds;
  for (const kind of requestedKinds) {
    if (!(allKinds as readonly string[]).includes(kind)) {
      throw new HttpError(400, 'invalid_kind', 'kind is not available for this workbench.');
    }
  }

  const meta = await pool.query<{ now: Date; today: string }>(
    `SELECT now() AS now, to_char(now() AT TIME ZONE $1::text, 'YYYY-MM-DD') AS today`,
    [options.timeZone]
  );
  const now = options.now ?? new Date(meta.rows[0].now);
  const today = options.now
    ? (await pool.query<{ today: string }>(
        `SELECT to_char($1::timestamptz AT TIME ZONE $2::text, 'YYYY-MM-DD') AS today`,
        [options.now, options.timeZone]
      )).rows[0].today
    : meta.rows[0].today;
  const windowHours = await expiringWindowHours(pool);

  const ctx: QueryContext = {
    userId: options.userId,
    all: options.scope === 'all',
    now,
    today,
    limit: options.limit,
    expiringWindowHours: windowHours,
  };

  const counts = emptyCounts();
  const items: TodoItem[] = [];
  let remaining = options.limit;
  let relevantTotal = 0;

  for (const kind of allKinds) {
    const loaded = await loadKind(pool, kind, ctx);
    counts[kind] = loaded.count;
    if (!requestedKinds.includes(kind)) continue;
    relevantTotal += loaded.count;
    if (remaining <= 0) continue;
    const take = loaded.rows.slice(0, remaining);
    for (const row of take) items.push(buildItem(kind, row, { today, now }));
    remaining -= take.length;
  }

  // `dispatch_overdue` is a subset of `pending_dispatch`; exclude it from the total.
  counts.total =
    counts.pending_confirmation +
    counts.price_approval +
    counts.pending_payment +
    counts.reservation_expiring +
    counts.reservation_overdue +
    counts.pending_dispatch +
    counts.customer_followup +
    counts.order_delete_approval +
    counts.customer_account_approval +
    counts.inventory_correction_approval;

  return {
    scope: options.scope,
    generatedAt: now.toISOString(),
    counts,
    items,
    hasMore: items.length < relevantTotal,
  };
}
