/**
 * Finance core: recomputed money math, financial/risk state derivation,
 * anomaly + risk-freeze creation/release and customer-tier recalculation.
 *
 * Every value is recomputed under the order row lock from the append-only /
 * status-tracked source rows (receipt_allocations, refund_executions,
 * fee_approvals, order_settlements); nothing is cached on the order except the
 * derived `orders.financial_state` / `orders.risk_state` dimensions.
 */
import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { HttpError } from '../http/errors.js';
import { formatDateOnly } from './shared.js';

export type FinancialState =
  | 'UNPAID'
  | 'PARTIALLY_PAID'
  | 'PAID_PENDING_RECONCILE'
  | 'SETTLED'
  | 'OVERPAID_PENDING_REFUND'
  | 'REFUND_PENDING'
  | 'PARTIALLY_REFUNDED'
  | 'FULLY_REFUNDED'
  | 'REVERSED';

export interface ActiveSettlement {
  id: string;
  settlement_seq: number;
  order_total_cents: number;
  goods_cash_cents: number;
  approved_fee_cents: number;
  overpayment_pending_cents: number;
  settled_at: Date;
}

export interface FinanceMath {
  orderTotalCents: number;
  allocGoodsCents: number;
  allocOverpaymentCents: number;
  effectiveGoodsCashCents: number;
  pendingOverpaymentCents: number;
  approvedUnappliedFeesCents: number;
  coverageCents: number;
  refundedGoodsCents: number;
  refundedOverpaymentCents: number;
  refundedGoodsAfterSettlementCents: number;
  hasApprovedRefund: boolean;
  hasPendingRefund: boolean;
  activeSettlement: ActiveSettlement | null;
}

interface MathQueryRow {
  order_total_cents: string | number | null;
  alloc_goods: string | number;
  alloc_overpay: string | number;
  refunded_goods: string | number;
  refunded_overpay: string | number;
  approved_unapplied_fees: string | number;
  has_approved_refund: boolean;
  has_pending_refund: boolean;
}

function toInt(value: string | number | null | undefined): number {
  if (value === null || value === undefined) return 0;
  return Number(value);
}

/** Recomputes every finance quantity from the source rows for one order. */
export async function computeFinanceMath(
  client: Pick<PoolClient, 'query'>,
  orderId: string
): Promise<FinanceMath> {
  const orderResult = await client.query<{ final_total_cents: string | number | null }>(
    'SELECT final_total_cents FROM orders WHERE id = $1',
    [orderId]
  );
  const orderTotalCents = toInt(orderResult.rows[0]?.final_total_cents);

  const result = await client.query<MathQueryRow>(
    `SELECT
       COALESCE((SELECT SUM(a.goods_amount_cents) FROM receipt_allocations a
                  WHERE a.order_id = $1 AND a.reversed_at IS NULL), 0) AS alloc_goods,
       COALESCE((SELECT SUM(a.overpayment_cents) FROM receipt_allocations a
                  WHERE a.order_id = $1 AND a.reversed_at IS NULL), 0) AS alloc_overpay,
       COALESCE((SELECT SUM(re.amount_cents) FROM refund_executions re
                  WHERE re.order_id = $1 AND re.refund_kind = 'GOODS'), 0) AS refunded_goods,
       COALESCE((SELECT SUM(re.amount_cents) FROM refund_executions re
                  WHERE re.order_id = $1 AND re.refund_kind = 'OVERPAYMENT'), 0) AS refunded_overpay,
       COALESCE((SELECT SUM(f.amount_cents) FROM fee_approvals f
                  WHERE f.order_id = $1 AND f.status = 'APPROVED'
                    AND f.applied_settlement_id IS NULL), 0) AS approved_unapplied_fees,
       EXISTS (SELECT 1 FROM refund_requests rr
                WHERE rr.order_id = $1 AND rr.status = 'APPROVED') AS has_approved_refund,
       EXISTS (SELECT 1 FROM refund_requests rr
                WHERE rr.order_id = $1 AND rr.status = 'PENDING') AS has_pending_refund`,
    [orderId]
  );
  const row = result.rows[0];
  const settlementResult = await client.query<{
    id: string;
    settlement_seq: number;
    order_total_cents: string | number;
    goods_cash_cents: string | number;
    approved_fee_cents: string | number;
    overpayment_pending_cents: string | number;
    settled_at: Date;
  }>(
    `SELECT id, settlement_seq, order_total_cents, goods_cash_cents,
            approved_fee_cents, overpayment_pending_cents, settled_at
       FROM order_settlements
      WHERE order_id = $1 AND status = 'ACTIVE'`,
    [orderId]
  );
  const settlementRaw = settlementResult.rows[0];
  const activeSettlement: ActiveSettlement | null = settlementRaw
    ? {
        id: settlementRaw.id,
        settlement_seq: Number(settlementRaw.settlement_seq),
        order_total_cents: toInt(settlementRaw.order_total_cents),
        goods_cash_cents: toInt(settlementRaw.goods_cash_cents),
        approved_fee_cents: toInt(settlementRaw.approved_fee_cents),
        overpayment_pending_cents: toInt(settlementRaw.overpayment_pending_cents),
        settled_at: new Date(settlementRaw.settled_at),
      }
    : null;

  let refundedGoodsAfterSettlementCents = 0;
  if (activeSettlement) {
    const after = await client.query<{ total: string | number }>(
      `SELECT COALESCE(SUM(re.amount_cents), 0) AS total
         FROM refund_executions re
         JOIN refund_requests rr ON rr.id = re.refund_request_id
        WHERE re.order_id = $1
          AND re.refund_kind = 'GOODS'
          AND re.recorded_at >= $2`,
      [orderId, activeSettlement.settled_at]
    );
    refundedGoodsAfterSettlementCents = toInt(after.rows[0]?.total);
  }

  const allocGoodsCents = toInt(row?.alloc_goods);
  const allocOverpaymentCents = toInt(row?.alloc_overpay);
  const refundedGoodsCents = toInt(row?.refunded_goods);
  const refundedOverpaymentCents = toInt(row?.refunded_overpay);
  const approvedUnappliedFeesCents = toInt(row?.approved_unapplied_fees);
  const effectiveGoodsCashCents = allocGoodsCents - refundedGoodsCents;
  const pendingOverpaymentCents = allocOverpaymentCents - refundedOverpaymentCents;
  const coverageCents = effectiveGoodsCashCents + approvedUnappliedFeesCents;

  return {
    orderTotalCents,
    allocGoodsCents,
    allocOverpaymentCents,
    effectiveGoodsCashCents,
    pendingOverpaymentCents,
    approvedUnappliedFeesCents,
    coverageCents,
    refundedGoodsCents,
    refundedOverpaymentCents,
    refundedGoodsAfterSettlementCents,
    hasApprovedRefund: row?.has_approved_refund === true,
    hasPendingRefund: row?.has_pending_refund === true,
    activeSettlement,
  };
}

/**
 * §8.3 priority: REFUND_PENDING > (ACTIVE settlement → OVERPAID_PENDING_REFUND /
 * PARTIALLY_REFUNDED / FULLY_REFUNDED / SETTLED) > coverage classification.
 */
export function deriveFinancialState(math: FinanceMath): FinancialState {
  if (math.hasApprovedRefund) return 'REFUND_PENDING';
  if (math.activeSettlement) {
    if (math.pendingOverpaymentCents > 0) return 'OVERPAID_PENDING_REFUND';
    if (
      math.activeSettlement.goods_cash_cents > 0 &&
      math.refundedGoodsAfterSettlementCents >= math.activeSettlement.goods_cash_cents
    ) {
      return 'FULLY_REFUNDED';
    }
    if (math.refundedGoodsAfterSettlementCents > 0) return 'PARTIALLY_REFUNDED';
    return 'SETTLED';
  }
  if (math.coverageCents <= 0) return 'UNPAID';
  if (math.coverageCents < math.orderTotalCents) return 'PARTIALLY_PAID';
  return 'PAID_PENDING_RECONCILE';
}

export interface RefreshStateResult {
  from: string;
  to: string;
  changed: boolean;
  math: FinanceMath;
}

/**
 * Recomputes and persists `orders.financial_state` under the order lock.
 * `overrideState` is used only for the immediate post-reversal REVERSED state;
 * later finance actions recompute by the §8.3 rules.
 */
export async function refreshOrderFinancialState(
  client: PoolClient,
  orderId: string,
  options: { overrideState?: FinancialState } = {}
): Promise<RefreshStateResult> {
  const orderResult = await client.query<{ financial_state: string }>(
    'SELECT financial_state FROM orders WHERE id = $1 FOR UPDATE',
    [orderId]
  );
  const current = orderResult.rows[0]?.financial_state;
  if (!current) throw new HttpError(404, 'not_found', 'Order not found.');
  const math = await computeFinanceMath(client, orderId);
  const target: FinancialState = options.overrideState ?? deriveFinancialState(math);
  if (target !== current) {
    await client.query(
      `UPDATE orders
          SET financial_state = $2,
              financial_state_updated_at = now(),
              updated_at = now()
        WHERE id = $1`,
      [orderId, target]
    );
  }
  return { from: current, to: target, changed: target !== current, math };
}

/** Effective dispatched quantity = DISPATCH − CORRECTION_REVERSE (013 ledger). */
export async function effectiveDispatchedQuantity(
  client: Pick<PoolClient, 'query'>,
  orderId: string
): Promise<number> {
  const result = await client.query<{ total: string | number }>(
    `SELECT COALESCE(SUM(CASE WHEN dl.action = 'DISPATCH' THEN dl.quantity ELSE -dl.quantity END), 0) AS total
       FROM shipment_dispatch_ledger dl
      WHERE dl.order_id = $1`,
    [orderId]
  );
  return toInt(result.rows[0]?.total);
}

export async function lockOrderRow(
  client: PoolClient,
  orderId: string
): Promise<{
  id: string;
  status: string;
  financial_state: string;
  risk_state: string;
  inventory_state: string;
  fulfillment_state: string;
  final_total_cents: number;
  confirmed_at: Date | null;
  company_id: string;
}> {
  const result = await client.query<{
    id: string;
    status: string;
    financial_state: string;
    risk_state: string;
    inventory_state: string;
    fulfillment_state: string;
    final_total_cents: string | number | null;
    confirmed_at: Date | null;
    company_id: string;
  }>(
    `SELECT id, status, financial_state, risk_state, inventory_state,
            fulfillment_state, final_total_cents, confirmed_at, company_id
       FROM orders WHERE id = $1 FOR UPDATE`,
    [orderId]
  );
  const row = result.rows[0];
  if (!row) throw new HttpError(404, 'not_found', 'Order not found.');
  return {
    ...row,
    final_total_cents: toInt(row.final_total_cents),
  };
}

// ---------------------------------------------------------------------------
// Anomalies and risk freezes
// ---------------------------------------------------------------------------

export type AnomalySource = 'REVIEW' | 'REVERSAL' | 'MANUAL' | 'FROZEN_DISPATCH' | 'REFUND';
export type AnomalySeverity = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
export type FreezeType = 'FINANCE_ANOMALY' | 'REFUND_AFTER_SETTLEMENT' | 'SECURITY' | 'OTHER';

export interface EnsureAnomalyInput {
  orderId: string;
  companyId: string;
  sourceType: AnomalySource;
  sourceId?: string | null;
  severity: AnomalySeverity;
  title: string;
  description: string;
  actorId: string | null;
  actorLabel: string;
  freezeType: FreezeType;
  freezeReason: string;
}

export interface EnsureAnomalyResult {
  anomalyId: string | null;
  anomalyCreated: boolean;
  freezeId: string | null;
  freezeCreated: boolean;
  riskState: { from: string; to: string };
}

interface OrderRiskRow {
  risk_state: string;
}

export interface EnsureFreezeInput {
  orderId: string;
  companyId: string;
  freezeType: FreezeType;
  reason: string;
  anomalyId?: string | null;
  actorId: string | null;
  actorLabel: string;
}

export interface EnsureFreezeResult {
  freezeId: string;
  freezeCreated: boolean;
  riskState: { from: string; to: string };
}

/**
 * Creates one ACTIVE freeze per (order, type) and sets `orders.risk_state`
 * to FROZEN. Caller must already hold the order row lock.
 */
export async function ensureRiskFreeze(
  client: PoolClient,
  input: EnsureFreezeInput
): Promise<EnsureFreezeResult> {
  const orderRow = await client.query<OrderRiskRow>(
    'SELECT risk_state FROM orders WHERE id = $1 FOR UPDATE',
    [input.orderId]
  );
  const riskFrom = orderRow.rows[0]?.risk_state ?? 'NORMAL';
  let freezeId: string;
  let freezeCreated = false;
  const activeFreeze = await client.query<{ id: string }>(
    `SELECT id FROM order_risk_freezes
      WHERE order_id = $1 AND freeze_type = $2 AND status = 'ACTIVE'`,
    [input.orderId, input.freezeType]
  );
  if (activeFreeze.rows[0]) {
    freezeId = activeFreeze.rows[0].id;
  } else {
    freezeId = randomUUID();
    freezeCreated = true;
    await client.query(
      `INSERT INTO order_risk_freezes
        (id, order_id, company_id, freeze_type, status, reason, anomaly_id,
         created_by_user_id, created_by_label)
       VALUES ($1, $2, $3, $4, 'ACTIVE', $5, $6, $7, $8)`,
      [
        freezeId,
        input.orderId,
        input.companyId,
        input.freezeType,
        input.reason,
        input.anomalyId ?? null,
        input.actorId,
        input.actorLabel,
      ]
    );
  }
  let riskTo = riskFrom;
  if (riskFrom !== 'FROZEN') {
    await client.query(
      `UPDATE orders SET risk_state = 'FROZEN', updated_at = now() WHERE id = $1`,
      [input.orderId]
    );
    riskTo = 'FROZEN';
  }
  return { freezeId, freezeCreated, riskState: { from: riskFrom, to: riskTo } };
}

/**
 * Ensures at most one OPEN anomaly per order (012 unique index), creates the
 * matching ACTIVE freeze (one per order+type) and sets `orders.risk_state`.
 * Caller must already hold the order row lock and writes events/outbox/audit.
 */
export async function ensureAnomalyAndFreeze(
  client: PoolClient,
  input: EnsureAnomalyInput
): Promise<EnsureAnomalyResult> {
  const orderRow = await client.query<OrderRiskRow>(
    'SELECT risk_state FROM orders WHERE id = $1 FOR UPDATE',
    [input.orderId]
  );
  const riskFrom = orderRow.rows[0]?.risk_state ?? 'NORMAL';

  let anomalyId: string | null = null;
  let anomalyCreated = false;
  const openAnomaly = await client.query<{ id: string }>(
    `SELECT id FROM finance_anomalies
      WHERE order_id = $1 AND status IN ('OPEN', 'INVESTIGATING')`,
    [input.orderId]
  );
  if (openAnomaly.rows[0]) {
    anomalyId = openAnomaly.rows[0].id;
  } else {
    anomalyId = randomUUID();
    anomalyCreated = true;
    await client.query(
      `INSERT INTO finance_anomalies
        (id, order_id, company_id, source_type, source_id, severity, status, title,
         description, detected_by_user_id, detected_by_label)
       VALUES ($1, $2, $3, $4, $5, $6, 'OPEN', $7, $8, $9, $10)`,
      [
        anomalyId,
        input.orderId,
        input.companyId,
        input.sourceType,
        input.sourceId ?? null,
        input.severity,
        input.title,
        input.description,
        input.actorId,
        input.actorLabel,
      ]
    );
  }

  const freeze = await ensureRiskFreeze(client, {
    orderId: input.orderId,
    companyId: input.companyId,
    freezeType: input.freezeType,
    reason: input.freezeReason,
    anomalyId: input.freezeType === 'FINANCE_ANOMALY' ? anomalyId : null,
    actorId: input.actorId,
    actorLabel: input.actorLabel,
  });
  return {
    anomalyId,
    anomalyCreated,
    freezeId: freeze.freezeId,
    freezeCreated: freeze.freezeCreated,
    riskState: { from: riskFrom, to: freeze.riskState.to },
  };
}

/** Releases one ACTIVE freeze and recomputes `orders.risk_state`. */
export async function releaseFreeze(
  client: PoolClient,
  freezeId: string,
  input: { actorId: string | null; actorLabel: string; note: string }
): Promise<{ orderId: string; companyId: string; freezeType: string; riskState: { from: string; to: string } }> {
  const freeze = await client.query<{
    id: string;
    order_id: string;
    company_id: string;
    freeze_type: string;
    status: string;
  }>(
    `SELECT id, order_id, company_id, freeze_type, status
       FROM order_risk_freezes WHERE id = $1 FOR UPDATE`,
    [freezeId]
  );
  const row = freeze.rows[0];
  if (!row) throw new HttpError(404, 'not_found', 'Risk freeze not found.');
  if (row.status !== 'ACTIVE') {
    throw new HttpError(409, 'freeze_not_active', 'This risk freeze is no longer active.');
  }
  // Lock the order before changing the freeze status (company -> order order).
  const orderRow = await client.query<{ risk_state: string }>(
    'SELECT risk_state FROM orders WHERE id = $1 FOR UPDATE',
    [row.order_id]
  );
  const riskFrom = orderRow.rows[0]?.risk_state ?? 'NORMAL';
  await client.query(
    `UPDATE order_risk_freezes
        SET status = 'RELEASED', released_by_user_id = $2, released_by_label = $3,
            released_at = now(), release_note = $4
      WHERE id = $1 AND status = 'ACTIVE'`,
    [freezeId, input.actorId, input.actorLabel, input.note]
  );
  const remaining = await client.query<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM order_risk_freezes
      WHERE order_id = $1 AND status = 'ACTIVE'`,
    [row.order_id]
  );
  const riskTo = Number(remaining.rows[0]?.count ?? '0') > 0 ? 'FROZEN' : 'NORMAL';
  if (riskTo !== riskFrom) {
    await client.query(
      `UPDATE orders SET risk_state = $2, updated_at = now() WHERE id = $1`,
      [row.order_id, riskTo]
    );
  }
  return {
    orderId: row.order_id,
    companyId: row.company_id,
    freezeType: row.freeze_type,
    riskState: { from: riskFrom, to: riskTo },
  };
}

// ---------------------------------------------------------------------------
// Customer tier recalculation (011 customer_tiers / customer_tier_history)
// ---------------------------------------------------------------------------

export type TierChangeReason =
  | 'INITIAL'
  | 'PURCHASE_PROMOTION'
  | 'NO_PURCHASE_DOWNGRADE'
  | 'TIER_DISABLED_MIGRATION'
  | 'REFUND_RECALC'
  | 'ADMIN_CORRECTION';

interface TierRow {
  id: string;
  code: string;
  min_purchase_cents: number;
  sort_order: number;
  active: boolean;
  replaced_by_tier_id: string | null;
}

interface TierWithReplacement extends TierRow {
  replaced_by: string | null;
}

export interface RecalculateTierInput {
  companyId: string;
  changeReason: TierChangeReason;
  actorId: string | null;
  actorLabel: string;
  note: string;
}

export interface RecalculateTierResult {
  changed: boolean;
  previousTierId: string | null;
  newTierId: string | null;
  changeReason: TierChangeReason | null;
  purchaseCents: number;
  windowStart: string;
  windowEnd: string;
}

async function pricingThreshold(
  client: Pick<PoolClient, 'query'>,
  key: string,
  fallback: number
): Promise<number> {
  const result = await client.query<{ value: unknown }>(
    `SELECT value FROM threshold_settings WHERE category = 'PRICING' AND threshold_key = $1`,
    [key]
  );
  const raw = result.rows[0]?.value;
  const parsed =
    typeof raw === 'number'
      ? raw
      : typeof raw === 'string'
        ? Number(raw)
        : typeof raw === 'object' && raw !== null && 'value' in (raw as Record<string, unknown>)
          ? Number((raw as Record<string, unknown>).value)
          : NaN;
  if (Number.isFinite(parsed) && parsed > 0) return Math.floor(parsed);
  return fallback;
}

function tierIsLower(a: TierRow, b: TierRow): boolean {
  if (a.min_purchase_cents !== b.min_purchase_cents) {
    return a.min_purchase_cents < b.min_purchase_cents;
  }
  return a.sort_order < b.sort_order;
}

function tierIsHigher(a: TierRow, b: TierRow): boolean {
  return tierIsLower(b, a);
}

/**
 * Recalculates a customer's tier from the rolling `purchase_ledger` window:
 *  - effective purchase = SUM(amount_cents) inside `tier_purchase_window_months`
 *    (refund/reversal negative rows reduce it; each is uniquely sourced so a
 *    refund can never be deducted twice);
 *  - promotion to the highest active tier whose threshold is met;
 *  - existing tiers are kept when the rolling purchase drops (R04-Q03), and
 *    are only downgraded one step when there was no purchase for
 *    `tier_downgrade_no_purchase_months` and `tier_downgrade_interval_months`
 *    has elapsed since the previous downgrade (LEGACY-VERIFY defaults:
 *    18/12 months, read from `threshold_settings`).
 */
export async function recalculateCompanyTier(
  client: PoolClient,
  input: RecalculateTierInput
): Promise<RecalculateTierResult> {
  const windowMonths = await pricingThreshold(client, 'tier_purchase_window_months', 12);
  const noPurchaseMonths = await pricingThreshold(client, 'tier_downgrade_no_purchase_months', 18);
  const downgradeIntervalMonths = await pricingThreshold(client, 'tier_downgrade_interval_months', 12);

  const companyResult = await client.query<{
    tier_id: string | null;
    tier_assigned_at: Date | null;
    tier_achieved_at: Date | null;
  }>(
    `SELECT tier_id, tier_assigned_at, tier_achieved_at
       FROM customer_companies WHERE id = $1 FOR UPDATE`,
    [input.companyId]
  );
  const companyRaw = companyResult.rows[0];
  if (!companyRaw) throw new HttpError(404, 'not_found', 'Customer company not found.');

  const nowResult = await client.query<{ now: Date; window_start: Date; window_end: Date }>(
    `SELECT now() AS now,
            (now() - make_interval(months => $1::int)) AS window_start,
            now() AS window_end`,
    [windowMonths]
  );
  const now = new Date(nowResult.rows[0].now);
  const windowStart = new Date(nowResult.rows[0].window_start);
  const windowEnd = new Date(nowResult.rows[0].window_end);

  const purchaseResult = await client.query<{ total: string | number }>(
    `SELECT COALESCE(SUM(amount_cents), 0) AS total
       FROM purchase_ledger
      WHERE company_id = $1
        AND effective_at >= $2
        AND effective_at <= $3`,
    [input.companyId, windowStart, windowEnd]
  );
  const purchaseCents = toInt(purchaseResult.rows[0]?.total);

  const tiersResult = await client.query<TierWithReplacement>(
    `SELECT id, code, min_purchase_cents, sort_order, active, replaced_by_tier_id AS replaced_by
       FROM customer_tiers
      ORDER BY min_purchase_cents ASC, sort_order ASC, code ASC`
  );
  const allTiers: TierWithReplacement[] = tiersResult.rows.map(row => ({
    id: row.id,
    code: row.code,
    min_purchase_cents: toInt(row.min_purchase_cents),
    sort_order: Number(row.sort_order),
    active: row.active === true,
    replaced_by_tier_id: row.replaced_by ?? null,
    replaced_by: row.replaced_by ?? null,
  }));
  const activeTiers = allTiers.filter(tier => tier.active);

  const result: RecalculateTierResult = {
    changed: false,
    previousTierId: companyRaw.tier_id,
    newTierId: companyRaw.tier_id,
    changeReason: null,
    purchaseCents,
    windowStart: formatDateOnly(windowStart),
    windowEnd: formatDateOnly(windowEnd),
  };

  let currentTier: TierRow | null = companyRaw.tier_id
    ? allTiers.find(tier => tier.id === companyRaw.tier_id) ?? null
    : null;

  const writeHistory = async (
    previousTierId: string | null,
    newTier: TierRow,
    reason: TierChangeReason,
    extra: {
      promote: boolean;
      purchaseSnapshot: number;
      windowStartDate: string;
      windowEndDate: string;
      refundDeduction?: number | null;
      note?: string;
    }
  ): Promise<void> => {
    await client.query(
      `INSERT INTO customer_tier_history
        (id, company_id, previous_tier_id, new_tier_id, change_reason,
         purchase_amount_snapshot_cents, window_start, window_end,
         refund_deduction_cents, note, changed_by_user_id, changed_by_label)
       VALUES ($1, $2, $3, $4, $5, $6, $7::date, $8::date, $9, $10, $11, $12)`,
      [
        randomUUID(),
        input.companyId,
        previousTierId,
        newTier.id,
        reason,
        Math.max(0, extra.purchaseSnapshot),
        extra.windowStartDate,
        extra.windowEndDate,
        extra.refundDeduction ?? null,
        extra.note ?? input.note,
        input.actorId,
        input.actorLabel,
      ]
    );
    await client.query(
      `UPDATE customer_companies
          SET tier_id = $2,
              tier_assigned_at = COALESCE(tier_assigned_at, $3),
              tier_achieved_at = CASE WHEN $4::boolean THEN $3 ELSE tier_achieved_at END,
              updated_at = now()
        WHERE id = $1`,
      [input.companyId, newTier.id, now, extra.promote]
    );
  };

  // Disabled current tier: follow the configured replacement chain first.
  if (currentTier && !currentTier.active) {
    const seen = new Set<string>();
    let cursor: TierRow | null = currentTier;
    while (cursor && !cursor.active && cursor.replaced_by_tier_id && !seen.has(cursor.id)) {
      seen.add(cursor.id);
      const next: TierWithReplacement | undefined = allTiers.find(
        tier => tier.id === cursor!.replaced_by_tier_id
      );
      cursor = next ?? null;
    }
    if (cursor && cursor.active && cursor.id !== currentTier.id) {
      const previous = currentTier.id;
      await writeHistory(previous, cursor, 'TIER_DISABLED_MIGRATION', {
        promote: false,
        purchaseSnapshot: purchaseCents,
        windowStartDate: result.windowStart,
        windowEndDate: result.windowEnd,
        note: `${input.note} (disabled tier migration)`,
      });
      currentTier = cursor;
      result.changed = true;
      result.previousTierId = previous;
      result.newTierId = cursor.id;
      result.changeReason = 'TIER_DISABLED_MIGRATION';
    }
  }

  const effectivePurchase = Math.max(0, purchaseCents);
  let eligible: TierRow | null = null;
  for (const tier of activeTiers) {
    if (tier.min_purchase_cents <= effectivePurchase) eligible = tier;
  }

  if (!currentTier) {
    if (eligible) {
      const reason: TierChangeReason = purchaseCents > 0 ? 'PURCHASE_PROMOTION' : 'INITIAL';
      await writeHistory(null, eligible, reason, {
        promote: true,
        purchaseSnapshot: purchaseCents,
        windowStartDate: result.windowStart,
        windowEndDate: result.windowEnd,
      });
      result.changed = true;
      result.previousTierId = null;
      result.newTierId = eligible.id;
      result.changeReason = reason;
    }
    return result;
  }

  if (eligible && tierIsHigher(eligible, currentTier)) {
    await writeHistory(currentTier.id, eligible, 'PURCHASE_PROMOTION', {
      promote: true,
      purchaseSnapshot: purchaseCents,
      windowStartDate: result.windowStart,
      windowEndDate: result.windowEnd,
    });
    result.changed = true;
    result.previousTierId = currentTier.id;
    result.newTierId = eligible.id;
    result.changeReason = 'PURCHASE_PROMOTION';
    return result;
  }

  // Keep the achieved tier unless the no-purchase downgrade rule applies.
  const currentIsAboveEligible = !eligible || tierIsLower(eligible, currentTier);
  if (!currentIsAboveEligible) return result;

  const lastPositive = await client.query<{ last_at: Date | null }>(
    `SELECT MAX(effective_at) AS last_at FROM purchase_ledger
      WHERE company_id = $1 AND amount_cents > 0`,
    [input.companyId]
  );
  const referenceAt = lastPositive.rows[0]?.last_at
    ? new Date(lastPositive.rows[0].last_at)
    : companyRaw.tier_achieved_at ?? companyRaw.tier_assigned_at;
  if (!referenceAt) return result;
  const monthsSinceReference =
    (now.getTime() - referenceAt.getTime()) / (30.4375 * 24 * 3600 * 1000);
  if (monthsSinceReference < noPurchaseMonths) return result;

  const previousDowngrade = await client.query<{ created_at: Date | null }>(
    `SELECT created_at FROM customer_tier_history
      WHERE company_id = $1 AND change_reason = 'NO_PURCHASE_DOWNGRADE'
      ORDER BY created_at DESC LIMIT 1`,
    [input.companyId]
  );
  if (previousDowngrade.rows[0]?.created_at) {
    const sinceDowngrade =
      (now.getTime() - new Date(previousDowngrade.rows[0].created_at).getTime()) /
      (30.4375 * 24 * 3600 * 1000);
    if (sinceDowngrade < downgradeIntervalMonths) return result;
  }

  const lowerTiers = activeTiers.filter(tier => tierIsLower(tier, currentTier!));
  const nextLower = lowerTiers.length > 0 ? lowerTiers[lowerTiers.length - 1] : null;
  if (!nextLower) return result;

  await writeHistory(currentTier.id, nextLower, 'NO_PURCHASE_DOWNGRADE', {
    promote: false,
    purchaseSnapshot: purchaseCents,
    windowStartDate: result.windowStart,
    windowEndDate: result.windowEnd,
    note: `${input.note} (no purchase for ${noPurchaseMonths} months)`,
  });
  result.changed = true;
  result.previousTierId = currentTier.id;
  result.newTierId = nextLower.id;
  result.changeReason = 'NO_PURCHASE_DOWNGRADE';
  return result;
}

/**
 * Refund/reversal re-evaluation: purchase ledger changed; tiers are kept and
 * only the no-purchase downgrade rule may lower them (R04-Q03). Records a
 * REFUND_RECALC history row only when the tier actually changes.
 */
export async function recalculateTierAfterRefund(
  client: PoolClient,
  input: {
    companyId: string;
    actorId: string | null;
    actorLabel: string;
    note: string;
    refundDeductionCents?: number;
  }
): Promise<RecalculateTierResult> {
  return recalculateCompanyTier(client, {
    companyId: input.companyId,
    changeReason: 'REFUND_RECALC',
    actorId: input.actorId,
    actorLabel: input.actorLabel,
    note: input.note,
  });
}
