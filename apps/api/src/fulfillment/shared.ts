import { createHash, randomUUID } from 'node:crypto';
import type { Request } from 'express';
import type { PoolClient } from 'pg';
import type { AuthConfig, AuthContext } from '../auth/types.js';
import type { DbPool } from '../db/pool.js';
import { HttpError } from '../http/errors.js';
import { auditActor, auditRequestMeta, writeSecurityAudit } from '../security/audit.js';
import { STEP_UP_ACTIONS, buildStepUpTarget } from '../security/stepUp.js';
import { consumeStepUpInTransaction } from '../security/stepUpService.js';
import { enqueueOutbox, type InternalNotificationEvent } from '../notifications/outbox.js';

/**
 * Shared helpers for P24–P29 fulfilment, after-sales and inventory corrections.
 * Read scope: read-all holders (admin/manager) see every order; salespeople see
 * only orders of companies currently assigned to them. Write scope follows the
 * same rule; customer routes are strictly limited to the caller's company.
 */

export interface ServiceMeta {
  ipHash: string | null;
  userAgentHash: string | null;
  requestId: string | null;
}

export function metaOf(req: Request): ServiceMeta {
  const meta = auditRequestMeta(req);
  return { ipHash: meta.ipHash, userAgentHash: meta.userAgentHash, requestId: meta.requestId };
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function requireUuid(value: unknown, field = 'id'): string {
  if (typeof value !== 'string' || !UUID_RE.test(value.trim())) {
    throw new HttpError(400, 'invalid_request', `${field} must be a UUID.`);
  }
  return value.trim();
}

export function optionalUuid(value: unknown, field: string): string | null {
  if (value === undefined || value === null || value === '') return null;
  return requireUuid(value, field);
}

export function requireText(value: unknown, field: string, max: number): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new HttpError(400, 'invalid_request', `${field} is required.`);
  }
  const trimmed = value.trim();
  if (trimmed.length > max) throw new HttpError(400, 'invalid_request', `${field} is too long.`);
  return trimmed;
}

export function optionalText(value: unknown, field: string, max: number): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw new HttpError(400, 'invalid_request', `${field} must be a string.`);
  const trimmed = value.trim();
  if (trimmed.length > max) throw new HttpError(400, 'invalid_request', `${field} is too long.`);
  return trimmed || null;
}

export function requireInt(value: unknown, field: string, min: number, max: number): number {
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new HttpError(400, 'invalid_request', `${field} must be an integer between ${min} and ${max}.`);
  }
  return parsed;
}

export function optionalInt(value: unknown, field: string, min: number, max: number): number | null {
  if (value === undefined || value === null || value === '') return null;
  return requireInt(value, field, min, max);
}

export function optionalNumber(value: unknown, field: string, min: number, max: number): number | null {
  if (value === undefined || value === null || value === '') return null;
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
    throw new HttpError(400, 'invalid_request', `${field} must be a number between ${min} and ${max}.`);
  }
  return parsed;
}

export function optionalDate(value: unknown, field: string): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value.trim())) {
    throw new HttpError(400, 'invalid_request', `${field} must be YYYY-MM-DD.`);
  }
  const parsed = new Date(`${value.trim()}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) throw new HttpError(400, 'invalid_request', `${field} is not a valid date.`);
  return value.trim();
}

export function optionalTimestamp(value: unknown, field: string): Date | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') throw new HttpError(400, 'invalid_request', `${field} must be an ISO timestamp.`);
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) throw new HttpError(400, 'invalid_request', `${field} must be an ISO timestamp.`);
  return parsed;
}

export function requireIdempotencyKey(value: unknown, required = true): string {
  if (value === undefined || value === null || value === '') {
    if (!required) return randomUUID();
    throw new HttpError(400, 'invalid_request', 'idempotencyKey is required (8-128 characters).');
  }
  if (typeof value !== 'string') throw new HttpError(400, 'invalid_request', 'idempotencyKey must be a string.');
  const key = value.trim();
  if (key.length < 8 || key.length > 128) {
    throw new HttpError(400, 'invalid_request', 'idempotencyKey must be 8-128 characters.');
  }
  return key;
}

export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(item => stableStringify(item)).join(',')}]`;
  const source = value as Record<string, unknown>;
  const keys = Object.keys(source).sort();
  return `{${keys.map(key => `${JSON.stringify(key)}:${stableStringify(source[key])}`).join(',')}}`;
}

export function payloadDigest(payload: unknown): string {
  return createHash('sha256').update(stableStringify(payload), 'utf8').digest('hex');
}

interface IdempotencyClaim {
  replayed: boolean;
  result?: unknown;
}

/**
 * Claims an idempotency key inside the caller's transaction. The unique index
 * makes concurrent retries serialize; same key + different payload → 409.
 */
export async function claimIdempotency(
  client: PoolClient,
  scope: string,
  auth: AuthContext,
  key: string,
  payload: unknown
): Promise<IdempotencyClaim> {
  const digest = payloadDigest(payload);
  const inserted = await client.query(
    `INSERT INTO v1_action_idempotency
      (id, scope, actor_type, actor_id, idempotency_key, payload_digest, result)
     VALUES ($1, $2, $3, $4, $5, $6, '{}'::jsonb)
     ON CONFLICT (scope, actor_type, actor_id, idempotency_key) DO NOTHING`,
    [randomUUID(), scope, auth.user.type, auth.user.id, key, digest]
  );
  if (inserted.rowCount === 1) return { replayed: false };
  const existing = await client.query<{ payload_digest: string; result: unknown }>(
    `SELECT payload_digest, result FROM v1_action_idempotency
      WHERE scope = $1 AND actor_type = $2 AND actor_id = $3 AND idempotency_key = $4`,
    [scope, auth.user.type, auth.user.id, key]
  );
  const row = existing.rows[0];
  if (!row) throw new HttpError(409, 'idempotency_conflict', 'The idempotency key could not be resolved.');
  if (row.payload_digest !== digest) {
    throw new HttpError(409, 'idempotency_conflict', 'The idempotency key was already used with different parameters.');
  }
  return { replayed: true, result: row.result };
}

export async function finishIdempotency(
  client: PoolClient,
  scope: string,
  auth: AuthContext,
  key: string,
  resourceType: string,
  resourceId: string,
  result: unknown
): Promise<void> {
  await client.query(
    `UPDATE v1_action_idempotency
        SET resource_type = $5, resource_id = $6, result = $7::jsonb
      WHERE scope = $1 AND actor_type = $2 AND actor_id = $3 AND idempotency_key = $4`,
    [scope, auth.user.type, auth.user.id, key, resourceType, resourceId, JSON.stringify(result ?? {})]
  );
}

export function canReadAllOrders(auth: AuthContext): boolean {
  return (
    auth.user.type === 'internal' &&
    (auth.user.permissions.includes('orders.read_all') ||
      auth.user.permissions.includes('sales.read_all') ||
      auth.user.permissions.includes('orders.operate_on_behalf'))
  );
}

export function isAdmin(auth: AuthContext): boolean {
  return auth.user.type === 'internal' && auth.user.roles.includes('admin');
}

export interface OrderScopeRow {
  id: string;
  order_no: string;
  company_id: string;
  company_code: string;
  company_name: string;
  assigned_sales_user_id: string | null;
  submitted_by_user_id: string;
  submitted_by_username: string;
  status: string;
  financial_state: string;
  risk_state: string;
  inventory_state: string;
  fulfillment_state: string;
  expected_ship_date: string;
  promised_ship_date: string | null;
  shipping_method: string;
  reference_total_cents: string;
  final_total_cents: string | null;
  shipped_at: Date | null;
  delivered_at: Date | null;
  completed_at: Date | null;
  cancelled_at: Date | null;
  submitted_at: Date;
  confirmed_at: Date | null;
  financial_state_updated_at: Date | null;
  soft_deleted_at: Date | null;
  archived_at: Date | null;
}

const ORDER_SCOPE_SELECT = `
  SELECT o.id, o.order_no, o.company_id, c.customer_code AS company_code,
         c.short_name AS company_name, c.assigned_sales_user_id,
         o.submitted_by_user_id, cu.username AS submitted_by_username,
         o.status, o.financial_state, o.risk_state, o.inventory_state, o.fulfillment_state,
         to_char(o.expected_ship_date, 'YYYY-MM-DD') AS expected_ship_date,
         to_char(o.promised_ship_date, 'YYYY-MM-DD') AS promised_ship_date,
         o.shipping_method, o.reference_total_cents::text, o.final_total_cents::text,
         o.shipped_at, o.delivered_at, o.completed_at, o.cancelled_at, o.submitted_at,
         o.confirmed_at, o.financial_state_updated_at, o.soft_deleted_at, o.archived_at
    FROM orders o
    JOIN customer_companies c ON c.id = o.company_id
    JOIN customer_users cu ON cu.id = o.submitted_by_user_id
`;

/** Locks company → order and returns the order facts; enforces read/write scope. */
export async function lockOrderForFulfillment(
  client: PoolClient,
  auth: AuthContext,
  orderId: string,
  options: { write?: boolean } = {}
): Promise<OrderScopeRow> {
  if (auth.user.type !== 'internal') throw new HttpError(403, 'forbidden', 'An internal session is required.');
  const pointer = await client.query<{ company_id: string }>(
    'SELECT company_id FROM orders WHERE id = $1',
    [orderId]
  );
  if (!pointer.rows[0]) throw new HttpError(404, 'order_not_found', 'Order not found.');
  await client.query('SELECT id FROM customer_companies WHERE id = $1 FOR UPDATE', [pointer.rows[0].company_id]);
  const result = await client.query<OrderScopeRow>(
    `${ORDER_SCOPE_SELECT} WHERE o.id = $1 FOR UPDATE OF o`,
    [orderId]
  );
  const row = result.rows[0];
  if (!row) throw new HttpError(404, 'order_not_found', 'Order not found.');
  if (!canReadAllOrders(auth) && row.assigned_sales_user_id !== auth.user.id) {
    // Never disclose foreign orders to salespeople.
    throw new HttpError(404, 'order_not_found', 'Order not found.');
  }
  return row;
}

export async function loadOrderScopeRow(
  queryable: Pick<DbPool, 'query'>,
  auth: AuthContext,
  orderId: string
): Promise<OrderScopeRow> {
  const result = await queryable.query<OrderScopeRow>(`${ORDER_SCOPE_SELECT} WHERE o.id = $1`, [orderId]);
  const row = result.rows[0];
  if (!row) throw new HttpError(404, 'order_not_found', 'Order not found.');
  if (!canReadAllOrders(auth) && row.assigned_sales_user_id !== auth.user.id) {
    throw new HttpError(404, 'order_not_found', 'Order not found.');
  }
  return row;
}

export async function loadCustomerOrder(
  queryable: Pick<DbPool, 'query'>,
  auth: AuthContext,
  orderId: string
): Promise<OrderScopeRow> {
  if (auth.user.type !== 'customer' || !auth.user.companyId) {
    throw new HttpError(403, 'forbidden', 'A customer session is required.');
  }
  const result = await queryable.query<OrderScopeRow>(
    `${ORDER_SCOPE_SELECT} WHERE o.id = $1 AND o.company_id = $2`,
    [orderId, auth.user.companyId]
  );
  const row = result.rows[0];
  if (!row) throw new HttpError(404, 'order_not_found', 'Order not found.');
  return row;
}

export interface AuditExtra {
  reason?: string | null;
  stepUpChallengeId?: string | null;
  privileged?: boolean;
  onBehalfOfUserId?: string | null;
  beforeData?: unknown;
  afterData?: unknown;
  details?: Record<string, unknown>;
}

export async function auditFulfillment(
  sink: Pick<DbPool, 'query'>,
  auth: AuthContext,
  meta: ServiceMeta,
  action: string,
  targetType: string,
  targetId: string,
  extra: AuditExtra = {}
): Promise<void> {
  await writeSecurityAudit(sink, {
    ...auditActor(auth),
    action,
    targetType,
    targetId,
    reason: extra.reason ?? null,
    stepUpChallengeId: extra.stepUpChallengeId ?? null,
    privileged: extra.privileged === true,
    onBehalfOfUserId: extra.onBehalfOfUserId ?? null,
    requestId: meta.requestId,
    ipHash: meta.ipHash,
    userAgentHash: meta.userAgentHash,
    details: extra.details ?? {},
    beforeData: extra.beforeData,
    afterData: extra.afterData,
  });
}

export async function enqueueFulfillmentOutbox(
  client: PoolClient,
  eventType: InternalNotificationEvent,
  input: {
    aggregateType: string;
    aggregateId: string;
    orderId?: string | null;
    companyId?: string | null;
    dedupeSeed: string;
    data: Record<string, unknown>;
    recipients?: {
      internalUserIds?: string[];
      permissionKeys?: string[];
      currentSales?: boolean;
      admins?: boolean;
      customerUserIds?: string[];
      customerCompany?: boolean;
    };
  }
): Promise<{ id: string; dedupeKey: string; inserted: boolean }> {
  return enqueueOutbox(client, {
    eventType,
    aggregateType: input.aggregateType,
    aggregateId: input.aggregateId,
    orderId: input.orderId ?? null,
    companyId: input.companyId ?? null,
    dedupeSeed: input.dedupeSeed,
    data: input.data as never,
    recipients: input.recipients as never,
  });
}

/** Step-up consumption helper for correction approval/execution (params bound). */
export async function consumeCorrectionStepUp(
  client: PoolClient,
  auth: AuthContext,
  config: AuthConfig,
  action: typeof STEP_UP_ACTIONS.INVENTORY_CORRECTION_APPROVE | typeof STEP_UP_ACTIONS.INVENTORY_CORRECTION_EXECUTE,
  correctionId: string,
  params: Record<string, unknown>,
  token: string | undefined
): Promise<string> {
  const challenge = await consumeStepUpInTransaction(client, auth, config.securityEncryptionKey, {
    action,
    target: buildStepUpTarget('correction', correctionId),
    params,
    token,
  });
  return challenge.challengeId;
}

export function stepUpHeader(req: Request): string | undefined {
  const value = req.get('X-Step-Up-Token');
  return typeof value === 'string' && value.trim() ? value : undefined;
}

export function iso(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export function dateOnly(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString().slice(0, 10);
}

export { STEP_UP_ACTIONS };
