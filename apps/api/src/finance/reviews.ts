/**
 * P21 · Post-settlement spot checks, finance anomalies and order risk freezes.
 *
 * Spot checks are independent of dispatch: a normal un-reviewed order can be
 * dispatched. Finding an exception creates an anomaly + ACTIVE freeze which
 * blocks any dispatch that has not happened yet; already-dispatched facts are
 * preserved and enter the anomaly queue. Resolving the anomaly releases its
 * freeze and recomputes `risk_state` (other ACTIVE freezes keep the order
 * FROZEN).
 */
import { randomUUID } from 'node:crypto';
import type { Request } from 'express';
import type { PoolClient } from 'pg';
import type { DbPool } from '../db/pool.js';
import { withTransaction } from '../db/transaction.js';
import {
  actorLabel,
  assertCompanyScope,
  auditFinance,
  conflict,
  emitOutbox,
  hasAllOrderScope,
  insertFinanceEvent,
  invalid,
  loadFinanceOrderForRead,
  lockFinanceOrder,
  notFound,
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
  ensureAnomalyAndFreeze,
  releaseFreeze,
  type AnomalySeverity,
  type AnomalySource,
  type FreezeType,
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

export interface ReviewDto {
  id: string;
  orderId: string;
  orderNo: string;
  companyId: string;
  customerCode: string;
  customerName: string;
  settlementId: string | null;
  reviewType: 'POST_SETTLEMENT_SPOT_CHECK' | 'ANOMALY_FOLLOWUP';
  status: 'OPEN' | 'PASSED' | 'EXCEPTION_FOUND' | 'CLOSED';
  findings: string;
  checkedByLabel: string;
  checkedAt: string;
  closedAt: string | null;
  closedByLabel: string | null;
  closeNote: string | null;
}

export interface AnomalyDto {
  id: string;
  orderId: string;
  orderNo: string;
  companyId: string;
  customerCode: string;
  customerName: string;
  sourceType: AnomalySource;
  sourceId: string | null;
  severity: AnomalySeverity;
  status: 'OPEN' | 'INVESTIGATING' | 'RESOLVED' | 'DISMISSED';
  title: string;
  description: string;
  detectedByLabel: string | null;
  detectedAt: string;
  resolvedByLabel: string | null;
  resolvedAt: string | null;
  resolutionNote: string | null;
}

export interface RiskFreezeDto {
  id: string;
  orderId: string;
  orderNo: string;
  companyId: string;
  customerCode: string;
  customerName: string;
  freezeType: FreezeType;
  status: 'ACTIVE' | 'RELEASED';
  reason: string;
  anomalyId: string | null;
  createdByLabel: string;
  createdAt: string;
  releasedByLabel: string | null;
  releasedAt: string | null;
  releaseNote: string | null;
}

const REVIEW_SELECT = `
  SELECT r.id, r.order_id, r.company_id, r.settlement_id, r.review_type, r.status,
         r.findings, r.checked_by_label, r.checked_at, r.closed_at,
         r.closed_by_user_id, r.close_note, o.order_no, c.customer_code,
         c.short_name AS customer_name, c.assigned_sales_user_id,
         cu.name AS closed_by_label
    FROM finance_reviews r
    JOIN orders o ON o.id = r.order_id
    JOIN customer_companies c ON c.id = r.company_id
    LEFT JOIN internal_users cu ON cu.id = r.closed_by_user_id`;

function mapReviewRow(row: Record<string, unknown>): ReviewDto {
  return {
    id: String(row.id),
    orderId: String(row.order_id),
    orderNo: String(row.order_no),
    companyId: String(row.company_id),
    customerCode: String(row.customer_code),
    customerName: String(row.customer_name),
    settlementId: row.settlement_id ? String(row.settlement_id) : null,
    reviewType:
      row.review_type === 'ANOMALY_FOLLOWUP' ? 'ANOMALY_FOLLOWUP' : 'POST_SETTLEMENT_SPOT_CHECK',
    status: String(row.status) as ReviewDto['status'],
    findings: String(row.findings ?? ''),
    checkedByLabel: String(row.checked_by_label),
    checkedAt: toIso(row.checked_at as Date | string) ?? '',
    closedAt: toIso(row.closed_at as Date | string | null),
    closedByLabel: row.closed_by_label ? String(row.closed_by_label) : null,
    closeNote: row.close_note ? String(row.close_note) : null,
  };
}

const ANOMALY_SELECT = `
  SELECT a.id, a.order_id, a.company_id, a.source_type, a.source_id, a.severity,
         a.status, a.title, a.description, a.detected_by_label, a.detected_at,
         a.resolved_by_label, a.resolved_at, a.resolution_note, o.order_no,
         c.customer_code, c.short_name AS customer_name, c.assigned_sales_user_id
    FROM finance_anomalies a
    JOIN orders o ON o.id = a.order_id
    JOIN customer_companies c ON c.id = a.company_id`;

function mapAnomalyRow(row: Record<string, unknown>): AnomalyDto {
  return {
    id: String(row.id),
    orderId: String(row.order_id),
    orderNo: String(row.order_no),
    companyId: String(row.company_id),
    customerCode: String(row.customer_code),
    customerName: String(row.customer_name),
    sourceType: String(row.source_type) as AnomalySource,
    sourceId: row.source_id ? String(row.source_id) : null,
    severity: String(row.severity) as AnomalySeverity,
    status: String(row.status) as AnomalyDto['status'],
    title: String(row.title),
    description: String(row.description),
    detectedByLabel: row.detected_by_label ? String(row.detected_by_label) : null,
    detectedAt: toIso(row.detected_at as Date | string) ?? '',
    resolvedByLabel: row.resolved_by_label ? String(row.resolved_by_label) : null,
    resolvedAt: toIso(row.resolved_at as Date | string | null),
    resolutionNote: row.resolution_note ? String(row.resolution_note) : null,
  };
}

const FREEZE_SELECT = `
  SELECT f.id, f.order_id, f.company_id, f.freeze_type, f.status, f.reason,
         f.anomaly_id, f.created_by_label, f.created_at, f.released_by_label,
         f.released_at, f.release_note, o.order_no, c.customer_code,
         c.short_name AS customer_name, c.assigned_sales_user_id
    FROM order_risk_freezes f
    JOIN orders o ON o.id = f.order_id
    JOIN customer_companies c ON c.id = f.company_id`;

function mapFreezeRow(row: Record<string, unknown>): RiskFreezeDto {
  return {
    id: String(row.id),
    orderId: String(row.order_id),
    orderNo: String(row.order_no),
    companyId: String(row.company_id),
    customerCode: String(row.customer_code),
    customerName: String(row.customer_name),
    freezeType: String(row.freeze_type) as FreezeType,
    status: row.status === 'RELEASED' ? 'RELEASED' : 'ACTIVE',
    reason: String(row.reason),
    anomalyId: row.anomaly_id ? String(row.anomaly_id) : null,
    createdByLabel: String(row.created_by_label),
    createdAt: toIso(row.created_at as Date | string) ?? '',
    releasedByLabel: row.released_by_label ? String(row.released_by_label) : null,
    releasedAt: toIso(row.released_at as Date | string | null),
    releaseNote: row.release_note ? String(row.release_note) : null,
  };
}

async function loadReviewDto(client: Pick<PoolClient, 'query'>, id: string): Promise<ReviewDto> {
  const result = await client.query<Record<string, unknown>>(`${REVIEW_SELECT} WHERE r.id = $1`, [id]);
  const row = result.rows[0];
  if (!row) throw notFound('Finance review not found.');
  return mapReviewRow(row);
}

async function loadAnomalyDto(client: Pick<PoolClient, 'query'>, id: string): Promise<AnomalyDto> {
  const result = await client.query<Record<string, unknown>>(`${ANOMALY_SELECT} WHERE a.id = $1`, [id]);
  const row = result.rows[0];
  if (!row) throw notFound('Finance anomaly not found.');
  return mapAnomalyRow(row);
}

async function loadFreezeDto(client: Pick<PoolClient, 'query'>, id: string): Promise<RiskFreezeDto> {
  const result = await client.query<Record<string, unknown>>(`${FREEZE_SELECT} WHERE f.id = $1`, [id]);
  const row = result.rows[0];
  if (!row) throw notFound('Risk freeze not found.');
  return mapFreezeRow(row);
}

function rowInScope(row: Record<string, unknown>, auth: AuthContext): boolean {
  return hasAllOrderScope(auth) || String(row.assigned_sales_user_id ?? '') === auth.user.id;
}

const SEVERITIES: AnomalySeverity[] = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'];

function parseSeverity(value: unknown, fallback: AnomalySeverity = 'MEDIUM'): AnomalySeverity {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value !== 'string' || !SEVERITIES.includes(value.trim().toUpperCase() as AnomalySeverity)) {
    throw invalid(`severity must be one of: ${SEVERITIES.join(', ')}.`);
  }
  return value.trim().toUpperCase() as AnomalySeverity;
}

function parseOutcome(value: unknown, allowed: readonly string[]): string {
  if (value === undefined || value === null || value === '') return allowed[0];
  if (typeof value !== 'string' || !allowed.includes(value.trim().toUpperCase())) {
    throw invalid(`outcome must be one of: ${allowed.join(', ')}.`);
  }
  return value.trim().toUpperCase();
}

async function emitAnomalyFreezeSideEffects(
  client: PoolClient,
  input: {
    orderId: string;
    orderNo: string;
    companyId: string;
    customerName: string;
    anomalyId: string;
    anomalyCreated: boolean;
    freezeId: string | null;
    freezeCreated: boolean;
    riskFrom: string;
    riskTo: string;
    actorId: string;
    actorLabel: string;
    sourceType: string;
    sourceId: string;
  }
): Promise<void> {
  if (input.anomalyCreated) {
    await insertFinanceEvent(client, {
      orderId: input.orderId,
      companyId: input.companyId,
      eventType: 'ANOMALY_OPENED',
      fromFinancialState: null,
      toFinancialState: null,
      details: { anomalyId: input.anomalyId, sourceType: input.sourceType, sourceId: input.sourceId },
      actorId: input.actorId,
      actorLabel: input.actorLabel,
      sourceType: input.sourceType,
      sourceId: input.sourceId,
    });
    await emitOutbox(client, {
      eventType: 'FINANCE_ANOMALY_OPENED',
      aggregateType: 'finance_anomaly',
      aggregateId: input.anomalyId,
      orderId: input.orderId,
      companyId: input.companyId,
      data: { orderId: input.orderId, orderNo: input.orderNo, customerName: input.customerName },
      dedupeSeed: `anomaly:${input.anomalyId}:opened`,
    });
  }
  if (input.freezeId && (input.freezeCreated || input.riskFrom !== input.riskTo)) {
    await insertFinanceEvent(client, {
      orderId: input.orderId,
      companyId: input.companyId,
      eventType: 'RISK_FROZEN',
      fromFinancialState: null,
      toFinancialState: null,
      details: { riskFreezeId: input.freezeId, anomalyId: input.anomalyId },
      actorId: input.actorId,
      actorLabel: input.actorLabel,
      sourceType: input.sourceType,
      sourceId: input.sourceId,
    });
    if (input.freezeCreated) {
      await emitOutbox(client, {
        eventType: 'FINANCE_RISK_FROZEN',
        aggregateType: 'order_risk_freeze',
        aggregateId: input.freezeId,
        orderId: input.orderId,
        companyId: input.companyId,
        data: { orderId: input.orderId, orderNo: input.orderNo, customerName: input.customerName },
        dedupeSeed: `freeze:${input.freezeId}:created`,
      });
    }
  }
}

async function emitRiskReleased(
  client: PoolClient,
  input: {
    orderId: string;
    orderNo: string;
    companyId: string;
    customerName: string;
    freezeId: string;
    freezeType: string;
    riskFrom: string;
    riskTo: string;
    actorId: string;
    actorLabel: string;
    sourceType: string;
    sourceId: string;
  }
): Promise<void> {
  await insertFinanceEvent(client, {
    orderId: input.orderId,
    companyId: input.companyId,
    eventType: 'RISK_RELEASED',
    fromFinancialState: null,
    toFinancialState: null,
    details: {
      riskFreezeId: input.freezeId,
      freezeType: input.freezeType,
      riskState: input.riskTo,
    },
    actorId: input.actorId,
    actorLabel: input.actorLabel,
    sourceType: input.sourceType,
    sourceId: input.sourceId,
  });
  await emitOutbox(client, {
    eventType: 'FINANCE_RISK_RELEASED',
    aggregateType: 'order_risk_freeze',
    aggregateId: input.freezeId,
    orderId: input.orderId,
    companyId: input.companyId,
    data: { orderId: input.orderId, orderNo: input.orderNo, customerName: input.customerName },
    dedupeSeed: `freeze:${input.freezeId}:released`,
  });
}

// ---------------------------------------------------------------------------
// Reviews
// ---------------------------------------------------------------------------

export interface ReviewListQuery {
  orderId?: string;
  companyId?: string;
  status?: string;
  limit?: string;
  offset?: string;
}

const REVIEW_STATUSES = ['OPEN', 'PASSED', 'EXCEPTION_FOUND', 'CLOSED'];

export async function listReviews(
  pool: DbPool,
  auth: AuthContext,
  query: ReviewListQuery
): Promise<{ reviews: ReviewDto[]; total: number }> {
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
    if (!REVIEW_STATUSES.includes(query.status)) throw invalid('Unknown review status.');
    params.push(query.status);
    where.push(`r.status = $${params.length}`);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const total = await pool.query<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM finance_reviews r ${whereSql}`,
    params
  );
  const rows = await pool.query<Record<string, unknown>>(
    `${REVIEW_SELECT} ${whereSql} ORDER BY r.checked_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, limit, offset]
  );
  return { reviews: rows.rows.map(mapReviewRow), total: Number(total.rows[0]?.count ?? '0') };
}

export interface CreateReviewInput {
  orderId?: unknown;
  reviewType?: unknown;
  outcome?: unknown;
  findings?: unknown;
  anomaly?: unknown;
  idempotencyKey?: unknown;
}

interface AnomalyDraft {
  severity: AnomalySeverity;
  title: string;
  description: string;
}

function parseAnomalyDraft(raw: unknown, findings: string, fallbackTitle: string): AnomalyDraft {
  let severity: AnomalySeverity = 'MEDIUM';
  let title = fallbackTitle;
  let description = findings;
  if (raw !== undefined && raw !== null) {
    if (typeof raw !== 'object' || Array.isArray(raw)) throw invalid('anomaly must be an object.');
    const source = raw as Record<string, unknown>;
    severity = parseSeverity(source.severity, 'MEDIUM');
    if (source.title !== undefined && source.title !== null && source.title !== '') {
      title = requireText(source.title, 'anomaly.title', 1, 200);
    }
    if (source.description !== undefined && source.description !== null && source.description !== '') {
      description = requireText(source.description, 'anomaly.description', 1, 2000);
    }
  }
  if (!description || description.trim().length === 0) {
    throw invalid('An anomaly requires a description (or findings).');
  }
  return { severity, title, description: description.trim() };
}

export async function createReview(
  pool: DbPool,
  config: AuthConfig,
  req: Request,
  input: CreateReviewInput
): Promise<{ review: ReviewDto; anomalyId: string | null; riskFreezeId: string | null; idempotentReplay?: boolean }> {
  const auth = req.auth!;
  const key = resolveIdempotencyKey(input.idempotencyKey, req.get('Idempotency-Key'));
  const orderId = requireUuid(input.orderId, 'orderId');
  const outcome = parseOutcome(input.outcome, ['OPEN', 'PASSED', 'EXCEPTION_FOUND']);
  const reviewType =
    input.reviewType === undefined || input.reviewType === null || input.reviewType === ''
      ? 'POST_SETTLEMENT_SPOT_CHECK'
      : String(input.reviewType).trim().toUpperCase();
  if (reviewType !== 'POST_SETTLEMENT_SPOT_CHECK' && reviewType !== 'ANOMALY_FOLLOWUP') {
    throw invalid('reviewType must be POST_SETTLEMENT_SPOT_CHECK or ANOMALY_FOLLOWUP.');
  }
  const findings = optionalText(input.findings, 'findings', 2000) ?? '';
  if (findings.length > 2000) throw invalid('findings must be at most 2000 characters.');
  const anomalyDraft =
    outcome === 'EXCEPTION_FOUND'
      ? parseAnomalyDraft(input.anomaly, findings, 'Spot-check exception')
      : null;
  const digest = payloadDigest({ orderId, reviewType, outcome, findings, anomaly: input.anomaly ?? null });

  return withTransaction(pool, async client => {
    const { order, company } = await lockFinanceOrder(client, auth, orderId, 'finance.review');
    await lockIdempotencyKey(client, 'finance.review.create', auth, key);
    const replay = await replayV1Idempotent<{
      review: ReviewDto;
      anomalyId: string | null;
      riskFreezeId: string | null;
    }>(client, 'finance.review.create', auth, key, digest);
    if (replay) return markReplay(replay);

    if (!order.confirmed_at || !order.final_total_cents || order.final_total_cents <= 0) {
      throw conflict('order_not_reviewable', 'Spot checks apply to confirmed orders.');
    }
    const math = await computeFinanceMath(client, order.id);
    const settlementResult = await client.query<{ id: string }>(
      `SELECT id FROM order_settlements WHERE order_id = $1
        ORDER BY (status = 'ACTIVE') DESC, settlement_seq DESC LIMIT 1`,
      [order.id]
    );
    const settlementId = math.activeSettlement?.id ?? settlementResult.rows[0]?.id ?? null;

    const reviewId = randomUUID();
    const label = actorLabel(auth);
    const reviewStatus =
      outcome === 'PASSED' ? 'PASSED' : outcome === 'EXCEPTION_FOUND' ? 'EXCEPTION_FOUND' : 'OPEN';
    const closed = outcome === 'PASSED';
    await client.query(
      `INSERT INTO finance_reviews
        (id, order_id, company_id, settlement_id, review_type, status, findings,
         checked_by_user_id, checked_by_label, closed_at, closed_by_user_id, close_note)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [
        reviewId,
        order.id,
        company.id,
        settlementId,
        reviewType,
        reviewStatus,
        findings,
        auth.user.id,
        label,
        closed ? new Date() : null,
        closed ? auth.user.id : null,
        closed ? findings || 'Spot check passed' : null,
      ]
    );

    let anomalyId: string | null = null;
    let riskFreezeId: string | null = null;
    await insertFinanceEvent(client, {
      orderId: order.id,
      companyId: company.id,
      eventType: 'REVIEW_OPENED',
      fromFinancialState: order.financial_state,
      toFinancialState: order.financial_state,
      details: { reviewId, reviewType, outcome, settlementId },
      actorId: auth.user.id,
      actorLabel: label,
      sourceType: 'FINANCE_REVIEW',
      sourceId: reviewId,
    });

    if (outcome === 'PASSED') {
      await insertFinanceEvent(client, {
        orderId: order.id,
        companyId: company.id,
        eventType: 'REVIEW_CLOSED',
        fromFinancialState: order.financial_state,
        toFinancialState: order.financial_state,
        details: { reviewId, status: 'PASSED', findings },
        actorId: auth.user.id,
        actorLabel: label,
        sourceType: 'FINANCE_REVIEW',
        sourceId: reviewId,
      });
    } else if (outcome === 'EXCEPTION_FOUND' && anomalyDraft) {
      const ensured = await ensureAnomalyAndFreeze(client, {
        orderId: order.id,
        companyId: company.id,
        sourceType: 'REVIEW',
        sourceId: reviewId,
        severity: anomalyDraft.severity,
        title: anomalyDraft.title,
        description: anomalyDraft.description,
        actorId: auth.user.id,
        actorLabel: label,
        freezeType: 'FINANCE_ANOMALY',
        freezeReason: 'Spot check found a finance exception; remaining dispatch frozen pending investigation.',
      });
      anomalyId = ensured.anomalyId;
      riskFreezeId = ensured.freezeId;
      await emitAnomalyFreezeSideEffects(client, {
        orderId: order.id,
        orderNo: order.order_no,
        companyId: company.id,
        customerName: company.short_name,
        anomalyId: ensured.anomalyId ?? reviewId,
        anomalyCreated: ensured.anomalyCreated,
        freezeId: ensured.freezeId,
        freezeCreated: ensured.freezeCreated,
        riskFrom: ensured.riskState.from,
        riskTo: ensured.riskState.to,
        actorId: auth.user.id,
        actorLabel: label,
        sourceType: 'FINANCE_REVIEW',
        sourceId: reviewId,
      });
    }

    await auditFinance(client, req, {
      action: 'FINANCE_REVIEW_RECORDED',
      targetType: 'finance_review',
      targetId: reviewId,
      details: {
        orderId: order.id,
        orderNo: order.order_no,
        reviewType,
        outcome,
        settlementId,
        findings,
        anomalyId,
        riskFreezeId,
      },
      afterData: { reviewId, status: reviewStatus, anomalyId, riskFreezeId },
    });
    const review = await loadReviewDto(client, reviewId);
    const result = { review, anomalyId, riskFreezeId, idempotentReplay: false };
    await storeV1Idempotent(client, 'finance.review.create', auth, key, digest, { type: 'finance_review', id: reviewId }, result);
    return result;
  });
}

export interface CloseReviewInput {
  outcome?: unknown;
  findings?: unknown;
  note?: unknown;
  anomaly?: unknown;
  idempotencyKey?: unknown;
}

export async function closeReview(
  pool: DbPool,
  config: AuthConfig,
  req: Request,
  idRaw: unknown,
  input: CloseReviewInput
): Promise<{ review: ReviewDto; anomalyId: string | null; riskFreezeId: string | null; idempotentReplay?: boolean }> {
  const auth = req.auth!;
  const reviewId = requireUuid(idRaw, 'reviewId');
  const key = resolveIdempotencyKey(input.idempotencyKey, req.get('Idempotency-Key'));
  const outcome = parseOutcome(input.outcome, ['PASSED', 'CLOSED', 'EXCEPTION_FOUND']);
  const findingsInput = optionalText(input.findings, 'findings', 2000);
  const note = optionalText(input.note, 'note', 1000);
  const digest = payloadDigest({ reviewId, outcome, findings: findingsInput ?? null, note: note ?? null, anomaly: input.anomaly ?? null });

  return withTransaction(pool, async client => {
    const pointer = await client.query<{ order_id: string }>(
      'SELECT order_id FROM finance_reviews WHERE id = $1',
      [reviewId]
    );
    if (!pointer.rows[0]) throw notFound('Finance review not found.');
    const { order, company } = await lockFinanceOrder(client, auth, pointer.rows[0].order_id, 'finance.review');
    await lockIdempotencyKey(client, 'finance.review.close', auth, key);
    const replay = await replayV1Idempotent<{
      review: ReviewDto;
      anomalyId: string | null;
      riskFreezeId: string | null;
    }>(client, 'finance.review.close', auth, key, digest);
    if (replay) return markReplay(replay);

    const reviewResult = await client.query<Record<string, unknown>>(
      `SELECT * FROM finance_reviews WHERE id = $1 AND order_id = $2 FOR UPDATE`,
      [reviewId, order.id]
    );
    const row = reviewResult.rows[0];
    if (!row) throw notFound('Finance review not found.');
    if (String(row.status) !== 'OPEN') {
      throw conflict('review_not_open', 'Only an OPEN finance review can be closed.');
    }
    const findings = findingsInput ?? String(row.findings ?? '');
    const anomalyDraft =
      outcome === 'EXCEPTION_FOUND'
        ? parseAnomalyDraft(input.anomaly, findings, 'Spot-check exception')
        : null;
    const label = actorLabel(auth);
    const nextStatus = outcome === 'EXCEPTION_FOUND' ? 'EXCEPTION_FOUND' : outcome === 'PASSED' ? 'PASSED' : 'CLOSED';
    const closed = outcome !== 'EXCEPTION_FOUND';
    await client.query(
      `UPDATE finance_reviews
          SET status = $2, findings = $3,
              closed_at = CASE WHEN $4::boolean THEN now() ELSE NULL END,
              closed_by_user_id = CASE WHEN $4::boolean THEN $5::uuid ELSE NULL END,
              close_note = CASE WHEN $4::boolean THEN $6 ELSE NULL END,
              updated_at = now()
        WHERE id = $1`,
      [reviewId, nextStatus, findings, closed, auth.user.id, note ?? findings ?? null]
    );

    let anomalyId: string | null = null;
    let riskFreezeId: string | null = null;
    if (outcome === 'EXCEPTION_FOUND' && anomalyDraft) {
      const ensured = await ensureAnomalyAndFreeze(client, {
        orderId: order.id,
        companyId: company.id,
        sourceType: 'REVIEW',
        sourceId: reviewId,
        severity: anomalyDraft.severity,
        title: anomalyDraft.title,
        description: anomalyDraft.description,
        actorId: auth.user.id,
        actorLabel: label,
        freezeType: 'FINANCE_ANOMALY',
        freezeReason: 'Spot check found a finance exception; remaining dispatch frozen pending investigation.',
      });
      anomalyId = ensured.anomalyId;
      riskFreezeId = ensured.freezeId;
      await emitAnomalyFreezeSideEffects(client, {
        orderId: order.id,
        orderNo: order.order_no,
        companyId: company.id,
        customerName: company.short_name,
        anomalyId: ensured.anomalyId ?? reviewId,
        anomalyCreated: ensured.anomalyCreated,
        freezeId: ensured.freezeId,
        freezeCreated: ensured.freezeCreated,
        riskFrom: ensured.riskState.from,
        riskTo: ensured.riskState.to,
        actorId: auth.user.id,
        actorLabel: label,
        sourceType: 'FINANCE_REVIEW',
        sourceId: reviewId,
      });
    }
    await insertFinanceEvent(client, {
      orderId: order.id,
      companyId: company.id,
      eventType: 'REVIEW_CLOSED',
      fromFinancialState: order.financial_state,
      toFinancialState: order.financial_state,
      details: { reviewId, status: nextStatus, findings, anomalyId, riskFreezeId },
      actorId: auth.user.id,
      actorLabel: label,
      sourceType: 'FINANCE_REVIEW',
      sourceId: reviewId,
    });
    await auditFinance(client, req, {
      action: 'FINANCE_REVIEW_CLOSED',
      targetType: 'finance_review',
      targetId: reviewId,
      details: { orderId: order.id, orderNo: order.order_no, outcome, findings, anomalyId, riskFreezeId },
      reason: note ?? null,
      beforeData: { status: 'OPEN' },
      afterData: { status: nextStatus, anomalyId, riskFreezeId },
    });
    const review = await loadReviewDto(client, reviewId);
    const result = { review, anomalyId, riskFreezeId, idempotentReplay: false };
    await storeV1Idempotent(client, 'finance.review.close', auth, key, digest, { type: 'finance_review', id: reviewId }, result);
    return result;
  });
}

// ---------------------------------------------------------------------------
// Anomalies
// ---------------------------------------------------------------------------

export interface AnomalyListQuery {
  orderId?: string;
  companyId?: string;
  status?: string;
  severity?: string;
  limit?: string;
  offset?: string;
}

const ANOMALY_STATUSES = ['OPEN', 'INVESTIGATING', 'RESOLVED', 'DISMISSED'];

export async function listAnomalies(
  pool: DbPool,
  auth: AuthContext,
  query: AnomalyListQuery
): Promise<{ anomalies: AnomalyDto[]; total: number }> {
  const { limit, offset } = parseLimitOffset(query.limit, query.offset);
  const params: unknown[] = [];
  const where: string[] = [];
  if (query.orderId) {
    const locked = await loadFinanceOrderForRead(pool, auth, query.orderId);
    params.push(locked.order.id);
    where.push(`a.order_id = $${params.length}`);
  }
  if (query.companyId) {
    const companyId = requireUuid(query.companyId, 'companyId');
    await assertCompanyScope(pool, auth, companyId);
    params.push(companyId);
    where.push(`a.company_id = $${params.length}`);
  } else {
    const scope = await resolveCompanyScope(pool, auth);
    where.push(scopeSql(scope, 'a.company_id', params));
  }
  if (query.status) {
    if (!ANOMALY_STATUSES.includes(query.status)) throw invalid('Unknown anomaly status.');
    params.push(query.status);
    where.push(`a.status = $${params.length}`);
  }
  if (query.severity) {
    const severity = parseSeverity(query.severity);
    params.push(severity);
    where.push(`a.severity = $${params.length}`);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const total = await pool.query<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM finance_anomalies a ${whereSql}`,
    params
  );
  const rows = await pool.query<Record<string, unknown>>(
    `${ANOMALY_SELECT} ${whereSql} ORDER BY a.detected_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, limit, offset]
  );
  return { anomalies: rows.rows.map(mapAnomalyRow), total: Number(total.rows[0]?.count ?? '0') };
}

export interface CreateAnomalyInput {
  orderId?: unknown;
  severity?: unknown;
  title?: unknown;
  description?: unknown;
  idempotencyKey?: unknown;
}

export async function createAnomaly(
  pool: DbPool,
  config: AuthConfig,
  req: Request,
  input: CreateAnomalyInput
): Promise<{ anomaly: AnomalyDto; riskFreezeId: string | null; idempotentReplay?: boolean }> {
  const auth = req.auth!;
  const key = resolveIdempotencyKey(input.idempotencyKey, req.get('Idempotency-Key'));
  const orderId = requireUuid(input.orderId, 'orderId');
  const severity = parseSeverity(input.severity, 'MEDIUM');
  const title = requireText(input.title, 'title', 1, 200);
  const description = requireText(input.description, 'description', 1, 2000);
  const digest = payloadDigest({ orderId, severity, title, description });

  return withTransaction(pool, async client => {
    const { order, company } = await lockFinanceOrder(client, auth, orderId, 'finance.review');
    await lockIdempotencyKey(client, 'finance.anomaly.create', auth, key);
    const replay = await replayV1Idempotent<{ anomaly: AnomalyDto; riskFreezeId: string | null }>(
      client,
      'finance.anomaly.create',
      auth,
      key,
      digest
    );
    if (replay) return markReplay(replay);

    const existingOpen = await client.query(
      `SELECT 1 FROM finance_anomalies
        WHERE order_id = $1 AND status IN ('OPEN', 'INVESTIGATING')`,
      [order.id]
    );
    if ((existingOpen.rowCount ?? 0) > 0) {
      throw conflict('anomaly_already_open', 'This order already has an open finance anomaly.');
    }
    const label = actorLabel(auth);
    const ensured = await ensureAnomalyAndFreeze(client, {
      orderId: order.id,
      companyId: company.id,
      sourceType: 'MANUAL',
      sourceId: null,
      severity,
      title,
      description,
      actorId: auth.user.id,
      actorLabel: label,
      freezeType: 'FINANCE_ANOMALY',
      freezeReason: 'Manual finance anomaly; remaining dispatch frozen pending investigation.',
    });
    await emitAnomalyFreezeSideEffects(client, {
      orderId: order.id,
      orderNo: order.order_no,
      companyId: company.id,
      customerName: company.short_name,
      anomalyId: ensured.anomalyId ?? '',
      anomalyCreated: ensured.anomalyCreated,
      freezeId: ensured.freezeId,
      freezeCreated: ensured.freezeCreated,
      riskFrom: ensured.riskState.from,
      riskTo: ensured.riskState.to,
      actorId: auth.user.id,
      actorLabel: label,
      sourceType: 'MANUAL',
      sourceId: order.id,
    });
    await auditFinance(client, req, {
      action: 'FINANCE_ANOMALY_CREATED',
      targetType: 'finance_anomaly',
      targetId: ensured.anomalyId,
      details: {
        orderId: order.id,
        orderNo: order.order_no,
        severity,
        title,
        description,
        riskFreezeId: ensured.freezeId,
      },
      afterData: { anomalyId: ensured.anomalyId, status: 'OPEN', riskFreezeId: ensured.freezeId },
    });
    const anomaly = await loadAnomalyDto(client, ensured.anomalyId!);
    const result = { anomaly, riskFreezeId: ensured.freezeId, idempotentReplay: false };
    await storeV1Idempotent(client, 'finance.anomaly.create', auth, key, digest, { type: 'finance_anomaly', id: ensured.anomalyId! }, result);
    return result;
  });
}

export interface ResolveAnomalyInput {
  resolution?: unknown;
  note?: unknown;
  idempotencyKey?: unknown;
}

export async function resolveAnomaly(
  pool: DbPool,
  config: AuthConfig,
  req: Request,
  idRaw: unknown,
  input: ResolveAnomalyInput
): Promise<{
  anomaly: AnomalyDto;
  order: OrderSummaryDto;
  releasedRiskFreezeIds: string[];
  financialState: string;
  idempotentReplay?: boolean;
}> {
  const auth = req.auth!;
  const anomalyId = requireUuid(idRaw, 'anomalyId');
  const key = resolveIdempotencyKey(input.idempotencyKey, req.get('Idempotency-Key'));
  const resolutionRaw = typeof input.resolution === 'string' ? input.resolution.trim().toUpperCase() : 'RESOLVED';
  if (resolutionRaw !== 'RESOLVED' && resolutionRaw !== 'DISMISSED') {
    throw invalid('resolution must be RESOLVED or DISMISSED.');
  }
  const resolution = resolutionRaw;
  const note = requireText(input.note, 'note', 1, 1000);
  const digest = payloadDigest({ anomalyId, resolution, note });

  return withTransaction(pool, async client => {
    const pointer = await client.query<{ order_id: string }>(
      'SELECT order_id FROM finance_anomalies WHERE id = $1',
      [anomalyId]
    );
    if (!pointer.rows[0]) throw notFound('Finance anomaly not found.');
    const { order, company } = await lockFinanceOrder(client, auth, pointer.rows[0].order_id, 'finance.review');
    await lockIdempotencyKey(client, 'finance.anomaly.resolve', auth, key);
    const replay = await replayV1Idempotent<{
      anomaly: AnomalyDto;
      order: OrderSummaryDto;
      releasedRiskFreezeIds: string[];
      financialState: string;
    }>(client, 'finance.anomaly.resolve', auth, key, digest);
    if (replay) return markReplay(replay);

    const anomalyResult = await client.query<Record<string, unknown>>(
      `SELECT * FROM finance_anomalies WHERE id = $1 AND order_id = $2 FOR UPDATE`,
      [anomalyId, order.id]
    );
    const row = anomalyResult.rows[0];
    if (!row) throw notFound('Finance anomaly not found.');
    if (String(row.status) !== 'OPEN' && String(row.status) !== 'INVESTIGATING') {
      throw conflict('anomaly_not_open', 'This anomaly is already resolved or dismissed.');
    }
    const label = actorLabel(auth);
    await client.query(
      `UPDATE finance_anomalies
          SET status = $2, resolved_by_user_id = $3, resolved_by_label = $4,
              resolved_at = now(), resolution_note = $5, updated_at = now()
        WHERE id = $1`,
      [anomalyId, resolution, auth.user.id, label, note]
    );

    const freezes = await client.query<{ id: string }>(
      `SELECT id FROM order_risk_freezes
        WHERE anomaly_id = $1 AND status = 'ACTIVE' ORDER BY created_at ASC`,
      [anomalyId]
    );
    const releasedRiskFreezeIds: string[] = [];
    for (const freeze of freezes.rows) {
      const released = await releaseFreeze(client, freeze.id, {
        actorId: auth.user.id,
        actorLabel: label,
        note: `Anomaly ${resolution.toLowerCase()}: ${note}`,
      });
      releasedRiskFreezeIds.push(freeze.id);
      await emitRiskReleased(client, {
        orderId: order.id,
        orderNo: order.order_no,
        companyId: company.id,
        customerName: company.short_name,
        freezeId: freeze.id,
        freezeType: released.freezeType,
        riskFrom: released.riskState.from,
        riskTo: released.riskState.to,
        actorId: auth.user.id,
        actorLabel: label,
        sourceType: 'FINANCE_ANOMALY',
        sourceId: anomalyId,
      });
    }

    await insertFinanceEvent(client, {
      orderId: order.id,
      companyId: company.id,
      eventType: 'ANOMALY_RESOLVED',
      fromFinancialState: order.financial_state,
      toFinancialState: order.financial_state,
      details: { anomalyId, resolution, note, releasedRiskFreezeIds },
      actorId: auth.user.id,
      actorLabel: label,
      sourceType: 'FINANCE_ANOMALY',
      sourceId: anomalyId,
    });
    await emitOutbox(client, {
      eventType: 'FINANCE_ANOMALY_RESOLVED',
      aggregateType: 'finance_anomaly',
      aggregateId: anomalyId,
      orderId: order.id,
      companyId: company.id,
      data: { orderId: order.id, orderNo: order.order_no, customerName: company.short_name },
      dedupeSeed: `anomaly:${anomalyId}:resolved`,
    });
    await auditFinance(client, req, {
      action: 'FINANCE_ANOMALY_RESOLVED',
      targetType: 'finance_anomaly',
      targetId: anomalyId,
      details: {
        orderId: order.id,
        orderNo: order.order_no,
        resolution,
        note,
        releasedRiskFreezeIds,
      },
      reason: note,
      beforeData: { status: String(row.status) },
      afterData: { status: resolution, releasedRiskFreezeIds },
    });

    const anomaly = await loadAnomalyDto(client, anomalyId);
    const updatedOrder = await client.query<Record<string, unknown>>(
      'SELECT financial_state, risk_state, status FROM orders WHERE id = $1',
      [order.id]
    );
    const result = {
      anomaly,
      order: orderSummaryDto(
        {
          ...order,
          financial_state: String(updatedOrder.rows[0]?.financial_state ?? order.financial_state),
          risk_state: String(updatedOrder.rows[0]?.risk_state ?? order.risk_state),
          status: String(updatedOrder.rows[0]?.status ?? order.status),
        },
        company
      ),
      releasedRiskFreezeIds,
      financialState: String(updatedOrder.rows[0]?.financial_state ?? order.financial_state),
      idempotentReplay: false,
    };
    await storeV1Idempotent(client, 'finance.anomaly.resolve', auth, key, digest, { type: 'finance_anomaly', id: anomalyId }, result);
    return result;
  });
}

// ---------------------------------------------------------------------------
// Risk freezes
// ---------------------------------------------------------------------------

export interface FreezeListQuery {
  orderId?: string;
  companyId?: string;
  status?: string;
  freezeType?: string;
  limit?: string;
  offset?: string;
}

const FREEZE_TYPES: FreezeType[] = ['FINANCE_ANOMALY', 'REFUND_AFTER_SETTLEMENT', 'SECURITY', 'OTHER'];

export async function listRiskFreezes(
  pool: DbPool,
  auth: AuthContext,
  query: FreezeListQuery
): Promise<{ riskFreezes: RiskFreezeDto[]; total: number }> {
  const { limit, offset } = parseLimitOffset(query.limit, query.offset);
  const params: unknown[] = [];
  const where: string[] = [];
  if (query.orderId) {
    const locked = await loadFinanceOrderForRead(pool, auth, query.orderId);
    params.push(locked.order.id);
    where.push(`f.order_id = $${params.length}`);
  }
  if (query.companyId) {
    const companyId = requireUuid(query.companyId, 'companyId');
    await assertCompanyScope(pool, auth, companyId);
    params.push(companyId);
    where.push(`f.company_id = $${params.length}`);
  } else {
    const scope = await resolveCompanyScope(pool, auth);
    where.push(scopeSql(scope, 'f.company_id', params));
  }
  if (query.status) {
    if (query.status !== 'ACTIVE' && query.status !== 'RELEASED') {
      throw invalid('status must be ACTIVE or RELEASED.');
    }
    params.push(query.status);
    where.push(`f.status = $${params.length}`);
  }
  if (query.freezeType) {
    if (!FREEZE_TYPES.includes(query.freezeType as FreezeType)) {
      throw invalid(`freezeType must be one of: ${FREEZE_TYPES.join(', ')}.`);
    }
    params.push(query.freezeType);
    where.push(`f.freeze_type = $${params.length}`);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const total = await pool.query<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM order_risk_freezes f ${whereSql}`,
    params
  );
  const rows = await pool.query<Record<string, unknown>>(
    `${FREEZE_SELECT} ${whereSql} ORDER BY f.created_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, limit, offset]
  );
  return { riskFreezes: rows.rows.map(mapFreezeRow), total: Number(total.rows[0]?.count ?? '0') };
}

export interface ReleaseFreezeInput {
  reason?: unknown;
  idempotencyKey?: unknown;
}

export async function releaseRiskFreeze(
  pool: DbPool,
  config: AuthConfig,
  req: Request,
  idRaw: unknown,
  input: ReleaseFreezeInput
): Promise<{ riskFreeze: RiskFreezeDto; order: OrderSummaryDto; idempotentReplay?: boolean }> {
  const auth = req.auth!;
  const freezeId = requireUuid(idRaw, 'freezeId');
  const key = resolveIdempotencyKey(input.idempotencyKey, req.get('Idempotency-Key'));
  const reason = requireText(input.reason, 'reason', 1, 1000);
  const digest = payloadDigest({ freezeId, reason });

  return withTransaction(pool, async client => {
    const pointer = await client.query<{ order_id: string; anomaly_id: string | null }>(
      'SELECT order_id, anomaly_id FROM order_risk_freezes WHERE id = $1',
      [freezeId]
    );
    if (!pointer.rows[0]) throw notFound('Risk freeze not found.');
    const { order, company } = await lockFinanceOrder(client, auth, pointer.rows[0].order_id, 'finance.review');
    await lockIdempotencyKey(client, 'finance.freeze.release', auth, key);
    const replay = await replayV1Idempotent<{ riskFreeze: RiskFreezeDto; order: OrderSummaryDto }>(
      client,
      'finance.freeze.release',
      auth,
      key,
      digest
    );
    if (replay) return markReplay(replay);

    const freezeResult = await client.query<{ status: string; anomaly_id: string | null }>(
      `SELECT status, anomaly_id FROM order_risk_freezes WHERE id = $1 AND order_id = $2 FOR UPDATE`,
      [freezeId, order.id]
    );
    const freezeRow = freezeResult.rows[0];
    if (!freezeRow) throw notFound('Risk freeze not found.');
    if (freezeRow.status !== 'ACTIVE') {
      throw conflict('freeze_not_active', 'This risk freeze is no longer active.');
    }
    if (freezeRow.anomaly_id) {
      const anomaly = await client.query<{ status: string }>(
        'SELECT status FROM finance_anomalies WHERE id = $1',
        [freezeRow.anomaly_id]
      );
      const anomalyStatus = anomaly.rows[0]?.status;
      if (anomalyStatus === 'OPEN' || anomalyStatus === 'INVESTIGATING') {
        throw conflict('anomaly_not_resolved', 'Resolve the linked finance anomaly before releasing its freeze.');
      }
    }
    const label = actorLabel(auth);
    const released = await releaseFreeze(client, freezeId, {
      actorId: auth.user.id,
      actorLabel: label,
      note: reason,
    });
    await emitRiskReleased(client, {
      orderId: order.id,
      orderNo: order.order_no,
      companyId: company.id,
      customerName: company.short_name,
      freezeId,
      freezeType: released.freezeType,
      riskFrom: released.riskState.from,
      riskTo: released.riskState.to,
      actorId: auth.user.id,
      actorLabel: label,
      sourceType: 'MANUAL_RELEASE',
      sourceId: freezeId,
    });
    await auditFinance(client, req, {
      action: 'FINANCE_RISK_FREEZE_RELEASED',
      targetType: 'order_risk_freeze',
      targetId: freezeId,
      details: {
        orderId: order.id,
        orderNo: order.order_no,
        freezeType: released.freezeType,
        reason,
        riskState: released.riskState.to,
      },
      reason,
      beforeData: { status: 'ACTIVE', riskState: released.riskState.from },
      afterData: { status: 'RELEASED', riskState: released.riskState.to },
    });
    const riskFreeze = await loadFreezeDto(client, freezeId);
    const updatedOrder = await client.query<Record<string, unknown>>(
      'SELECT financial_state, risk_state, status FROM orders WHERE id = $1',
      [order.id]
    );
    const result = {
      riskFreeze,
      order: orderSummaryDto(
        {
          ...order,
          financial_state: String(updatedOrder.rows[0]?.financial_state ?? order.financial_state),
          risk_state: String(updatedOrder.rows[0]?.risk_state ?? released.riskState.to),
          status: String(updatedOrder.rows[0]?.status ?? order.status),
        },
        company
      ),
      idempotentReplay: false,
    };
    await storeV1Idempotent(client, 'finance.freeze.release', auth, key, digest, { type: 'order_risk_freeze', id: freezeId }, result);
    return result;
  });
}

export { rowInScope, usd };
