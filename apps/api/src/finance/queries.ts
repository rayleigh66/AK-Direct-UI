/**
 * P23 · Finance read models: per-order reconciliation (应收-已收-未结清-退款)
 * and the per-order ledger trace (purchase/performance/refunds/reversals).
 * All reads are scope-filtered (admin/manager all; sales only currently
 * assigned companies; out-of-scope explicit filters return 404).
 */
import type { DbPool } from '../db/pool.js';
import {
  assertCompanyScope,
  loadFinanceOrderForRead,
  optionalDateRange,
  parseLimitOffset,
  requireUuid,
  resolveCompanyScope,
  scopeSql,
  toIso,
  type AuthContext,
} from './shared.js';
import { orderSummaryDto, listReceipts, type OrderSummaryDto } from './payments.js';
import { listSettlements } from './settlements.js';
import { listRefunds } from './refunds.js';
import { listReversals } from './reversals.js';

export interface ReconciliationRowDto {
  orderId: string;
  orderNo: string;
  companyId: string;
  customerCode: string;
  customerName: string;
  orderStatus: string;
  financialState: string;
  riskState: string;
  orderTotalCents: number;
  effectiveGoodsCashCents: number;
  approvedUnappliedFeesCents: number;
  coverageCents: number;
  outstandingCents: number;
  pendingOverpaymentCents: number;
  refundedGoodsCents: number;
  refundedOverpaymentCents: number;
  activeSettlementId: string | null;
  settledAt: string | null;
  receiptsCount: number;
  lastReceiptAt: string | null;
}

export interface ReconciliationTotalsDto {
  orderCount: number;
  orderTotalCents: number;
  effectiveGoodsCashCents: number;
  approvedUnappliedFeesCents: number;
  coverageCents: number;
  outstandingCents: number;
  pendingOverpaymentCents: number;
  refundedGoodsCents: number;
  refundedOverpaymentCents: number;
}

export interface ReconciliationListQuery {
  orderId?: string;
  companyId?: string;
  financialState?: string;
  from?: string;
  to?: string;
  limit?: string;
  offset?: string;
}

function toInt(value: unknown): number {
  if (value === null || value === undefined) return 0;
  return Number(value);
}

const RECONCILIATION_SELECT = `
  SELECT o.id AS order_id, o.order_no, o.company_id, c.customer_code,
         c.short_name AS customer_name, o.status AS order_status,
         o.financial_state, o.risk_state,
         COALESCE(o.final_total_cents, 0) AS order_total_cents,
         (COALESCE((SELECT SUM(a.goods_amount_cents) FROM receipt_allocations a
                     WHERE a.order_id = o.id AND a.reversed_at IS NULL), 0)
          - COALESCE((SELECT SUM(re.amount_cents) FROM refund_executions re
                       WHERE re.order_id = o.id AND re.refund_kind = 'GOODS'), 0)) AS effective_goods_cash_cents,
         COALESCE((SELECT SUM(f.amount_cents) FROM fee_approvals f
                    WHERE f.order_id = o.id AND f.status = 'APPROVED'
                      AND f.applied_settlement_id IS NULL), 0) AS approved_unapplied_fees_cents,
         (COALESCE((SELECT SUM(a.overpayment_cents) FROM receipt_allocations a
                     WHERE a.order_id = o.id AND a.reversed_at IS NULL), 0)
          - COALESCE((SELECT SUM(re.amount_cents) FROM refund_executions re
                       WHERE re.order_id = o.id AND re.refund_kind = 'OVERPAYMENT'), 0)) AS pending_overpayment_cents,
         COALESCE((SELECT SUM(re.amount_cents) FROM refund_executions re
                    WHERE re.order_id = o.id AND re.refund_kind = 'GOODS'), 0) AS refunded_goods_cents,
         COALESCE((SELECT SUM(re.amount_cents) FROM refund_executions re
                    WHERE re.order_id = o.id AND re.refund_kind = 'OVERPAYMENT'), 0) AS refunded_overpayment_cents,
         s.id AS active_settlement_id, s.settled_at,
         (SELECT COUNT(*)::int FROM receipts r WHERE r.order_id = o.id) AS receipts_count,
         (SELECT MAX(r.received_at) FROM receipts r WHERE r.order_id = o.id) AS last_receipt_at
    FROM orders o
    JOIN customer_companies c ON c.id = o.company_id
    LEFT JOIN order_settlements s ON s.order_id = o.id AND s.status = 'ACTIVE'
   WHERE (o.confirmed_at IS NOT NULL OR o.final_total_cents IS NOT NULL)`;

export async function listReconciliation(
  pool: DbPool,
  auth: AuthContext,
  query: ReconciliationListQuery
): Promise<{ rows: ReconciliationRowDto[]; totals: ReconciliationTotalsDto; total: number }> {
  const { limit, offset } = parseLimitOffset(query.limit, query.offset);
  const params: unknown[] = [];
  const where: string[] = [];
  if (query.orderId) {
    const locked = await loadFinanceOrderForRead(pool, auth, query.orderId);
    params.push(locked.order.id);
    where.push(`o.id = $${params.length}`);
  }
  if (query.companyId) {
    const companyId = requireUuid(query.companyId, 'companyId');
    await assertCompanyScope(pool, auth, companyId);
    params.push(companyId);
    where.push(`o.company_id = $${params.length}`);
  } else {
    const scope = await resolveCompanyScope(pool, auth);
    where.push(scopeSql(scope, 'o.company_id', params));
  }
  if (query.financialState) {
    params.push(query.financialState);
    where.push(`o.financial_state = $${params.length}`);
  }
  const range = optionalDateRange(query.from, query.to);
  if (range.from) {
    params.push(range.from);
    where.push(`COALESCE(o.first_confirmed_at, o.confirmed_at, o.submitted_at) >= $${params.length}`);
  }
  if (range.toExclusive) {
    params.push(range.toExclusive);
    where.push(`COALESCE(o.first_confirmed_at, o.confirmed_at, o.submitted_at) < $${params.length}`);
  }
  const whereSql = where.length ? `AND ${where.join(' AND ')}` : '';
  const result = await pool.query<Record<string, unknown>>(
    `${RECONCILIATION_SELECT} ${whereSql}
      ORDER BY COALESCE(o.first_confirmed_at, o.confirmed_at, o.submitted_at) DESC, o.order_no DESC`,
    params
  );
  const allRows: ReconciliationRowDto[] = result.rows.map(row => {
    const orderTotalCents = toInt(row.order_total_cents);
    const effectiveGoodsCashCents = toInt(row.effective_goods_cash_cents);
    const approvedUnappliedFeesCents = toInt(row.approved_unapplied_fees_cents);
    const coverageCents = effectiveGoodsCashCents + approvedUnappliedFeesCents;
    const activeSettlementId = row.active_settlement_id ? String(row.active_settlement_id) : null;
    return {
      orderId: String(row.order_id),
      orderNo: String(row.order_no),
      companyId: String(row.company_id),
      customerCode: String(row.customer_code),
      customerName: String(row.customer_name),
      orderStatus: String(row.order_status),
      financialState: String(row.financial_state),
      riskState: String(row.risk_state),
      orderTotalCents,
      effectiveGoodsCashCents,
      approvedUnappliedFeesCents,
      coverageCents,
      outstandingCents: activeSettlementId ? 0 : Math.max(0, orderTotalCents - coverageCents),
      pendingOverpaymentCents: toInt(row.pending_overpayment_cents),
      refundedGoodsCents: toInt(row.refunded_goods_cents),
      refundedOverpaymentCents: toInt(row.refunded_overpayment_cents),
      activeSettlementId,
      settledAt: toIso(row.settled_at as Date | string | null),
      receiptsCount: toInt(row.receipts_count),
      lastReceiptAt: toIso(row.last_receipt_at as Date | string | null),
    };
  });
  const totals: ReconciliationTotalsDto = {
    orderCount: allRows.length,
    orderTotalCents: 0,
    effectiveGoodsCashCents: 0,
    approvedUnappliedFeesCents: 0,
    coverageCents: 0,
    outstandingCents: 0,
    pendingOverpaymentCents: 0,
    refundedGoodsCents: 0,
    refundedOverpaymentCents: 0,
  };
  for (const row of allRows) {
    totals.orderTotalCents += row.orderTotalCents;
    totals.effectiveGoodsCashCents += row.effectiveGoodsCashCents;
    totals.approvedUnappliedFeesCents += row.approvedUnappliedFeesCents;
    totals.coverageCents += row.coverageCents;
    totals.outstandingCents += row.outstandingCents;
    totals.pendingOverpaymentCents += row.pendingOverpaymentCents;
    totals.refundedGoodsCents += row.refundedGoodsCents;
    totals.refundedOverpaymentCents += row.refundedOverpaymentCents;
  }
  const rows = allRows.slice(offset, offset + limit);
  return { rows, totals, total: allRows.length };
}

export interface FinanceEventDto {
  id: string;
  eventType: string;
  fromFinancialState: string | null;
  toFinancialState: string | null;
  amountCents: number | null;
  details: Record<string, unknown>;
  actorType: 'internal' | 'system';
  actorId: string | null;
  actorLabel: string;
  sourceType: string | null;
  sourceId: string | null;
  createdAt: string;
}

export async function getOrderLedger(
  pool: DbPool,
  auth: AuthContext,
  orderIdRaw: unknown
): Promise<{
  order: OrderSummaryDto;
  purchaseLedger: Record<string, unknown>[];
  performanceLedger: Record<string, unknown>[];
  settlements: unknown[];
  refunds: unknown[];
  reversals: unknown[];
  receipts: unknown[];
  events: FinanceEventDto[];
}> {
  const { order, company } = await loadFinanceOrderForRead(pool, auth, orderIdRaw);
  const [purchase, performance, settlements, refunds, reversals, receipts, events] = await Promise.all([
    pool.query<Record<string, unknown>>(
      `SELECT l.id, l.entry_kind, l.amount_cents, l.effective_at, l.source_type, l.source_id,
              l.original_entry_id, l.sales_user_id, u.name AS sales_user_name,
              l.offline_purchase_id, l.note, l.created_at
         FROM purchase_ledger l
         LEFT JOIN internal_users u ON u.id = l.sales_user_id
        WHERE l.order_id = $1 ORDER BY l.created_at ASC, l.id ASC`,
      [order.id]
    ),
    pool.query<Record<string, unknown>>(
      `SELECT l.id, l.entry_kind, l.amount_cents, l.effective_at, l.source_type, l.source_id,
              l.original_entry_id, l.sales_user_id, u.name AS sales_user_name,
              l.offline_purchase_id, l.note, l.created_at
         FROM sales_performance_ledger l
         LEFT JOIN internal_users u ON u.id = l.sales_user_id
        WHERE l.order_id = $1 ORDER BY l.created_at ASC, l.id ASC`,
      [order.id]
    ),
    listSettlements(pool, auth, { orderId: order.id, limit: '500' }).then(r => r.settlements),
    listRefunds(pool, auth, { orderId: order.id, limit: '500' }).then(r => r.refunds),
    listReversals(pool, auth, { orderId: order.id, limit: '500' }).then(r => r.reversals),
    listReceipts(pool, auth, { orderId: order.id, limit: '500' }).then(r => r.receipts),
    pool.query<Record<string, unknown>>(
      `SELECT id, event_type, from_financial_state, to_financial_state, amount_cents,
              details, actor_type, actor_id, actor_label, source_type, source_id, created_at
         FROM order_finance_events WHERE order_id = $1 ORDER BY created_at ASC, id ASC`,
      [order.id]
    ),
  ]);
  const mapEntry = (row: Record<string, unknown>): Record<string, unknown> => ({
    id: String(row.id),
    entryKind: String(row.entry_kind),
    amountCents: Number(row.amount_cents),
    effectiveAt: toIso(row.effective_at as Date | string),
    sourceType: String(row.source_type),
    sourceId: String(row.source_id),
    originalEntryId: row.original_entry_id ? String(row.original_entry_id) : null,
    salesUserId: row.sales_user_id ? String(row.sales_user_id) : null,
    salesUserName: row.sales_user_name ? String(row.sales_user_name) : null,
    offlinePurchaseId: row.offline_purchase_id ? String(row.offline_purchase_id) : null,
    note: String(row.note ?? ''),
    createdAt: toIso(row.created_at as Date | string),
  });
  return {
    order: orderSummaryDto(order, company),
    purchaseLedger: purchase.rows.map(mapEntry),
    performanceLedger: performance.rows.map(mapEntry),
    settlements,
    refunds,
    reversals,
    receipts,
    events: events.rows.map(row => ({
      id: String(row.id),
      eventType: String(row.event_type),
      fromFinancialState: row.from_financial_state ? String(row.from_financial_state) : null,
      toFinancialState: row.to_financial_state ? String(row.to_financial_state) : null,
      amountCents: row.amount_cents === null || row.amount_cents === undefined ? null : Number(row.amount_cents),
      details: (row.details as Record<string, unknown>) ?? {},
      actorType: row.actor_type === 'system' ? 'system' : 'internal',
      actorId: row.actor_id ? String(row.actor_id) : null,
      actorLabel: String(row.actor_label),
      sourceType: row.source_type ? String(row.source_type) : null,
      sourceId: row.source_id ? String(row.source_id) : null,
      createdAt: toIso(row.created_at as Date | string) ?? '',
    })),
  };
}

