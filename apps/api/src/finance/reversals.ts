/**
 * P21 · Reversals (冲销) of settlements and receipts.
 *
 * Request (`finance.reconcile` or `finance.reversal.approve`) -> admin approval
 * with step-up REFUND-style binding (`finance.reversal.approve` +
 * REVERSAL_APPROVE) -> execution (`finance.reconcile` + REVERSAL_EXECUTE).
 *
 * Reversals are append-only corrections: the original settlement/receipt rows
 * keep their amounts and bank references; only their status flips to REVERSED
 * with a reversal_id. Negative purchase/performance rows are appended against
 * the original positive entries (netting any already-posted GOODS refunds so a
 * refund + reversal never deducts twice). A reversed settlement clears the
 * fulfilment lock, sets `financial_state='REVERSED'`, and creates an anomaly +
 * ACTIVE risk freeze; already-dispatched facts are preserved.
 */
import { randomUUID } from 'node:crypto';
import type { Request } from 'express';
import type { PoolClient } from 'pg';
import type { DbPool } from '../db/pool.js';
import { withTransaction } from '../db/transaction.js';
import { STEP_UP_ACTIONS, buildStepUpTarget } from '../security/stepUp.js';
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
  parseLimitOffset,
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
import { orderSummaryDto, type OrderSummaryDto } from './payments.js';

// ---------------------------------------------------------------------------
// DTOs
// ---------------------------------------------------------------------------

export interface ReversalDto {
  id: string;
  orderId: string;
  orderNo: string;
  companyId: string;
  customerCode: string;
  customerName: string;
  targetType: 'SETTLEMENT' | 'RECEIPT';
  targetId: string;
  reason: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED' | 'EXECUTED';
  requestedByLabel: string;
  requestedAt: string;
  decidedByLabel: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
  executedByLabel: string | null;
  executedAt: string | null;
  executionNote: string | null;
}

const REVERSAL_SELECT = `
  SELECT r.id, r.order_id, r.company_id, r.target_type, r.target_id, r.reason,
         r.status, r.requested_by_label, r.requested_at, r.decided_by_label,
         r.decided_at, r.decision_note, r.executed_by_label, r.executed_at,
         r.execution_note, o.order_no, c.customer_code,
         c.short_name AS customer_name, c.assigned_sales_user_id
    FROM finance_reversals r
    JOIN orders o ON o.id = r.order_id
    JOIN customer_companies c ON c.id = r.company_id`;

function mapReversalRow(row: Record<string, unknown>): ReversalDto {
  return {
    id: String(row.id),
    orderId: String(row.order_id),
    orderNo: String(row.order_no),
    companyId: String(row.company_id),
    customerCode: String(row.customer_code),
    customerName: String(row.customer_name),
    targetType: row.target_type === 'RECEIPT' ? 'RECEIPT' : 'SETTLEMENT',
    targetId: String(row.target_id),
    reason: String(row.reason),
    status: String(row.status) as ReversalDto['status'],
    requestedByLabel: String(row.requested_by_label),
    requestedAt: toIso(row.requested_at as Date | string) ?? '',
    decidedByLabel: row.decided_by_label ? String(row.decided_by_label) : null,
    decidedAt: toIso(row.decided_at as Date | string | null),
    decisionNote: row.decision_note ? String(row.decision_note) : null,
    executedByLabel: row.executed_by_label ? String(row.executed_by_label) : null,
    executedAt: toIso(row.executed_at as Date | string | null),
    executionNote: row.execution_note ? String(row.execution_note) : null,
  };
}

export async function loadReversalDto(client: Pick<PoolClient, 'query'>, reversalId: string): Promise<ReversalDto> {
  const result = await client.query<Record<string, unknown>>(`${REVERSAL_SELECT} WHERE r.id = $1`, [reversalId]);
  const row = result.rows[0];
  if (!row) throw notFound('Reversal not found.');
  return mapReversalRow(row);
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

export interface ReversalListQuery {
  orderId?: string;
  companyId?: string;
  status?: string;
  targetType?: string;
  limit?: string;
  offset?: string;
}

const REVERSAL_STATUSES = ['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED', 'EXECUTED'];

export async function listReversals(
  pool: DbPool,
  auth: AuthContext,
  query: ReversalListQuery
): Promise<{ reversals: ReversalDto[]; total: number }> {
  const { limit, offset } = parseLimitOffset(query.limit, query.offset);
  const params: unknown[] = [];
  const where: string[] = [];
  if (query.orderId) {
    const locked = await loadFinanceOrderForRead(pool, auth, query.orderId);
    params.push(locked.order.id);
    where.push(`r.order_id = $${params.length}`);
  }
  if (query.companyId) {
    const companyId = requireUuid(query.companyId, 'companyId');
    await assertCompanyScope(pool, auth, companyId);
    params.push(companyId);
    where.push(`r.company_id = $${params.length}`);
  } else {
    const scope = await resolveCompanyScope(pool, auth);
    where.push(scopeSql(scope, 'r.company_id', params));
  }
  if (query.status) {
    if (!REVERSAL_STATUSES.includes(query.status)) {
      throw invalid(`status must be one of: ${REVERSAL_STATUSES.join(', ')}.`);
    }
    params.push(query.status);
    where.push(`r.status = $${params.length}`);
  }
  if (query.targetType) {
    if (query.targetType !== 'SETTLEMENT' && query.targetType !== 'RECEIPT') {
      throw invalid('targetType must be SETTLEMENT or RECEIPT.');
    }
    params.push(query.targetType);
    where.push(`r.target_type = $${params.length}`);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const total = await pool.query<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM finance_reversals r ${whereSql}`,
    params
  );
  const rows = await pool.query<Record<string, unknown>>(
    `${REVERSAL_SELECT} ${whereSql} ORDER BY r.requested_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, limit, offset]
  );
  return { reversals: rows.rows.map(mapReversalRow), total: Number(total.rows[0]?.count ?? '0') };
}

export async function getReversal(
  pool: DbPool,
  auth: AuthContext,
  idRaw: unknown
): Promise<ReversalDto> {
  const id = requireUuid(idRaw, 'reversalId');
  const result = await pool.query<Record<string, unknown>>(`${REVERSAL_SELECT} WHERE r.id = $1`, [id]);
  const row = result.rows[0];
  if (!row) throw notFound('Reversal not found.');
  if (!hasAllOrderScope(auth) && String(row.assigned_sales_user_id ?? '') !== auth.user.id) {
    throw notFound('Reversal not found.');
  }
  return mapReversalRow(row);
}

// ---------------------------------------------------------------------------
// Request
// ---------------------------------------------------------------------------

export interface CreateReversalInput {
  targetType?: unknown;
  targetId?: unknown;
  reason?: unknown;
  idempotencyKey?: unknown;
}

async function resolveTarget(
  client: PoolClient,
  targetType: 'SETTLEMENT' | 'RECEIPT',
  targetId: string
): Promise<{ orderId: string; companyId: string; amountCents: number; status: string } | null> {
  if (targetType === 'SETTLEMENT') {
    const result = await client.query<{
      order_id: string;
      company_id: string;
      order_total_cents: string | number;
      status: string;
    }>(
      `SELECT order_id, company_id, order_total_cents, status
         FROM order_settlements WHERE id = $1`,
      [targetId]
    );
    const row = result.rows[0];
    if (!row) return null;
    return {
      orderId: row.order_id,
      companyId: row.company_id,
      amountCents: Number(row.order_total_cents),
      status: row.status,
    };
  }
  const result = await client.query<{
    order_id: string;
    company_id: string;
    amount_cents: string | number;
    status: string;
  }>(`SELECT order_id, company_id, amount_cents, status FROM receipts WHERE id = $1`, [targetId]);
  const row = result.rows[0];
  if (!row) return null;
  return {
    orderId: row.order_id,
    companyId: row.company_id,
    amountCents: Number(row.amount_cents),
    status: row.status,
  };
}

export async function createReversal(
  pool: DbPool,
  config: AuthConfig,
  req: Request,
  input: CreateReversalInput
): Promise<{ reversal: ReversalDto; idempotentReplay?: boolean }> {
  const auth = req.auth!;
  const key = resolveIdempotencyKey(input.idempotencyKey, req.get('Idempotency-Key'));
  if (input.targetType !== 'SETTLEMENT' && input.targetType !== 'RECEIPT') {
    throw invalid('targetType must be SETTLEMENT or RECEIPT.');
  }
  const targetType = input.targetType;
  const targetId = requireUuid(input.targetId, 'targetId');
  const reason = requireText(input.reason, 'reason', 1, 1000);
  const digest = payloadDigest({ targetType, targetId, reason });

  return withTransaction(pool, async client => {
    const target = await resolveTarget(client, targetType, targetId);
    if (!target) throw notFound('Reversal target not found.');
    const { order, company } = await lockFinanceOrder(client, auth, target.orderId, [
      'finance.reconcile',
      'finance.reversal.approve',
    ]);
    await lockIdempotencyKey(client, 'finance.reversal.create', auth, key);
    const replay = await replayV1Idempotent<{ reversal: ReversalDto }>(
      client,
      'finance.reversal.create',
      auth,
      key,
      digest
    );
    if (replay) return markReplay(replay);

    if (targetType === 'SETTLEMENT') {
      const settlement = await client.query<{ status: string; order_id: string; order_total_cents: string | number }>(
        `SELECT status, order_id, order_total_cents FROM order_settlements WHERE id = $1 FOR UPDATE`,
        [targetId]
      );
      const row = settlement.rows[0];
      if (!row) throw notFound('Reversal target not found.');
      if (row.order_id !== order.id || row.status !== 'ACTIVE') {
        throw conflict('target_not_reversible', 'Only an ACTIVE settlement can be reversed.');
      }
    } else {
      const receipt = await client.query<{ status: string; order_id: string; amount_cents: string | number }>(
        `SELECT status, order_id, amount_cents FROM receipts WHERE id = $1 FOR UPDATE`,
        [targetId]
      );
      const row = receipt.rows[0];
      if (!row) throw notFound('Reversal target not found.');
      if (row.order_id !== order.id || row.status !== 'ACTIVE') {
        throw conflict('target_not_reversible', 'Only an ACTIVE receipt can be reversed.');
      }
      const allocation = await client.query<{ applied_settlement_id: string | null; reversed_at: Date | null }>(
        `SELECT applied_settlement_id, reversed_at FROM receipt_allocations WHERE receipt_id = $1 FOR UPDATE`,
        [targetId]
      );
      const allocRow = allocation.rows[0];
      if (!allocRow) throw conflict('target_not_reversible', 'The receipt has no allocation to reverse.');
      if (allocRow.reversed_at !== null) {
        throw conflict('target_not_reversible', 'The receipt allocation has already been reversed.');
      }
      if (allocRow.applied_settlement_id !== null) {
        throw conflict(
          'receipt_applied_to_settlement',
          'This receipt is applied to an ACTIVE settlement; reverse the settlement first.'
        );
      }
    }

    const open = await client.query(
      `SELECT 1 FROM finance_reversals
        WHERE target_type = $1 AND target_id = $2 AND status IN ('PENDING', 'APPROVED')
        LIMIT 1`,
      [targetType, targetId]
    );
    if ((open.rowCount ?? 0) > 0) {
      throw conflict('reversal_already_open', 'A reversal for this target is already pending or approved.');
    }

    const reversalId = randomUUID();
    const label = actorLabel(auth);
    await client.query(
      `INSERT INTO finance_reversals
        (id, order_id, company_id, target_type, target_id, reason, status,
         requested_by_user_id, requested_by_label)
       VALUES ($1, $2, $3, $4, $5, $6, 'PENDING', $7, $8)`,
      [reversalId, order.id, company.id, targetType, targetId, reason, auth.user.id, label]
    );
    await emitOutbox(client, {
      eventType: 'REVERSAL_REQUESTED',
      aggregateType: 'finance_reversal',
      aggregateId: reversalId,
      orderId: order.id,
      companyId: company.id,
      data: {
        orderId: order.id,
        orderNo: order.order_no,
        customerName: company.short_name,
        amountUsd: usd(target.amountCents),
      },
      dedupeSeed: `reversal:${reversalId}:requested`,
    });
    await auditFinance(client, req, {
      action: 'FINANCE_REVERSAL_REQUESTED',
      targetType: 'finance_reversal',
      targetId: reversalId,
      details: {
        orderId: order.id,
        orderNo: order.order_no,
        targetType,
        targetId,
        amountCents: target.amountCents,
        reason,
      },
      reason,
      afterData: { reversalId, targetType, targetId, status: 'PENDING' },
    });
    const reversal = await loadReversalDto(client, reversalId);
    const result = { reversal, idempotentReplay: false };
    await storeV1Idempotent(client, 'finance.reversal.create', auth, key, digest, { type: 'finance_reversal', id: reversalId }, result);
    return result;
  });
}

// ---------------------------------------------------------------------------
// Decision (step-up REVERSAL_APPROVE)
// ---------------------------------------------------------------------------

export interface ReversalDecisionInput {
  decision?: unknown;
  note?: unknown;
  idempotencyKey?: unknown;
}

export async function decideReversal(
  pool: DbPool,
  config: AuthConfig,
  req: Request,
  idRaw: unknown,
  input: ReversalDecisionInput
): Promise<{ reversal: ReversalDto; idempotentReplay?: boolean }> {
  const auth = req.auth!;
  const reversalId = requireUuid(idRaw, 'reversalId');
  const key = resolveIdempotencyKey(input.idempotencyKey, req.get('Idempotency-Key'));
  if (typeof input.decision !== 'string') throw invalid('decision is required.');
  const decisionRaw = input.decision.trim().toUpperCase();
  if (decisionRaw !== 'APPROVE' && decisionRaw !== 'REJECT') {
    throw invalid('decision must be APPROVE or REJECT.');
  }
  const decision = decisionRaw;
  const note = optionalText(input.note, 'note', 1000);
  if (decision === 'REJECT' && !note) {
    throw invalid('Rejecting a reversal requires a note.', 'decision_note_required');
  }
  const target = buildStepUpTarget('reversal', reversalId);
  const stepUpParams = { decision: decision === 'APPROVE' ? 'approve' : 'reject' };
  const digest = payloadDigest({ reversalId, decision, note });

  return withTransaction(pool, async client => {
    const pointer = await client.query<{ order_id: string }>(
      'SELECT order_id FROM finance_reversals WHERE id = $1',
      [reversalId]
    );
    if (!pointer.rows[0]) throw notFound('Reversal not found.');
    const { order, company } = await lockFinanceOrder(client, auth, pointer.rows[0].order_id, 'finance.reversal.approve');
    await lockIdempotencyKey(client, 'finance.reversal.decision', auth, key);
    const replay = await replayV1Idempotent<{ reversal: ReversalDto }>(
      client,
      'finance.reversal.decision',
      auth,
      key,
      digest
    );
    if (replay) return markReplay(replay);

    const reversalResult = await client.query<Record<string, unknown>>(
      `SELECT * FROM finance_reversals WHERE id = $1 AND order_id = $2 FOR UPDATE`,
      [reversalId, order.id]
    );
    const row = reversalResult.rows[0];
    if (!row) throw notFound('Reversal not found.');
    if (String(row.status) !== 'PENDING') {
      throw conflict('reversal_not_pending', 'This reversal request has already been decided.');
    }
    const targetType = String(row.target_type) as 'SETTLEMENT' | 'RECEIPT';
    const targetId = String(row.target_id);
    const targetInfo = await resolveTarget(client, targetType, targetId);
    const amountCents = targetInfo?.amountCents ?? 0;

    const challengeId = await consumeFinanceStepUp(client, config, req, {
      action: STEP_UP_ACTIONS.REVERSAL_APPROVE,
      target,
      params: stepUpParams,
    });

    const label = actorLabel(auth);
    const nextStatus = decision === 'APPROVE' ? 'APPROVED' : 'REJECTED';
    await client.query(
      `UPDATE finance_reversals
          SET status = $2, decided_by_user_id = $3, decided_by_label = $4,
              decided_at = now(), decision_note = $5,
              approval_step_up_challenge_id = $6, updated_at = now()
        WHERE id = $1`,
      [reversalId, nextStatus, auth.user.id, label, note, challengeId]
    );
    await emitOutbox(client, {
      eventType: decision === 'APPROVE' ? 'REVERSAL_APPROVED' : 'REVERSAL_REJECTED',
      aggregateType: 'finance_reversal',
      aggregateId: reversalId,
      orderId: order.id,
      companyId: company.id,
      data: {
        orderId: order.id,
        orderNo: order.order_no,
        customerName: company.short_name,
        amountUsd: usd(amountCents),
      },
      dedupeSeed: `reversal:${reversalId}:${decision === 'APPROVE' ? 'approved' : 'rejected'}`,
    });
    await auditFinance(client, req, {
      action: decision === 'APPROVE' ? 'FINANCE_REVERSAL_APPROVED' : 'FINANCE_REVERSAL_REJECTED',
      targetType: 'finance_reversal',
      targetId: reversalId,
      details: {
        orderId: order.id,
        orderNo: order.order_no,
        targetType,
        targetId,
        amountCents,
        decision,
        note: note ?? null,
      },
      reason: note,
      stepUpChallengeId: challengeId,
      beforeData: { status: 'PENDING' },
      afterData: { status: nextStatus },
    });
    const reversal = await loadReversalDto(client, reversalId);
    const result = { reversal, idempotentReplay: false };
    await storeV1Idempotent(client, 'finance.reversal.decision', auth, key, digest, { type: 'finance_reversal', id: reversalId }, result);
    return result;
  });
}

// ---------------------------------------------------------------------------
// Execution (step-up REVERSAL_EXECUTE)
// ---------------------------------------------------------------------------

export interface ExecuteReversalInput {
  note?: unknown;
  idempotencyKey?: unknown;
}

export interface ExecuteReversalResult {
  reversal: ReversalDto;
  order: OrderSummaryDto;
  financialState: string;
  anomalyId: string | null;
  riskFreezeId: string | null;
  idempotentReplay?: boolean;
}

export async function executeReversal(
  pool: DbPool,
  config: AuthConfig,
  req: Request,
  idRaw: unknown,
  input: ExecuteReversalInput
): Promise<ExecuteReversalResult> {
  const auth = req.auth!;
  const reversalId = requireUuid(idRaw, 'reversalId');
  const key = resolveIdempotencyKey(input.idempotencyKey, req.get('Idempotency-Key'));
  const note = optionalText(input.note, 'note', 1000);
  const target = buildStepUpTarget('reversal', reversalId);

  return withTransaction(pool, async client => {
    const pointer = await client.query<{ order_id: string }>(
      'SELECT order_id FROM finance_reversals WHERE id = $1',
      [reversalId]
    );
    if (!pointer.rows[0]) throw notFound('Reversal not found.');
    const { order, company } = await lockFinanceOrder(client, auth, pointer.rows[0].order_id, 'finance.reconcile');
    const reversalResult = await client.query<Record<string, unknown>>(
      `SELECT * FROM finance_reversals WHERE id = $1 AND order_id = $2 FOR UPDATE`,
      [reversalId, order.id]
    );
    const row = reversalResult.rows[0];
    if (!row) throw notFound('Reversal not found.');
    const targetType = String(row.target_type) as 'SETTLEMENT' | 'RECEIPT';
    const targetId = String(row.target_id);
    const digest = payloadDigest({ reversalId, targetType, targetId, note });
    await lockIdempotencyKey(client, 'finance.reversal.execute', auth, key);
    const replay = await replayV1Idempotent<ExecuteReversalResult>(
      client,
      'finance.reversal.execute',
      auth,
      key,
      digest
    );
    if (replay) return markReplay(replay);

    const currentStatus = String(row.status);
    if (currentStatus === 'EXECUTED') {
      throw conflict('reversal_already_executed', 'This reversal has already been executed.');
    }
    if (currentStatus !== 'APPROVED') {
      throw conflict('reversal_not_approved', 'Only an admin-APPROVED reversal can be executed.');
    }

    const label = actorLabel(auth);
    const challengeId = await consumeFinanceStepUp(client, config, req, {
      action: STEP_UP_ACTIONS.REVERSAL_EXECUTE,
      target,
      params: { targetType, targetId },
    });

    let amountCents = 0;
    let anomalyId: string | null = null;
    let anomalyCreated = false;
    let freezeId: string | null = null;
    let freezeCreated = false;
    let riskFrom = order.risk_state;
    let financialState: string;
    let eventType: 'SETTLEMENT_REVERSED' | 'RECEIPT_REVERSED';
    const eventDetails: Record<string, unknown> = { reversalId, targetType, targetId, note: note ?? null };

    if (targetType === 'SETTLEMENT') {
      const settlementResult = await client.query<{
        id: string;
        order_id: string;
        company_id: string;
        settlement_seq: number;
        order_total_cents: string | number;
        goods_cash_cents: string | number;
        status: string;
      }>(
        `SELECT id, order_id, company_id, settlement_seq, order_total_cents, goods_cash_cents, status
           FROM order_settlements WHERE id = $1 FOR UPDATE`,
        [targetId]
      );
      const settlement = settlementResult.rows[0];
      if (!settlement || settlement.order_id !== order.id) {
        throw notFound('Reversal target not found.');
      }
      if (settlement.status !== 'ACTIVE') {
        throw conflict('target_not_reversible', 'Only an ACTIVE settlement can be reversed.');
      }
      amountCents = Number(settlement.order_total_cents);
      eventType = 'SETTLEMENT_REVERSED';

      await client.query(
        `UPDATE order_settlements
            SET status = 'REVERSED', reversed_at = now(), reversal_id = $2
          WHERE id = $1 AND status = 'ACTIVE'`,
        [targetId, reversalId]
      );
      // Un-apply allocations and fees; the original allocation rows remain.
      await client.query(
        `UPDATE receipt_allocations SET applied_settlement_id = NULL
          WHERE applied_settlement_id = $1`,
        [targetId]
      );
      await client.query(
        `UPDATE fee_approvals
            SET applied_settlement_id = NULL, applied_at = NULL, updated_at = now()
          WHERE applied_settlement_id = $1`,
        [targetId]
      );

      // Append negative purchase/performance rows against the original entries.
      const originalPurchase = await client.query<{ id: string; amount_cents: string | number; sales_user_id: string | null }>(
        `SELECT id, amount_cents, sales_user_id FROM purchase_ledger
          WHERE entry_kind = 'ORDER_PURCHASE' AND source_id = $1`,
        [targetId]
      );
      const originalPerformance = await client.query<{ id: string; amount_cents: string | number; sales_user_id: string | null }>(
        `SELECT id, amount_cents, sales_user_id FROM sales_performance_ledger
          WHERE entry_kind = 'ORDER_NET_RECEIPT' AND source_id = $1`,
        [targetId]
      );
      const purchaseRow = originalPurchase.rows[0];
      const performanceRow = originalPerformance.rows[0];
      let purchaseReversalCents = 0;
      let performanceReversalCents = 0;
      if (purchaseRow) {
        const refunded = await client.query<{ total: string | number }>(
          `SELECT COALESCE(SUM(-amount_cents), 0) AS total FROM purchase_ledger
            WHERE entry_kind = 'ORDER_REFUND' AND original_entry_id = $1`,
          [purchaseRow.id]
        );
        const alreadyDeducted = Number(refunded.rows[0]?.total ?? 0);
        purchaseReversalCents = Math.max(0, Number(purchaseRow.amount_cents) - alreadyDeducted);
        if (purchaseReversalCents > 0) {
          await client.query(
            `INSERT INTO purchase_ledger
              (id, company_id, order_id, entry_kind, amount_cents, effective_at,
               source_type, source_id, original_entry_id, sales_user_id, note, created_by_user_id)
             VALUES ($1, $2, $3, 'ORDER_REVERSAL', $4, now(), 'FINANCE_REVERSAL', $5, $6, $7, $8, $9)`,
            [
              randomUUID(),
              company.id,
              order.id,
              -purchaseReversalCents,
              reversalId,
              purchaseRow.id,
              purchaseRow.sales_user_id,
              note || `Settlement reversal ${reversalId}`,
              auth.user.id,
            ]
          );
        }
      }
      if (performanceRow) {
        const refunded = await client.query<{ total: string | number }>(
          `SELECT COALESCE(SUM(-amount_cents), 0) AS total FROM sales_performance_ledger
            WHERE entry_kind = 'ORDER_REFUND' AND original_entry_id = $1`,
          [performanceRow.id]
        );
        const alreadyDeducted = Number(refunded.rows[0]?.total ?? 0);
        performanceReversalCents = Math.max(0, Number(performanceRow.amount_cents) - alreadyDeducted);
        if (performanceReversalCents > 0) {
          const originalSales =
            performanceRow.sales_user_id ?? order.assigned_sales_user_id ?? company.assigned_sales_user_id;
          if (originalSales) {
            await client.query(
              `INSERT INTO sales_performance_ledger
                (id, sales_user_id, company_id, order_id, entry_kind, amount_cents, effective_at,
                 source_type, source_id, original_entry_id, note, created_by_user_id)
               VALUES ($1, $2, $3, $4, 'ORDER_REVERSAL', $5, now(), 'FINANCE_REVERSAL', $6, $7, $8, $9)`,
              [
                randomUUID(),
                originalSales,
                company.id,
                order.id,
                -performanceReversalCents,
                reversalId,
                performanceRow.id,
                note || `Settlement reversal ${reversalId}`,
                auth.user.id,
              ]
            );
          }
        }
      }
      const tier = await recalculateTierAfterRefund(client, {
        companyId: company.id,
        actorId: auth.user.id,
        actorLabel: label,
        note: `Settlement reversal ${reversalId} (order ${order.order_no})`,
        refundDeductionCents: purchaseReversalCents,
      });

      // Clear the fulfilment lock and roll back inventory_state when nothing
      // was dispatched; dispatched facts are kept and the risk freeze blocks
      // any remaining dispatch.
      const reservation = await client.query<{
        id: string;
        fulfillment_locked_at: Date | null;
        fulfillment_lock_settlement_id: string | null;
      }>(
        `SELECT id, fulfillment_locked_at, fulfillment_lock_settlement_id
           FROM order_reservations WHERE order_id = $1 FOR UPDATE`,
        [order.id]
      );
      const reservationRow = reservation.rows[0];
      if (reservationRow) {
        await client.query(
          `UPDATE order_reservations
              SET fulfillment_locked_at = NULL,
                  fulfillment_lock_settlement_id = NULL,
                  updated_at = now()
            WHERE id = $1`,
          [reservationRow.id]
        );
      }
      const dispatchedQty = await effectiveDispatchedQuantity(client, order.id);
      const nextInventoryState =
        order.inventory_state === 'FULFILLMENT_LOCKED' ? 'RESERVED' : order.inventory_state;
      const nextFulfillmentState =
        order.fulfillment_state === 'READY' || order.fulfillment_state === 'PACKING'
          ? 'NOT_STARTED'
          : order.fulfillment_state;
      await client.query(
        `UPDATE orders
            SET inventory_state = $2, fulfillment_state = $3, updated_at = now()
          WHERE id = $1`,
        [order.id, nextInventoryState, nextFulfillmentState]
      );
      eventDetails.settlementSeq = Number(settlement.settlement_seq);
      eventDetails.originalPurchaseEntryId = purchaseRow?.id ?? null;
      eventDetails.originalPerformanceEntryId = performanceRow?.id ?? null;
      eventDetails.purchaseReversalCents = purchaseReversalCents;
      eventDetails.performanceReversalCents = performanceReversalCents;
      eventDetails.tierChanged = tier.changed;
      eventDetails.dispatchedQuantity = dispatchedQty;
      eventDetails.inventoryState = nextInventoryState;
      eventDetails.fulfillmentState = nextFulfillmentState;

      // REVERSED state + anomaly + ACTIVE FINANCE_ANOMALY freeze.
      const refreshed = await refreshOrderFinancialState(client, order.id, { overrideState: 'REVERSED' });
      const ensured = await ensureAnomalyAndFreeze(client, {
        orderId: order.id,
        companyId: company.id,
        sourceType: 'REVERSAL',
        sourceId: reversalId,
        severity: 'HIGH',
        title: 'Settlement reversed',
        description:
          dispatchedQty > 0
            ? `Settlement #${settlement.settlement_seq} was reversed after ${dispatchedQty} unit(s) were dispatched. Physical goods are not rolled back; remaining dispatch is frozen pending review.`
            : `Settlement #${settlement.settlement_seq} was reversed. Remaining dispatch is frozen pending review.`,
        actorId: auth.user.id,
        actorLabel: label,
        freezeType: 'FINANCE_ANOMALY',
        freezeReason: 'Settlement reversed; remaining dispatch frozen pending review.',
      });
      anomalyId = ensured.anomalyId;
      anomalyCreated = ensured.anomalyCreated;
      freezeId = ensured.freezeId;
      freezeCreated = ensured.freezeCreated;
      riskFrom = ensured.riskState.from;
      financialState = refreshed.to;

      await insertFinanceEvent(client, {
        orderId: order.id,
        companyId: company.id,
        eventType: 'SETTLEMENT_REVERSED',
        fromFinancialState: refreshed.from,
        toFinancialState: refreshed.to,
        amountCents,
        details: eventDetails,
        actorId: auth.user.id,
        actorLabel: label,
        sourceType: 'FINANCE_REVERSAL',
        sourceId: reversalId,
      });
      if (anomalyCreated && anomalyId) {
        await insertFinanceEvent(client, {
          orderId: order.id,
          companyId: company.id,
          eventType: 'ANOMALY_OPENED',
          fromFinancialState: refreshed.to,
          toFinancialState: refreshed.to,
          details: { anomalyId, sourceType: 'REVERSAL', sourceId: reversalId, severity: 'HIGH' },
          actorId: auth.user.id,
          actorLabel: label,
          sourceType: 'FINANCE_REVERSAL',
          sourceId: reversalId,
        });
      }
      if (freezeId && (freezeCreated || riskFrom !== 'FROZEN')) {
        await insertFinanceEvent(client, {
          orderId: order.id,
          companyId: company.id,
          eventType: 'RISK_FROZEN',
          fromFinancialState: refreshed.to,
          toFinancialState: refreshed.to,
          details: { riskFreezeId: freezeId, freezeType: 'FINANCE_ANOMALY', anomalyId },
          actorId: auth.user.id,
          actorLabel: label,
          sourceType: 'FINANCE_REVERSAL',
          sourceId: reversalId,
        });
      }
      await emitOutbox(client, {
        eventType: 'FINANCE_ANOMALY_OPENED',
        aggregateType: 'finance_anomaly',
        aggregateId: anomalyId ?? reversalId,
        orderId: order.id,
        companyId: company.id,
        data: { orderId: order.id, orderNo: order.order_no, customerName: company.short_name },
        dedupeSeed: anomalyId ? `anomaly:${anomalyId}:opened` : `reversal:${reversalId}:anomaly`,
      });
      if (freezeId && freezeCreated) {
        await emitOutbox(client, {
          eventType: 'FINANCE_RISK_FROZEN',
          aggregateType: 'order_risk_freeze',
          aggregateId: freezeId,
          orderId: order.id,
          companyId: company.id,
          data: { orderId: order.id, orderNo: order.order_no, customerName: company.short_name },
          dedupeSeed: `freeze:${freezeId}:created`,
        });
      }
    } else {
      // RECEIPT reversal: only while the allocation is not applied to an ACTIVE settlement.
      const receiptResult = await client.query<{
        id: string;
        order_id: string;
        amount_cents: string | number;
        status: string;
      }>(
        `SELECT id, order_id, amount_cents, status FROM receipts WHERE id = $1 FOR UPDATE`,
        [targetId]
      );
      const receipt = receiptResult.rows[0];
      if (!receipt || receipt.order_id !== order.id) throw notFound('Reversal target not found.');
      if (receipt.status !== 'ACTIVE') {
        throw conflict('target_not_reversible', 'Only an ACTIVE receipt can be reversed.');
      }
      const allocationResult = await client.query<{
        id: string;
        applied_settlement_id: string | null;
        reversed_at: Date | null;
      }>(
        `SELECT id, applied_settlement_id, reversed_at FROM receipt_allocations WHERE receipt_id = $1 FOR UPDATE`,
        [targetId]
      );
      const allocation = allocationResult.rows[0];
      if (!allocation) throw conflict('target_not_reversible', 'The receipt has no allocation to reverse.');
      if (allocation.reversed_at !== null) {
        throw conflict('target_not_reversible', 'The receipt allocation has already been reversed.');
      }
      if (allocation.applied_settlement_id !== null) {
        throw conflict(
          'receipt_applied_to_settlement',
          'This receipt is applied to an ACTIVE settlement; reverse the settlement first.'
        );
      }
      amountCents = Number(receipt.amount_cents);
      eventType = 'RECEIPT_REVERSED';
      await client.query(
        `UPDATE receipts SET status = 'REVERSED', reversed_at = now() WHERE id = $1 AND status = 'ACTIVE'`,
        [targetId]
      );
      await client.query(
        `UPDATE receipt_allocations SET reversed_at = now(), reversal_id = $2
          WHERE receipt_id = $1`,
        [targetId, reversalId]
      );
      const refreshed = await refreshOrderFinancialState(client, order.id);
      financialState = refreshed.to;
      eventDetails.receiptId = targetId;
      eventDetails.allocationId = allocation.id;
      await insertFinanceEvent(client, {
        orderId: order.id,
        companyId: company.id,
        eventType: 'RECEIPT_REVERSED',
        fromFinancialState: refreshed.from,
        toFinancialState: refreshed.to,
        amountCents,
        details: eventDetails,
        actorId: auth.user.id,
        actorLabel: label,
        sourceType: 'FINANCE_REVERSAL',
        sourceId: reversalId,
      });
    }

    await client.query(
      `UPDATE finance_reversals
          SET status = 'EXECUTED', executed_by_user_id = $2, executed_by_label = $3,
              executed_at = now(), execution_note = $4, updated_at = now()
        WHERE id = $1 AND status = 'APPROVED'`,
      [reversalId, auth.user.id, label, note]
    );
    const orderNo = order.order_no;
    await emitOutbox(client, {
      eventType: 'REVERSAL_POSTED',
      aggregateType: 'finance_reversal',
      aggregateId: reversalId,
      orderId: order.id,
      companyId: company.id,
      data: {
        orderId: order.id,
        orderNo,
        customerName: company.short_name,
        amountUsd: usd(amountCents),
      },
      dedupeSeed: `reversal:${reversalId}:posted`,
    });
    await auditFinance(client, req, {
      action: 'FINANCE_REVERSAL_EXECUTED',
      targetType: 'finance_reversal',
      targetId: reversalId,
      details: {
        orderId: order.id,
        orderNo,
        targetType,
        targetId,
        amountCents,
        financialState,
        anomalyId,
        riskFreezeId: freezeId,
        ...eventDetails,
      },
      reason: note,
      stepUpChallengeId: challengeId,
      beforeData: {
        reversalStatus: currentStatus,
        financialState: order.financial_state,
        riskState: riskFrom,
        inventoryState: order.inventory_state,
      },
      afterData: {
        reversalStatus: 'EXECUTED',
        financialState,
        riskState: freezeId ? 'FROZEN' : order.risk_state,
        anomalyId,
        riskFreezeId: freezeId,
      },
    });

    const reversal = await loadReversalDto(client, reversalId);
    const updatedOrder = await client.query<Record<string, unknown>>(
      'SELECT financial_state, risk_state, status FROM orders WHERE id = $1',
      [order.id]
    );
    const result: ExecuteReversalResult = {
      reversal,
      order: orderSummaryDto(
        {
          ...order,
          financial_state: String(updatedOrder.rows[0]?.financial_state ?? financialState),
          risk_state: String(updatedOrder.rows[0]?.risk_state ?? (freezeId ? 'FROZEN' : order.risk_state)),
          status: String(updatedOrder.rows[0]?.status ?? order.status),
        },
        company
      ),
      financialState,
      anomalyId,
      riskFreezeId: freezeId,
      idempotentReplay: false,
    };
    await storeV1Idempotent(client, 'finance.reversal.execute', auth, key, digest, { type: 'finance_reversal', id: reversalId }, result);
    return result;
  });
}

export { computeFinanceMath };
