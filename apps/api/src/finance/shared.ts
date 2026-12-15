/**
 * Shared finance-domain helpers for P18–P23.
 *
 * Every finance write runs in ONE PostgreSQL transaction (see withTransaction)
 * and follows the canonical lock order `customer_companies -> orders ->
 * child rows -> ledgers -> reservation -> inventory`. This module centralises
 * request validation, data-scope resolution, in-transaction session/permission
 * revalidation, audit, append-only finance events and the transactional outbox
 * adapter so every service uses the same rules.
 */
import { randomUUID } from 'node:crypto';
import type { Request } from 'express';
import type { PoolClient } from 'pg';
import type { AuthConfig, AuthContext } from '../auth/types.js';
import { HttpError } from '../http/errors.js';
import { isUuid, requireUuid } from '../orders/validation.js';
import { assertCurrentSession } from '../orders/access.js';
import {
  auditActor,
  auditRequestMeta,
  writeSecurityAudit,
} from '../security/audit.js';
import { consumeStepUpInTransaction } from '../security/stepUpService.js';
import { enqueueOutbox, type EnqueueOutboxInput } from '../notifications/outbox.js';
import { formatUsdCents } from '../notifications/messages.js';

export { requireUuid, isUuid };
export type { AuthConfig, AuthContext };

export const MAX_FINANCE_AMOUNT_CENTS = 9_000_000_000_000;
export const MAX_NOTE_LENGTH = 1000;

// ---------------------------------------------------------------------------
// Validation helpers
// ---------------------------------------------------------------------------

export function invalid(message: string, code = 'invalid_request'): HttpError {
  return new HttpError(400, code, message);
}

export function notFound(message = 'Resource not found.'): HttpError {
  return new HttpError(404, 'not_found', message);
}

export function conflict(code: string, message: string, details?: Record<string, unknown>): HttpError {
  return new HttpError(409, code, message, undefined, details);
}

export function forbidden(message = 'You do not have permission for this action.'): HttpError {
  return new HttpError(403, 'forbidden', message);
}

const UUID_LOOSE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Accepts standard UUIDs (including version-agnostic fixtures) for FK lookups. */
export function requireUuidLoose(value: unknown, field: string): string {
  if (typeof value !== 'string' || !UUID_LOOSE.test(value.trim())) {
    throw invalid(`${field} must be a UUID.`);
  }
  return value.trim().toLowerCase();
}

export function requireText(
  value: unknown,
  field: string,
  min = 1,
  max = MAX_NOTE_LENGTH
): string {
  if (typeof value !== 'string') throw invalid(`${field} is required.`);
  const trimmed = value.trim();
  if (trimmed.length < min || trimmed.length > max) {
    throw invalid(`${field} must be between ${min} and ${max} characters.`);
  }
  return trimmed;
}

export function optionalText(value: unknown, field: string, max = MAX_NOTE_LENGTH): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') throw invalid(`${field} must be a string.`);
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.length > max) throw invalid(`${field} must be at most ${max} characters.`);
  return trimmed;
}

/** Integer USD cents, bounded and safe for bigint columns. */
export function requireCents(
  value: unknown,
  field: string,
  options: { min?: number; max?: number } = {}
): number {
  const min = options.min ?? 1;
  const max = options.max ?? MAX_FINANCE_AMOUNT_CENTS;
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    throw invalid(`${field} must be an integer number of USD cents (or numeric string).`, 'invalid_amount');
  }
  if (value < min || value > max) {
    throw invalid(`${field} is outside the allowed range.`, 'invalid_amount');
  }
  return value;
}

/** Accepts integer cents as number or canonical integer string (JSON safe). */
export function requireCentsInput(
  value: unknown,
  field: string,
  options: { min?: number; max?: number } = {}
): number {
  let parsed: unknown = value;
  if (typeof value === 'string' && /^-?[0-9]{1,16}$/.test(value.trim())) {
    parsed = Number(value.trim());
  }
  return requireCents(parsed, field, options);
}

export function parseIsoTimestamp(value: unknown, field: string): Date {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw invalid(`${field} must be an ISO-8601 timestamp.`);
  }
  const date = new Date(value.trim());
  if (Number.isNaN(date.getTime())) {
    throw invalid(`${field} must be an ISO-8601 timestamp.`);
  }
  return date;
}

const DATE_ONLY = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/;

/** Validates a calendar date `YYYY-MM-DD` and returns it unchanged. */
export function requireDateOnly(value: unknown, field: string): string {
  if (typeof value !== 'string') throw invalid(`${field} must be a YYYY-MM-DD date.`);
  const match = DATE_ONLY.exec(value.trim());
  if (!match) throw invalid(`${field} must be a YYYY-MM-DD date.`);
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    throw invalid(`${field} is not a valid calendar date.`);
  }
  return value.trim();
}

/** `from`/`to` date filters are optional YYYY-MM-DD; returns UTC instants. */
export function optionalDateRange(
  fromRaw: unknown,
  toRaw: unknown
): { from: Date | null; toExclusive: Date | null } {
  let from: Date | null = null;
  let toExclusive: Date | null = null;
  if (typeof fromRaw === 'string' && fromRaw.trim() !== '') {
    const day = requireDateOnly(fromRaw, 'from');
    from = new Date(`${day}T00:00:00.000Z`);
  }
  if (typeof toRaw === 'string' && toRaw.trim() !== '') {
    const day = requireDateOnly(toRaw, 'to');
    const end = new Date(`${day}T00:00:00.000Z`);
    end.setUTCDate(end.getUTCDate() + 1);
    toExclusive = end;
  }
  if (from && toExclusive && from.getTime() >= toExclusive.getTime()) {
    throw invalid('from must not be after to.');
  }
  return { from, toExclusive };
}

export function parseLimitOffset(
  limitRaw: unknown,
  offsetRaw: unknown,
  options: { defaultLimit?: number; maxLimit?: number } = {}
): { limit: number; offset: number } {
  const defaultLimit = options.defaultLimit ?? 100;
  const maxLimit = options.maxLimit ?? 500;
  let limit = defaultLimit;
  let offset = 0;
  if (limitRaw !== undefined && limitRaw !== null && limitRaw !== '') {
    const parsed = Number(limitRaw);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > maxLimit) {
      throw invalid(`limit must be an integer between 1 and ${maxLimit}.`);
    }
    limit = parsed;
  }
  if (offsetRaw !== undefined && offsetRaw !== null && offsetRaw !== '') {
    const parsed = Number(offsetRaw);
    if (!Number.isInteger(parsed) || parsed < 0 || parsed > 10_000_000) {
      throw invalid('offset must be a non-negative integer.');
    }
    offset = parsed;
  }
  return { limit, offset };
}

/** Normalises `APPROVE`/`approve` body decisions to canonical audit values. */
export function parseDecision(
  value: unknown,
  allowed: readonly string[] = ['APPROVE', 'REJECT']
): string {
  if (typeof value !== 'string') throw invalid('decision is required.');
  const upper = value.trim().toUpperCase();
  if (!allowed.includes(upper)) {
    throw invalid(`decision must be one of: ${allowed.join(', ')}.`);
  }
  return upper;
}

/** Step-up params use lower-case `approve`/`reject` (bound before signature). */
export function stepUpDecision(decision: string): 'approve' | 'reject' {
  return decision === 'APPROVE' ? 'approve' : 'reject';
}

// ---------------------------------------------------------------------------
// Actor / data scope
// ---------------------------------------------------------------------------

export function isAdminAuth(auth: AuthContext): boolean {
  return auth.user.type === 'internal' && auth.user.roles.includes('admin');
}

/**
 * Holders of `orders.read_all` / `customers.read_all` (admin, manager) act on
 * all orders; every other internal user (sales with independently granted
 * finance keys) acts only on companies currently assigned to them.
 */
export function hasAllOrderScope(auth: AuthContext): boolean {
  if (auth.user.type !== 'internal') return false;
  return (
    isAdminAuth(auth) ||
    auth.user.permissions.includes('orders.read_all') ||
    auth.user.permissions.includes('customers.read_all')
  );
}

export type FinanceScope = 'SELF' | 'TEAM' | 'ALL';

export function exportScopeFor(auth: AuthContext): FinanceScope {
  if (isAdminAuth(auth)) return 'ALL';
  if (auth.user.permissions.includes('orders.read_all')) return 'TEAM';
  return 'SELF';
}

export interface ResolvedScope {
  all: boolean;
  /** Null when `all` is true; otherwise every company currently assigned to the actor. */
  companyIds: string[] | null;
}

export async function resolveCompanyScope(
  client: Pick<PoolClient, 'query'>,
  auth: AuthContext
): Promise<ResolvedScope> {
  if (hasAllOrderScope(auth)) return { all: true, companyIds: null };
  const result = await client.query<{ id: string }>(
    `SELECT id FROM customer_companies WHERE assigned_sales_user_id = $1`,
    [auth.user.id]
  );
  return { all: false, companyIds: result.rows.map(row => row.id) };
}

/** SQL predicate + params helper for scope-filtered list queries. */
export function scopeSql(
  scope: ResolvedScope,
  column: string,
  params: unknown[]
): string {
  if (scope.all) return 'TRUE';
  params.push(scope.companyIds ?? []);
  return `${column} = ANY($${params.length}::uuid[])`;
}

export async function assertCompanyScope(
  client: Pick<PoolClient, 'query'>,
  auth: AuthContext,
  companyId: string
): Promise<void> {
  if (hasAllOrderScope(auth)) return;
  const result = await client.query<{ id: string }>(
    `SELECT id FROM customer_companies
      WHERE id = $1 AND assigned_sales_user_id = $2`,
    [companyId, auth.user.id]
  );
  if (result.rowCount !== 1) throw notFound();
}

// ---------------------------------------------------------------------------
// Order locking (company -> order) with in-transaction scope + session checks
// ---------------------------------------------------------------------------

export interface FinanceCompanyRow {
  id: string;
  customer_code: string;
  short_name: string;
  assigned_sales_user_id: string | null;
  status: string;
}

export interface FinanceOrderRow {
  id: string;
  order_no: string;
  company_id: string;
  status: string;
  assigned_sales_user_id: string | null;
  final_total_cents: number | null;
  confirmed_at: Date | null;
  first_confirmed_at: Date | null;
  inventory_state: string;
  fulfillment_state: string;
  financial_state: string;
  risk_state: string;
  submitted_at: Date;
  soft_deleted_at: Date | null;
  archived_at: Date | null;
}

export interface LockedFinanceOrder {
  order: FinanceOrderRow;
  company: FinanceCompanyRow;
}

const ORDER_COLUMNS = `id, order_no, company_id, status, assigned_sales_user_id,
  final_total_cents, confirmed_at, first_confirmed_at, inventory_state,
  fulfillment_state, financial_state, risk_state, submitted_at,
  soft_deleted_at, archived_at`;

function mapOrderRow(row: Record<string, unknown>): FinanceOrderRow {
  return {
    id: String(row.id),
    order_no: String(row.order_no),
    company_id: String(row.company_id),
    status: String(row.status),
    assigned_sales_user_id:
      row.assigned_sales_user_id === null || row.assigned_sales_user_id === undefined
        ? null
        : String(row.assigned_sales_user_id),
    final_total_cents:
      row.final_total_cents === null || row.final_total_cents === undefined
        ? null
        : Number(row.final_total_cents),
    confirmed_at: row.confirmed_at ? new Date(String(row.confirmed_at)) : null,
    first_confirmed_at: row.first_confirmed_at
      ? new Date(String(row.first_confirmed_at))
      : null,
    inventory_state: String(row.inventory_state),
    fulfillment_state: String(row.fulfillment_state),
    financial_state: String(row.financial_state),
    risk_state: String(row.risk_state),
    submitted_at: new Date(String(row.submitted_at)),
    soft_deleted_at: row.soft_deleted_at ? new Date(String(row.soft_deleted_at)) : null,
    archived_at: row.archived_at ? new Date(String(row.archived_at)) : null,
  };
}

/**
 * Canonical finance write lock: locks `customer_companies` then `orders`,
 * revalidates current assignment (404 for out-of-scope) and re-reads the
 * current session/account/permission from PostgreSQL inside the transaction.
 */
/**
 * Re-reads the current role/permission grants from PostgreSQL (inside the
 * caller's transaction) and accepts any one of the listed permissions.
 */
export async function assertAnyCurrentPermission(
  client: Pick<PoolClient, 'query'>,
  auth: AuthContext,
  permissions: readonly string[]
): Promise<void> {
  if (permissions.length === 0) return;
  const result = await client.query<{ permitted: boolean }>(
    `SELECT (
        EXISTS (
          SELECT 1
            FROM internal_user_roles ur
            JOIN role_permissions rp ON rp.role_id = ur.role_id
           WHERE ur.internal_user_id = $1
             AND rp.permission_id = ANY($2::text[])
        )
        OR EXISTS (
          SELECT 1 FROM internal_user_permissions up
           WHERE up.internal_user_id = $1
             AND up.permission_id = ANY($2::text[])
        )
      ) AS permitted`,
    [auth.user.id, [...permissions]]
  );
  if (result.rows[0]?.permitted !== true) {
    throw forbidden('The current account no longer holds the permission required for this action.');
  }
}

export async function lockFinanceOrder(
  client: PoolClient,
  auth: AuthContext,
  orderIdRaw: unknown,
  permission: string | readonly string[]
): Promise<LockedFinanceOrder> {
  const orderId = requireUuid(orderIdRaw, 'orderId');
  const pointer = await client.query<{ company_id: string }>(
    'SELECT company_id FROM orders WHERE id = $1',
    [orderId]
  );
  const companyId = pointer.rows[0]?.company_id;
  if (!companyId) throw notFound('Order not found.');
  const companyResult = await client.query<Record<string, unknown>>(
    `SELECT id, customer_code, short_name, assigned_sales_user_id, status
       FROM customer_companies WHERE id = $1 FOR UPDATE`,
    [companyId]
  );
  const companyRaw = companyResult.rows[0];
  if (!companyRaw) throw notFound('Order not found.');
  const company: FinanceCompanyRow = {
    id: String(companyRaw.id),
    customer_code: String(companyRaw.customer_code),
    short_name: String(companyRaw.short_name),
    assigned_sales_user_id:
      companyRaw.assigned_sales_user_id === null || companyRaw.assigned_sales_user_id === undefined
        ? null
        : String(companyRaw.assigned_sales_user_id),
    status: String(companyRaw.status),
  };
  if (!hasAllOrderScope(auth) && company.assigned_sales_user_id !== auth.user.id) {
    // A foreign order is reported as 404 so ownership is not disclosed.
    throw notFound('Order not found.');
  }
  const orderResult = await client.query<Record<string, unknown>>(
    `SELECT ${ORDER_COLUMNS} FROM orders WHERE id = $1 AND company_id = $2 FOR UPDATE`,
    [orderId, company.id]
  );
  const orderRaw = orderResult.rows[0];
  if (!orderRaw) throw notFound('Order not found.');
  // Re-read session, account status and permission after the business locks.
  await assertCurrentSession(client, auth);
  if (typeof permission === 'string') {
    await assertAnyCurrentPermission(client, auth, [permission]);
  } else {
    await assertAnyCurrentPermission(client, auth, permission);
  }
  return { order: mapOrderRow(orderRaw), company };
}

/** Read-only order/company lookup with the same scope predicate (no locks). */
export async function loadFinanceOrderForRead(
  client: Pick<PoolClient, 'query'>,
  auth: AuthContext,
  orderIdRaw: unknown
): Promise<LockedFinanceOrder> {
  const orderId = requireUuid(orderIdRaw, 'orderId');
  const result = await client.query<Record<string, unknown>>(
    `SELECT o.id, o.order_no, o.company_id, o.status, o.assigned_sales_user_id,
            o.final_total_cents, o.confirmed_at, o.first_confirmed_at,
            o.inventory_state, o.fulfillment_state, o.financial_state, o.risk_state,
            o.submitted_at, o.soft_deleted_at, o.archived_at
       FROM orders o
       JOIN customer_companies c ON c.id = o.company_id
      WHERE o.id = $1`,
    [orderId]
  );
  const orderRaw = result.rows[0];
  if (!orderRaw) throw notFound('Order not found.');
  const companyResult = await client.query<Record<string, unknown>>(
    `SELECT id, customer_code, short_name, assigned_sales_user_id, status
       FROM customer_companies WHERE id = $1`,
    [String(orderRaw.company_id)]
  );
  const companyRaw = companyResult.rows[0];
  if (!companyRaw) throw notFound('Order not found.');
  const company: FinanceCompanyRow = {
    id: String(companyRaw.id),
    customer_code: String(companyRaw.customer_code),
    short_name: String(companyRaw.short_name),
    assigned_sales_user_id:
      companyRaw.assigned_sales_user_id === null || companyRaw.assigned_sales_user_id === undefined
        ? null
        : String(companyRaw.assigned_sales_user_id),
    status: String(companyRaw.status),
  };
  if (!hasAllOrderScope(auth) && company.assigned_sales_user_id !== auth.user.id) {
    throw notFound('Order not found.');
  }
  return { order: mapOrderRow(orderRaw), company };
}

/** Salesperson credited for order-level purchase/performance ledger rows. */
export function orderSalespersonId(
  order: FinanceOrderRow,
  company: FinanceCompanyRow
): string | null {
  return order.assigned_sales_user_id ?? company.assigned_sales_user_id;
}

export function actorLabel(auth: AuthContext): string {
  if (auth.user.type === 'internal') {
    return auth.user.displayName || auth.user.username;
  }
  return auth.user.username;
}

// ---------------------------------------------------------------------------
// Audit / finance events / outbox / step-up
// ---------------------------------------------------------------------------

export interface FinanceAuditInput {
  action: string;
  targetType: string;
  targetId?: string | null;
  details?: Record<string, unknown>;
  reason?: string | null;
  stepUpChallengeId?: string | null;
  beforeData?: unknown;
  afterData?: unknown;
}

/** Append-only audit row written inside the caller's transaction. */
export async function auditFinance(
  client: Pick<PoolClient, 'query'>,
  req: Request,
  input: FinanceAuditInput
): Promise<void> {
  const auth = req.auth;
  if (!auth) throw new HttpError(401, 'authentication_required', 'Sign in is required.');
  const actor = auditActor(auth);
  const meta = auditRequestMeta(req);
  await writeSecurityAudit(client, {
    actorType: actor.actorType,
    actorId: actor.actorId,
    actorLabel: actor.actorLabel,
    actorRole: actor.actorRole,
    action: input.action,
    targetType: input.targetType,
    targetId: input.targetId ?? null,
    details: input.details ?? {},
    reason: input.reason ?? null,
    sessionId: actor.sessionId,
    requestId: meta.requestId,
    ipHash: meta.ipHash,
    userAgentHash: meta.userAgentHash,
    stepUpChallengeId: input.stepUpChallengeId ?? null,
    beforeData: input.beforeData,
    afterData: input.afterData,
    source: 'api',
  });
}

export type FinanceEventType =
  | 'RECEIPT_RECORDED'
  | 'ALLOCATION_RECORDED'
  | 'RECEIPT_REVERSED'
  | 'FEE_REQUESTED'
  | 'FEE_APPROVED'
  | 'FEE_REJECTED'
  | 'FEE_CANCELLED'
  | 'SETTLEMENT_EXECUTED'
  | 'SETTLEMENT_REVERSED'
  | 'OVERPAYMENT_DETECTED'
  | 'REFUND_REQUESTED'
  | 'REFUND_APPROVED'
  | 'REFUND_REJECTED'
  | 'REFUND_EXECUTED'
  | 'RISK_FROZEN'
  | 'RISK_RELEASED'
  | 'REVIEW_OPENED'
  | 'REVIEW_CLOSED'
  | 'ANOMALY_OPENED'
  | 'ANOMALY_RESOLVED';

export interface FinanceEventInput {
  orderId: string;
  companyId: string;
  eventType: FinanceEventType;
  fromFinancialState?: string | null;
  toFinancialState?: string | null;
  amountCents?: number | null;
  details?: Record<string, unknown>;
  actorType?: 'internal' | 'system';
  actorId?: string | null;
  actorLabel: string;
  sourceType?: string | null;
  sourceId?: string | null;
}

/** Append-only `order_finance_events` row (human audit + customer payment timeline). */
export async function insertFinanceEvent(
  client: Pick<PoolClient, 'query'>,
  input: FinanceEventInput
): Promise<string> {
  const id = randomUUID();
  await client.query(
    `INSERT INTO order_finance_events
      (id, order_id, company_id, event_type, from_financial_state, to_financial_state,
       amount_cents, details, actor_type, actor_id, actor_label, source_type, source_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $11, $12, $13)`,
    [
      id,
      input.orderId,
      input.companyId,
      input.eventType,
      input.fromFinancialState ?? null,
      input.toFinancialState ?? null,
      input.amountCents ?? null,
      JSON.stringify(input.details ?? {}),
      input.actorType ?? 'internal',
      input.actorId ?? null,
      input.actorLabel,
      input.sourceType ?? null,
      input.sourceId ?? null,
    ]
  );
  return id;
}

/** Transactional outbox enqueue (no external call inside the transaction). */
export async function emitOutbox(
  client: Pick<PoolClient, 'query'>,
  input: EnqueueOutboxInput
): Promise<void> {
  await enqueueOutbox(client, input);
}

export function usd(cents: number): string {
  return formatUsdCents(cents, 'en');
}

/** Consumes a bound, one-time step-up token inside the business transaction. */
export async function consumeFinanceStepUp(
  client: PoolClient,
  config: AuthConfig,
  req: Request,
  input: { action: string; target: string; params: unknown }
): Promise<string> {
  const auth = req.auth;
  if (!auth) throw new HttpError(401, 'authentication_required', 'Sign in is required.');
  const consumed = await consumeStepUpInTransaction(
    client,
    auth,
    config.securityEncryptionKey,
    {
      action: input.action,
      target: input.target,
      params: input.params,
      token: req.get('X-Step-Up-Token') ?? undefined,
    }
  );
  return consumed.challengeId;
}

export function formatDateOnly(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function toIso(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}
