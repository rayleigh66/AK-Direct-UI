/**
 * P19 · Whole-order settlement (整单核销) with fulfilment lock.
 *
 * One transaction: company -> order -> reservation -> allocations -> fees ->
 * settlement rows -> purchase/performance ledgers -> tier recalculation ->
 * order dimensions -> events -> audit -> mandatory outbox.
 *
 * AT19: order 10000, receipts 6000 + 3975, approved fee 25 -> goods cash 9975,
 * fee 25, coverage 10000 -> SETTLED; performance +9975, purchase +10000.
 */
import { randomUUID } from 'node:crypto';
import type { Request } from 'express';
import type { PoolClient } from 'pg';
import type { DbPool } from '../db/pool.js';
import { withTransaction } from '../db/transaction.js';
import type { AuthContext } from '../auth/types.js';
import {
  actorLabel,
  auditFinance,
  assertCompanyScope,
  conflict,
  emitOutbox,
  hasAllOrderScope,
  insertFinanceEvent,
  invalid,
  loadFinanceOrderForRead,
  lockFinanceOrder,
  notFound,
  orderSalespersonId,
  optionalDateRange,
  optionalText,
  parseLimitOffset,
  requireUuid,
  resolveCompanyScope,
  scopeSql,
  toIso,
  usd,
  type AuthConfig,
} from './shared.js';
import {
  computeFinanceMath,
  effectiveDispatchedQuantity,
  recalculateCompanyTier,
  refreshOrderFinancialState,
  type RecalculateTierResult,
} from './core.js';
import {
  lockIdempotencyKey,
  markReplay,
  payloadDigest,
  replayV1Idempotent,
  resolveIdempotencyKey,
  storeV1Idempotent,
} from './idempotency.js';
import { orderSummaryDto, type OrderSummaryDto } from './payments.js';

// ---------------------------------------------------------------------------
// DTOs
// ---------------------------------------------------------------------------

export interface SettlementDto {
  id: string;
  orderId: string;
  orderNo: string;
  companyId: string;
  customerCode: string;
  customerName: string;
  settlementSeq: number;
  orderTotalCents: number;
  goodsCashCents: number;
  approvedFeeCents: number;
  totalCoveredCents: number;
  overpaymentPendingCents: number;
  status: 'ACTIVE' | 'REVERSED';
  settledByLabel: string;
  settledAt: string;
  reversedAt: string | null;
  reversalId: string | null;
}

export interface LedgerEntryDto {
  id: string;
  entryKind: string;
  amountCents: number;
  effectiveAt: string;
  sourceType: string;
  sourceId: string;
  originalEntryId: string | null;
  salesUserId: string | null;
  salesUserName: string | null;
  orderId: string | null;
  companyId: string;
  offlinePurchaseId: string | null;
  note: string;
  createdAt: string;
}

const SETTLEMENT_SELECT = `
  SELECT s.id, s.order_id, s.company_id, s.settlement_seq, s.order_total_cents,
         s.goods_cash_cents, s.approved_fee_cents, s.total_covered_cents,
         s.overpayment_pending_cents, s.status, s.settled_by_label, s.settled_at,
         s.reversed_at, s.reversal_id,
         o.order_no, c.customer_code, c.short_name AS customer_name,
         c.assigned_sales_user_id
    FROM order_settlements s
    JOIN orders o ON o.id = s.order_id
    JOIN customer_companies c ON c.id = s.company_id`;

function mapSettlementRow(row: Record<string, unknown>): SettlementDto {
  return {
    id: String(row.id),
    orderId: String(row.order_id),
    orderNo: String(row.order_no),
    companyId: String(row.company_id),
    customerCode: String(row.customer_code),
    customerName: String(row.customer_name),
    settlementSeq: Number(row.settlement_seq),
    orderTotalCents: Number(row.order_total_cents),
    goodsCashCents: Number(row.goods_cash_cents),
    approvedFeeCents: Number(row.approved_fee_cents),
    totalCoveredCents: Number(row.total_covered_cents),
    overpaymentPendingCents: Number(row.overpayment_pending_cents),
    status: row.status === 'REVERSED' ? 'REVERSED' : 'ACTIVE',
    settledByLabel: String(row.settled_by_label),
    settledAt: toIso(row.settled_at as Date | string) ?? '',
    reversedAt: toIso(row.reversed_at as Date | string | null),
    reversalId: row.reversal_id ? String(row.reversal_id) : null,
  };
}

export async function loadSettlementDto(client: Pick<PoolClient, 'query'>, settlementId: string): Promise<SettlementDto> {
  const result = await client.query<Record<string, unknown>>(
    `${SETTLEMENT_SELECT} WHERE s.id = $1`,
    [settlementId]
  );
  const row = result.rows[0];
  if (!row) throw notFound('Settlement not found.');
  return mapSettlementRow(row);
}

function mapLedgerRow(row: Record<string, unknown>): LedgerEntryDto {
  return {
    id: String(row.id),
    entryKind: String(row.entry_kind),
    amountCents: Number(row.amount_cents),
    effectiveAt: toIso(row.effective_at as Date | string) ?? '',
    sourceType: String(row.source_type),
    sourceId: String(row.source_id),
    originalEntryId: row.original_entry_id ? String(row.original_entry_id) : null,
    salesUserId: row.sales_user_id ? String(row.sales_user_id) : null,
    salesUserName:
      row.sales_user_name === null || row.sales_user_name === undefined
        ? null
        : String(row.sales_user_name),
    orderId: row.order_id ? String(row.order_id) : null,
    companyId: String(row.company_id),
    offlinePurchaseId: row.offline_purchase_id ? String(row.offline_purchase_id) : null,
    note: String(row.note ?? ''),
    createdAt: toIso(row.created_at as Date | string) ?? '',
  };
}

async function hasOutboxEvent(
  client: Pick<PoolClient, 'query'>,
  orderId: string,
  eventType: string
): Promise<boolean> {
  const result = await client.query(
    `SELECT 1 FROM domain_outbox WHERE order_id = $1 AND event_type = $2 LIMIT 1`,
    [orderId, eventType]
  );
  return (result.rowCount ?? 0) > 0;
}

// ---------------------------------------------------------------------------
// Settlement execution
// ---------------------------------------------------------------------------

export interface SettleInput {
  idempotencyKey?: unknown;
  note?: unknown;
}

export interface SettleResult {
  settlement: SettlementDto;
  order: OrderSummaryDto;
  ledgers: {
    purchase: LedgerEntryDto;
    performance: LedgerEntryDto;
  };
  tier: RecalculateTierResult;
  financialState: string;
  idempotentReplay?: boolean;
}

export async function settleOrder(
  pool: DbPool,
  config: AuthConfig,
  req: Request,
  orderIdRaw: unknown,
  input: SettleInput
): Promise<SettleResult> {
  const auth = req.auth!;
  const orderId = requireUuid(orderIdRaw, 'orderId');
  const key = resolveIdempotencyKey(input.idempotencyKey, req.get('Idempotency-Key'));
  const note = optionalText(input.note, 'note', 1000);
  const digest = payloadDigest({ orderId, note });

  return withTransaction(pool, async client => {
    const { order, company } = await lockFinanceOrder(client, auth, orderId, 'finance.reconcile');
    await lockIdempotencyKey(client, 'finance.settle', auth, key);
    const replay = await replayV1Idempotent<SettleResult>(client, 'finance.settle', auth, key, digest);
    if (replay) return markReplay(replay);

    if (order.status !== 'CONFIRMED' || !order.confirmed_at || !order.final_total_cents || order.final_total_cents <= 0) {
      throw conflict('order_not_settleable', 'Only a CONFIRMED order with a final total can be settled.');
    }
    const math = await computeFinanceMath(client, order.id);
    if (math.activeSettlement) {
      throw conflict('settlement_already_active', 'This order already has an ACTIVE settlement.');
    }
    const openReversal = await client.query(
      `SELECT 1 FROM finance_reversals
        WHERE order_id = $1 AND status IN ('PENDING', 'APPROVED') LIMIT 1`,
      [order.id]
    );
    if ((openReversal.rowCount ?? 0) > 0) {
      throw conflict('reversal_pending', 'A reversal request is pending for this order; resolve it before settling.');
    }
    const dispatched = await effectiveDispatchedQuantity(client, order.id);
    if (dispatched > 0) {
      throw conflict('order_has_dispatch', 'Goods have already been dispatched; the order cannot be settled again.');
    }
    if (math.coverageCents !== math.orderTotalCents) {
      throw conflict(
        'not_fully_covered',
        'Goods cash plus approved unapplied fees must equal the order total before settlement.',
        {
          orderTotalCents: math.orderTotalCents,
          effectiveGoodsCashCents: math.effectiveGoodsCashCents,
          approvedUnappliedFeesCents: math.approvedUnappliedFeesCents,
          coverageCents: math.coverageCents,
          outstandingCents: Math.max(0, math.orderTotalCents - math.coverageCents),
        }
      );
    }
    if (math.effectiveGoodsCashCents <= 0) {
      throw conflict(
        'goods_cash_required',
        'At least some effective goods cash must be recorded before settlement (fees alone cannot settle an order).'
      );
    }
    if (math.pendingOverpaymentCents < 0) {
      throw conflict('invalid_overpayment_state', 'Pending overpayment is negative; resolve the refund records first.');
    }
    const salesUserId = orderSalespersonId(order, company);
    if (!salesUserId) {
      throw conflict('sales_attribution_missing', 'The order has no salesperson attribution for the performance ledger.');
    }

    const reservationResult = await client.query<{ id: string; status: string }>(
      `SELECT id, status FROM order_reservations WHERE order_id = $1 FOR UPDATE`,
      [order.id]
    );
    const reservation = reservationResult.rows[0];
    if (!reservation) {
      throw conflict('reservation_missing', 'The confirmed order has no reservation to lock for fulfilment.');
    }
    if (reservation.status === 'RELEASED') {
      throw conflict('reservation_released', 'The stock reservation was released; the order cannot be settled.');
    }

    const seqResult = await client.query<{ next_seq: number }>(
      `SELECT (COALESCE(MAX(settlement_seq), 0) + 1)::int AS next_seq
         FROM order_settlements WHERE order_id = $1`,
      [order.id]
    );
    const settlementSeq = Number(seqResult.rows[0]?.next_seq ?? 1);
    const settlementId = randomUUID();
    const label = actorLabel(auth);
    const settled = await client.query<{ settled_at: Date }>(
      `INSERT INTO order_settlements
        (id, order_id, company_id, settlement_seq, order_total_cents, goods_cash_cents,
         approved_fee_cents, total_covered_cents, overpayment_pending_cents, status,
         settled_by_user_id, settled_by_label)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'ACTIVE', $10, $11)
       RETURNING settled_at`,
      [
        settlementId,
        order.id,
        company.id,
        settlementSeq,
        math.orderTotalCents,
        math.effectiveGoodsCashCents,
        math.approvedUnappliedFeesCents,
        math.effectiveGoodsCashCents + math.approvedUnappliedFeesCents,
        math.pendingOverpaymentCents,
        auth.user.id,
        label,
      ]
    );
    const settledAt = new Date(settled.rows[0]?.settled_at ?? new Date());

    const allocations = await client.query<{
      id: string;
      goods_amount_cents: string | number;
      overpayment_cents: string | number;
    }>(
      `SELECT id, goods_amount_cents, overpayment_cents
         FROM receipt_allocations
        WHERE order_id = $1 AND reversed_at IS NULL
        ORDER BY allocated_at ASC, id ASC
        FOR UPDATE`,
      [order.id]
    );
    for (const allocation of allocations.rows) {
      const goods = Number(allocation.goods_amount_cents);
      if (goods > 0) {
        await client.query(
          `INSERT INTO settlement_allocations (settlement_id, allocation_id, applied_goods_cents)
           VALUES ($1, $2, $3)`,
          [settlementId, allocation.id, goods]
        );
      }
      // Every active allocation (including pure overpayment ones) is marked as
      // included in the ACTIVE settlement so a receipt reversal is blocked
      // until the settlement itself is reversed.
      await client.query(
        `UPDATE receipt_allocations SET applied_settlement_id = $2 WHERE id = $1`,
        [allocation.id, settlementId]
      );
    }

    const fees = await client.query<{ id: string; amount_cents: string | number }>(
      `SELECT id, amount_cents FROM fee_approvals
        WHERE order_id = $1 AND status = 'APPROVED' AND applied_settlement_id IS NULL
        ORDER BY requested_at ASC, id ASC
        FOR UPDATE`,
      [order.id]
    );
    const appliedFeeIds: string[] = [];
    for (const fee of fees.rows) {
      const amount = Number(fee.amount_cents);
      await client.query(
        `INSERT INTO settlement_fee_applications (settlement_id, fee_approval_id, applied_cents)
         VALUES ($1, $2, $3)`,
        [settlementId, fee.id, amount]
      );
      await client.query(
        `UPDATE fee_approvals
            SET applied_settlement_id = $2, applied_at = now(), updated_at = now()
          WHERE id = $1`,
        [fee.id, settlementId]
      );
      appliedFeeIds.push(fee.id);
    }

    // --- Ledgers: purchase = order total; performance = goods cash only ----
    const purchaseLedgerId = randomUUID();
    await client.query(
      `INSERT INTO purchase_ledger
        (id, company_id, order_id, entry_kind, amount_cents, effective_at,
         source_type, source_id, sales_user_id, note, created_by_user_id)
       VALUES ($1, $2, $3, 'ORDER_PURCHASE', $4, $5, 'ORDER_SETTLEMENT', $6, $7, $8, $9)`,
      [
        purchaseLedgerId,
        company.id,
        order.id,
        math.orderTotalCents,
        settledAt,
        settlementId,
        salesUserId,
        note ?? `Settlement #${settlementSeq}`,
        auth.user.id,
      ]
    );
    const performanceLedgerId = randomUUID();
    await client.query(
      `INSERT INTO sales_performance_ledger
        (id, sales_user_id, company_id, order_id, entry_kind, amount_cents, effective_at,
         source_type, source_id, note, created_by_user_id)
       VALUES ($1, $2, $3, $4, 'ORDER_NET_RECEIPT', $5, $6, 'ORDER_SETTLEMENT', $7, $8, $9)`,
      [
        performanceLedgerId,
        salesUserId,
        company.id,
        order.id,
        math.effectiveGoodsCashCents,
        settledAt,
        settlementId,
        note ?? `Settlement #${settlementSeq}`,
        auth.user.id,
      ]
    );

    const tier = await recalculateCompanyTier(client, {
      companyId: company.id,
      changeReason: 'PURCHASE_PROMOTION',
      actorId: auth.user.id,
      actorLabel: label,
      note: `Settlement ${settlementId} (order ${order.order_no})`,
    });

    // --- Order dimensions + reservation fulfilment lock --------------------
    const refreshed = await refreshOrderFinancialState(client, order.id);
    await client.query(
      `UPDATE orders
          SET inventory_state = 'FULFILLMENT_LOCKED',
              fulfillment_state = 'READY',
              updated_at = now()
        WHERE id = $1`,
      [order.id]
    );
    await client.query(
      `UPDATE order_reservations
          SET fulfillment_locked_at = now(),
              fulfillment_lock_settlement_id = $2,
              updated_at = now()
        WHERE id = $1`,
      [reservation.id, settlementId]
    );

    // --- Events / outbox / audit -------------------------------------------
    await insertFinanceEvent(client, {
      orderId: order.id,
      companyId: company.id,
      eventType: 'SETTLEMENT_EXECUTED',
      fromFinancialState: refreshed.from,
      toFinancialState: refreshed.to,
      amountCents: math.orderTotalCents,
      details: {
        settlementId,
        settlementSeq,
        orderTotalCents: math.orderTotalCents,
        goodsCashCents: math.effectiveGoodsCashCents,
        approvedFeeCents: math.approvedUnappliedFeesCents,
        overpaymentPendingCents: math.pendingOverpaymentCents,
        salesUserId,
        appliedFeeIds,
        note: note ?? null,
      },
      actorId: auth.user.id,
      actorLabel: label,
      sourceType: 'ORDER_SETTLEMENT',
      sourceId: settlementId,
    });
    if (math.pendingOverpaymentCents > 0 && !(await hasOutboxEvent(client, order.id, 'OVERPAYMENT_RECORDED'))) {
      await insertFinanceEvent(client, {
        orderId: order.id,
        companyId: company.id,
        eventType: 'OVERPAYMENT_DETECTED',
        fromFinancialState: refreshed.to,
        toFinancialState: refreshed.to,
        amountCents: math.pendingOverpaymentCents,
        details: { settlementId, source: 'settlement' },
        actorId: auth.user.id,
        actorLabel: label,
        sourceType: 'ORDER_SETTLEMENT',
        sourceId: settlementId,
      });
    }

    await emitOutbox(client, {
      eventType: 'ORDER_SETTLED',
      aggregateType: 'order_settlement',
      aggregateId: settlementId,
      orderId: order.id,
      companyId: company.id,
      customer: { inApp: true },
      recipients: { admins: true, currentSales: true, customerCompany: true },
      data: {
        orderId: order.id,
        orderNo: order.order_no,
        customerName: company.short_name,
        amountUsd: usd(math.orderTotalCents),
      },
      dedupeSeed: `settle:${order.id}:${settlementSeq}`,
    });
    if (math.pendingOverpaymentCents > 0 && !(await hasOutboxEvent(client, order.id, 'OVERPAYMENT_RECORDED'))) {
      await emitOutbox(client, {
        eventType: 'OVERPAYMENT_RECORDED',
        aggregateType: 'order_settlement',
        aggregateId: settlementId,
        orderId: order.id,
        companyId: company.id,
        data: {
          orderId: order.id,
          orderNo: order.order_no,
          customerName: company.short_name,
          amountUsd: usd(math.pendingOverpaymentCents),
        },
        dedupeSeed: `overpayment:settlement:${settlementId}`,
      });
    }

    await auditFinance(client, req, {
      action: 'FINANCE_SETTLEMENT_EXECUTED',
      targetType: 'order_settlement',
      targetId: settlementId,
      details: {
        orderId: order.id,
        orderNo: order.order_no,
        settlementSeq,
        orderTotalCents: math.orderTotalCents,
        goodsCashCents: math.effectiveGoodsCashCents,
        approvedFeeCents: math.approvedUnappliedFeesCents,
        overpaymentPendingCents: math.pendingOverpaymentCents,
        salesUserId,
        appliedFeeIds,
        purchaseLedgerId,
        performanceLedgerId,
        tierChanged: tier.changed,
        note: note ?? null,
      },
      reason: note,
      beforeData: {
        financialState: refreshed.from,
        inventoryState: order.inventory_state,
        fulfillmentState: order.fulfillment_state,
      },
      afterData: {
        financialState: refreshed.to,
        inventoryState: 'FULFILLMENT_LOCKED',
        fulfillmentState: 'READY',
        reservationId: reservation.id,
      },
    });

    const settlement = await loadSettlementDto(client, settlementId);
    const updatedOrder = await client.query<Record<string, unknown>>(
      'SELECT financial_state, risk_state, status FROM orders WHERE id = $1',
      [order.id]
    );
    const orderDto = orderSummaryDto(
      {
        ...order,
        financial_state: String(updatedOrder.rows[0]?.financial_state ?? refreshed.to),
        risk_state: String(updatedOrder.rows[0]?.risk_state ?? order.risk_state),
        status: String(updatedOrder.rows[0]?.status ?? order.status),
      },
      company
    );
    const purchaseRow = await client.query<Record<string, unknown>>(
      `SELECT l.*, u.name AS sales_user_name FROM purchase_ledger l
         LEFT JOIN internal_users u ON u.id = l.sales_user_id WHERE l.id = $1`,
      [purchaseLedgerId]
    );
    const performanceRow = await client.query<Record<string, unknown>>(
      `SELECT l.*, u.name AS sales_user_name FROM sales_performance_ledger l
         LEFT JOIN internal_users u ON u.id = l.sales_user_id WHERE l.id = $1`,
      [performanceLedgerId]
    );
    const result: SettleResult = {
      settlement,
      order: orderDto,
      ledgers: {
        purchase: mapLedgerRow(purchaseRow.rows[0]),
        performance: mapLedgerRow(performanceRow.rows[0]),
      },
      tier,
      financialState: refreshed.to,
      idempotentReplay: false,
    };
    await storeV1Idempotent(client, 'finance.settle', auth, key, digest, { type: 'order_settlement', id: settlementId }, result);
    return result;
  });
}

// ---------------------------------------------------------------------------
// Settlement reads
// ---------------------------------------------------------------------------

export interface SettlementListQuery {
  orderId?: string;
  companyId?: string;
  status?: string;
  from?: string;
  to?: string;
  limit?: string;
  offset?: string;
}

export async function listSettlements(
  pool: DbPool,
  auth: AuthContext,
  query: SettlementListQuery
): Promise<{ settlements: SettlementDto[]; total: number }> {
  const { limit, offset } = parseLimitOffset(query.limit, query.offset);
  const params: unknown[] = [];
  const where: string[] = [];
  if (query.orderId) {
    const locked = await loadFinanceOrderForRead(pool, auth, query.orderId);
    params.push(locked.order.id);
    where.push(`s.order_id = $${params.length}`);
  }
  if (query.companyId) {
    const companyId = requireUuid(query.companyId, 'companyId');
    await assertCompanyScope(pool, auth, companyId);
    params.push(companyId);
    where.push(`s.company_id = $${params.length}`);
  } else {
    const scope = await resolveCompanyScope(pool, auth);
    where.push(scopeSql(scope, 's.company_id', params));
  }
  if (query.status) {
    if (query.status !== 'ACTIVE' && query.status !== 'REVERSED') {
      throw invalid('status must be ACTIVE or REVERSED.');
    }
    params.push(query.status);
    where.push(`s.status = $${params.length}`);
  }
  const range = optionalDateRange(query.from, query.to);
  if (range.from) {
    params.push(range.from);
    where.push(`s.settled_at >= $${params.length}`);
  }
  if (range.toExclusive) {
    params.push(range.toExclusive);
    where.push(`s.settled_at < $${params.length}`);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const total = await pool.query<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM order_settlements s ${whereSql}`,
    params
  );
  const rows = await pool.query<Record<string, unknown>>(
    `${SETTLEMENT_SELECT} ${whereSql} ORDER BY s.settled_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, limit, offset]
  );
  return { settlements: rows.rows.map(mapSettlementRow), total: Number(total.rows[0]?.count ?? '0') };
}

export async function getSettlement(
  pool: DbPool,
  auth: AuthContext,
  idRaw: unknown
): Promise<SettlementDto> {
  const id = requireUuid(idRaw, 'settlementId');
  const result = await pool.query<Record<string, unknown>>(`${SETTLEMENT_SELECT} WHERE s.id = $1`, [id]);
  const row = result.rows[0];
  if (!row) throw notFound('Settlement not found.');
  if (!hasAllOrderScope(auth) && String(row.assigned_sales_user_id ?? '') !== auth.user.id) {
    throw notFound('Settlement not found.');
  }
  return mapSettlementRow(row);
}
