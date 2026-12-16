/**
 * P23 · Customer-visible payment/finance DTO (`GET /api/customer/orders/:id/finance`).
 *
 * Public projection only: amounts owed/paid/refunded and the customer's own
 * payment/refund records. Bank references, voucher metadata/storage keys,
 * internal notes, approval/step-up data, spot checks, anomalies and freeze
 * reasons are NEVER returned. Tenant isolation comes from the session company;
 * a foreign order is a 404.
 */
import type { DbPool } from '../db/pool.js';
import { withTransaction } from '../db/transaction.js';
import { HttpError } from '../http/errors.js';
import { assertCurrentSession } from '../orders/access.js';
import type { AuthContext } from '../auth/types.js';
import { notFound, requireUuid, toIso } from './shared.js';
import { computeFinanceMath } from './core.js';

export type CustomerPaymentStatus =
  | 'UNPAID'
  | 'PARTIALLY_PAID'
  | 'PAID'
  | 'SETTLED'
  | 'OVERPAID'
  | 'REFUNDED'
  | 'PROCESSING';

export interface CustomerPaymentRecordDto {
  id: string;
  receivedAt: string;
  amountCents: number;
  goodsAmountCents: number;
  overpaymentCents: number;
  status: 'ACTIVE' | 'REVERSED';
  reversedAt: string | null;
}

export interface CustomerRefundRecordDto {
  id: string;
  refundKind: 'GOODS' | 'OVERPAYMENT';
  amountCents: number;
  paidAt: string;
}

export interface CustomerOrderFinanceDto {
  orderId: string;
  orderNo: string;
  orderTotalCents: number;
  paidCents: number;
  outstandingCents: number;
  overpaymentCents: number;
  refundedGoodsCents: number;
  refundedOverpaymentCents: number;
  paymentStatus: CustomerPaymentStatus;
  payments: CustomerPaymentRecordDto[];
  refunds: CustomerRefundRecordDto[];
}

export async function getCustomerOrderFinance(
  pool: DbPool,
  auth: AuthContext,
  orderIdRaw: unknown
): Promise<{ finance: CustomerOrderFinanceDto }> {
  if (auth.user.type !== 'customer' || !auth.user.companyId) {
    throw new HttpError(403, 'forbidden', 'This resource is not available for your account type.');
  }
  const orderId = requireUuid(orderIdRaw, 'orderId');
  const companyId = auth.user.companyId;

  return withTransaction(pool, async client => {
    // Revalidate the customer session, account and company status in-DB.
    await assertCurrentSession(client, auth);
    const orderResult = await client.query<{
      id: string;
      order_no: string;
      final_total_cents: string | number | null;
      financial_state: string;
      confirmed_at: Date | null;
    }>(
      `SELECT id, order_no, final_total_cents, financial_state, confirmed_at
         FROM orders WHERE id = $1 AND company_id = $2`,
      [orderId, companyId]
    );
    const order = orderResult.rows[0];
    if (!order || !order.confirmed_at || order.final_total_cents === null) {
      // Foreign or unconfirmed/not-yet-payable order: do not disclose existence.
      throw notFound('Order not found.');
    }

    const math = await computeFinanceMath(client, orderId);
    const paymentsResult = await client.query<{
      id: string;
      received_at: Date;
      amount_cents: string | number;
      goods_amount_cents: string | number | null;
      overpayment_cents: string | number | null;
      status: string;
      reversed_at: Date | null;
    }>(
      `SELECT r.id, r.received_at, r.amount_cents, r.status, r.reversed_at,
              a.goods_amount_cents, a.overpayment_cents
         FROM receipts r
         LEFT JOIN receipt_allocations a ON a.receipt_id = r.id
        WHERE r.order_id = $1
        ORDER BY r.received_at ASC, r.recorded_at ASC`,
      [orderId]
    );
    const refundsResult = await client.query<{
      id: string;
      refund_kind: string;
      amount_cents: string | number;
      paid_at: Date;
    }>(
      `SELECT re.id, re.refund_kind, re.amount_cents, re.paid_at
         FROM refund_executions re
        WHERE re.order_id = $1
        ORDER BY re.paid_at ASC, re.recorded_at ASC`,
      [orderId]
    );

    const payments: CustomerPaymentRecordDto[] = paymentsResult.rows.map(row => ({
      id: row.id,
      receivedAt: toIso(row.received_at) ?? '',
      amountCents: Number(row.amount_cents),
      goodsAmountCents: Number(row.goods_amount_cents ?? 0),
      overpaymentCents: Number(row.overpayment_cents ?? 0),
      status: row.status === 'REVERSED' ? 'REVERSED' : 'ACTIVE',
      reversedAt: toIso(row.reversed_at),
    }));
    const refunds: CustomerRefundRecordDto[] = refundsResult.rows.map(row => ({
      id: row.id,
      refundKind: row.refund_kind === 'OVERPAYMENT' ? 'OVERPAYMENT' : 'GOODS',
      amountCents: Number(row.amount_cents),
      paidAt: toIso(row.paid_at) ?? '',
    }));

    let paymentStatus: CustomerPaymentStatus;
    if (math.hasApprovedRefund) {
      paymentStatus = 'PROCESSING';
    } else if (math.activeSettlement) {
      if (math.pendingOverpaymentCents > 0) paymentStatus = 'OVERPAID';
      else if (math.refundedGoodsAfterSettlementCents > 0) paymentStatus = 'REFUNDED';
      else paymentStatus = 'SETTLED';
    } else if (order.financial_state === 'REVERSED') {
      paymentStatus = 'PROCESSING';
    } else if (math.coverageCents <= 0) {
      paymentStatus = 'UNPAID';
    } else if (math.coverageCents < math.orderTotalCents) {
      paymentStatus = 'PARTIALLY_PAID';
    } else {
      paymentStatus = 'PAID';
    }

    const paidCents = math.effectiveGoodsCashCents + math.pendingOverpaymentCents;
    const outstandingCents = math.activeSettlement
      ? 0
      : Math.max(0, math.orderTotalCents - math.coverageCents);

    return {
      finance: {
        orderId: order.id,
        orderNo: order.order_no,
        orderTotalCents: math.orderTotalCents,
        paidCents,
        outstandingCents,
        overpaymentCents: math.pendingOverpaymentCents,
        refundedGoodsCents: math.refundedGoodsCents,
        refundedOverpaymentCents: math.refundedOverpaymentCents,
        paymentStatus,
        payments,
        refunds,
      },
    };
  });
}
