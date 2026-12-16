import { randomBytes } from 'node:crypto';
import {
  SECURITY_KEY_PURPOSES,
  SecurityKeyError,
  resolveSecurityEncryptionKey,
  safeEqualSecurityText,
  sha256Hex,
  signSecurityPayload,
  verifySecuritySignature,
  type SecurityKeyInput,
} from './keys.js';

/**
 * Step-up (re-authentication) tokens for high-risk operations (R08-Q04,
 * R09-Q04, AT12, AT33, AT43), aligned with migration 011's
 * `step_up_challenges` table.
 *
 * Database mapping:
 *   purpose          <- binding.action        (e.g. `finance.refund.approve`)
 *   action_digest    <- binding.actionDigest  sha256(canonical(action, target, params))
 *   auth_session_id  <- binding.sessionId
 *   internal_user_id <- binding.userId
 *   token_hash       <- sha256(full token)
 *   verified_at      <- issuedAt
 *   expires_at       <- expiresAt
 *   status           <- 'ACTIVE' | 'CONSUMED' | 'EXPIRED'
 *   consumed_at      <- consumption time; consumed_action <- action
 *
 * Design:
 * - Issued only after the server re-verified the acting user's second factor
 *   inside the same session.
 * - Token: `v1.<payload base64url>.<HMAC-SHA256 base64url>` where payload binds
 *   action (purpose), canonical target, `actionDigest` (target + decision
 *   parameters such as amount/kind), session, user and `iat`/`exp` (Unix
 *   seconds). The HMAC uses a subkey derived from `SECURITY_ENCRYPTION_KEY`, so
 *   a token cannot be edited to another action, target, amount, session,
 *   account or expiry. The database row stores `purpose` + `action_digest` so
 *   a stolen row or a token for another operation can never be substituted.
 * - Lifetime: default 5 minutes, hard ceiling 10 minutes; valid while
 *   `iat <= now < exp`.
 * - One-time use is enforced by a database compare-and-swap on `token_hash`
 *   (`UPDATE step_up_challenges SET status='CONSUMED', consumed_at=..., ... WHERE
 *   token_hash=$1 AND status='ACTIVE' AND expires_at > clock_timestamp()
 *   RETURNING id`, or `SELECT ... FOR UPDATE` followed by the same update), in
 *   the same transaction as the protected operation and its audit row. The
 *   pure helper cannot stop two concurrent requests alone: callers pass
 *   `markConsumed` and must return `rowCount === 1`.
 *
 * `verifyStepUpToken` / `consumeStepUpToken` are the reusable core for P09,
 * P10, P11, P12 and P18–P29. The DB-backed wrapper added with P09
 * (`security/stepUpService.ts`) loads the row by `hashStepUpToken(token)` and
 * delegates here.
 */

export const STEP_UP_HEADER = 'x-step-up-token';
export const STEP_UP_TOKEN_VERSION = 'v1';
export const STEP_UP_JTI_BYTES = 16;
/** Default lifetime: 5 minutes. */
export const STEP_UP_TTL_SECONDS = 300;
/** Hard ceiling: 10 minutes. Values above this are rejected. */
export const STEP_UP_MAX_TTL_SECONDS = 600;

const ACTION_PATTERN = /^[A-Za-z][A-Za-z0-9]*(?:[._-][A-Za-z0-9]+)*$/;
const TARGET_KIND_PATTERN = /^[a-z][a-z0-9_]{1,31}$/;
const TARGET_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const IDENTIFIER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const JTI_PATTERN = /^[A-Za-z0-9_-]{22}$/;
const SHA256_HEX_PATTERN = /^[a-f0-9]{64}$/;
const TOKEN_PATTERN = /^v1\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]{43})$/;
const STEP_UP_DIGEST_CONTEXT = 'aoking:step-up-action:v1';
const MAX_PARAMS_BYTES = 16_384;
const MAX_PARAMS_DEPTH = 16;

/**
 * Canonical high-risk action / step-up purpose identifiers (V1_ARCHITECTURE
 * §12.1). Routes and the issuing endpoint MUST use these constants (or add a
 * new entry here); never inline a step-up action string.
 *
 * Required coverage (R08-Q04 / Lead / §12.1): refund approval & execution,
 * reversal (write-off) approval & execution, floor-price/exception changes,
 * RBAC/access changes, employee/MFA administration, customer account approval,
 * logical delete and privileged admin proxy operations. P18–P29 reuse this
 * registry. `purpose` in `step_up_challenges` stores the canonical value.
 */
export const STEP_UP_ACTIONS = {
  /** P10: grant/revoke roles or permissions (rbac.manage). */
  ACCESS_CHANGE: 'ACCESS_CHANGE',
  /** P10: create/update/suspend/restore/reset-password for employee accounts. */
  EMPLOYEE_MANAGE: 'EMPLOYEE_MANAGE',
  /** P09/P10: administrative MFA reset / forced rebind / forced session revoke. */
  SECURITY_RESET: 'SECURITY_RESET',
  /** P29: approve an inventory correction request (manager/admin). */
  INVENTORY_CORRECTION_APPROVE: 'INVENTORY_CORRECTION_APPROVE',
  /** P29: execute an approved inventory correction (independent inventory operator). */
  INVENTORY_CORRECTION_EXECUTE: 'INVENTORY_CORRECTION_EXECUTE',
  /** P10: approve a customer account-opening request. */
  CUSTOMER_APPROVE: 'CUSTOMER_APPROVE',
  /** P11: approve or execute a logical delete / archive; admin direct delete. */
  ORDER_DELETE: 'ORDER_DELETE',
  /** P11: privileged admin proxy operation on behalf of the current salesperson. */
  ORDER_OPERATE_ON_BEHALF: 'ORDER_OPERATE_ON_BEHALF',
  /** P20: approve/reject a refund request (admin only). */
  REFUND_APPROVE: 'REFUND_APPROVE',
  /** P20: register/execute an approved refund. */
  REFUND_EXECUTE: 'REFUND_EXECUTE',
  /** P21: approve a settlement/receipt reversal (admin only). */
  REVERSAL_APPROVE: 'REVERSAL_APPROVE',
  /** P21: execute an approved reversal. */
  REVERSAL_EXECUTE: 'REVERSAL_EXECUTE',
  /** P12: change a SKU floor price (pricing.floor.write). */
  FLOOR_PRICE_CHANGE: 'FLOOR_PRICE_CHANGE',
  /** P14: create/revoke a scoped, time-boxed floor-price exception (admin only). */
  FLOOR_EXCEPTION_APPROVE: 'FLOOR_EXCEPTION_APPROVE',
  /** P33/P34: test-send a notification channel / alert channel. */
  CHANNEL_TEST: 'CHANNEL_TEST',
  /** P35: change FINANCE/SECURITY/OPS thresholds or security policy settings. */
  SECURITY_POLICY_CHANGE: 'SECURITY_POLICY_CHANGE',
  /** P36: approve/start/end a maintenance or restore window. */
  MAINTENANCE_APPROVE: 'MAINTENANCE_APPROVE',
  /** P09: regenerate own recovery codes after re-authentication. */
  MFA_RECOVERY_CODES_REGENERATE: 'MFA_RECOVERY_CODES_REGENERATE',
} as const;

/**
 * Backward-compatible aliases accepted on input and canonicalized to the
 * §12.1 purpose. They let older clients/tests use the permission-style names
 * without weakening binding: the token, DB row and audit all store the
 * canonical purpose, so an alias and its canonical name are the same action.
 */
export const STEP_UP_ACTION_ALIASES: Readonly<Record<string, StepUpAction>> = Object.freeze({
  RBAC_MANAGE: STEP_UP_ACTIONS.ACCESS_CHANGE,
  MFA_RESET: STEP_UP_ACTIONS.SECURITY_RESET,
  SECURITY_SESSION_REVOKE: STEP_UP_ACTIONS.SECURITY_RESET,
  FLOOR_EXCEPTION_CHANGE: STEP_UP_ACTIONS.FLOOR_EXCEPTION_APPROVE,
});

export type StepUpAction = (typeof STEP_UP_ACTIONS)[keyof typeof STEP_UP_ACTIONS];

export class StepUpError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StepUpError';
  }
}

/**
 * Binding requested by a high-risk operation (and by the step-up issuing
 * endpoint). `params` is the authoritative decision payload (e.g. refund id,
 * amount, kind, request version); it is canonicalized and hashed into
 * `actionDigest` so changing an amount after re-authentication fails.
 */
export interface StepUpExpectation {
  action: string;
  target: string;
  params?: unknown;
  sessionId: string;
  userId: string;
}

export interface NormalizedStepUpBinding {
  action: string;
  target: string;
  actionDigest: string;
  sessionId: string;
  userId: string;
}

/**
 * Raw expectation (with `params`) or an already-normalized binding. Passing a
 * normalized binding preserves its `actionDigest`; passing raw params always
 * recomputes the digest from `params` (params win if both are present).
 */
export type StepUpBindingInput = StepUpExpectation | NormalizedStepUpBinding;

export interface StepUpTokenPayload {
  v: 1;
  jti: string;
  action: string;
  target: string;
  actionDigest: string;
  sessionId: string;
  userId: string;
  /** Issued-at, Unix epoch seconds. */
  iat: number;
  /** Expiry, Unix epoch seconds (exclusive). */
  exp: number;
}

/** Row shape of `step_up_challenges` (migration 011). */
export interface StepUpRecord {
  id?: string;
  tokenHash: string;
  /** `step_up_challenges.purpose` (the action constant). */
  action: string;
  /** `step_up_challenges.action_digest`. */
  actionDigest: string;
  /** `step_up_challenges.auth_session_id`. */
  sessionId: string;
  /** `step_up_challenges.internal_user_id`. */
  userId: string;
  /** `step_up_challenges.verified_at`. */
  issuedAt: Date | string;
  /** `step_up_challenges.expires_at`. */
  expiresAt: Date | string;
  /** `step_up_challenges.status`. */
  status?: 'ACTIVE' | 'CONSUMED' | 'EXPIRED' | null;
  /** `step_up_challenges.consumed_at`. */
  consumedAt?: Date | string | null;
}

export interface NormalizedStepUpRecord {
  id?: string;
  tokenHash: string;
  action: string;
  actionDigest: string;
  sessionId: string;
  userId: string;
  issuedAt: Date;
  expiresAt: Date;
  status: 'ACTIVE' | 'CONSUMED' | 'EXPIRED';
  consumedAt: Date | null;
}

export type StepUpFailureReason =
  | 'invalid_token'
  | 'not_found'
  | 'invalid_binding'
  | 'action_not_allowed'
  | 'binding_mismatch'
  | 'invalid_record'
  | 'consumed'
  | 'expired'
  | 'not_yet_valid';

export interface StepUpVerificationInput {
  token: unknown;
  /** Explicit key material (never read implicitly from the environment). */
  key: SecurityKeyInput;
  /** Row loaded from `step_up_challenges` by `hashStepUpToken(token)`, or null. */
  record: StepUpRecord | null | undefined;
  expected: StepUpBindingInput;
  now?: Date | number;
  /** Optional allowlist; routes normally pass the expected action constant. */
  allowedActions?: readonly string[];
}

export type StepUpVerificationResult =
  | {
      ok: true;
      payload: StepUpTokenPayload;
      record: NormalizedStepUpRecord;
      binding: NormalizedStepUpBinding;
      tokenHash: string;
      expiresAt: Date;
    }
  | { ok: false; reason: StepUpFailureReason };

export interface StepUpConsumptionInput extends StepUpVerificationInput {
  /**
   * Atomically marks the row consumed and returns true only for the single
   * winner. Must return false when already consumed, expired or revoked.
   */
  markConsumed: (
    record: NormalizedStepUpRecord,
    consumedAt: Date
  ) => Promise<boolean> | boolean;
}

export type StepUpConsumptionResult =
  | {
      ok: true;
      payload: StepUpTokenPayload;
      record: NormalizedStepUpRecord;
      binding: NormalizedStepUpBinding;
      tokenHash: string;
      consumedAt: Date;
    }
  | { ok: false; reason: StepUpFailureReason | 'already_consumed' };

export interface StepUpIssueOptions {
  now?: Date | number;
  /** Lifetime in seconds; default 300, allowed 1..600. */
  ttlSeconds?: number;
}

export interface IssuedStepUpToken {
  token: string;
  tokenHash: string;
  payload: StepUpTokenPayload;
  binding: NormalizedStepUpBinding;
  issuedAt: Date;
  expiresAt: Date;
  ttlSeconds: number;
}

// --- Binding canonicalization ---------------------------------------------

export function normalizeStepUpAction(action: unknown): string {
  if (typeof action !== 'string') throw new StepUpError('Step-up action is invalid.');
  const trimmed = action.trim();
  if (trimmed.length < 3 || trimmed.length > 64 || !ACTION_PATTERN.test(trimmed)) {
    throw new StepUpError('Step-up action is invalid.');
  }
  return STEP_UP_ACTION_ALIASES[trimmed] ?? trimmed;
}

/** Canonical (alias-resolved) action identifier, for allowlist checks. */
export function canonicalStepUpAction(action: unknown): string {
  return normalizeStepUpAction(action);
}

/** True when the action (after alias resolution) is in the central registry. */
export function isRegisteredStepUpAction(action: unknown): boolean {
  try {
    const canonical = normalizeStepUpAction(action);
    return (Object.values(STEP_UP_ACTIONS) as string[]).includes(canonical);
  } catch {
    return false;
  }
}

/** Builds the canonical `<kind>:<id>` target string used for step-up binding. */
export function buildStepUpTarget(kind: string, id: string): string {
  if (typeof kind !== 'string' || typeof id !== 'string') {
    throw new StepUpError('Step-up target is invalid.');
  }
  const normalizedKind = kind.trim();
  const normalizedId = id.trim();
  if (!TARGET_KIND_PATTERN.test(normalizedKind) || !TARGET_ID_PATTERN.test(normalizedId)) {
    throw new StepUpError('Step-up target is invalid.');
  }
  return `${normalizedKind}:${normalizedId}`;
}

export function normalizeStepUpTarget(target: unknown): string {
  if (typeof target !== 'string') throw new StepUpError('Step-up target is invalid.');
  const trimmed = target.trim();
  if (trimmed.length < 3 || trimmed.length > 160) {
    throw new StepUpError('Step-up target is invalid.');
  }
  const separator = trimmed.indexOf(':');
  if (separator < 0) throw new StepUpError('Step-up target is invalid.');
  const kind = trimmed.slice(0, separator);
  const id = trimmed.slice(separator + 1);
  if (!TARGET_KIND_PATTERN.test(kind) || !TARGET_ID_PATTERN.test(id)) {
    throw new StepUpError('Step-up target is invalid.');
  }
  return `${kind}:${id}`;
}

function normalizeIdentifier(value: unknown, label: string): string {
  if (typeof value !== 'string') throw new StepUpError(`${label} is invalid.`);
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > 128 || !IDENTIFIER_PATTERN.test(trimmed)) {
    throw new StepUpError(`${label} is invalid.`);
  }
  return trimmed;
}

function canonicalizeValue(value: unknown, depth: number, seen: Set<object>): unknown {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new StepUpError('Step-up params must contain finite numbers only.');
    return value;
  }
  if (typeof value === 'bigint' || typeof value === 'function' || typeof value === 'symbol' || typeof value === 'undefined') {
    throw new StepUpError('Step-up params contain an unsupported value.');
  }
  if (depth > MAX_PARAMS_DEPTH) throw new StepUpError('Step-up params are nested too deeply.');
  if (Array.isArray(value)) {
    if (seen.has(value)) throw new StepUpError('Step-up params must not be circular.');
    seen.add(value);
    const items = value.map(item => canonicalizeValue(item, depth + 1, seen));
    seen.delete(value);
    return items;
  }
  if (typeof value === 'object') {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new StepUpError('Step-up params must be plain JSON objects.');
    }
    if (seen.has(value)) throw new StepUpError('Step-up params must not be circular.');
    seen.add(value);
    const source = value as Record<string, unknown>;
    const canonical: Record<string, unknown> = {};
    for (const key of Object.keys(source).sort()) {
      if (source[key] === undefined) continue;
      canonical[key] = canonicalizeValue(source[key], depth + 1, seen);
    }
    seen.delete(value);
    return canonical;
  }
  throw new StepUpError('Step-up params contain an unsupported value.');
}

/**
 * Deterministic JSON for decision parameters: object keys sorted recursively,
 * plain JSON values only, bounded size. Callers must pass the same values the
 * protected operation will use (integer cents, UUIDs, enum strings, etc.).
 */
export function canonicalizeStepUpParams(params: unknown): string {
  const canonical = canonicalizeValue(params ?? null, 0, new Set<object>());
  const serialized = JSON.stringify(canonical);
  if (Buffer.byteLength(serialized, 'utf8') > MAX_PARAMS_BYTES) {
    throw new StepUpError('Step-up params are too large.');
  }
  return serialized;
}

/**
 * `action_digest`: SHA-256 over the action, canonical target and canonical
 * decision parameters. Changing the amount, kind, target or actor-visible
 * decision payload after re-authentication changes the digest and fails
 * verification (P09-R4 "认证后改金额").
 */
export function computeStepUpActionDigest(input: {
  action: string;
  target: string;
  params?: unknown;
}): string {
  if (!input || typeof input !== 'object') throw new StepUpError('Step-up binding is invalid.');
  const action = normalizeStepUpAction(input.action);
  const target = normalizeStepUpTarget(input.target);
  const params = canonicalizeStepUpParams(input.params);
  return sha256Hex(`${STEP_UP_DIGEST_CONTEXT}|${action}|${target}|${params}`);
}

/**
 * Validates and normalizes a step-up binding.
 *
 * A raw expectation (`params` field present, even if undefined) always
 * recomputes the digest from `params`. A pre-normalized binding (no `params`
 * own-property, valid `actionDigest`) preserves its digest so double
 * normalization can never silently drop decision parameters — the
 * `issueStepUpForSession` → `issueStepUpToken` and
 * `consumeStepUpInTransaction` → `consumeStepUpToken` paths rely on this.
 */
export function normalizeStepUpBinding(input: StepUpBindingInput): NormalizedStepUpBinding {
  if (!input || typeof input !== 'object') {
    throw new StepUpError('Step-up binding is invalid.');
  }
  const action = normalizeStepUpAction(input.action);
  const target = normalizeStepUpTarget(input.target);
  const sessionId = normalizeIdentifier(input.sessionId, 'Step-up session');
  const userId = normalizeIdentifier(input.userId, 'Step-up user');
  const hasParams = Object.prototype.hasOwnProperty.call(input, 'params');
  if (!hasParams) {
    const existingDigest = (input as { actionDigest?: unknown }).actionDigest;
    if (typeof existingDigest === 'string') {
      if (!SHA256_HEX_PATTERN.test(existingDigest)) {
        throw new StepUpError('Step-up binding is invalid.');
      }
      return { action, target, actionDigest: existingDigest, sessionId, userId };
    }
  }
  const actionDigest = computeStepUpActionDigest({
    action,
    target,
    params: (input as StepUpExpectation).params,
  });
  return { action, target, actionDigest, sessionId, userId };
}

// --- Token issuance --------------------------------------------------------

function resolveNowMs(now: Date | number | undefined): number {
  if (now === undefined) return Date.now();
  const ms = now instanceof Date ? now.getTime() : now;
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) {
    throw new StepUpError('now must be a valid Date or a non-negative epoch millisecond value.');
  }
  return ms;
}

function resolveTtlSeconds(ttlSeconds: number | undefined): number {
  const ttl = ttlSeconds ?? STEP_UP_TTL_SECONDS;
  if (!Number.isInteger(ttl) || ttl < 1 || ttl > STEP_UP_MAX_TTL_SECONDS) {
    throw new StepUpError(
      `Step-up TTL must be an integer between 1 and ${STEP_UP_MAX_TTL_SECONDS} seconds.`
    );
  }
  return ttl;
}

/** SHA-256 hex of the full token; the only token-derived value persisted. */
export function hashStepUpToken(token: string): string {
  if (typeof token !== 'string' || token.length === 0) {
    throw new StepUpError('Step-up token is invalid.');
  }
  return sha256Hex(token);
}

/**
 * Issues a signed step-up token bound to one action, target+params digest,
 * session and user. Persist `tokenHash` + `binding.action` + `binding.actionDigest`
 * + `binding.sessionId` + `binding.userId` + `issuedAt`/`expiresAt` in
 * `step_up_challenges`; return `token` to the client exactly once (never log
 * or store it raw).
 */
export function issueStepUpToken(
  binding: StepUpBindingInput,
  key: SecurityKeyInput,
  options: StepUpIssueOptions = {}
): IssuedStepUpToken {
  const normalized = normalizeStepUpBinding(binding);
  const keyBuffer = resolveSecurityEncryptionKey(key);
  const ttlSeconds = resolveTtlSeconds(options.ttlSeconds);
  const nowMs = resolveNowMs(options.now);
  // Second precision: the token claims and DB row timestamps agree exactly.
  const iat = Math.floor(nowMs / 1000);
  const exp = iat + ttlSeconds;
  const jti = randomBytes(STEP_UP_JTI_BYTES).toString('base64url');
  const payload: StepUpTokenPayload = {
    v: 1,
    jti,
    action: normalized.action,
    target: normalized.target,
    actionDigest: normalized.actionDigest,
    sessionId: normalized.sessionId,
    userId: normalized.userId,
    iat,
    exp,
  };
  const payloadPart = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signingInput = `${STEP_UP_TOKEN_VERSION}.${payloadPart}`;
  const signature = signSecurityPayload(
    signingInput,
    keyBuffer,
    SECURITY_KEY_PURPOSES.STEP_UP_SIGNING
  );
  const token = `${signingInput}.${signature}`;
  return {
    token,
    tokenHash: hashStepUpToken(token),
    payload,
    binding: normalized,
    issuedAt: new Date(iat * 1000),
    expiresAt: new Date(exp * 1000),
    ttlSeconds,
  };
}

// --- Verification and one-time consumption --------------------------------

function parseSignedToken(token: unknown, keyBuffer: Buffer): StepUpTokenPayload | null {
  if (typeof token !== 'string' || token.length > 2048) return null;
  const match = TOKEN_PATTERN.exec(token);
  if (!match) return null;
  const payloadPart = match[1];
  const signaturePart = match[2];
  if (
    !verifySecuritySignature(
      `${STEP_UP_TOKEN_VERSION}.${payloadPart}`,
      signaturePart,
      keyBuffer,
      SECURITY_KEY_PURPOSES.STEP_UP_SIGNING
    )
  ) {
    return null;
  }
  let raw: unknown;
  try {
    const json = Buffer.from(payloadPart, 'base64url').toString('utf8');
    if (Buffer.from(json, 'utf8').toString('base64url') !== payloadPart) return null;
    raw = JSON.parse(json);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const expectedKeys = [
    'v',
    'jti',
    'action',
    'target',
    'actionDigest',
    'sessionId',
    'userId',
    'iat',
    'exp',
  ];
  if (
    Object.keys(record).length !== expectedKeys.length ||
    expectedKeys.some(key => !(key in record))
  ) {
    return null;
  }
  if (record.v !== 1) return null;
  if (typeof record.jti !== 'string' || !JTI_PATTERN.test(record.jti)) return null;
  let action: string;
  let target: string;
  let sessionId: string;
  let userId: string;
  try {
    action = normalizeStepUpAction(record.action);
    target = normalizeStepUpTarget(record.target);
    sessionId = normalizeIdentifier(record.sessionId, 'Step-up session');
    userId = normalizeIdentifier(record.userId, 'Step-up user');
  } catch {
    return null;
  }
  if (typeof record.actionDigest !== 'string' || !SHA256_HEX_PATTERN.test(record.actionDigest)) {
    return null;
  }
  const iat = record.iat;
  const exp = record.exp;
  if (
    typeof iat !== 'number' ||
    !Number.isSafeInteger(iat) ||
    iat < 0 ||
    typeof exp !== 'number' ||
    !Number.isSafeInteger(exp) ||
    exp <= iat ||
    exp - iat > STEP_UP_MAX_TTL_SECONDS
  ) {
    return null;
  }
  return {
    v: 1,
    jti: record.jti,
    action,
    target,
    actionDigest: record.actionDigest,
    sessionId,
    userId,
    iat,
    exp,
  };
}

function toValidDate(value: unknown): Date | null {
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value : null;
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = new Date(value);
    return Number.isFinite(parsed.getTime()) ? parsed : null;
  }
  return null;
}

function normalizeRecord(
  record: StepUpRecord,
  payload: StepUpTokenPayload,
  tokenHash: string
): NormalizedStepUpRecord | null {
  if (!record || typeof record !== 'object') return null;
  if (typeof record.tokenHash !== 'string' || !SHA256_HEX_PATTERN.test(record.tokenHash)) {
    return null;
  }
  if (!safeEqualSecurityText(record.tokenHash, tokenHash)) return null;
  let action: string;
  let sessionId: string;
  let userId: string;
  try {
    action = normalizeStepUpAction(record.action);
    sessionId = normalizeIdentifier(record.sessionId, 'Step-up session');
    userId = normalizeIdentifier(record.userId, 'Step-up user');
  } catch {
    return null;
  }
  if (typeof record.actionDigest !== 'string' || !SHA256_HEX_PATTERN.test(record.actionDigest)) {
    return null;
  }
  if (
    action !== payload.action ||
    record.actionDigest !== payload.actionDigest ||
    sessionId !== payload.sessionId ||
    userId !== payload.userId
  ) {
    return null;
  }
  const issuedAt = toValidDate(record.issuedAt);
  const expiresAt = toValidDate(record.expiresAt);
  if (!issuedAt || !expiresAt || expiresAt.getTime() <= issuedAt.getTime()) return null;
  if (expiresAt.getTime() - issuedAt.getTime() > STEP_UP_MAX_TTL_SECONDS * 1000) return null;
  // Stored timestamps must agree with the signed second-precision claims.
  if (
    Math.floor(issuedAt.getTime() / 1000) !== payload.iat ||
    Math.floor(expiresAt.getTime() / 1000) !== payload.exp
  ) {
    return null;
  }
  let status: 'ACTIVE' | 'CONSUMED' | 'EXPIRED';
  if (record.status === undefined || record.status === null) {
    status =
      record.consumedAt !== null && record.consumedAt !== undefined ? 'CONSUMED' : 'ACTIVE';
  } else if (record.status === 'ACTIVE' || record.status === 'CONSUMED' || record.status === 'EXPIRED') {
    status = record.status;
  } else {
    return null;
  }
  let consumedAt: Date | null = null;
  if (record.consumedAt !== null && record.consumedAt !== undefined) {
    // A non-null but unparseable consumed_at is treated as consumed (fail closed).
    consumedAt = toValidDate(record.consumedAt) ?? new Date(0);
  }
  if (status === 'CONSUMED' && consumedAt === null) consumedAt = new Date(0);
  const normalized: NormalizedStepUpRecord = {
    tokenHash: record.tokenHash,
    action,
    actionDigest: record.actionDigest,
    sessionId,
    userId,
    issuedAt,
    expiresAt,
    status,
    consumedAt,
  };
  if (typeof record.id === 'string' && record.id.length > 0 && record.id.length <= 128) {
    normalized.id = record.id;
  }
  return normalized;
}

function constantTimeTextEqual(left: string, right: string): boolean {
  return safeEqualSecurityText(left, right);
}

/**
 * Reusable server-side verification helper (no DB I/O). Checks the HMAC
 * signature, action allowlist, binding to the acting session/account, the
 * target+params digest, expiry and the stored one-time row. Callers must
 * additionally consume the token atomically via `consumeStepUpToken` (or an
 * equivalent SQL CAS) in the same transaction as the protected operation.
 *
 * Configuration errors (missing/invalid key) throw `SecurityKeyError` so a
 * misconfigured server fails closed instead of silently accepting/rejecting.
 */
export function verifyStepUpToken(input: StepUpVerificationInput): StepUpVerificationResult {
  const keyBuffer = resolveSecurityEncryptionKey(input.key);
  const nowMs = resolveNowMs(input.now);
  let expected: NormalizedStepUpBinding;
  try {
    expected = normalizeStepUpBinding(input.expected);
  } catch {
    return { ok: false, reason: 'invalid_binding' };
  }
  if (input.allowedActions && !input.allowedActions.includes(expected.action)) {
    return { ok: false, reason: 'action_not_allowed' };
  }
  const payload = parseSignedToken(input.token, keyBuffer);
  if (!payload) return { ok: false, reason: 'invalid_token' };

  // Binding: token was issued for this exact action, target+params digest,
  // session and user.
  if (
    !constantTimeTextEqual(payload.action, expected.action) ||
    !constantTimeTextEqual(payload.target, expected.target) ||
    !constantTimeTextEqual(payload.actionDigest, expected.actionDigest) ||
    !constantTimeTextEqual(payload.sessionId, expected.sessionId) ||
    !constantTimeTextEqual(payload.userId, expected.userId)
  ) {
    return { ok: false, reason: 'binding_mismatch' };
  }

  if (!input.record) return { ok: false, reason: 'not_found' };
  const tokenHash = hashStepUpToken(input.token as string);
  const record = normalizeRecord(input.record, payload, tokenHash);
  if (!record) return { ok: false, reason: 'invalid_record' };
  if (record.status === 'CONSUMED' || record.consumedAt !== null) {
    return { ok: false, reason: 'consumed' };
  }
  if (record.status === 'EXPIRED') return { ok: false, reason: 'expired' };

  const nowSeconds = Math.floor(nowMs / 1000);
  if (nowSeconds < payload.iat) return { ok: false, reason: 'not_yet_valid' };
  if (nowSeconds >= payload.exp) return { ok: false, reason: 'expired' };
  if (record.expiresAt.getTime() <= nowMs) return { ok: false, reason: 'expired' };
  if (record.issuedAt.getTime() > nowMs) return { ok: false, reason: 'not_yet_valid' };

  return {
    ok: true,
    payload,
    record,
    binding: expected,
    tokenHash,
    expiresAt: new Date(payload.exp * 1000),
  };
}

/**
 * Verifies and atomically consumes a step-up token. `markConsumed` is invoked
 * only after every check passes; if it reports a lost race the result is
 * `already_consumed`. The protected operation, audit row and winning
 * `markConsumed` must commit in the same transaction.
 */
export async function consumeStepUpToken(
  input: StepUpConsumptionInput
): Promise<StepUpConsumptionResult> {
  const verified = verifyStepUpToken(input);
  if (!verified.ok) return verified;
  const nowMs = resolveNowMs(input.now);
  const consumedAt = new Date(nowMs);
  const won = await input.markConsumed(verified.record, consumedAt);
  if (!won) return { ok: false, reason: 'already_consumed' };
  return {
    ok: true,
    payload: verified.payload,
    record: { ...verified.record, status: 'CONSUMED', consumedAt },
    binding: verified.binding,
    tokenHash: verified.tokenHash,
    consumedAt,
  };
}

/** True when the presented token hash equals a stored hash (defence helper). */
export function isStepUpTokenHashMatch(token: string, storedHash: string): boolean {
  try {
    return safeEqualSecurityText(hashStepUpToken(token), storedHash);
  } catch {
    return false;
  }
}

export { SecurityKeyError };
