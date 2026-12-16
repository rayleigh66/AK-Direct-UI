import type { PoolClient } from 'pg';
import type { DbPool } from '../db/pool.js';
import { HttpError } from '../http/errors.js';
import type { AuthConfig, AuthContext } from '../auth/types.js';
import { consumeStepUpInTransaction } from '../security/stepUpService.js';
import { STEP_UP_ACTIONS, buildStepUpTarget } from '../security/stepUp.js';
import { writeOperationAudit } from './proxyAudit.js';

/**
 * P11 privileged administrator proxy operations (R02-Q08).
 *
 * An admin holding `orders.operate_on_behalf` may perform salesperson order
 * writes (plan save, confirmation, extension/release requests) on behalf of
 * the order's CURRENT assigned salesperson. Every proxy write:
 *   - requires a non-empty `reason`;
 *   - consumes a one-time step-up bound to action `ORDER_OPERATE_ON_BEHALF`,
 *     target `order:<orderId>` and params = the exact request body minus
 *     `stepUpToken`;
 *   - keeps the real actor (admin) on order history/audit rows and records
 *     `on_behalf_of_user_id` (current salesperson), `privileged=true`, `reason`
 *     and the consumed step-up challenge;
 *   - reuses the exact same business validation as the salesperson path (price
 *     approval / BELOW_FLOOR / floor exceptions / acceptance / inventory /
 *     status / tenant) — nothing is bypassed;
 *   - NEVER accepts or rejects a plan for the buyer.
 */

export interface ProxyOperation {
  config: AuthConfig;
  /** Exact request body without `stepUpToken`; bound into the step-up digest. */
  params: unknown;
  /** Validated non-empty reason (1-500 chars). */
  reason: string;
  stepUpToken?: string;
}

export interface ProxyOrderContext {
  onBehalfOfUserId: string | null;
  onBehalfOfLabel: string | null;
  stepUpChallengeId: string | null;
}

export interface ProxyResponseMeta {
  operatorUserId: string;
  operatorLabel: string;
  onBehalfOfUserId: string | null;
  onBehalfOfLabel: string | null;
  reason: string;
  privileged: true;
}

const MAX_REASON_LENGTH = 500;

export function parseProxyReason(value: unknown): string {
  if (typeof value !== 'string') {
    throw new HttpError(400, 'reason_required', 'A reason (1-500 characters) is required for a privileged proxy operation.');
  }
  const reason = value.trim();
  if (reason.length < 1 || reason.length > MAX_REASON_LENGTH) {
    throw new HttpError(400, 'reason_required', 'A reason (1-500 characters) is required for a privileged proxy operation.');
  }
  return reason;
}

/** Exact params bound into the step-up token: request body minus `stepUpToken`. */
export function proxyBindingParams(body: unknown): Record<string, unknown> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return {};
  const { stepUpToken: _ignored, ...rest } = body as Record<string, unknown>;
  return rest;
}

export function proxyTokenFromRequest(headerValue: string | undefined, body: unknown): string | undefined {
  if (typeof headerValue === 'string' && headerValue.trim()) return headerValue.trim();
  const bodyToken = (body as { stepUpToken?: unknown } | null)?.stepUpToken;
  if (typeof bodyToken === 'string' && bodyToken.trim()) return bodyToken.trim();
  return undefined;
}

/**
 * Consumes the ORDER_OPERATE_ON_BEHALF step-up inside the business transaction
 * (after idempotent replay, before business state checks, so a failed
 * operation rolls the consumption back). Throws 403 `step_up_required`.
 */
export async function consumeProxyStepUp(
  client: PoolClient,
  auth: AuthContext,
  proxy: ProxyOperation,
  orderId: string
): Promise<string> {
  const consumed = await consumeStepUpInTransaction(
    client,
    auth,
    proxy.config.securityEncryptionKey,
    {
      action: STEP_UP_ACTIONS.ORDER_OPERATE_ON_BEHALF,
      target: buildStepUpTarget('order', orderId),
      params: proxy.params,
      token: proxy.stepUpToken,
    }
  );
  return consumed.challengeId;
}

/** Context attached to audit rows, order history details and API responses. */
export function proxyAuditDetails(
  auth: AuthContext,
  onBehalfOfUserId: string | null,
  onBehalfOfLabel: string | null,
  proxy: ProxyOperation,
  stepUpChallengeId: string
): Record<string, unknown> {
  return {
    proxy: true,
    privileged: true,
    operatorUserId: auth.user.id,
    operatorLabel: auth.user.username,
    onBehalfOfUserId,
    onBehalfOfLabel,
    reason: proxy.reason,
    stepUpChallengeId,
  };
}

export interface ProxyAuditInput {
  action: string;
  order: { id: string; order_no: string };
  onBehalfOfUserId: string | null;
  onBehalfOfLabel: string | null;
  proxy: ProxyOperation;
  stepUpChallengeId: string;
  details?: Record<string, unknown>;
  beforeData?: unknown;
  afterData?: unknown;
}

export async function writeProxyAudit(client: PoolClient, auth: AuthContext, input: ProxyAuditInput): Promise<void> {
  const roleLabel = auth.user.roles.includes('admin')
    ? 'admin'
    : auth.user.roles.join(',') || null;
  await writeOperationAudit(client, {
    actorType: auth.user.type,
    actorId: auth.user.id,
    actorLabel: auth.user.username,
    action: input.action,
    targetType: 'order',
    targetId: input.order.id,
    details: {
      orderNo: input.order.order_no,
      ...(input.details ?? {}),
      ...proxyAuditDetails(
        auth,
        input.onBehalfOfUserId,
        input.onBehalfOfLabel,
        input.proxy,
        input.stepUpChallengeId
      ),
    },
    privileged: true,
    onBehalfOfUserId: input.onBehalfOfUserId,
    reason: input.proxy.reason,
    stepUpChallengeId: input.stepUpChallengeId,
    sessionId: auth.sessionId,
    actorRole: roleLabel,
    beforeData: input.beforeData,
    afterData: input.afterData,
  });
}

/** Response metadata; on_behalf_of is the order's current assigned salesperson. */
export async function proxyResponseMeta(
  db: Pick<DbPool, 'query'>,
  auth: AuthContext,
  assignedSalesUserId: string | null,
  reason: string
): Promise<ProxyResponseMeta> {
  let onBehalfOfLabel: string | null = null;
  if (assignedSalesUserId) {
    const rows = await db.query<{ email: string }>(
      'SELECT email FROM internal_users WHERE id = $1',
      [assignedSalesUserId]
    );
    onBehalfOfLabel = rows.rows[0]?.email ?? null;
  }
  return {
    operatorUserId: auth.user.id,
    operatorLabel: auth.user.username,
    onBehalfOfUserId: assignedSalesUserId,
    onBehalfOfLabel,
    reason,
    privileged: true,
  };
}

export const CUSTOMER_ONLY_ACTION_ERROR = {
  status: 403 as const,
  code: 'customer_only_action',
  message:
    'Buyer plan acceptance must be performed by an authorized customer account; privileged proxy cannot accept or reject a plan on behalf of the buyer.',
};
