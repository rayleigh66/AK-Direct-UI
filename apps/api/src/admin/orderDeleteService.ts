import { randomUUID } from 'node:crypto';
import type { Request } from 'express';
import type { PoolClient } from 'pg';
import type { AuthConfig, AuthContext } from '../auth/types.js';
import type { DbPool } from '../db/pool.js';
import { withTransaction } from '../db/transaction.js';
import { HttpError } from '../http/errors.js';
import { auditActor, auditRequestMeta, writeSecurityAudit } from '../security/audit.js';
import { enqueueSecurityOutbox } from '../security/outbox.js';
import { STEP_UP_ACTIONS, buildStepUpTarget } from '../security/stepUp.js';
import { consumeStepUpInTransaction } from '../security/stepUpService.js';

/**
 * P11 order logical delete / archive (V1_ARCHITECTURE §4.6, R09-Q13, AT33).
 *
 * - DELETE is allowed only for a CANCELLED order with no retained customer
 *   funds, no ACTIVE settlement, no dispatch facts, no pending refund/
 *   reversal, no ACTIVE risk freeze/OPEN anomaly and a fully RELEASED (or
 *   absent) reservation.
 * - A dispatched/shipped/completed order can only be ARCHIVED.
 * - Nothing is physically deleted: order number, lines, snapshots, finance,
 *   approvals, performance and logs are preserved; the order only disappears
 *   from default lists.
 * - Sales request (`orders.delete.request`), manager/admin approve
 *   (`orders.delete.approve` + `ORDER_DELETE` step-up, requester cannot
 *   self-approve); admin may execute directly (step-up + reason + privileged
 *   audit + notifications).
 */

export type DeleteKind = 'DELETE' | 'ARCHIVE';
const ACTIVE_STATUSES = new Set(['SUBMITTED', 'PENDING_CONFIRMATION', 'CONFIRMED']);
const DISPATCHED_STATUSES = new Set(['SHIPPED', 'COMPLETED', 'DELIVERED']);
const FUNDS_RETAINED_STATES = new Set([
  'PARTIALLY_PAID',
  'PAID_PENDING_RECONCILE',
  'SETTLED',
  'OVERPAID_PENDING_REFUND',
  'REFUND_PENDING',
  'PARTIALLY_REFUNDED',
]);

export interface OrderDeleteEligibility {
  orderId: string;
  orderNo: string;
  status: string;
  deletable: boolean;
  archivable: boolean;
  suggestedKind: DeleteKind | null;
  /** Reasons a DELETE is blocked (empty when deletable). */
  blockers: string[];
  /** Reasons an ARCHIVE is blocked (empty when archivable). */
  archiveBlockers: string[];
}

interface OrderFacts {
  id: string;
  order_no: string;
  company_id: string;
  status: string;
  financial_state: string;
  risk_state: string;
  soft_deleted_at: Date | null;
  archived_at: Date | null;
  soft_delete_reason: string | null;
  archive_reason: string | null;
  assigned_sales_user_id: string | null;
  company_name: string;
}

export interface OrderDeleteRequestDto {
  id: string;
  orderId: string;
  orderNo: string;
  companyId: string;
  companyName: string;
  requestKind: DeleteKind;
  reason: string;
  orderStatusSnapshot: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED' | 'EXECUTED';
  requestedByUserId: string;
  requestedByLabel: string;
  requestedAt: string;
  decidedByUserId: string | null;
  decidedByLabel: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
  executedByUserId: string | null;
  executedByLabel: string | null;
  executedAt: string | null;
  privilegedDirect: boolean;
}

interface RequestRow {
  id: string;
  order_id: string;
  order_no: string;
  company_id: string;
  company_name: string;
  request_kind: DeleteKind;
  reason: string;
  order_status_snapshot: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED' | 'EXECUTED';
  requested_by_user_id: string;
  requested_by_label: string;
  requested_at: Date;
  decided_by_user_id: string | null;
  decided_by_label: string | null;
  decided_at: Date | null;
  decision_note: string | null;
  executed_by_user_id: string | null;
  executed_by_label: string | null;
  executed_at: Date | null;
  privileged_direct: boolean;
}

const REQUEST_SELECT = `
  SELECT r.*, o.order_no, o.company_id, c.short_name AS company_name
    FROM order_delete_requests r
    JOIN orders o ON o.id = r.order_id
    JOIN customer_companies c ON c.id = r.company_id
`;

function requestDto(row: RequestRow): OrderDeleteRequestDto {
  return {
    id: row.id,
    orderId: row.order_id,
    orderNo: row.order_no,
    companyId: row.company_id,
    companyName: row.company_name,
    requestKind: row.request_kind,
    reason: row.reason,
    orderStatusSnapshot: row.order_status_snapshot,
    status: row.status,
    requestedByUserId: row.requested_by_user_id,
    requestedByLabel: row.requested_by_label,
    requestedAt: new Date(row.requested_at).toISOString(),
    decidedByUserId: row.decided_by_user_id,
    decidedByLabel: row.decided_by_label,
    decidedAt: row.decided_at ? new Date(row.decided_at).toISOString() : null,
    decisionNote: row.decision_note,
    executedByUserId: row.executed_by_user_id,
    executedByLabel: row.executed_by_label,
    executedAt: row.executed_at ? new Date(row.executed_at).toISOString() : null,
    privilegedDirect: row.privileged_direct,
  };
}

async function lockOrderFacts(client: PoolClient, orderId: string): Promise<OrderFacts> {
  const result = await client.query<OrderFacts>(
    `SELECT o.id, o.order_no, o.company_id, o.status, o.financial_state, o.risk_state,
            o.soft_deleted_at, o.archived_at, o.soft_delete_reason, o.archive_reason,
            c.assigned_sales_user_id, c.short_name AS company_name
       FROM orders o JOIN customer_companies c ON c.id = o.company_id
      WHERE o.id = $1
      FOR UPDATE OF o`,
    [orderId]
  );
  const row = result.rows[0];
  if (!row) throw new HttpError(404, 'order_not_found', 'Order not found.');
  return row;
}

async function computeEligibility(client: PoolClient, order: OrderFacts): Promise<OrderDeleteEligibility> {
  // Sequential queries on the transaction client (pg deprecates pipelining
  // multiple client.query() calls before the previous one settles).
  const dispatch = await client.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM shipment_dispatches WHERE order_id = $1",
    [order.id]
  );
  const settlement = await client.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM order_settlements WHERE order_id = $1 AND status = 'ACTIVE'",
    [order.id]
  );
  const reservation = await client.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM order_reservations WHERE order_id = $1 AND status <> 'RELEASED'",
    [order.id]
  );
  const pendingRefund = await client.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM refund_requests WHERE order_id = $1 AND status IN ('PENDING','APPROVED')",
    [order.id]
  );
  const pendingReversal = await client.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM finance_reversals WHERE order_id = $1 AND status IN ('PENDING','APPROVED')",
    [order.id]
  );
  const activeFreeze = await client.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM order_risk_freezes WHERE order_id = $1 AND status = 'ACTIVE'",
    [order.id]
  );
  const openAnomaly = await client.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM finance_anomalies WHERE order_id = $1 AND status IN ('OPEN','INVESTIGATING')",
    [order.id]
  );
  const funds = await client.query<{ receipts: string; refunds: string }>(
    `SELECT
       COALESCE((SELECT SUM(amount_cents) FROM receipts WHERE order_id = $1 AND status = 'ACTIVE'), 0)::text AS receipts,
       COALESCE((SELECT SUM(amount_cents) FROM refund_executions WHERE order_id = $1), 0)::text AS refunds`,
    [order.id]
  );
  const activeReceipts = Number(funds.rows[0]?.receipts ?? '0');
  const executedRefunds = Number(funds.rows[0]?.refunds ?? '0');
  const netRetained = Math.max(0, activeReceipts - executedRefunds);
  const fundsRetained = netRetained > 0 || FUNDS_RETAINED_STATES.has(order.financial_state);
  const hasDispatch = Number(dispatch.rows[0]?.n ?? 0) > 0;
  const blockedByFinanceOrStock: string[] = [];
  if (fundsRetained) blockedByFinanceOrStock.push('funds_retained');
  if (Number(settlement.rows[0]?.n ?? 0) > 0) blockedByFinanceOrStock.push('active_settlement');
  if (Number(reservation.rows[0]?.n ?? 0) > 0) blockedByFinanceOrStock.push('reservation_not_released');
  if (Number(pendingRefund.rows[0]?.n ?? 0) > 0) blockedByFinanceOrStock.push('pending_refund');
  if (Number(pendingReversal.rows[0]?.n ?? 0) > 0) blockedByFinanceOrStock.push('pending_reversal');
  if (Number(activeFreeze.rows[0]?.n ?? 0) > 0) blockedByFinanceOrStock.push('active_freeze');
  if (Number(openAnomaly.rows[0]?.n ?? 0) > 0) blockedByFinanceOrStock.push('open_anomaly');

  const blockers: string[] = [];
  const archiveBlockers: string[] = [];
  const dispatched = hasDispatch || DISPATCHED_STATUSES.has(order.status);

  if (dispatched) {
    // Dispatched facts are immutable: only archive is possible.
    if (hasDispatch) blockers.push('dispatch_exists');
    if (order.status !== 'CANCELLED') blockers.push('not_cancelled');
    blockers.push('archive_only');
  } else if (order.status === 'CANCELLED') {
    blockers.push(...blockedByFinanceOrStock);
  } else if (ACTIVE_STATUSES.has(order.status)) {
    blockers.push('not_terminal');
  } else {
    blockers.push('not_cancelled');
  }

  if (dispatched) {
    // Archive is the only option; finance/stock cleanup does not block hiding
    // an already-dispatched order from default lists.
  } else if (order.status === 'CANCELLED') {
    archiveBlockers.push(...blockedByFinanceOrStock);
  } else {
    archiveBlockers.push('not_terminal');
  }

  return {
    orderId: order.id,
    orderNo: order.order_no,
    status: order.status,
    deletable: blockers.length === 0,
    archivable: archiveBlockers.length === 0,
    suggestedKind: blockers.length === 0 ? 'DELETE' : archiveBlockers.length === 0 ? 'ARCHIVE' : null,
    blockers,
    archiveBlockers,
  };
}

async function orderAlreadyRemoved(order: OrderFacts): Promise<boolean> {
  return order.soft_deleted_at !== null || order.archived_at !== null;
}

/**
 * For sales callers, the order must belong to a company they are currently
 * assigned to; read-all holders (manager/admin) may act on any order.
 */
function hasReadAll(auth: AuthContext): boolean {
  return (
    auth.user.permissions.includes('orders.read_all') ||
    auth.user.permissions.includes('sales.read_all') ||
    auth.user.permissions.includes('orders.delete.approve')
  );
}

async function loadRequest(client: PoolClient, requestId: string): Promise<RequestRow> {
  const result = await client.query<RequestRow>(
    `${REQUEST_SELECT} WHERE r.id = $1`,
    [requestId]
  );
  const row = result.rows[0];
  if (!row) throw new HttpError(404, 'delete_request_not_found', 'Order delete request not found.');
  return row;
}

export interface RequestOrderDeletionInput {
  kind?: unknown;
  requestKind?: unknown;
  reason?: unknown;
}

export async function requestOrderDeletion(
  pool: DbPool,
  auth: AuthContext,
  orderId: string,
  input: RequestOrderDeletionInput,
  req: Request
): Promise<{ request: OrderDeleteRequestDto; eligibility: OrderDeleteEligibility }> {
  const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
  if (!reason || reason.length > 1000) {
    throw new HttpError(400, 'invalid_request', 'A reason (1-1000 characters) is required.');
  }
  const rawKind = input.kind ?? input.requestKind;
  if (rawKind !== undefined && rawKind !== null && rawKind !== 'DELETE' && rawKind !== 'ARCHIVE') {
    throw new HttpError(400, 'invalid_request', 'kind must be DELETE or ARCHIVE.');
  }
  const meta = auditRequestMeta(req);
  return withTransaction(pool, async client => {
    const order = await lockOrderFacts(client, orderId);
    if (!hasReadAll(auth) && order.assigned_sales_user_id !== auth.user.id) {
      throw new HttpError(404, 'order_not_found', 'Order not found.');
    }
    if (await orderAlreadyRemoved(order)) {
      throw new HttpError(409, 'order_already_removed', 'The order is already logically deleted or archived.');
    }
    const eligibility = await computeEligibility(client, order);
    let kind: DeleteKind;
    if (rawKind === 'DELETE' || rawKind === 'ARCHIVE') {
      kind = rawKind;
    } else if (eligibility.suggestedKind) {
      kind = eligibility.suggestedKind;
    } else {
      throw new HttpError(409, 'order_not_deletable', 'The order does not meet the delete/archive prerequisites.', undefined, {
        blockers: [...new Set([...eligibility.blockers, ...eligibility.archiveBlockers])],
      });
    }
    const kindBlockers = kind === 'DELETE' ? eligibility.blockers : eligibility.archiveBlockers;
    if (kindBlockers.length > 0) {
      throw new HttpError(409, 'order_not_deletable', 'The order does not meet the delete/archive prerequisites.', undefined, {
        blockers: kindBlockers,
      });
    }
    const existing = await client.query(
      "SELECT 1 FROM order_delete_requests WHERE order_id = $1 AND status IN ('PENDING','APPROVED')",
      [orderId]
    );
    if (existing.rowCount) {
      throw new HttpError(409, 'delete_request_exists', 'An open delete/archive request already exists for this order.');
    }
    const requestId = randomUUID();
    await client.query(
      `INSERT INTO order_delete_requests
        (id, order_id, company_id, request_kind, reason, order_status_snapshot, status,
         requested_by_user_id, requested_by_label, requested_at, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, 'PENDING', $7, $8, now(), now(), now())`,
      [requestId, order.id, order.company_id, kind, reason, order.status, auth.user.id, auth.user.username]
    );
    await writeSecurityAudit(client, {
      ...auditActor(auth),
      action: 'ORDER_DELETION_REQUESTED',
      targetType: 'order_delete_request',
      targetId: requestId,
      reason,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      userAgentHash: meta.userAgentHash,
      details: { orderId: order.id, orderNo: order.order_no, requestKind: kind, orderStatus: order.status },
    });
    await enqueueSecurityOutbox(client, {
      eventType: 'ORDER_DELETION_REQUESTED',
      aggregateType: 'order_delete_request',
      aggregateId: requestId,
      orderId: order.id,
      companyId: order.company_id,
      dedupeSeed: `deletion-requested:${requestId}`,
      data: { orderNo: order.order_no },
      recipients: { permissionKeys: ['orders.delete.approve'], admins: true },
    });
    const request = await loadRequest(client, requestId);
    return { request: requestDto(request), eligibility };
  });
}

export interface ListOrderDeleteRequestsOptions {
  status?: string;
  scope: 'admin' | 'sales';
  actor: AuthContext;
}

export async function listOrderDeleteRequests(
  pool: DbPool,
  auth: AuthContext,
  options: ListOrderDeleteRequestsOptions
): Promise<OrderDeleteRequestDto[]> {
  const statusRaw = (options.status ?? '').trim().toUpperCase();
  const allowed = ['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED', 'EXECUTED'];
  const conditions: string[] = [];
  const params: unknown[] = [];
  if (statusRaw && statusRaw !== 'ALL') {
    if (!allowed.includes(statusRaw)) {
      throw new HttpError(400, 'invalid_request', 'Invalid request status filter.');
    }
    params.push(statusRaw);
    conditions.push(`r.status = $${params.length}`);
  }
  if (options.scope === 'sales' && !hasReadAll(auth)) {
    params.push(auth.user.id);
    conditions.push(`(r.requested_by_user_id = $${params.length} OR c.assigned_sales_user_id = $${params.length})`);
  }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const result = await pool.query<RequestRow>(
    `${REQUEST_SELECT} ${where} ORDER BY r.requested_at DESC, r.id LIMIT 200`,
    params
  );
  return result.rows.map(requestDto);
}

async function applyOrderRemoval(
  client: PoolClient,
  order: OrderFacts,
  requestId: string,
  kind: DeleteKind,
  reason: string,
  actor: AuthContext,
  options: {
    stepUpChallengeId: string;
    meta: ReturnType<typeof auditRequestMeta>;
    privileged: boolean;
    requesterUserId: string | null;
    request: RequestRow;
  }
): Promise<void> {
  const eventType = kind === 'DELETE' ? 'SOFT_DELETED' : 'ARCHIVED';
  if (kind === 'DELETE') {
    await client.query(
      `UPDATE orders
          SET soft_deleted_at = now(), soft_deleted_by_user_id = $2,
              soft_delete_reason = $3, soft_delete_request_id = $4, updated_at = now()
        WHERE id = $1`,
      [order.id, actor.user.id, reason, requestId]
    );
  } else {
    await client.query(
      `UPDATE orders
          SET archived_at = now(), archived_by_user_id = $2,
              archive_reason = $3, updated_at = now()
        WHERE id = $1`,
      [order.id, actor.user.id, reason]
    );
  }
  await client.query(
    `INSERT INTO order_status_history
      (id, order_id, event_type, from_status, to_status, actor_type, actor_id,
       actor_label, reason, details)
     VALUES ($1, $2, $3, $4, $4, 'internal', $5, $6, $7, $8::jsonb)`,
    [
      randomUUID(),
      order.id,
      eventType,
      order.status,
      actor.user.id,
      actor.user.username,
      reason,
      JSON.stringify({ requestId, kind, privileged: options.privileged }),
    ]
  );
  const auditAction = kind === 'DELETE' ? 'ORDER_SOFT_DELETED' : 'ORDER_ARCHIVED';
  await writeSecurityAudit(client, {
    ...auditActor(actor),
    action: auditAction,
    targetType: 'order',
    targetId: order.id,
    reason,
    stepUpChallengeId: options.stepUpChallengeId,
    requestId: options.meta.requestId,
    ipHash: options.meta.ipHash,
    userAgentHash: options.meta.userAgentHash,
    privileged: options.privileged,
    details: {
      orderNo: order.order_no,
      requestId,
      requestKind: kind,
      orderStatus: order.status,
      requestedByUserId: options.requesterUserId,
      newlyVisible: 'hidden_from_default_lists',
    },
    beforeData: { softDeletedAt: null, archivedAt: null },
    afterData: kind === 'DELETE' ? { softDeletedAt: 'now' } : { archivedAt: 'now' },
  });
  const eventName = kind === 'DELETE' ? 'ORDER_SOFT_DELETED' : 'ORDER_ARCHIVED';
  const recipients = options.requesterUserId
    ? { admins: true, internalUserIds: [options.requesterUserId], currentSales: true }
    : { admins: true, currentSales: true };
  await enqueueSecurityOutbox(client, {
    eventType: eventName,
    aggregateType: 'order',
    aggregateId: order.id,
    orderId: order.id,
    companyId: order.company_id,
    dedupeSeed: `order-removed:${order.id}:${kind}:${requestId}`,
    data: { orderNo: order.order_no },
    recipients,
  });
}

export interface DecideOrderDeleteInput {
  decision?: unknown;
  note?: unknown;
  stepUpToken?: unknown;
}

export async function decideOrderDeleteRequest(
  pool: DbPool,
  auth: AuthContext,
  config: AuthConfig,
  requestId: string,
  input: DecideOrderDeleteInput,
  req: Request
): Promise<{ request: OrderDeleteRequestDto }> {
  if (input.decision !== 'approve' && input.decision !== 'reject') {
    throw new HttpError(400, 'invalid_request', 'decision must be approve or reject.');
  }
  const decision = input.decision;
  const note = typeof input.note === 'string' ? input.note.trim().slice(0, 1000) : '';
  const stepUpToken = typeof input.stepUpToken === 'string' ? input.stepUpToken : undefined;
  const meta = auditRequestMeta(req);

  return withTransaction(pool, async client => {
    let challengeId = '';
    if (decision === 'approve') {
      const challenge = await consumeStepUpInTransaction(
        client,
        auth,
        config.securityEncryptionKey,
        {
          action: STEP_UP_ACTIONS.ORDER_DELETE,
          target: buildStepUpTarget('order_delete_request', requestId),
          params: { decision: 'approve' },
          token: stepUpToken,
        }
      );
      challengeId = challenge.challengeId;
    }
    const locked = await client.query<RequestRow>(
      `${REQUEST_SELECT} WHERE r.id = $1 FOR UPDATE OF r`,
      [requestId]
    );
    const request = locked.rows[0];
    if (!request) throw new HttpError(404, 'delete_request_not_found', 'Order delete request not found.');
    if (request.status !== 'PENDING') {
      throw new HttpError(409, 'request_not_pending', 'Only a pending request can be decided.');
    }
    if (decision === 'reject') {
      if (!note) {
        throw new HttpError(400, 'invalid_request', 'A decision note is required when rejecting.');
      }
      await client.query(
        `UPDATE order_delete_requests
            SET status = 'REJECTED', decided_by_user_id = $2, decided_by_label = $3,
                decided_at = now(), decision_note = $4, updated_at = now()
          WHERE id = $1`,
        [requestId, auth.user.id, auth.user.username, note]
      );
      await writeSecurityAudit(client, {
        ...auditActor(auth),
        action: 'ORDER_DELETION_REJECTED',
        targetType: 'order_delete_request',
        targetId: requestId,
        reason: note,
        requestId: meta.requestId,
        ipHash: meta.ipHash,
        userAgentHash: meta.userAgentHash,
        details: { orderId: request.order_id, orderNo: request.order_no, requestKind: request.request_kind },
      });
      await enqueueSecurityOutbox(client, {
        eventType: 'ORDER_DELETION_REJECTED',
        aggregateType: 'order_delete_request',
        aggregateId: requestId,
        orderId: request.order_id,
        companyId: request.company_id,
        dedupeSeed: `deletion-rejected:${requestId}`,
        data: { orderNo: request.order_no },
        recipients: {
          internalUserIds: [request.requested_by_user_id],
          currentSales: true,
        },
      });
      return { request: requestDto(await loadRequest(client, requestId)) };
    }

    // Approve: requester cannot approve their own request (admin direct path is separate).
    if (request.requested_by_user_id === auth.user.id) {
      throw new HttpError(
        409,
        'self_approval_forbidden',
        'The requester cannot approve their own delete/archive request; the highest administrator may use the direct execution path.'
      );
    }
    const order = await lockOrderFacts(client, request.order_id);
    if (await orderAlreadyRemoved(order)) {
      throw new HttpError(409, 'order_already_removed', 'The order is already logically deleted or archived.');
    }
    const eligibility = await computeEligibility(client, order);
    const kindBlockers = request.request_kind === 'DELETE' ? eligibility.blockers : eligibility.archiveBlockers;
    if (kindBlockers.length > 0) {
      throw new HttpError(409, 'order_not_deletable', 'The order no longer meets the delete/archive prerequisites.', undefined, {
        blockers: kindBlockers,
      });
    }
    await client.query(
      `UPDATE order_delete_requests
          SET status = 'EXECUTED', decided_by_user_id = $2, decided_by_label = $3,
              decided_at = now(), decision_note = $4, executed_by_user_id = $2,
              executed_by_label = $3, executed_at = now(), step_up_challenge_id = $5,
              updated_at = now()
        WHERE id = $1`,
      [requestId, auth.user.id, auth.user.username, note || null, challengeId]
    );
    await applyOrderRemoval(client, order, requestId, request.request_kind, request.reason, auth, {
      stepUpChallengeId: challengeId,
      meta,
      privileged: false,
      requesterUserId: request.requested_by_user_id,
      request,
    });
    await enqueueSecurityOutbox(client, {
      eventType: 'ORDER_DELETION_APPROVED',
      aggregateType: 'order_delete_request',
      aggregateId: requestId,
      orderId: request.order_id,
      companyId: request.company_id,
      dedupeSeed: `deletion-approved:${requestId}`,
      data: { orderNo: request.order_no },
      recipients: {
        internalUserIds: [request.requested_by_user_id],
        currentSales: true,
      },
    });
    return { request: requestDto(await loadRequest(client, requestId)) };
  });
}

export interface DirectOrderDeleteInput {
  kind?: unknown;
  requestKind?: unknown;
  reason?: unknown;
  stepUpToken?: unknown;
}

export async function executeDirectOrderDeletion(
  pool: DbPool,
  auth: AuthContext,
  config: AuthConfig,
  orderId: string,
  input: DirectOrderDeleteInput,
  req: Request
): Promise<{ request: OrderDeleteRequestDto; order: { id: string; orderNo: string; status: string; softDeletedAt: string | null; archivedAt: string | null } }> {
  if (auth.user.type !== 'internal' || !auth.user.roles.includes('admin')) {
    throw new HttpError(403, 'forbidden', 'Only the highest administrator may directly delete/archive an order.');
  }
  const rawKind = input.kind ?? input.requestKind;
  if (rawKind !== 'DELETE' && rawKind !== 'ARCHIVE') {
    throw new HttpError(400, 'invalid_request', 'kind must be DELETE or ARCHIVE.');
  }
  const kind: DeleteKind = rawKind;
  const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
  if (!reason || reason.length > 1000) {
    throw new HttpError(400, 'invalid_request', 'A reason (1-1000 characters) is required.');
  }
  const stepUpToken = typeof input.stepUpToken === 'string' ? input.stepUpToken : undefined;
  const meta = auditRequestMeta(req);

  return withTransaction(pool, async client => {
    const challenge = await consumeStepUpInTransaction(
      client,
      auth,
      config.securityEncryptionKey,
      {
        action: STEP_UP_ACTIONS.ORDER_DELETE,
        target: buildStepUpTarget('order', orderId),
        params: { kind },
        token: stepUpToken,
      }
    );
    const order = await lockOrderFacts(client, orderId);
    if (await orderAlreadyRemoved(order)) {
      throw new HttpError(409, 'order_already_removed', 'The order is already logically deleted or archived.');
    }
    const eligibility = await computeEligibility(client, order);
    const kindBlockers = kind === 'DELETE' ? eligibility.blockers : eligibility.archiveBlockers;
    if (kindBlockers.length > 0) {
      throw new HttpError(409, 'order_not_deletable', 'The order does not meet the delete/archive prerequisites.', undefined, {
        blockers: kindBlockers,
      });
    }
    const requestId = randomUUID();
    await client.query(
      `INSERT INTO order_delete_requests
        (id, order_id, company_id, request_kind, reason, order_status_snapshot, status,
         requested_by_user_id, requested_by_label, requested_at,
         decided_by_user_id, decided_by_label, decided_at,
         executed_by_user_id, executed_by_label, executed_at,
         step_up_challenge_id, privileged_direct, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, 'EXECUTED', $7, $8, now(),
               $7, $8, now(), $7, $8, now(), $9, true, now(), now())`,
      [
        requestId,
        order.id,
        order.company_id,
        kind,
        reason,
        order.status,
        auth.user.id,
        auth.user.username,
        challenge.challengeId,
      ]
    );
    await applyOrderRemoval(client, order, requestId, kind, reason, auth, {
      stepUpChallengeId: challenge.challengeId,
      meta,
      privileged: true,
      requesterUserId: null,
      request: {
        id: requestId,
        order_id: order.id,
        order_no: order.order_no,
        company_id: order.company_id,
        company_name: order.company_name,
        request_kind: kind,
        reason,
        order_status_snapshot: order.status,
        status: 'EXECUTED',
        requested_by_user_id: auth.user.id,
        requested_by_label: auth.user.username,
        requested_at: new Date(),
        decided_by_user_id: auth.user.id,
        decided_by_label: auth.user.username,
        decided_at: new Date(),
        decision_note: null,
        executed_by_user_id: auth.user.id,
        executed_by_label: auth.user.username,
        executed_at: new Date(),
        privileged_direct: true,
      },
    });
    const request = await loadRequest(client, requestId);
    return {
      request: requestDto(request),
      order: {
        id: order.id,
        orderNo: order.order_no,
        status: order.status,
        softDeletedAt: kind === 'DELETE' ? new Date().toISOString() : null,
        archivedAt: kind === 'ARCHIVE' ? new Date().toISOString() : null,
      },
    };
  });
}
