/**
 * P20 · Overpayment and goods refunds.
 *
 * Flow: request (`finance.refund.request`) -> admin approve/reject with a bound
 * step-up challenge (`finance.refund.approve` + REFUND_APPROVE) -> finance
 * registers the ACTUAL refund with a private voucher (`finance.refund.execute`
 * + REFUND_EXECUTE). Only the real execution writes negative ledgers (GOODS
 * only, attributed to the ORIGINAL salesperson and dated at the actual refund
 * time), recalculates the tier and blocks/reviews dispatch:
 *   - GOODS refund after settlement: ACTIVE `REFUND_AFTER_SETTLEMENT` freeze
 *     (or an anomaly + `FINANCE_ANOMALY` freeze when goods were already
 *     dispatched; physical goods are never rolled back);
 *   - OVERPAYMENT refund: never touches purchase/performance/tier, reduces
 *     pending overpayment and may return the order to SETTLED.
 */
import { randomUUID } from 'node:crypto';
import type { Request } from 'express';
import type { PoolClient } from 'pg';
import type { DbPool } from '../db/pool.js';
import { withTransaction } from '../db/transaction.js';
import { STEP_UP_ACTIONS, buildStepUpTarget, type StepUpAction } from '../security/stepUp.js';
import {
  actorLabel,
  assertCompanyScope,
  auditFinance,
  conflict,
  consumeFinanceStepUp,
  emitOutbox,
  hasAllOrderScope,
  insertFinanceEvent,
  invalid,
  loadFinanceOrderForRead,
  lockFinanceOrder,
  notFound,
  optionalDateRange,
  optionalText,
  parseIsoTimestamp,
  parseLimitOffset,
  requireCentsInput,
  requireText,
  requireUuid,
  resolveCompanyScope,
  scopeSql,
  toIso,
  usd,
  type AuthConfig,
  type AuthContext,
} from './shared.js';
import {
  computeFinanceMath,
  effectiveDispatchedQuantity,
  ensureAnomalyAndFreeze,
  ensureRiskFreeze,
  recalculateTierAfterRefund,
  refreshOrderFinancialState,
} from './core.js';
import {
  lockIdempotencyKey,
  markReplay,
  payloadDigest,
  replayV1Idempotent,
  resolveIdempotencyKey,
  storeV1Idempotent,
} from './idempotency.js';
import {
  attachmentDisposition,
  readVoucherFile,
  verifyVoucherInput,
  type StoredVoucher,
} from './vouchers.js';
import { orderSummaryDto, type OrderSummaryDto } from './payments.js';

// ---------------------------------------------------------------------------
// DTOs
// ---------------------------------------------------------------------------

export interface RefundExecutionDto {
  id: string;
  refundRequestId: string;
  orderId: string;
  refundKind: 'GOODS' | 'OVERPAYMENT';
  amountCents: number;
  bankAccountId: string;
  bankReference: string;
  paidAt: string;
  voucher: { storageKey: string; mimeType: string; byteSize: number; sha256: string };
  note: string;
  recordedByLabel: string;
  recordedAt: string;
}

export interface RefundDto {
  id: string;
  orderId: string;
  orderNo: string;
  companyId: string;
  customerCode: string;
  customerName: string;
  refundKind: 'GOODS' | 'OVERPAYMENT';
  amountCents: number;
  currency: 'USD';
  reason: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED' | 'EXECUTED';
  requestedByLabel: string;
  requestedAt: string;
  decidedByLabel: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
  executedAt: string | null;
  execution: RefundExecutionDto | null;
}

const REFUND_SELECT = `
  SELECT rr.id, rr.order_id, rr.company_id, rr.refund_kind, rr.amount_cents,
         rr.reason, rr.status, rr.requested_by_label, rr.requested_at,
         rr.decided_by_label, rr.decided_at, rr.decision_note, rr.executed_at,
         o.order_no, c.customer_code, c.short_name AS customer_name,
         c.assigned_sales_user_id,
         re.id AS execution_id, re.bank_account_id, re.bank_reference, re.paid_at,
         re.voucher_storage_key, re.voucher_mime_type, re.voucher_byte_size,
         re.voucher_sha256, re.note AS execution_note,
         re.recorded_by_label AS execution_recorded_by_label,
         re.recorded_at AS execution_recorded_at
    FROM refund_requests rr
    JOIN orders o ON o.id = rr.order_id
    JOIN customer_companies c ON c.id = rr.company_id
    LEFT JOIN refund_executions re ON re.refund_request_id = rr.id`;

function mapRefundRow(row: Record<string, unknown>): RefundDto {
  const execution: RefundExecutionDto | null = row.execution_id
    ? {
        id: String(row.execution_id),
        refundRequestId: String(row.id),
        orderId: String(row.order_id),
        refundKind: row.refund_kind === 'OVERPAYMENT' ? 'OVERPAYMENT' : 'GOODS',
        amountCents: Number(row.amount_cents),
        bankAccountId: String(row.bank_account_id),
        bankReference: String(row.bank_reference),
        paidAt: toIso(row.paid_at as Date | string) ?? '',
        voucher: {
          storageKey: String(row.voucher_storage_key),
          mimeType: String(row.voucher_mime_type),
          byteSize: Number(row.voucher_byte_size),
          sha256: String(row.voucher_sha256),
        },
        note: String(row.execution_note ?? ''),
        recordedByLabel: String(row.execution_recorded_by_label ?? ''),
        recordedAt: toIso(row.execution_recorded_at as Date | string) ?? '',
      }
    : null;
  return {
    id: String(row.id),
    orderId: String(row.order_id),
    orderNo: String(row.order_no),
    companyId: String(row.company_id),
    customerCode: String(row.customer_code),
    customerName: String(row.customer_name),
    refundKind: row.refund_kind === 'OVERPAYMENT' ? 'OVERPAYMENT' : 'GOODS',
    amountCents: Number(row.amount_cents),
    currency: 'USD',
    reason: String(row.reason),
    status: String(row.status) as RefundDto['status'],
    requestedByLabel: String(row.requested_by_label),
    requestedAt: toIso(row.requested_at as Date | string) ?? '',
    decidedByLabel: row.decided_by_label ? String(row.decided_by_label) : null,
    decidedAt: toIso(row.decided_at as Date | string | null),
    decisionNote: row.decision_note ? String(row.decision_note) : null,
    executedAt: toIso(row.executed_at as Date | string | null),
    execution,
  };
}

export async function loadRefundDto(client: Pick<PoolClient, 'query'>, refundId: string): Promise<RefundDto> {
  const result = await client.query<Record<string, unknown>>(`${REFUND_SELECT} WHERE rr.id = $1`, [refundId]);
  const row = result.rows[0];
  if (!row) throw notFound('Refund request not found.');
  return mapRefundRow(row);
}

function refundRowScopeOk(row: Record<string, unknown>, auth: AuthContext): boolean {
  if (hasAllOrderScope(auth)) return true;
  return String(row.assigned_sales_user_id ?? '') === auth.user.id;
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

export interface RefundListQuery {
  orderId?: string;
  companyId?: string;
  status?: string;
  refundKind?: string;
  limit?: string;
  offset?: string;
}

const REFUND_STATUSES = ['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED', 'EXECUTED'];

export async function listRefunds(
  pool: DbPool,
  auth: AuthContext,
  query: RefundListQuery
): Promise<{ refunds: RefundDto[]; total: number }> {
  const { limit, offset } = parseLimitOffset(query.limit, query.offset);
  const params: unknown[] = [];
  const where: string[] = [];
  if (query.orderId) {
    const locked = await loadFinanceOrderForRead(pool, auth, query.orderId);
    params.push(locked.order.id);
    where.push(`rr.order_id = $${params.length}`);
  }
  if (query.companyId) {
    const companyId = requireUuid(query.companyId, 'companyId');
    await assertCompanyScope(pool, auth, companyId);
    params.push(companyId);
    where.push(`rr.company_id = $${params.length}`);
  } else {
    const scope = await resolveCompanyScope(pool, auth);
    where.push(scopeSql(scope, 'rr.company_id', params));
  }
  if (query.status) {
    if (!REFUND_STATUSES.includes(query.status)) {
      throw invalid(`status must be one of: ${REFUND_STATUSES.join(', ')}.`);
    }
    params.push(query.status);
    where.push(`rr.status = $${params.length}`);
  }
  if (query.refundKind) {
    if (query.refundKind !== 'GOODS' && query.refundKind !== 'OVERPAYMENT') {
      throw invalid('refundKind must be GOODS or OVERPAYMENT.');
    }
    params.push(query.refundKind);
    where.push(`rr.refund_kind = $${params.length}`);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const total = await pool.query<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM refund_requests rr ${whereSql}`,
    params
  );
  const rows = await pool.query<Record<string, unknown>>(
    `${REFUND_SELECT} ${whereSql} ORDER BY rr.requested_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, limit, offset]
  );
  return { refunds: rows.rows.map(mapRefundRow), total: Number(total.rows[0]?.count ?? '0') };
}

export async function getRefund(
  pool: DbPool,
  auth: AuthContext,
  idRaw: unknown
): Promise<RefundDto> {
  const id = requireUuid(idRaw, 'refundId');
  const result = await pool.query<Record<string, unknown>>(`${REFUND_SELECT} WHERE rr.id = $1`, [id]);
  const row = result.rows[0];
  if (!row) throw notFound('Refund request not found.');
  if (!refundRowScopeOk(row, auth)) throw notFound('Refund request not found.');
  return mapRefundRow(row);
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function lockActiveBankAccount(client: PoolClient, bankAccountId: string): Promise<void> {
  const result = await client.query<{ active: boolean }>(
    `SELECT active FROM finance_bank_accounts WHERE id = $1 FOR SHARE`,
    [bankAccountId]
  );
  if (!result.rows[0]) {
    throw invalid('bankAccountId does not reference an existing bank account.', 'invalid_bank_account');
  }
  if (result.rows[0].active !== true) {
    throw conflict('bank_account_inactive', 'The selected bank account is inactive.');
  }
}

async function pendingRefundCommitments(
  client: Pick<PoolClient, 'query'>,
  orderId: string,
  refundKind: 'GOODS' | 'OVERPAYMENT',
  excludeRefundId: string | null = null
): Promise<number> {
  const result = await client.query<{ total: string | number }>(
    `SELECT COALESCE(SUM(amount_cents), 0) AS total FROM refund_requests
      WHERE order_id = $1 AND refund_kind = $2 AND status IN ('PENDING', 'APPROVED')
        AND ($3::uuid IS NULL OR id <> $3::uuid)`,
    [orderId, refundKind, excludeRefundId]
  );
  return Number(result.rows[0]?.total ?? 0);
}

async function refundableAmount(
  client: PoolClient,
  orderId: string,
  refundKind: 'GOODS' | 'OVERPAYMENT',
  excludeRefundId: string | null = null
): Promise<{ refundableCents: number; effectiveGoodsCashCents: number; pendingOverpaymentCents: number }> {
  const math = await computeFinanceMath(client, orderId);
  const committed = await pendingRefundCommitments(client, orderId, refundKind, excludeRefundId);
  const gross = refundKind === 'GOODS' ? math.effectiveGoodsCashCents : math.pendingOverpaymentCents;
  return {
    refundableCents: Math.max(0, gross - committed),
    effectiveGoodsCashCents: math.effectiveGoodsCashCents,
    pendingOverpaymentCents: math.pendingOverpaymentCents,
  };
}

export function stepUpRefundRequestId(refundId: string): string {
  return refundId;
}

// ---------------------------------------------------------------------------
// Request
// ---------------------------------------------------------------------------

export interface CreateRefundInput {
  orderId?: unknown;
  refundKind?: unknown;
  amountCents?: unknown;
  reason?: unknown;
  idempotencyKey?: unknown;
}

export async function createRefund(
  pool: DbPool,
  config: AuthConfig,
  req: Request,
  input: CreateRefundInput
): Promise<{ refund: RefundDto; order: OrderSummaryDto; idempotentReplay?: boolean }> {
  const auth = req.auth!;
  const key = resolveIdempotencyKey(input.idempotencyKey, req.get('Idempotency-Key'));
  const orderId = requireUuid(input.orderId, 'orderId');
  if (input.refundKind !== 'GOODS' && input.refundKind !== 'OVERPAYMENT') {
    throw invalid('refundKind must be GOODS or OVERPAYMENT.');
  }
  const refundKind = input.refundKind;
  const amountCents = requireCentsInput(input.amountCents, 'amountCents', { min: 1 });
  const reason = requireText(input.reason, 'reason', 1, 1000);
  const digest = payloadDigest({ orderId, refundKind, amountCents, reason });

  return withTransaction(pool, async client => {
    const { order, company } = await lockFinanceOrder(client, auth, orderId, 'finance.refund.request');
    await lockIdempotencyKey(client, 'finance.refund.create', auth, key);
    const replay = await replayV1Idempotent<{ refund: RefundDto; order: OrderSummaryDto }>(
      client,
      'finance.refund.create',
      auth,
      key,
      digest
    );
    if (replay) return markReplay(replay);

    if (!order.confirmed_at || !order.final_total_cents || order.final_total_cents <= 0) {
      throw conflict('order_not_payable', 'Refunds can only be requested for confirmed orders with recorded funds.');
    }
    const available = await refundableAmount(client, order.id, refundKind);
    if (amountCents > available.refundableCents) {
      throw conflict(
        'refund_exceeds_refundable',
        refundKind === 'GOODS'
          ? 'The goods refund exceeds the effective goods cash available for refund.'
          : 'The overpayment refund exceeds the pending overpayment available for refund.',
        {
          refundableCents: available.refundableCents,
          effectiveGoodsCashCents: available.effectiveGoodsCashCents,
          pendingOverpaymentCents: available.pendingOverpaymentCents,
        }
      );
    }

    const refundId = randomUUID();
    const label = actorLabel(auth);
    await client.query(
      `INSERT INTO refund_requests
        (id, order_id, company_id, refund_kind, amount_cents, currency, reason, status,
         requested_by_user_id, requested_by_label)
       VALUES ($1, $2, $3, $4, $5, 'USD', $6, 'PENDING', $7, $8)`,
      [refundId, order.id, company.id, refundKind, amountCents, reason, auth.user.id, label]
    );
    await insertFinanceEvent(client, {
      orderId: order.id,
      companyId: company.id,
      eventType: 'REFUND_REQUESTED',
      fromFinancialState: order.financial_state,
      toFinancialState: order.financial_state,
      amountCents,
      details: { refundRequestId: refundId, refundKind, reason },
      actorId: auth.user.id,
      actorLabel: label,
      sourceType: 'REFUND_REQUEST',
      sourceId: refundId,
    });
    await emitOutbox(client, {
      eventType: 'REFUND_REQUESTED',
      aggregateType: 'refund_request',
      aggregateId: refundId,
      orderId: order.id,
      companyId: company.id,
      data: {
        orderId: order.id,
        orderNo: order.order_no,
        customerName: company.short_name,
        amountUsd: usd(amountCents),
      },
      dedupeSeed: `refund:${refundId}:requested`,
    });
    await auditFinance(client, req, {
      action: 'FINANCE_REFUND_REQUESTED',
      targetType: 'refund_request',
      targetId: refundId,
      details: { orderId: order.id, orderNo: order.order_no, refundKind, amountCents, reason },
      reason,
      afterData: { refundRequestId: refundId, refundKind, amountCents, status: 'PENDING' },
    });
    const refund = await loadRefundDto(client, refundId);
    const result = {
      refund,
      order: orderSummaryDto(order, company),
      idempotentReplay: false,
    };
    await storeV1Idempotent(client, 'finance.refund.create', auth, key, digest, { type: 'refund_request', id: refundId }, result);
    return result;
  });
}

// ---------------------------------------------------------------------------
// Admin decision (step-up REFUND_APPROVE)
// ---------------------------------------------------------------------------

export interface RefundDecisionInput {
  decision?: unknown;
  note?: unknown;
  idempotencyKey?: unknown;
}

export async function decideRefund(
  pool: DbPool,
  config: AuthConfig,
  req: Request,
  idRaw: unknown,
  input: RefundDecisionInput
): Promise<{ refund: RefundDto; order: OrderSummaryDto; financialState: string; idempotentReplay?: boolean }> {
  const auth = req.auth!;
  const refundId = requireUuid(idRaw, 'refundId');
  const key = resolveIdempotencyKey(input.idempotencyKey, req.get('Idempotency-Key'));
  if (typeof input.decision !== 'string') throw invalid('decision is required.');
  const decisionRaw = input.decision.trim().toUpperCase();
  if (decisionRaw !== 'APPROVE' && decisionRaw !== 'REJECT') {
    throw invalid('decision must be APPROVE or REJECT.');
  }
  const decision = decisionRaw;
  const note = optionalText(input.note, 'note', 1000);
  if (decision === 'REJECT' && !note) {
    throw invalid('Rejecting a refund request requires a note.', 'decision_note_required');
  }
  const stepUpParams = { decision: decision === 'APPROVE' ? 'approve' : 'reject' };
  const target = buildStepUpTarget('refund', refundId);
  const digest = payloadDigest({ refundRequestId: refundId, decision, note });

  return withTransaction(pool, async client => {
    const pointer = await client.query<{ order_id: string }>(
      'SELECT order_id FROM refund_requests WHERE id = $1',
      [refundId]
    );
    if (!pointer.rows[0]) throw notFound('Refund request not found.');
    const { order, company } = await lockFinanceOrder(client, auth, pointer.rows[0].order_id, 'finance.refund.approve');
    await lockIdempotencyKey(client, 'finance.refund.decision', auth, key);
    const replay = await replayV1Idempotent<{ refund: RefundDto; order: OrderSummaryDto; financialState: string }>(
      client,
      'finance.refund.decision',
      auth,
      key,
      digest
    );
    if (replay) return markReplay(replay);

    const refundResult = await client.query<Record<string, unknown>>(
      `SELECT * FROM refund_requests WHERE id = $1 AND order_id = $2 FOR UPDATE`,
      [refundId, order.id]
    );
    const refundRow = refundResult.rows[0];
    if (!refundRow) throw notFound('Refund request not found.');
    const currentStatus = String(refundRow.status);
    if (currentStatus !== 'PENDING') {
      throw conflict('refund_not_pending', 'This refund request has already been decided.');
    }
    const amountCents = Number(refundRow.amount_cents);
    const refundKind = String(refundRow.refund_kind) as 'GOODS' | 'OVERPAYMENT';

    // Consume the bound one-time step-up token inside the transaction.
    const challengeId = await consumeFinanceStepUp(client, config, req, {
      action: STEP_UP_ACTIONS.REFUND_APPROVE,
      target,
      params: stepUpParams,
    });

    const label = actorLabel(auth);
    const nextStatus = decision === 'APPROVE' ? 'APPROVED' : 'REJECTED';
    await client.query(
      `UPDATE refund_requests
          SET status = $2, decided_by_user_id = $3, decided_by_label = $4,
              decided_at = now(), decision_note = $5,
              approval_step_up_challenge_id = $6, updated_at = now()
        WHERE id = $1`,
      [refundId, nextStatus, auth.user.id, label, note, challengeId]
    );
    const refreshed = await refreshOrderFinancialState(client, order.id);
    const eventType = decision === 'APPROVE' ? 'REFUND_APPROVED' : 'REFUND_REJECTED';
    await insertFinanceEvent(client, {
      orderId: order.id,
      companyId: company.id,
      eventType,
      fromFinancialState: refreshed.from,
      toFinancialState: refreshed.to,
      amountCents,
      details: { refundRequestId: refundId, refundKind, decision, note: note ?? null },
      actorId: auth.user.id,
      actorLabel: label,
      sourceType: 'REFUND_REQUEST',
      sourceId: refundId,
    });
    await emitOutbox(client, {
      eventType,
      aggregateType: 'refund_request',
      aggregateId: refundId,
      orderId: order.id,
      companyId: company.id,
      data: {
        orderId: order.id,
        orderNo: order.order_no,
        customerName: company.short_name,
        amountUsd: usd(amountCents),
      },
      dedupeSeed: `refund:${refundId}:${decision === 'APPROVE' ? 'approved' : 'rejected'}`,
    });
    await auditFinance(client, req, {
      action: decision === 'APPROVE' ? 'FINANCE_REFUND_APPROVED' : 'FINANCE_REFUND_REJECTED',
      targetType: 'refund_request',
      targetId: refundId,
      details: {
        orderId: order.id,
        orderNo: order.order_no,
        refundKind,
        amountCents,
        decision,
        note: note ?? null,
        financialState: refreshed.to,
      },
      reason: note,
      stepUpChallengeId: challengeId,
      beforeData: { status: currentStatus, financialState: refreshed.from },
      afterData: { status: nextStatus, financialState: refreshed.to },
    });
    const refund = await loadRefundDto(client, refundId);
    const updatedOrder = await client.query<Record<string, unknown>>(
      'SELECT financial_state, risk_state, status FROM orders WHERE id = $1',
      [order.id]
    );
    const result = {
      refund,
      order: orderSummaryDto(
        {
          ...order,
          financial_state: String(updatedOrder.rows[0]?.financial_state ?? refreshed.to),
          risk_state: String(updatedOrder.rows[0]?.risk_state ?? order.risk_state),
          status: String(updatedOrder.rows[0]?.status ?? order.status),
        },
        company
      ),
      financialState: refreshed.to,
      idempotentReplay: false,
    };
    await storeV1Idempotent(client, 'finance.refund.decision', auth, key, digest, { type: 'refund_request', id: refundId }, result);
    return result;
  });
}

// ---------------------------------------------------------------------------
// Real refund execution (step-up REFUND_EXECUTE)
// ---------------------------------------------------------------------------

export interface ExecuteRefundInput {
  bankAccountId?: unknown;
  bankReference?: unknown;
  paidAt?: unknown;
  voucher?: unknown;
  amountCents?: unknown;
  note?: unknown;
  idempotencyKey?: unknown;
}

export interface ExecuteRefundResult {
  execution: RefundExecutionDto;
  refund: RefundDto;
  order: OrderSummaryDto;
  financialState: string;
  anomalyId: string | null;
  riskFreezeId: string | null;
  idempotentReplay?: boolean;
}

export async function executeRefund(
  pool: DbPool,
  config: AuthConfig,
  req: Request,
  idRaw: unknown,
  input: ExecuteRefundInput,
  mediaRoot: string
): Promise<ExecuteRefundResult> {
  const auth = req.auth!;
  const refundId = requireUuid(idRaw, 'refundId');
  const key = resolveIdempotencyKey(input.idempotencyKey, req.get('Idempotency-Key'));
  const bankAccountId = requireUuid(input.bankAccountId, 'bankAccountId');
  const bankReference = requireText(input.bankReference, 'bankReference', 1, 128);
  const paidAt = parseIsoTimestamp(input.paidAt, 'paidAt');
  const amountCents = requireCentsInput(input.amountCents, 'amountCents', { min: 1 });
  const note = optionalText(input.note, 'note', 1000) ?? '';
  const voucher: StoredVoucher = await verifyVoucherInput(input.voucher, mediaRoot);
  const target = buildStepUpTarget('refund', refundId);
  const digest = payloadDigest({
    refundRequestId: refundId,
    bankAccountId,
    bankReference,
    paidAt: paidAt.toISOString(),
    amountCents,
    voucher: { storageKey: voucher.storageKey, sha256: voucher.sha256 },
    note,
  });

  return withTransaction(pool, async client => {
    const pointer = await client.query<{ order_id: string }>(
      'SELECT order_id FROM refund_requests WHERE id = $1',
      [refundId]
    );
    if (!pointer.rows[0]) throw notFound('Refund request not found.');
    const { order, company } = await lockFinanceOrder(client, auth, pointer.rows[0].order_id, 'finance.refund.execute');
    await lockIdempotencyKey(client, 'finance.refund.execute', auth, key);
    const replay = await replayV1Idempotent<ExecuteRefundResult>(
      client,
      'finance.refund.execute',
      auth,
      key,
      digest
    );
    if (replay) return markReplay(replay);

    const refundResult = await client.query<Record<string, unknown>>(
      `SELECT * FROM refund_requests WHERE id = $1 AND order_id = $2 FOR UPDATE`,
      [refundId, order.id]
    );
    const refundRow = refundResult.rows[0];
    if (!refundRow) throw notFound('Refund request not found.');
    const currentStatus = String(refundRow.status);
    if (currentStatus === 'EXECUTED') {
      throw conflict('refund_already_executed', 'This refund request has already been executed.');
    }
    if (currentStatus !== 'APPROVED') {
      throw conflict('refund_not_approved', 'Only an admin-APPROVED refund request can be executed.');
    }
    const requestAmount = Number(refundRow.amount_cents);
    if (amountCents !== requestAmount) {
      throw conflict(
        'refund_amount_mismatch',
        'The executed refund amount must equal the approved request amount.',
        { requestAmountCents: requestAmount, amountCents }
      );
    }
    const refundKind = String(refundRow.refund_kind) as 'GOODS' | 'OVERPAYMENT';
    await lockActiveBankAccount(client, bankAccountId);
    const duplicate = await client.query(
      `SELECT 1 FROM refund_executions WHERE bank_account_id = $1 AND bank_reference = $2`,
      [bankAccountId, bankReference]
    );
    if (duplicate.rowCount && duplicate.rowCount > 0) {
      throw conflict('duplicate_bank_reference', 'This refund bank reference has already been recorded for the selected account.');
    }

    const mathBefore = await computeFinanceMath(client, order.id);
    const cap = refundKind === 'GOODS' ? mathBefore.effectiveGoodsCashCents : mathBefore.pendingOverpaymentCents;
    if (amountCents > cap) {
      throw conflict(
        'refund_exceeds_refundable',
        refundKind === 'GOODS'
          ? 'The goods refund exceeds the effective goods cash still held.'
          : 'The overpayment refund exceeds the pending overpayment still held.',
        { refundableCents: Math.max(0, cap), refundKind }
      );
    }

    // Consume the bound one-time step-up token (amount + target bound).
    const challengeId = await consumeFinanceStepUp(client, config, req, {
      action: STEP_UP_ACTIONS.REFUND_EXECUTE,
      target,
      params: { amountCents },
    });

    const label = actorLabel(auth);
    const executionId = randomUUID();
    try {
      await client.query(
        `INSERT INTO refund_executions
          (id, refund_request_id, order_id, company_id, refund_kind, amount_cents,
           bank_account_id, bank_reference, paid_at, voucher_storage_key,
           voucher_mime_type, voucher_byte_size, voucher_sha256, note,
           recorded_by_user_id, recorded_by_label)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
        [
          executionId,
          refundId,
          order.id,
          company.id,
          refundKind,
          amountCents,
          bankAccountId,
          bankReference,
          paidAt,
          voucher.storageKey,
          voucher.mimeType,
          voucher.byteSize,
          voucher.sha256,
          note,
          auth.user.id,
          label,
        ]
      );
    } catch (error) {
      if (
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        (error as { code?: unknown }).code === '23505'
      ) {
        throw conflict('duplicate_bank_reference', 'This refund bank reference has already been recorded for the selected account.');
      }
      throw error;
    }
    await client.query(
      `UPDATE refund_requests
          SET status = 'EXECUTED', executed_at = now(), updated_at = now()
        WHERE id = $1`,
      [refundId]
    );

    // --- GOODS: negative ledgers against the ORIGINAL positive entries -----
    let tierChanged = false;
    let originalPurchaseId: string | null = null;
    let originalPerformanceId: string | null = null;
    if (refundKind === 'GOODS' && mathBefore.activeSettlement) {
      const originalPurchase = await client.query<{ id: string; sales_user_id: string | null }>(
        `SELECT id, sales_user_id FROM purchase_ledger
          WHERE entry_kind = 'ORDER_PURCHASE' AND source_id = $1`,
        [mathBefore.activeSettlement.id]
      );
      const originalPerformance = await client.query<{ id: string; sales_user_id: string | null }>(
        `SELECT id, sales_user_id FROM sales_performance_ledger
          WHERE entry_kind = 'ORDER_NET_RECEIPT' AND source_id = $1`,
        [mathBefore.activeSettlement.id]
      );
      const purchaseRow = originalPurchase.rows[0];
      const performanceRow = originalPerformance.rows[0];
      if (purchaseRow) {
        originalPurchaseId = purchaseRow.id;
        await client.query(
          `INSERT INTO purchase_ledger
            (id, company_id, order_id, entry_kind, amount_cents, effective_at,
             source_type, source_id, original_entry_id, sales_user_id, note, created_by_user_id)
           VALUES ($1, $2, $3, 'ORDER_REFUND', $4, $5, 'REFUND_EXECUTION', $6, $7, $8, $9, $10)`,
          [
            randomUUID(),
            company.id,
            order.id,
            -amountCents,
            paidAt,
            executionId,
            purchaseRow.id,
            purchaseRow.sales_user_id,
            note || `Goods refund ${refundId}`,
            auth.user.id,
          ]
        );
      }
      if (performanceRow) {
        originalPerformanceId = performanceRow.id;
        await client.query(
          `INSERT INTO sales_performance_ledger
            (id, sales_user_id, company_id, order_id, entry_kind, amount_cents, effective_at,
             source_type, source_id, original_entry_id, note, created_by_user_id)
           VALUES ($1, $2, $3, $4, 'ORDER_REFUND', $5, $6, 'REFUND_EXECUTION', $7, $8, $9, $10)`,
          [
            randomUUID(),
            performanceRow.sales_user_id ?? order.assigned_sales_user_id ?? company.assigned_sales_user_id,
            company.id,
            order.id,
            -amountCents,
            paidAt,
            executionId,
            performanceRow.id,
            note || `Goods refund ${refundId}`,
            auth.user.id,
          ]
        );
      }
      const tier = await recalculateTierAfterRefund(client, {
        companyId: company.id,
        actorId: auth.user.id,
        actorLabel: label,
        note: `Goods refund ${executionId} (order ${order.order_no})`,
        refundDeductionCents: amountCents,
      });
      tierChanged = tier.changed;
    }

    // --- Freeze / anomaly for a GOODS refund after settlement --------------
    let anomalyId: string | null = null;
    let anomalyCreated = false;
    let freezeId: string | null = null;
    let freezeCreated = false;
    let riskFrom = order.risk_state;
    let dispatched = 0;
    if (refundKind === 'GOODS' && mathBefore.activeSettlement) {
      dispatched = await effectiveDispatchedQuantity(client, order.id);
      if (dispatched > 0) {
        const ensured = await ensureAnomalyAndFreeze(client, {
          orderId: order.id,
          companyId: company.id,
          sourceType: 'REFUND',
          sourceId: executionId,
          severity: 'HIGH',
          title: 'Goods refund executed after dispatch',
          description: `Goods refund of ${usd(amountCents)} was executed after ${dispatched} unit(s) were already dispatched. Physical goods are not rolled back; review the remaining fulfilment and corrective action.`,
          actorId: auth.user.id,
          actorLabel: label,
          freezeType: 'FINANCE_ANOMALY',
          freezeReason: 'Goods refund executed after dispatch; remaining dispatch frozen pending investigation.',
        });
        anomalyId = ensured.anomalyId;
        anomalyCreated = ensured.anomalyCreated;
        freezeId = ensured.freezeId;
        freezeCreated = ensured.freezeCreated;
        riskFrom = ensured.riskState.from;
      } else {
        const freeze = await ensureRiskFreeze(client, {
          orderId: order.id,
          companyId: company.id,
          freezeType: 'REFUND_AFTER_SETTLEMENT',
          reason: 'Goods refund executed after settlement; remaining dispatch is blocked pending admin review.',
          actorId: auth.user.id,
          actorLabel: label,
        });
        freezeId = freeze.freezeId;
        freezeCreated = freeze.freezeCreated;
        riskFrom = freeze.riskState.from;
      }
    }

    const refreshed = await refreshOrderFinancialState(client, order.id);
    const eventBase = {
      orderId: order.id,
      companyId: company.id,
      actorId: auth.user.id,
      actorLabel: label,
      sourceType: 'REFUND_EXECUTION',
      sourceId: executionId,
    };
    await insertFinanceEvent(client, {
      ...eventBase,
      eventType: 'REFUND_EXECUTED',
      fromFinancialState: refreshed.from,
      toFinancialState: refreshed.to,
      amountCents,
      details: {
        refundRequestId: refundId,
        refundKind,
        executionId,
        paidAt: paidAt.toISOString(),
        bankReferenceLast4: bankReference.slice(-4),
        originalPurchaseEntryId: originalPurchaseId,
        originalPerformanceEntryId: originalPerformanceId,
        tierChanged,
        dispatchedQuantity: dispatched,
        anomalyId,
        riskFreezeId: freezeId,
      },
    });
    if (freezeId && (freezeCreated || riskFrom !== 'FROZEN')) {
      await insertFinanceEvent(client, {
        ...eventBase,
        eventType: 'RISK_FROZEN',
        fromFinancialState: refreshed.to,
        toFinancialState: refreshed.to,
        details: { riskFreezeId: freezeId, freezeType: dispatched > 0 ? 'FINANCE_ANOMALY' : 'REFUND_AFTER_SETTLEMENT', anomalyId },
      });
    }
    let anomalyTitle: string | null = null;
    let anomalyDescription: string | null = null;
    if (anomalyCreated && anomalyId) {
      const anomalyRow = await client.query<{ title: string; description: string }>(
        'SELECT title, description FROM finance_anomalies WHERE id = $1',
        [anomalyId]
      );
      anomalyTitle = anomalyRow.rows[0]?.title ?? 'Finance anomaly';
      anomalyDescription = anomalyRow.rows[0]?.description ?? '';
      await insertFinanceEvent(client, {
        ...eventBase,
        eventType: 'ANOMALY_OPENED',
        fromFinancialState: refreshed.to,
        toFinancialState: refreshed.to,
        details: { anomalyId, sourceType: 'REFUND', sourceId: executionId, severity: 'HIGH' },
      });
    }

    const orderNo = order.order_no;
    await emitOutbox(client, {
      eventType: 'REFUND_EXECUTED',
      aggregateType: 'refund_request',
      aggregateId: refundId,
      orderId: order.id,
      companyId: company.id,
      data: {
        orderId: order.id,
        orderNo,
        customerName: company.short_name,
        amountUsd: usd(amountCents),
      },
      dedupeSeed: `refund:${refundId}:executed`,
    });
    if (anomalyCreated && anomalyId) {
      await emitOutbox(client, {
        eventType: 'FINANCE_ANOMALY_OPENED',
        aggregateType: 'finance_anomaly',
        aggregateId: anomalyId,
        orderId: order.id,
        companyId: company.id,
        data: { orderId: order.id, orderNo, customerName: company.short_name },
        dedupeSeed: `anomaly:${anomalyId}:opened`,
      });
    }
    if (freezeId && freezeCreated) {
      await emitOutbox(client, {
        eventType: 'FINANCE_RISK_FROZEN',
        aggregateType: 'order_risk_freeze',
        aggregateId: freezeId,
        orderId: order.id,
        companyId: company.id,
        data: { orderId: order.id, orderNo, customerName: company.short_name },
        dedupeSeed: `freeze:${freezeId}:created`,
      });
    }

    await auditFinance(client, req, {
      action: 'FINANCE_REFUND_EXECUTED',
      targetType: 'refund_request',
      targetId: refundId,
      details: {
        orderId: order.id,
        orderNo,
        refundKind,
        amountCents,
        executionId,
        bankAccountId,
        bankReferenceLast4: bankReference.slice(-4),
        paidAt: paidAt.toISOString(),
        voucherSha256: voucher.sha256,
        tierChanged,
        originalPurchaseEntryId: originalPurchaseId,
        originalPerformanceEntryId: originalPerformanceId,
        anomalyId,
        riskFreezeId: freezeId,
        dispatchedQuantity: dispatched,
        note: note || null,
      },
      reason: note || null,
      stepUpChallengeId: challengeId,
      beforeData: { refundStatus: currentStatus, financialState: refreshed.from },
      afterData: { refundStatus: 'EXECUTED', financialState: refreshed.to, riskFreezeId: freezeId },
    });

    const refund = await loadRefundDto(client, refundId);
    const execution = refund.execution!;
    const updatedOrder = await client.query<Record<string, unknown>>(
      'SELECT financial_state, risk_state, status FROM orders WHERE id = $1',
      [order.id]
    );
    const result: ExecuteRefundResult = {
      execution,
      refund,
      order: orderSummaryDto(
        {
          ...order,
          financial_state: String(updatedOrder.rows[0]?.financial_state ?? refreshed.to),
          risk_state: String(updatedOrder.rows[0]?.risk_state ?? 'FROZEN'),
          status: String(updatedOrder.rows[0]?.status ?? order.status),
        },
        company
      ),
      financialState: refreshed.to,
      anomalyId,
      riskFreezeId: freezeId,
      idempotentReplay: false,
    };
    await storeV1Idempotent(client, 'finance.refund.execute', auth, key, digest, { type: 'refund_execution', id: executionId }, result);
    return result;
  });
}

// ---------------------------------------------------------------------------
// Voucher download
// ---------------------------------------------------------------------------

export async function downloadRefundVoucher(
  pool: DbPool,
  req: Request,
  executionIdRaw: unknown,
  mediaRoot: string
): Promise<{ buffer: Buffer; mimeType: string; fileName: string }> {
  const auth = req.auth!;
  const executionId = requireUuid(executionIdRaw, 'refundExecutionId');
  return withTransaction(pool, async client => {
    const result = await client.query<Record<string, unknown>>(
      `SELECT re.id, re.order_id, re.company_id, re.voucher_storage_key, o.order_no,
              c.assigned_sales_user_id
         FROM refund_executions re
         JOIN orders o ON o.id = re.order_id
         JOIN customer_companies c ON c.id = re.company_id
        WHERE re.id = $1`,
      [executionId]
    );
    const row = result.rows[0];
    if (!row) throw notFound('Refund execution not found.');
    if (hasAllOrderScope(auth) || String(row.assigned_sales_user_id ?? '') === auth.user.id) {
      // allowed
    } else {
      throw notFound('Refund execution not found.');
    }
    const file = await readVoucherFile(mediaRoot, String(row.voucher_storage_key));
    await auditFinance(client, req, {
      action: 'FINANCE_VOUCHER_DOWNLOADED',
      targetType: 'refund_execution',
      targetId: executionId,
      details: { orderId: String(row.order_id), orderNo: String(row.order_no), voucherKind: 'REFUND' },
    });
    return file;
  });
}

export { attachmentDisposition, STEP_UP_ACTIONS };
export type { StepUpAction };
