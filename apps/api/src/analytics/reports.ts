/**
 * P30 drill-down reports (real SQL, scope before aggregation, pagination).
 *
 * Every report:
 *  - resolves the caller scope from the authenticated context (`all` for
 *    admin/manager with `orders.read_all`/`sales.read_all`, otherwise `self`);
 *  - filters rows by scope BEFORE pagination (sales never receive another
 *    salesperson's customers/orders; inventory for sales is limited to SKUs in
 *    their own confirmed orders);
 *  - returns explicit `notes` describing the metric definitions and returns
 *    `null` (N/A) whenever a denominator/no-history case exists.
 *
 * Time range is `[from, to)` in UTC (YYYY-MM-DD); defaults to the current UTC
 * month. Inventory is a point-in-time snapshot (`asOf`).
 */

import type { AuthContext } from '../auth/types.js';
import type { DbPool } from '../db/pool.js';
import { HttpError } from '../http/errors.js';
import { getPerformance, hasReadAll, resolvePeriod, type PeriodRange } from './service.js';
import type { ExportColumn, ExportRow } from './exportFiles.js';

export const REPORT_DEFAULT_PAGE_SIZE = 25;
export const REPORT_MAX_PAGE_SIZE = 200;
export const EXPORT_MAX_ROWS = 20_000;

function bad(code: string, message: string): HttpError {
  return new HttpError(400, code, message);
}

function asText(value: unknown, field: string, max = 100): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') throw bad('invalid_request', `${field} must be a string.`);
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.length > max) throw bad('invalid_request', `${field} is too long.`);
  return trimmed;
}

function asUuid(value: unknown, field: string): string | null {
  const text = asText(value, field, 64);
  if (!text) return null;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(text)) {
    throw bad('invalid_filter', `${field} must be a UUID.`);
  }
  return text.toLowerCase();
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, match => `\\${match}`);
}

export interface ReportPaging {
  page: number;
  pageSize: number;
  offset: number;
}

/** Parse `page`/`pageSize`; `maxPageSize` is 200 for API reads and larger for exports. */
export function parseReportPaging(
  query: { page?: unknown; pageSize?: unknown },
  maxPageSize = REPORT_MAX_PAGE_SIZE
): ReportPaging {
  const rawPage = query.page === undefined || query.page === '' ? 1 : Number(query.page);
  const rawSize =
    query.pageSize === undefined || query.pageSize === ''
      ? REPORT_DEFAULT_PAGE_SIZE
      : Number(query.pageSize);
  if (!Number.isInteger(rawPage) || rawPage < 1 || rawPage > 1_000_000) {
    throw bad('invalid_pagination', 'page must be an integer >= 1.');
  }
  if (!Number.isInteger(rawSize) || rawSize < 1 || rawSize > maxPageSize) {
    throw bad('invalid_pagination', `pageSize must be an integer between 1 and ${maxPageSize}.`);
  }
  return { page: rawPage, pageSize: rawSize, offset: (rawPage - 1) * rawSize };
}

export interface ReportEnvelope<T> {
  scope: 'self' | 'all';
  period?: PeriodRange;
  asOf?: string;
  page: number;
  pageSize: number;
  total: number;
  hasMore: boolean;
  rows: T[];
  summary?: Record<string, unknown>;
  thresholds?: Record<string, unknown>;
  generatedAt: string;
  notes: string[];
}

function scopeInfo(auth: AuthContext) {
  const all = hasReadAll(auth);
  return { all, userId: auth.user.id };
}

const ROW_LIMIT_NOTE =
  'Rows are restricted to the caller scope before filtering/pagination; sales only see their own assigned customers/orders and team-ranking aggregates, never another salesperson\'s details. Amounts are USD cents unless a `_usd` field is present.';

// ---------------------------------------------------------------------------
// Orders
// ---------------------------------------------------------------------------

export interface OrderReportRow {
  orderId: string;
  orderNo: string;
  customerId: string;
  customerCode: string;
  customerName: string;
  status: string;
  salesName: string | null;
  submittedAt: string;
  confirmedAt: string | null;
  confirmedTotalCents: number | null;
  goodsAmountCents: number;
  netReceiptCents: number;
}

export async function getOrdersReport(
  pool: DbPool,
  auth: AuthContext,
  query: Record<string, unknown>,
  maxPageSize = REPORT_MAX_PAGE_SIZE
): Promise<ReportEnvelope<OrderReportRow>> {
  const { all, userId } = scopeInfo(auth);
  const period = resolvePeriod(query.from, query.to);
  const paging = parseReportPaging(query, maxPageSize);
  const status = asText(query.status, 'status', 64);
  const customerId = asUuid(query.customerId, 'customerId');
  const salesUserId = asUuid(query.salesUserId, 'salesUserId');
  const q = asText(query.q, 'q');
  const where: string[] = [
    'o.soft_deleted_at IS NULL',
    'o.archived_at IS NULL',
    'o.submitted_at >= $1::timestamptz',
    'o.submitted_at < $2::timestamptz',
  ];
  const params: unknown[] = [period.fromTimestamp, period.toTimestamp];
  if (!all) {
    params.push(userId);
    where.push(`c.assigned_sales_user_id = $${params.length}`);
  }
  if (all && salesUserId) {
    params.push(salesUserId);
    where.push(`c.assigned_sales_user_id = $${params.length}`);
  }
  if (status) {
    params.push(status);
    where.push(`o.status = $${params.length}`);
  }
  if (customerId) {
    params.push(customerId);
    where.push(`o.company_id = $${params.length}`);
  }
  if (q) {
    params.push(`%${escapeLike(q)}%`);
    where.push(`(o.order_no ILIKE $${params.length} ESCAPE '\\' OR c.short_name ILIKE $${params.length} ESCAPE '\\' OR c.customer_code ILIKE $${params.length} ESCAPE '\\')`);
  }
  const whereSql = where.join(' AND ');
  const totalResult = await pool.query<{ total: number }>(
    `SELECT COUNT(*)::int AS total FROM orders o JOIN customer_companies c ON c.id = o.company_id WHERE ${whereSql}`,
    params
  );
  const total = totalResult.rows[0]?.total ?? 0;
  const rows = await pool.query<{
    id: string;
    order_no: string;
    company_id: string;
    customer_code: string;
    short_name: string;
    status: string;
    sales_name: string | null;
    submitted_at: Date;
    confirmed_at: Date | null;
    confirmed_total_cents: string | null;
    goods_amount_cents: string;
    net_receipt_cents: string;
  }>(
    `SELECT o.id, o.order_no, o.company_id, c.customer_code, c.short_name, o.status,
            iu.name AS sales_name, o.submitted_at,
            COALESCE(oc.confirmed_at, o.confirmed_at) AS confirmed_at,
            COALESCE(oc.total_cents, o.final_total_cents)::text AS confirmed_total_cents,
            COALESCE((SELECT SUM(ofl.line_total_cents) FROM order_final_lines ofl WHERE ofl.order_id = o.id), 0)::text AS goods_amount_cents,
            COALESCE((SELECT SUM(l.amount_cents) FROM sales_performance_ledger l WHERE l.order_id = o.id), 0)::text AS net_receipt_cents
     FROM orders o
     JOIN customer_companies c ON c.id = o.company_id
     LEFT JOIN internal_users iu ON iu.id = c.assigned_sales_user_id
     LEFT JOIN order_confirmations oc ON oc.order_id = o.id
     WHERE ${whereSql}
     ORDER BY o.submitted_at DESC, o.id DESC
     LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, paging.pageSize, paging.offset]
  );
  return {
    scope: all ? 'all' : 'self',
    period,
    page: paging.page,
    pageSize: paging.pageSize,
    total,
    hasMore: paging.offset + rows.rows.length < total,
    rows: rows.rows.map(row => ({
      orderId: row.id,
      orderNo: row.order_no,
      customerId: row.company_id,
      customerCode: row.customer_code,
      customerName: row.short_name,
      status: row.status,
      salesName: row.sales_name,
      submittedAt: row.submitted_at.toISOString(),
      confirmedAt: row.confirmed_at ? row.confirmed_at.toISOString() : null,
      confirmedTotalCents: row.confirmed_total_cents === null ? null : Number(row.confirmed_total_cents),
      goodsAmountCents: Number(row.goods_amount_cents),
      netReceiptCents: Number(row.net_receipt_cents),
    })),
    generatedAt: new Date().toISOString(),
    notes: [
      'Order list scoped to currently assigned companies (sales) or all business (manager/admin).',
      'confirmedTotalCents is the confirmed order total (order_confirmations.total_cents); goodsAmountCents is the sum of confirmed final lines; netReceiptCents is the sales performance ledger net for the order. Confirmed amount is not accounting revenue.',
      ROW_LIMIT_NOTE,
    ],
  };
}

// ---------------------------------------------------------------------------
// Customers + activity classification (P31/R07-Q08)
// ---------------------------------------------------------------------------

export type CustomerActivity = 'NEW' | 'ACTIVE' | 'AT_RISK' | 'DORMANT';

export interface CustomerActivityThresholds {
  activeDays: number;
  dormantDays: number;
}

/** Read configurable customer activity thresholds (manager-managed; never changes tier). */
export async function loadCustomerActivityThresholds(
  db: Pick<DbPool, 'query'>
): Promise<CustomerActivityThresholds> {
  const rows = await db.query<{ threshold_key: string; value: unknown }>(
    `SELECT threshold_key, value FROM threshold_settings
     WHERE category = 'CUSTOMER' AND threshold_key IN ('active_days', 'dormant_days')`
  );
  let activeDays = 30;
  let dormantDays = 90;
  for (const row of rows.rows) {
    const value = typeof row.value === 'number' ? row.value : Number(row.value);
    if (Number.isFinite(value) && value >= 1 && value <= 3650) {
      if (row.threshold_key === 'active_days') activeDays = Math.floor(value);
      if (row.threshold_key === 'dormant_days') dormantDays = Math.floor(value);
    }
  }
  if (dormantDays <= activeDays) dormantDays = activeDays + 1;
  return { activeDays, dormantDays };
}

export function classifyCustomerActivity(
  lastPurchaseAt: Date | string | null,
  thresholds: CustomerActivityThresholds,
  now: Date = new Date()
): { status: CustomerActivity; daysSinceLastPurchase: number | null } {
  if (!lastPurchaseAt) return { status: 'NEW', daysSinceLastPurchase: null };
  const last = lastPurchaseAt instanceof Date ? lastPurchaseAt : new Date(lastPurchaseAt);
  const days = Math.max(0, Math.floor((now.getTime() - last.getTime()) / 86_400_000));
  if (days <= thresholds.activeDays) return { status: 'ACTIVE', daysSinceLastPurchase: days };
  if (days >= thresholds.dormantDays) return { status: 'DORMANT', daysSinceLastPurchase: days };
  return { status: 'AT_RISK', daysSinceLastPurchase: days };
}

export interface CustomerReportRow {
  customerId: string;
  customerCode: string;
  customerName: string;
  countryAlpha3: string;
  companyStatus: string;
  salesUserId: string | null;
  salesName: string | null;
  activityStatus: CustomerActivity;
  lastPurchaseAt: string | null;
  daysSinceLastPurchase: number | null;
  ordersInPeriod: number;
  confirmedAmountInPeriodCents: number;
  purchase12mCents: number;
  netPerformanceInPeriodCents: number;
}

export async function getCustomersReport(
  pool: DbPool,
  auth: AuthContext,
  query: Record<string, unknown>,
  maxPageSize = REPORT_MAX_PAGE_SIZE
): Promise<ReportEnvelope<CustomerReportRow> & { activityCounts: Record<string, number> }> {
  const { all, userId } = scopeInfo(auth);
  const period = resolvePeriod(query.from, query.to);
  const paging = parseReportPaging(query, maxPageSize);
  const thresholds = await loadCustomerActivityThresholds(pool);
  const activity = asText(query.activity, 'activity', 16)?.toUpperCase() ?? null;
  if (activity && !['NEW', 'ACTIVE', 'AT_RISK', 'DORMANT'].includes(activity)) {
    throw bad('invalid_filter', 'activity must be NEW, ACTIVE, AT_RISK or DORMANT.');
  }
  const salesUserId = asUuid(query.salesUserId, 'salesUserId');
  const q = asText(query.q, 'q');

  const baseParams: unknown[] = [period.fromTimestamp, period.toTimestamp, thresholds.activeDays, thresholds.dormantDays];
  const baseWhere: string[] = [];
  if (!all) {
    baseParams.push(userId);
    baseWhere.push(`c.assigned_sales_user_id = $${baseParams.length}`);
  }
  if (all && salesUserId) {
    baseParams.push(salesUserId);
    baseWhere.push(`c.assigned_sales_user_id = $${baseParams.length}`);
  }
  if (q) {
    baseParams.push(`%${escapeLike(q)}%`);
    baseWhere.push(`(c.short_name ILIKE $${baseParams.length} ESCAPE '\\' OR c.customer_code ILIKE $${baseParams.length} ESCAPE '\\')`);
  }
  const baseWhereSql = baseWhere.length ? `WHERE ${baseWhere.join(' AND ')}` : '';
  const bindGuard = '$1::timestamptz IS NOT NULL AND $2::timestamptz IS NOT NULL AND $3::int IS NOT NULL AND $4::int IS NOT NULL';
  const filterAndSql = baseWhere.length ? `AND ${baseWhere.join(' AND ')}` : '';
  const activityExpr = `CASE
      WHEN last.last_purchase_at IS NULL THEN 'NEW'
      WHEN last.last_purchase_at >= now() - make_interval(days => $3::int) THEN 'ACTIVE'
      WHEN last.last_purchase_at < now() - make_interval(days => $4::int) THEN 'DORMANT'
      ELSE 'AT_RISK' END`;
  const activityWhere = activity ? `AND (${activityExpr}) = $${baseParams.length + 1}` : '';
  const countParams = activity ? [...baseParams, activity] : baseParams;

  const totalResult = await pool.query<{ total: number }>(
    `WITH last AS (
       SELECT o.company_id, MAX(o.confirmed_at) AS last_purchase_at
       FROM orders o
       WHERE o.soft_deleted_at IS NULL AND o.confirmed_at IS NOT NULL
       GROUP BY o.company_id
     )
     SELECT COUNT(*)::int AS total
     FROM customer_companies c LEFT JOIN last ON last.company_id = c.id
     WHERE ${bindGuard} ${filterAndSql} ${activityWhere}`,
    countParams
  );
  const total = totalResult.rows[0]?.total ?? 0;

  const rows = await pool.query<{
    id: string;
    customer_code: string;
    short_name: string;
    country_alpha3: string;
    status: string;
    sales_user_id: string | null;
    sales_name: string | null;
    activity_status: CustomerActivity;
    last_purchase_at: Date | null;
    days_since_last_purchase: number | null;
    orders_in_period: number;
    confirmed_amount_period: string;
    purchase_12m: string;
    net_performance_period: string;
  }>(
    `WITH last AS (
       SELECT o.company_id, MAX(o.confirmed_at) AS last_purchase_at
       FROM orders o
       WHERE o.soft_deleted_at IS NULL AND o.confirmed_at IS NOT NULL
       GROUP BY o.company_id
     ),
     period_orders AS (
       SELECT o.company_id, COUNT(*)::int AS orders
       FROM orders o WHERE o.soft_deleted_at IS NULL AND o.archived_at IS NULL
         AND o.submitted_at >= $1::timestamptz AND o.submitted_at < $2::timestamptz
       GROUP BY o.company_id
     ),
     period_confirmed AS (
       SELECT o.company_id, COALESCE(SUM(COALESCE(o.final_total_cents, o.reference_total_cents)), 0)::text AS amount
       FROM orders o
       WHERE o.soft_deleted_at IS NULL AND o.confirmed_at IS NOT NULL
         AND o.confirmed_at >= $1::timestamptz AND o.confirmed_at < $2::timestamptz
       GROUP BY o.company_id
     ),
     trailing12 AS (
       SELECT o.company_id, COALESCE(SUM(COALESCE(o.final_total_cents, o.reference_total_cents)), 0)::text AS amount
       FROM orders o
       WHERE o.soft_deleted_at IS NULL AND o.confirmed_at IS NOT NULL
         AND o.confirmed_at >= now() - interval '365 days'
       GROUP BY o.company_id
     ),
     period_ledger AS (
       SELECT l.company_id, COALESCE(SUM(l.amount_cents), 0)::text AS amount
       FROM sales_performance_ledger l
       WHERE l.effective_at >= $1::timestamptz AND l.effective_at < $2::timestamptz
       GROUP BY l.company_id
     )
     SELECT c.id, c.customer_code, c.short_name, c.country_alpha3, c.status,
            c.assigned_sales_user_id AS sales_user_id, iu.name AS sales_name,
            ${activityExpr} AS activity_status,
            last.last_purchase_at,
            CASE WHEN last.last_purchase_at IS NULL THEN NULL
                 ELSE GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (now() - last.last_purchase_at)) / 86400))::int END AS days_since_last_purchase,
            COALESCE(po.orders, 0)::int AS orders_in_period,
            COALESCE(pc.amount, '0') AS confirmed_amount_period,
            COALESCE(t12.amount, '0') AS purchase_12m,
            COALESCE(pl.amount, '0') AS net_performance_period
     FROM customer_companies c
     LEFT JOIN last ON last.company_id = c.id
     LEFT JOIN internal_users iu ON iu.id = c.assigned_sales_user_id
     LEFT JOIN period_orders po ON po.company_id = c.id
     LEFT JOIN period_confirmed pc ON pc.company_id = c.id
     LEFT JOIN trailing12 t12 ON t12.company_id = c.id
     LEFT JOIN period_ledger pl ON pl.company_id = c.id
     WHERE ${bindGuard} ${filterAndSql} ${activityWhere}
     ORDER BY last.last_purchase_at DESC NULLS LAST, c.customer_code ASC
     LIMIT $${countParams.length + 1} OFFSET $${countParams.length + 2}`,
    [...countParams, paging.pageSize, paging.offset]
  );

  const activityRows = await pool.query<{ activity_status: CustomerActivity; count: number }>(
    `WITH last AS (
       SELECT o.company_id, MAX(o.confirmed_at) AS last_purchase_at
       FROM orders o
       WHERE o.soft_deleted_at IS NULL AND o.confirmed_at IS NOT NULL
       GROUP BY o.company_id
     )
     SELECT (${activityExpr}) AS activity_status, COUNT(*)::int AS count
     FROM customer_companies c LEFT JOIN last ON last.company_id = c.id
     WHERE ${bindGuard} ${filterAndSql}
     GROUP BY 1`,
    baseParams
  );
  const activityCounts: Record<string, number> = { NEW: 0, ACTIVE: 0, AT_RISK: 0, DORMANT: 0 };
  for (const row of activityRows.rows) activityCounts[row.activity_status] = Number(row.count);

  return {
    scope: all ? 'all' : 'self',
    period,
    page: paging.page,
    pageSize: paging.pageSize,
    total,
    hasMore: paging.offset + rows.rows.length < total,
    rows: rows.rows.map(row => ({
      customerId: row.id,
      customerCode: row.customer_code,
      customerName: row.short_name,
      countryAlpha3: row.country_alpha3,
      companyStatus: row.status,
      salesUserId: row.sales_user_id,
      salesName: row.sales_name,
      activityStatus: row.activity_status,
      lastPurchaseAt: row.last_purchase_at ? row.last_purchase_at.toISOString() : null,
      daysSinceLastPurchase: row.days_since_last_purchase === null ? null : Number(row.days_since_last_purchase),
      ordersInPeriod: Number(row.orders_in_period),
      confirmedAmountInPeriodCents: Number(row.confirmed_amount_period),
      purchase12mCents: Number(row.purchase_12m),
      netPerformanceInPeriodCents: Number(row.net_performance_period),
    })),
    activityCounts,
    thresholds: { ...thresholds },
    generatedAt: new Date().toISOString(),
    notes: [
      `Activity uses the configurable CUSTOMER thresholds: ACTIVE when last confirmed purchase is within ${thresholds.activeDays} day(s); DORMANT when at/after ${thresholds.dormantDays} day(s); AT_RISK in between; NEW when there is no confirmed purchase. Activity classification never changes a customer tier.`,
      'lastPurchaseAt = latest confirmed order time (orders.confirmed_at). Period metrics count orders submitted in [from, to) and orders confirmed in [from, to) (COALESCE(final_total_cents, reference_total_cents)); purchase12mCents is a trailing-365-day confirmed total; netPerformanceInPeriodCents follows the sales performance ledger for the company.',
      ROW_LIMIT_NOTE,
    ],
  };
}

// ---------------------------------------------------------------------------
// SKU sales
// ---------------------------------------------------------------------------

export interface SkuReportRow {
  skuId: string;
  skuCode: string;
  productCode: string;
  productTitle: string;
  brandId: string;
  brandName: string;
  quantity: number;
  amountCents: number;
  ordersCount: number;
}

export async function getSkusReport(
  pool: DbPool,
  auth: AuthContext,
  query: Record<string, unknown>,
  maxPageSize = REPORT_MAX_PAGE_SIZE
): Promise<ReportEnvelope<SkuReportRow>> {
  const { all, userId } = scopeInfo(auth);
  const period = resolvePeriod(query.from, query.to);
  const paging = parseReportPaging(query, maxPageSize);
  const brandId = asText(query.brandId, 'brandId', 64);
  const q = asText(query.q, 'q');
  const params: unknown[] = [period.fromTimestamp, period.toTimestamp];
  const where: string[] = [
    'o.soft_deleted_at IS NULL',
    'o.archived_at IS NULL',
    "o.status IN ('CONFIRMED', 'SHIPPED', 'COMPLETED')",
    'o.confirmed_at IS NOT NULL',
    'o.confirmed_at >= $1::timestamptz',
    'o.confirmed_at < $2::timestamptz',
  ];
  if (!all) {
    params.push(userId);
    where.push(`c.assigned_sales_user_id = $${params.length}`);
  }
  if (brandId) {
    params.push(brandId);
    where.push(`ofl.brand_id = $${params.length}`);
  }
  if (q) {
    params.push(`%${escapeLike(q)}%`);
    where.push(`(ofl.sku_code ILIKE $${params.length} ESCAPE '\\' OR ofl.product_title ILIKE $${params.length} ESCAPE '\\' OR ofl.product_code ILIKE $${params.length} ESCAPE '\\')`);
  }
  const whereSql = where.join(' AND ');
  const totalResult = await pool.query<{ total: number }>(
    `SELECT COUNT(DISTINCT ofl.sku_id)::int AS total
     FROM order_final_lines ofl
     JOIN orders o ON o.id = ofl.order_id
     JOIN customer_companies c ON c.id = o.company_id
     WHERE ${whereSql}`,
    params
  );
  const total = totalResult.rows[0]?.total ?? 0;
  const rows = await pool.query<{
    sku_id: string;
    sku_code: string;
    product_code: string;
    product_title: string;
    brand_id: string;
    brand_name: string | null;
    quantity: string;
    amount: string;
    orders_count: number;
  }>(
    `SELECT ofl.sku_id, MIN(ofl.sku_code) AS sku_code, MIN(ofl.product_code) AS product_code,
            MIN(ofl.product_title) AS product_title, ofl.brand_id, b.name AS brand_name,
            SUM(ofl.quantity)::text AS quantity, SUM(ofl.line_total_cents)::text AS amount,
            COUNT(DISTINCT ofl.order_id)::int AS orders_count
     FROM order_final_lines ofl
     JOIN orders o ON o.id = ofl.order_id
     JOIN customer_companies c ON c.id = o.company_id
     LEFT JOIN brands b ON b.id = ofl.brand_id
     WHERE ${whereSql}
     GROUP BY ofl.sku_id, ofl.brand_id, b.name
     ORDER BY SUM(ofl.line_total_cents) DESC, MIN(ofl.sku_code) ASC
     LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, paging.pageSize, paging.offset]
  );
  return {
    scope: all ? 'all' : 'self',
    period,
    page: paging.page,
    pageSize: paging.pageSize,
    total,
    hasMore: paging.offset + rows.rows.length < total,
    rows: rows.rows.map(row => ({
      skuId: row.sku_id,
      skuCode: row.sku_code,
      productCode: row.product_code,
      productTitle: row.product_title,
      brandId: row.brand_id,
      brandName: row.brand_name ?? row.brand_id,
      quantity: Number(row.quantity),
      amountCents: Number(row.amount),
      ordersCount: Number(row.orders_count),
    })),
    generatedAt: new Date().toISOString(),
    notes: [
      'SKU sales quantity/amount are based on confirmed order final lines (order_final_lines of CONFIRMED/SHIPPED/COMPLETED orders whose orders.confirmed_at falls in [from, to)). This is confirmed sales, not warehouse outbound (dispatch) quantity.',
      ROW_LIMIT_NOTE,
    ],
  };
}

// ---------------------------------------------------------------------------
// Inventory snapshot
// ---------------------------------------------------------------------------

export interface InventoryReportRow {
  skuId: string;
  skuCode: string;
  productTitle: string;
  brandId: string;
  brandName: string;
  warehouseId: string;
  warehouseCode: string;
  warehouseName: string;
  onHand: number;
  reserved: number;
  unsellable: number;
  available: number;
  frozen: boolean;
  freezeId: string | null;
  reservedValueEstimateCents: number;
  estimatePriceSource: 'last_confirmed_unit_price' | 'base_price';
}

export async function getInventoryReport(
  pool: DbPool,
  auth: AuthContext,
  query: Record<string, unknown>,
  maxPageSize = REPORT_MAX_PAGE_SIZE
): Promise<ReportEnvelope<InventoryReportRow> & { totals: Record<string, unknown> }> {
  const { all, userId } = scopeInfo(auth);
  const paging = parseReportPaging(query, maxPageSize);
  const warehouseId = asUuid(query.warehouseId, 'warehouseId');
  const brandId = asText(query.brandId, 'brandId', 64);
  const q = asText(query.q, 'q');
  const frozenFilter = asText(query.frozen, 'frozen', 8);
  if (frozenFilter !== null && !['true', 'false'].includes(frozenFilter)) {
    throw bad('invalid_filter', 'frozen must be true or false.');
  }
  const params: unknown[] = [];
  const where: string[] = ['TRUE'];
  if (!all) {
    params.push(userId);
    where.push(`EXISTS (
      SELECT 1 FROM order_final_lines ofl
      JOIN orders o ON o.id = ofl.order_id
      JOIN customer_companies c ON c.id = o.company_id
      WHERE ofl.sku_id = b.sku_id AND o.confirmed_at IS NOT NULL AND c.assigned_sales_user_id = $${params.length}
    )`);
  }
  if (warehouseId) {
    params.push(warehouseId);
    where.push(`b.warehouse_id = $${params.length}`);
  }
  if (brandId) {
    params.push(brandId);
    where.push(`p.brand_id = $${params.length}`);
  }
  if (q) {
    params.push(`%${escapeLike(q)}%`);
    where.push(`(s.sku_code ILIKE $${params.length} ESCAPE '\\' OR p.title ILIKE $${params.length} ESCAPE '\\' OR p.product_code ILIKE $${params.length} ESCAPE '\\')`);
  }
  const freezeExpr = `(SELECT f.id FROM inventory_sku_freezes f WHERE f.sku_id = b.sku_id AND f.status = 'ACTIVE' LIMIT 1)`;
  if (frozenFilter === 'true') where.push(`${freezeExpr} IS NOT NULL`);
  if (frozenFilter === 'false') where.push(`${freezeExpr} IS NULL`);
  const whereSql = where.join(' AND ');
  const fromSql = `
    FROM inventory_balances b
    JOIN product_skus s ON s.id = b.sku_id
    JOIN products p ON p.id = s.product_id
    LEFT JOIN brands br ON br.id = p.brand_id
    JOIN warehouses w ON w.id = b.warehouse_id`;
  const totalResult = await pool.query<{ total: number }>(
    `SELECT COUNT(*)::int AS total ${fromSql} WHERE ${whereSql}`,
    params
  );
  const total = totalResult.rows[0]?.total ?? 0;
  const rows = await pool.query<{
    sku_id: string;
    sku_code: string;
    product_title: string;
    brand_id: string;
    brand_name: string | null;
    warehouse_id: string;
    warehouse_code: string;
    warehouse_name: string;
    on_hand: number;
    reserved: number;
    unsellable: number;
    available: number;
    freeze_id: string | null;
    last_unit_price: number | null;
    base_price: number;
  }>(
    `SELECT b.sku_id, s.sku_code, p.title AS product_title, p.brand_id, br.name AS brand_name,
            w.id AS warehouse_id, w.code AS warehouse_code, w.name AS warehouse_name,
            b.on_hand, b.reserved, b.unsellable,
            GREATEST(b.on_hand - b.reserved - b.unsellable, 0) AS available,
            ${freezeExpr} AS freeze_id,
            (SELECT ofl.unit_price_cents FROM order_final_lines ofl
             JOIN orders o ON o.id = ofl.order_id
             WHERE ofl.sku_id = b.sku_id AND o.confirmed_at IS NOT NULL
             ORDER BY o.confirmed_at DESC LIMIT 1) AS last_unit_price,
            s.base_price_cents AS base_price
     ${fromSql}
     WHERE ${whereSql}
     ORDER BY p.brand_id ASC, s.sku_code ASC, w.code ASC
     LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, paging.pageSize, paging.offset]
  );
  const totalsResult = await pool.query<{
    on_hand: string;
    reserved: string;
    unsellable: string;
    available: string;
    frozen_count: number;
  }>(
    `SELECT COALESCE(SUM(b.on_hand), 0)::text AS on_hand,
            COALESCE(SUM(b.reserved), 0)::text AS reserved,
            COALESCE(SUM(b.unsellable), 0)::text AS unsellable,
            COALESCE(SUM(GREATEST(b.on_hand - b.reserved - b.unsellable, 0)), 0)::text AS available,
            COUNT(*) FILTER (WHERE ${freezeExpr} IS NOT NULL)::int AS frozen_count
     ${fromSql} WHERE ${whereSql}`,
    params
  );
  const totalsRow = totalsResult.rows[0];
  return {
    scope: all ? 'all' : 'self',
    asOf: new Date().toISOString(),
    page: paging.page,
    pageSize: paging.pageSize,
    total,
    hasMore: paging.offset + rows.rows.length < total,
    rows: rows.rows.map(row => ({
      skuId: row.sku_id,
      skuCode: row.sku_code,
      productTitle: row.product_title,
      brandId: row.brand_id,
      brandName: row.brand_name ?? row.brand_id,
      warehouseId: row.warehouse_id,
      warehouseCode: row.warehouse_code,
      warehouseName: row.warehouse_name,
      onHand: Number(row.on_hand),
      reserved: Number(row.reserved),
      unsellable: Number(row.unsellable),
      available: Number(row.available),
      frozen: row.freeze_id !== null,
      freezeId: row.freeze_id,
      reservedValueEstimateCents: Number(row.reserved) * Number(row.last_unit_price ?? row.base_price),
      estimatePriceSource: row.last_unit_price !== null ? 'last_confirmed_unit_price' : 'base_price',
    })),
    totals: {
      onHand: Number(totalsRow?.on_hand ?? 0),
      reserved: Number(totalsRow?.reserved ?? 0),
      unsellable: Number(totalsRow?.unsellable ?? 0),
      available: Number(totalsRow?.available ?? 0),
      frozenRows: Number(totalsRow?.frozen_count ?? 0),
      reservedValueEstimateCurrentPageCents: rows.rows.reduce(
        (sum, row) => sum + Number(row.reserved) * Number(row.last_unit_price ?? row.base_price),
        0
      ),
    },
    generatedAt: new Date().toISOString(),
    notes: [
      'Inventory is a point-in-time snapshot (on_hand / reserved / unsellable / available = on_hand - reserved - unsellable). frozen=true means an active inventory_sku_freezes row exists for the SKU.',
      'reservedValueEstimateCents estimates the goods value of reserved stock using the SKU\'s latest confirmed unit price (fallback base price): this is an estimate at selling price, not cost/accounting asset value. totals.reservedValueEstimateCurrentPageCents covers only the current page rows.',
      all
        ? ROW_LIMIT_NOTE
        : 'For sales scope, inventory shows global stock levels only for SKUs that appear in the caller\'s own confirmed orders; no customer or order details are exposed.',
    ],
  };
}

// ---------------------------------------------------------------------------
// After-sales
// ---------------------------------------------------------------------------

export interface AfterSalesReportRow {
  caseId: string;
  orderId: string;
  orderNo: string;
  customerId: string;
  customerCode: string;
  customerName: string;
  salesName: string | null;
  status: string;
  liabilityStatus: string;
  liabilityOwnerType: string | null;
  summary: string;
  issueTypes: string[];
  issueQuantity: number;
  openedAt: string;
  closedAt: string | null;
  handlingDays: number | null;
}

export async function getAfterSalesReport(
  pool: DbPool,
  auth: AuthContext,
  query: Record<string, unknown>,
  maxPageSize = REPORT_MAX_PAGE_SIZE
): Promise<ReportEnvelope<AfterSalesReportRow> & { summary: Record<string, unknown> }> {
  const { all, userId } = scopeInfo(auth);
  const period = resolvePeriod(query.from, query.to);
  const paging = parseReportPaging(query, maxPageSize);
  const status = asText(query.status, 'status', 32);
  const issueType = asText(query.issueType, 'issueType', 32);
  const customerId = asUuid(query.customerId, 'customerId');
  const q = asText(query.q, 'q');
  const baseParams: unknown[] = [period.fromTimestamp, period.toTimestamp];
  const baseWhere: string[] = [
    'ac.opened_at >= $1::timestamptz',
    'ac.opened_at < $2::timestamptz',
  ];
  if (!all) {
    baseParams.push(userId);
    baseWhere.push(`c.assigned_sales_user_id = $${baseParams.length}`);
  }
  const outerWhere: string[] = [...baseWhere];
  const filterParams = [...baseParams];
  if (status) {
    filterParams.push(status);
    outerWhere.push(`ac.status = $${filterParams.length}`);
  }
  if (customerId) {
    filterParams.push(customerId);
    outerWhere.push(`ac.company_id = $${filterParams.length}`);
  }
  if (q) {
    filterParams.push(`%${escapeLike(q)}%`);
    outerWhere.push(`(o.order_no ILIKE $${filterParams.length} ESCAPE '\\' OR c.short_name ILIKE $${filterParams.length} ESCAPE '\\')`);
  }
  // Aggregate lines once (issue types / quantities); filter by type if requested.
  const paramsWithType = issueType ? [...filterParams, issueType] : filterParams;
  const linesJoinSql = issueType
    ? `LEFT JOIN LATERAL (
         SELECT STRING_AGG(DISTINCT l.issue_type, ',' ORDER BY l.issue_type) AS issue_types,
                COALESCE(SUM(l.issue_quantity), 0)::int AS issue_quantity
         FROM after_sales_case_lines l WHERE l.case_id = ac.id AND l.issue_type = $${paramsWithType.length}
       ) lines ON TRUE`
    : `LEFT JOIN LATERAL (
         SELECT STRING_AGG(DISTINCT l.issue_type, ',' ORDER BY l.issue_type) AS issue_types,
                COALESCE(SUM(l.issue_quantity), 0)::int AS issue_quantity
         FROM after_sales_case_lines l WHERE l.case_id = ac.id
       ) lines ON TRUE`;
  const outerWhereSql = outerWhere.join(' AND ');
  const fromSql = `
    FROM after_sales_cases ac
    JOIN orders o ON o.id = ac.order_id
    JOIN customer_companies c ON c.id = ac.company_id
    LEFT JOIN internal_users iu ON iu.id = c.assigned_sales_user_id
    ${linesJoinSql}`;
  const countResult = await pool.query<{ total: number }>(
    `SELECT COUNT(*)::int AS total ${fromSql} WHERE ${outerWhereSql} ${issueType ? 'AND lines.issue_types IS NOT NULL' : ''}`,
    paramsWithType
  );
  const total = countResult.rows[0]?.total ?? 0;
  const rows = await pool.query<{
    id: string;
    order_id: string;
    order_no: string;
    company_id: string;
    customer_code: string;
    short_name: string;
    sales_name: string | null;
    status: string;
    liability_status: string;
    liability_owner_type: string | null;
    summary: string;
    issue_types: string | null;
    issue_quantity: number;
    opened_at: Date;
    closed_at: Date | null;
  }>(
    `SELECT ac.id, ac.order_id, o.order_no, ac.company_id, c.customer_code, c.short_name,
            iu.name AS sales_name, ac.status, ac.liability_status, ac.liability_owner_type,
            ac.summary, lines.issue_types, COALESCE(lines.issue_quantity, 0)::int AS issue_quantity,
            ac.opened_at, ac.closed_at
     ${fromSql}
     WHERE ${outerWhereSql} ${issueType ? 'AND lines.issue_types IS NOT NULL' : ''}
     ORDER BY ac.opened_at DESC, ac.id DESC
     LIMIT $${paramsWithType.length + 1} OFFSET $${paramsWithType.length + 2}`,
    [...paramsWithType, paging.pageSize, paging.offset]
  );

  // Summary over the base scope/filters (period + scope + type filter, not status).
  const summaryParams = [...baseParams];
  let typeSummarySql = '';
  if (issueType) {
    summaryParams.push(issueType);
    typeSummarySql = `AND EXISTS (SELECT 1 FROM after_sales_case_lines l WHERE l.case_id = ac.id AND l.issue_type = $${summaryParams.length})`;
  }
  const summaryResult = await pool.query<{
    total: number;
    open_count: number;
    in_progress: number;
    completed: number;
    rejected_cancelled: number;
    avg_handling_days: string | null;
    liability_confirmed: number;
  }>(
    `SELECT COUNT(*)::int AS total,
            COUNT(*) FILTER (WHERE ac.status IN ('OPEN', 'IN_REVIEW', 'LIABILITY_CONFIRMED'))::int AS open_count,
            COUNT(*) FILTER (WHERE ac.status = 'IN_PROGRESS')::int AS in_progress,
            COUNT(*) FILTER (WHERE ac.status = 'COMPLETED')::int AS completed,
            COUNT(*) FILTER (WHERE ac.status IN ('REJECTED', 'CANCELLED'))::int AS rejected_cancelled,
            AVG(EXTRACT(EPOCH FROM (ac.closed_at - ac.opened_at)) / 86400.0)
              FILTER (WHERE ac.status = 'COMPLETED' AND ac.closed_at IS NOT NULL) AS avg_handling_days,
            COUNT(*) FILTER (WHERE ac.liability_status = 'CONFIRMED')::int AS liability_confirmed
     FROM after_sales_cases ac
     JOIN orders o ON o.id = ac.order_id
     JOIN customer_companies c ON c.id = ac.company_id
     WHERE ${baseWhere.join(' AND ')} ${typeSummarySql}`,
    summaryParams
  );
  const summaryRow = summaryResult.rows[0];
  return {
    scope: all ? 'all' : 'self',
    period,
    page: paging.page,
    pageSize: paging.pageSize,
    total,
    hasMore: paging.offset + rows.rows.length < total,
    rows: rows.rows.map(row => ({
      caseId: row.id,
      orderId: row.order_id,
      orderNo: row.order_no,
      customerId: row.company_id,
      customerCode: row.customer_code,
      customerName: row.short_name,
      salesName: row.sales_name,
      status: row.status,
      liabilityStatus: row.liability_status,
      liabilityOwnerType: row.liability_owner_type,
      summary: row.summary,
      issueTypes: row.issue_types ? row.issue_types.split(',') : [],
      issueQuantity: Number(row.issue_quantity),
      openedAt: row.opened_at.toISOString(),
      closedAt: row.closed_at ? row.closed_at.toISOString() : null,
      handlingDays:
        row.closed_at === null
          ? null
          : Math.max(0, Math.round(((row.closed_at.getTime() - row.opened_at.getTime()) / 86_400_000) * 100) / 100),
    })),
    summary: {
      total: Number(summaryRow?.total ?? 0),
      open: Number(summaryRow?.open_count ?? 0),
      inProgress: Number(summaryRow?.in_progress ?? 0),
      completed: Number(summaryRow?.completed ?? 0),
      rejectedOrCancelled: Number(summaryRow?.rejected_cancelled ?? 0),
      liabilityConfirmed: Number(summaryRow?.liability_confirmed ?? 0),
      avgHandlingDays:
        summaryRow?.avg_handling_days === null || summaryRow?.avg_handling_days === undefined
          ? null
          : Math.round(Number(summaryRow.avg_handling_days) * 100) / 100,
    },
    generatedAt: new Date().toISOString(),
    notes: [
      'After-sales cases are scoped to the customer\'s currently assigned salesperson (sales) or all business (manager/admin). Handling time = closed_at - opened_at (days, 2dp); avgHandlingDays is null (N/A) when no COMPLETED case exists in range.',
      'issueTypes/issueQuantity aggregate the case lines; the issueType filter limits both rows and the summary to cases containing that issue type. Summary counts exclude the status filter.',
      ROW_LIMIT_NOTE,
    ],
  };
}

// ---------------------------------------------------------------------------
// Export specs: column allowlists + row builders (scope applied before rows)
// ---------------------------------------------------------------------------

export type AnalyticsReportType =
  | 'ANALYTICS_ORDERS'
  | 'ANALYTICS_CUSTOMERS'
  | 'ANALYTICS_SKU'
  | 'ANALYTICS_INVENTORY'
  | 'ANALYTICS_PERFORMANCE'
  | 'AFTER_SALES_STATS';

function usd(cents: number | null | undefined): number | null {
  if (cents === null || cents === undefined) return null;
  return Math.round(cents) / 100;
}

function formatIso(value: string | null): string | null {
  return value;
}

export interface ExportSpec {
  columns: ExportColumn[];
  rows: ExportRow[];
  reportTitle: string;
}

/** Build the export payload for an analytics report inside the caller's scope. */
export async function buildAnalyticsExport(
  pool: DbPool,
  auth: AuthContext,
  reportType: AnalyticsReportType,
  params: Record<string, unknown>
): Promise<ExportSpec> {
  const paging = { page: '1', pageSize: String(EXPORT_MAX_ROWS) };
  switch (reportType) {
    case 'ANALYTICS_ORDERS': {
      const report = await getOrdersReport(pool, auth, { ...params, ...paging }, EXPORT_MAX_ROWS);
      if (report.total > EXPORT_MAX_ROWS) {
        throw new HttpError(400, 'export_too_large', `Export would contain ${report.total} rows (max ${EXPORT_MAX_ROWS}); narrow the filters.`);
      }
      return {
        reportTitle: 'Orders analysis',
        columns: [
          { key: 'orderNo', header: 'order_no' },
          { key: 'customerCode', header: 'customer_code' },
          { key: 'customerName', header: 'customer_name' },
          { key: 'status', header: 'status' },
          { key: 'salesName', header: 'sales_name' },
          { key: 'submittedAt', header: 'submitted_at' },
          { key: 'confirmedAt', header: 'confirmed_at' },
          { key: 'confirmedTotalUsd', header: 'confirmed_total_usd', kind: 'number' },
          { key: 'goodsAmountUsd', header: 'goods_amount_usd', kind: 'number' },
          { key: 'netReceiptUsd', header: 'net_receipt_usd', kind: 'number' },
        ],
        rows: report.rows.map(row => ({
          orderNo: row.orderNo,
          customerCode: row.customerCode,
          customerName: row.customerName,
          status: row.status,
          salesName: row.salesName,
          submittedAt: row.submittedAt,
          confirmedAt: formatIso(row.confirmedAt),
          confirmedTotalUsd: usd(row.confirmedTotalCents),
          goodsAmountUsd: usd(row.goodsAmountCents),
          netReceiptUsd: usd(row.netReceiptCents),
        })),
      };
    }
    case 'ANALYTICS_CUSTOMERS': {
      const report = await getCustomersReport(pool, auth, { ...params, ...paging }, EXPORT_MAX_ROWS);
      if (report.total > EXPORT_MAX_ROWS) {
        throw new HttpError(400, 'export_too_large', `Export would contain ${report.total} rows (max ${EXPORT_MAX_ROWS}); narrow the filters.`);
      }
      return {
        reportTitle: 'Customers analysis',
        columns: [
          { key: 'customerCode', header: 'customer_code' },
          { key: 'customerName', header: 'customer_name' },
          { key: 'countryAlpha3', header: 'country_alpha3' },
          { key: 'salesName', header: 'sales_name' },
          { key: 'activityStatus', header: 'activity_status' },
          { key: 'lastPurchaseAt', header: 'last_purchase_at' },
          { key: 'daysSinceLastPurchase', header: 'days_since_last_purchase', kind: 'number' },
          { key: 'ordersInPeriod', header: 'orders_in_period', kind: 'number' },
          { key: 'confirmedAmountInPeriodUsd', header: 'confirmed_amount_period_usd', kind: 'number' },
          { key: 'purchase12mUsd', header: 'purchase_12m_usd', kind: 'number' },
          { key: 'netPerformanceInPeriodUsd', header: 'net_performance_period_usd', kind: 'number' },
        ],
        rows: report.rows.map(row => ({
          customerCode: row.customerCode,
          customerName: row.customerName,
          countryAlpha3: row.countryAlpha3,
          salesName: row.salesName,
          activityStatus: row.activityStatus,
          lastPurchaseAt: row.lastPurchaseAt,
          daysSinceLastPurchase: row.daysSinceLastPurchase,
          ordersInPeriod: row.ordersInPeriod,
          confirmedAmountInPeriodUsd: usd(row.confirmedAmountInPeriodCents),
          purchase12mUsd: usd(row.purchase12mCents),
          netPerformanceInPeriodUsd: usd(row.netPerformanceInPeriodCents),
        })),
      };
    }
    case 'ANALYTICS_SKU': {
      const report = await getSkusReport(pool, auth, { ...params, ...paging }, EXPORT_MAX_ROWS);
      if (report.total > EXPORT_MAX_ROWS) {
        throw new HttpError(400, 'export_too_large', `Export would contain ${report.total} rows (max ${EXPORT_MAX_ROWS}); narrow the filters.`);
      }
      return {
        reportTitle: 'SKU sales analysis',
        columns: [
          { key: 'skuCode', header: 'sku_code' },
          { key: 'productCode', header: 'product_code' },
          { key: 'productTitle', header: 'product_title' },
          { key: 'brandName', header: 'brand' },
          { key: 'quantity', header: 'quantity', kind: 'number' },
          { key: 'amountUsd', header: 'amount_usd', kind: 'number' },
          { key: 'ordersCount', header: 'orders_count', kind: 'number' },
        ],
        rows: report.rows.map(row => ({
          skuCode: row.skuCode,
          productCode: row.productCode,
          productTitle: row.productTitle,
          brandName: row.brandName,
          quantity: row.quantity,
          amountUsd: usd(row.amountCents),
          ordersCount: row.ordersCount,
        })),
      };
    }
    case 'ANALYTICS_INVENTORY': {
      const report = await getInventoryReport(pool, auth, { ...params, ...paging }, EXPORT_MAX_ROWS);
      if (report.total > EXPORT_MAX_ROWS) {
        throw new HttpError(400, 'export_too_large', `Export would contain ${report.total} rows (max ${EXPORT_MAX_ROWS}); narrow the filters.`);
      }
      return {
        reportTitle: 'Inventory snapshot',
        columns: [
          { key: 'skuCode', header: 'sku_code' },
          { key: 'productTitle', header: 'product_title' },
          { key: 'brandName', header: 'brand' },
          { key: 'warehouseCode', header: 'warehouse_code' },
          { key: 'onHand', header: 'on_hand', kind: 'number' },
          { key: 'reserved', header: 'reserved', kind: 'number' },
          { key: 'unsellable', header: 'unsellable', kind: 'number' },
          { key: 'available', header: 'available', kind: 'number' },
          { key: 'frozen', header: 'frozen' },
          { key: 'reservedValueEstimateUsd', header: 'reserved_value_estimate_usd', kind: 'number' },
        ],
        rows: report.rows.map(row => ({
          skuCode: row.skuCode,
          productTitle: row.productTitle,
          brandName: row.brandName,
          warehouseCode: row.warehouseCode,
          onHand: row.onHand,
          reserved: row.reserved,
          unsellable: row.unsellable,
          available: row.available,
          frozen: row.frozen ? 'true' : 'false',
          reservedValueEstimateUsd: usd(row.reservedValueEstimateCents),
        })),
      };
    }
    case 'ANALYTICS_PERFORMANCE': {
      const report = await getPerformance(pool, auth, { ...params, limit: EXPORT_MAX_ROWS });
      return {
        reportTitle: 'Sales performance',
        columns: [
          { key: 'rank', header: 'rank', kind: 'number' },
          { key: 'salesName', header: 'sales_name' },
          { key: 'netPerformanceUsd', header: 'net_performance_usd', kind: 'number' },
          { key: 'orderNetReceiptUsd', header: 'order_net_receipt_usd', kind: 'number' },
          { key: 'offlinePurchaseUsd', header: 'offline_purchase_usd', kind: 'number' },
          { key: 'refundReversalUsd', header: 'refund_reversal_usd', kind: 'number' },
        ],
        rows: report.rows.map(row => ({
          rank: row.rank,
          salesName: row.salesName,
          netPerformanceUsd: usd(row.netPerformanceCents),
          orderNetReceiptUsd: usd(row.orderNetReceiptCents),
          offlinePurchaseUsd: usd(row.offlinePurchaseCents),
          refundReversalUsd: usd(row.refundReversalCents),
        })),
      };
    }
    case 'AFTER_SALES_STATS': {
      const report = await getAfterSalesReport(pool, auth, { ...params, ...paging }, EXPORT_MAX_ROWS);
      if (report.total > EXPORT_MAX_ROWS) {
        throw new HttpError(400, 'export_too_large', `Export would contain ${report.total} rows (max ${EXPORT_MAX_ROWS}); narrow the filters.`);
      }
      return {
        reportTitle: 'After-sales statistics',
        columns: [
          { key: 'caseId', header: 'case_id' },
          { key: 'orderNo', header: 'order_no' },
          { key: 'customerCode', header: 'customer_code' },
          { key: 'customerName', header: 'customer_name' },
          { key: 'status', header: 'status' },
          { key: 'liabilityStatus', header: 'liability_status' },
          { key: 'liabilityOwnerType', header: 'liability_owner_type' },
          { key: 'issueTypes', header: 'issue_types' },
          { key: 'issueQuantity', header: 'issue_quantity', kind: 'number' },
          { key: 'openedAt', header: 'opened_at' },
          { key: 'closedAt', header: 'closed_at' },
          { key: 'handlingDays', header: 'handling_days', kind: 'number' },
        ],
        rows: report.rows.map(row => ({
          caseId: row.caseId,
          orderNo: row.orderNo,
          customerCode: row.customerCode,
          customerName: row.customerName,
          status: row.status,
          liabilityStatus: row.liabilityStatus,
          liabilityOwnerType: row.liabilityOwnerType,
          issueTypes: row.issueTypes.join(','),
          issueQuantity: row.issueQuantity,
          openedAt: row.openedAt,
          closedAt: row.closedAt,
          handlingDays: row.handlingDays,
        })),
      };
    }
    default:
      throw bad('invalid_report_type', 'Unsupported analytics report type.');
  }
}

export const ANALYTICS_REPORT_TYPES: readonly AnalyticsReportType[] = [
  'ANALYTICS_ORDERS',
  'ANALYTICS_CUSTOMERS',
  'ANALYTICS_SKU',
  'ANALYTICS_INVENTORY',
  'ANALYTICS_PERFORMANCE',
  'AFTER_SALES_STATS',
];
