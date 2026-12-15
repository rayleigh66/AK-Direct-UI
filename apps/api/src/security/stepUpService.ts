import { randomUUID } from 'node:crypto';
import type { Request } from 'express';
import type { PoolClient } from 'pg';
import type { AuthConfig, AuthContext } from '../auth/types.js';
import { verifyPassword } from '../auth/password.js';
import { verifySecondFactor, MfaCodeError } from '../auth/mfaSecondFactor.js';
import {
  checkLoginLock,
  clearLoginFailures,
  recordLoginFailure,
  scopedAttemptKey,
} from '../auth/loginAttempts.js';
import type { DbPool } from '../db/pool.js';
import { withTransaction } from '../db/transaction.js';
import { HttpError } from '../http/errors.js';
import {
  auditActor,
  hashAuditValue,
  writeAuthenticatedAudit,
  writeSecurityAudit,
} from './audit.js';
import type { SecurityKeyInput } from './keys.js';
import {
  STEP_UP_ACTIONS,
  STEP_UP_TTL_SECONDS,
  StepUpError,
  consumeStepUpToken,
  hashStepUpToken,
  isRegisteredStepUpAction,
  issueStepUpToken,
  normalizeStepUpAction,
  normalizeStepUpBinding,
  type StepUpExpectation,
  type StepUpRecord,
  type StepUpTokenPayload,
} from './stepUp.js';

/**
 * DB-backed step-up service (P09–P11 and reused by P12/P18–P29).
 *
 * `issueStepUpForSession` re-authenticates (current password + TOTP or
 * recovery code) inside a transaction, persists an ACTIVE `step_up_challenges`
 * row and returns the signed one-time token to the client.
 *
 * `consumeStepUpInTransaction` is the reusable server-side helper for
 * high-risk routes: call it INSIDE the same transaction as the protected
 * change and its audit/outbox rows. It locks the challenge row `FOR UPDATE`,
 * verifies the signed binding (session, actor, purpose, action digest, TTL)
 * and flips status to CONSUMED. Any failure throws 403 `step_up_required`, so
 * the caller's transaction rolls back and no business side effect, audit or
 * outbox row is committed.
 */

const STEP_UP_MIN_TTL_SECONDS = 60;
const STEP_UP_HARD_MAX_TTL_SECONDS = 600;

export function stepUpRequiredError(): HttpError {
  return new HttpError(
    403,
    'step_up_required',
    'Recent re-authentication is required for this action.'
  );
}

function isAllowedStepUpAction(action: string): boolean {
  return (Object.values(STEP_UP_ACTIONS) as string[]).includes(action);
}

/** Reads `system_settings.security.step_up_ttl_seconds` (default 300, max 600). */
export async function resolveStepUpTtlSeconds(
  queryable: Pick<DbPool, 'query'>
): Promise<number> {
  try {
    const result = await queryable.query<{ value: unknown }>(
      `SELECT value FROM system_settings WHERE key = 'security.step_up_ttl_seconds'`
    );
    const raw = result.rows[0]?.value;
    const parsed = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : NaN;
    if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed <= 0) {
      return STEP_UP_TTL_SECONDS;
    }
    return Math.min(STEP_UP_HARD_MAX_TTL_SECONDS, Math.max(STEP_UP_MIN_TTL_SECONDS, parsed));
  } catch {
    // Missing settings table/unreadable value: fall back to the frozen default.
    return STEP_UP_TTL_SECONDS;
  }
}

export interface StepUpIssueInput {
  action: unknown;
  target: unknown;
  params?: unknown;
  payload?: unknown;
  password: unknown;
  code?: unknown;
  totpCode?: unknown;
  recoveryCode?: unknown;
  ip?: string;
  userAgent?: string;
  requestId?: string;
}

export interface IssuedStepUpResponse {
  stepUpChallengeId: string;
  stepUpToken: string;
  expiresAt: string;
  action: string;
  target: string;
  actionDigest: string;
}

interface LockedSessionRow {
  id: string;
  revoked_at: Date | null;
  mfa_pending: boolean;
  mfa_verified_at: Date | null;
  idle_expires_at: Date;
  absolute_expires_at: Date;
  db_now: Date;
  mfa_enrolled: boolean;
}

/**
 * Re-authenticates the current internal user (password + second factor) and
 * issues a signed, one-time step-up token bound to action/target/params, the
 * current session and the actor. Failure attempts are rate-limited with the
 * same `login_attempts` policy as login and audited without secrets.
 */
export async function issueStepUpForSession(
  pool: DbPool,
  auth: AuthContext,
  config: AuthConfig,
  input: StepUpIssueInput
): Promise<IssuedStepUpResponse> {
  if (auth.user.type !== 'internal') {
    throw new HttpError(403, 'forbidden', 'Step-up re-authentication is available to internal users only.');
  }
  if (!auth.mfa.verified) {
    throw new HttpError(403, 'mfa_required', 'Two-factor authentication must be verified before step-up.');
  }

  let canonicalAction: string;
  try {
    canonicalAction = normalizeStepUpAction(input.action);
  } catch {
    throw new HttpError(400, 'step_up_action_invalid', 'Unknown step-up action.');
  }
  if (!isRegisteredStepUpAction(canonicalAction)) {
    throw new HttpError(400, 'step_up_action_invalid', 'Unknown step-up action.');
  }
  // Keep the raw expectation (including params) for issuance; normalizing it
  // first and then passing the normalized object used to drop params from the
  // digest. The validation call is retained for an early 400.
  const rawExpectation: StepUpExpectation = {
    action: canonicalAction,
    target: typeof input.target === 'string' ? input.target : '',
    params: input.params !== undefined ? input.params : input.payload,
    sessionId: auth.sessionId,
    userId: auth.user.id,
  };
  try {
    normalizeStepUpBinding(rawExpectation);
  } catch (error) {
    throw new HttpError(
      400,
      'step_up_binding_invalid',
      error instanceof StepUpError ? error.message : 'Invalid step-up binding.'
    );
  }

  const password = typeof input.password === 'string' ? input.password : '';
  const code =
    typeof input.code === 'string' && input.code.trim()
      ? input.code
      : typeof input.totpCode === 'string' && input.totpCode.trim()
        ? input.totpCode
        : undefined;
  const recoveryCode =
    typeof input.recoveryCode === 'string' && input.recoveryCode.trim()
      ? input.recoveryCode
      : undefined;
  if (!password) {
    throw new HttpError(400, 'invalid_request', 'Current password is required for step-up.');
  }
  if (!code && !recoveryCode) {
    throw new HttpError(400, 'invalid_request', 'A TOTP or recovery code is required for step-up.');
  }

  const attemptKey = scopedAttemptKey('step-up:issue', auth.user.id, input.ip);
  const initialLock = await checkLoginLock(pool, attemptKey);
  if (initialLock.locked) {
    throw new HttpError(
      429,
      'rate_limited',
      'Too many failed re-authentication attempts. Try again later.',
      initialLock.retryAfterSeconds
    );
  }

  // Scrypt stays outside the transaction; the verified hash is re-checked
  // under the user row lock inside it (same pattern as password login).
  const stored = await pool.query<{ password_hash: string; status: string }>(
    'SELECT password_hash, status FROM internal_users WHERE id = $1',
    [auth.user.id]
  );
  const storedHash = stored.rows[0]?.password_hash;
  const passwordValid =
    stored.rows[0]?.status === 'active' &&
    !!storedHash &&
    (await verifyPassword(password, storedHash));
  if (!passwordValid) {
    return rejectStepUpIssue(pool, auth, config, attemptKey, input, canonicalAction, {
      code: 'invalid_credentials',
      message: 'Current password is incorrect.',
      status: 401,
    });
  }

  return withTransaction(pool, async client => {
    const user = await client.query<{ password_hash: string; status: string }>(
      'SELECT password_hash, status FROM internal_users WHERE id = $1 FOR UPDATE',
      [auth.user.id]
    );
    if (user.rows[0]?.status !== 'active' || user.rows[0]?.password_hash !== storedHash) {
      throw new HttpError(401, 'invalid_credentials', 'Current password is incorrect.');
    }
    const session = await client.query<LockedSessionRow>(
      `SELECT s.id, s.revoked_at, s.mfa_pending, s.mfa_verified_at,
              s.idle_expires_at, s.absolute_expires_at, clock_timestamp() AS db_now,
              EXISTS (
                SELECT 1 FROM mfa_enrollments e
                 WHERE e.status = 'ACTIVE' AND e.internal_user_id = s.internal_user_id
              ) AS mfa_enrolled
         FROM auth_sessions s
        WHERE s.id = $1 AND s.token_hash = $2
          AND s.user_type = 'internal' AND s.internal_user_id = $3
        FOR UPDATE`,
      [auth.sessionId, auth.sessionTokenHash, auth.user.id]
    );
    const row = session.rows[0];
    const nowMs = row ? new Date(row.db_now).getTime() : 0;
    if (
      !row ||
      row.revoked_at !== null ||
      row.mfa_pending ||
      row.mfa_verified_at === null ||
      !row.mfa_enrolled ||
      new Date(row.idle_expires_at).getTime() <= nowMs ||
      new Date(row.absolute_expires_at).getTime() <= nowMs
    ) {
      throw new HttpError(401, 'session_expired', 'Your session is no longer valid.');
    }

    try {
      await verifySecondFactor(client, {
        userType: 'internal',
        userId: auth.user.id,
        key: config.securityEncryptionKey,
        code,
        recoveryCode,
        ipHash: hashAuditValue(input.ip),
        now: new Date(nowMs),
      });
    } catch (error) {
      if (error instanceof MfaCodeError) {
        throw new HttpError(401, 'invalid_mfa_code', 'The authentication code is invalid or has already been used.');
      }
      throw error;
    }

    const ttlSeconds = await resolveStepUpTtlSeconds(client);
    const now = new Date(nowMs);
    const issued = issueStepUpToken(rawExpectation, config.securityEncryptionKey, {
      now,
      ttlSeconds,
    });
    const challengeId = randomUUID();
    await client.query(
      `INSERT INTO step_up_challenges
        (id, auth_session_id, internal_user_id, purpose, action_digest, token_hash,
         status, verified_at, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, 'ACTIVE', $7, $8)`,
      [
        challengeId,
        auth.sessionId,
        auth.user.id,
        issued.binding.action,
        issued.binding.actionDigest,
        issued.tokenHash,
        issued.issuedAt,
        issued.expiresAt,
      ]
    );
    const meta = auditRequestMetaFromInput(input);
    await writeSecurityAudit(client, {
      ...auditActor(auth),
      action: 'STEP_UP_ISSUED',
      targetType: 'step_up_challenge',
      targetId: challengeId,
      stepUpChallengeId: challengeId,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      userAgentHash: meta.userAgentHash,
      details: {
        action: issued.binding.action,
        target: issued.binding.target,
        expiresAt: issued.expiresAt.toISOString(),
        method: code ? 'TOTP' : 'RECOVERY_CODE',
      },
    });
    await clearLoginFailures(client, attemptKey);
    return {
      stepUpChallengeId: challengeId,
      stepUpToken: issued.token,
      expiresAt: issued.expiresAt.toISOString(),
      action: issued.binding.action,
      target: issued.binding.target,
      actionDigest: issued.binding.actionDigest,
    };
  }).catch(async error => {
    const known =
      error instanceof HttpError &&
      (error.code === 'invalid_credentials' || error.code === 'invalid_mfa_code');
    if (!known) throw error;
    const lock = await recordLoginFailure(pool, attemptKey, config);
    await writeSecurityAudit(pool, {
      ...auditActor(auth),
      action: 'STEP_UP_ISSUE_FAILED',
      targetType: 'step_up_action',
      targetId: canonicalAction,
      details: {
        action: canonicalAction,
        target: typeof input.target === 'string' ? input.target.slice(0, 160) : null,
        reason: error.code,
      },
    }).catch(() => {});
    if (lock.locked) {
      throw new HttpError(
        429,
        'rate_limited',
        'Too many failed re-authentication attempts. Try again later.',
        lock.retryAfterSeconds
      );
    }
    throw error;
  });
}

async function rejectStepUpIssue(
  pool: DbPool,
  auth: AuthContext,
  config: AuthConfig,
  attemptKey: string,
  input: StepUpIssueInput,
  canonicalAction: string,
  failure: { code: 'invalid_credentials' | 'invalid_mfa_code'; message: string; status: number }
): Promise<never> {
  const lock = await recordLoginFailure(pool, attemptKey, config);
  await writeSecurityAudit(pool, {
    ...auditActor(auth),
    action: 'STEP_UP_ISSUE_FAILED',
    targetType: 'step_up_action',
    targetId: canonicalAction,
    details: {
      action: canonicalAction,
      target: typeof input.target === 'string' ? input.target.slice(0, 160) : null,
      reason: failure.code,
    },
  }).catch(() => {});
  if (lock.locked) {
    throw new HttpError(
      429,
      'rate_limited',
      'Too many failed re-authentication attempts. Try again later.',
      lock.retryAfterSeconds
    );
  }
  throw new HttpError(failure.status, failure.code, failure.message);
}

function auditRequestMetaFromInput(input: StepUpIssueInput): {
  requestId: string | null;
  ipHash: string | null;
  userAgentHash: string | null;
} {
  return {
    requestId:
      typeof input.requestId === 'string' && /^[A-Za-z0-9_.:-]{8,128}$/.test(input.requestId)
        ? input.requestId
        : null,
    ipHash: hashAuditValue(input.ip),
    userAgentHash: hashAuditValue(input.userAgent?.slice(0, 512)),
  };
}

export interface ConsumeStepUpInput {
  /** Canonical action or registered alias. */
  action: string;
  target: string;
  params?: unknown;
  /** Value of the `X-Step-Up-Token` header (never from body/query). */
  token: string | undefined;
  now?: Date;
}

export interface ConsumedStepUp {
  challengeId: string;
  action: string;
  target: string;
  actionDigest: string;
  payload: StepUpTokenPayload;
}

interface ChallengeRow {
  id: string;
  token_hash: string;
  purpose: string;
  action_digest: string;
  auth_session_id: string;
  internal_user_id: string;
  verified_at: Date;
  expires_at: Date;
  status: 'ACTIVE' | 'CONSUMED' | 'EXPIRED';
  consumed_at: Date | null;
}

/**
 * Reusable server-side step-up consumption helper (P09–P11, P12, P18–P29).
 *
 * MUST be called inside the caller's business transaction, after the caller's
 * own permission/state checks. It locks the challenge row `FOR UPDATE`, checks
 * the signed token binding against the current session/actor/action/params,
 * and atomically marks it CONSUMED. Throws 403 `step_up_required` for any
 * missing/invalid/expired/replayed/mismatched token; the caller must let that
 * error roll back the transaction (no partial side effects).
 */
export async function consumeStepUpInTransaction(
  client: PoolClient,
  auth: AuthContext,
  key: SecurityKeyInput,
  input: ConsumeStepUpInput
): Promise<ConsumedStepUp> {
  if (typeof input.token !== 'string' || input.token.trim() === '') {
    throw stepUpRequiredError();
  }
  const token = input.token.trim();
  // Pass the raw expectation (with params) to verification so the action
  // digest covers the caller's authoritative decision parameters. Normalizing
  // first would strip params and let a token issued for one payload be reused
  // for another (AT43).
  let rawExpected: StepUpExpectation;
  try {
    rawExpected = {
      action: normalizeStepUpAction(input.action),
      target: input.target,
      params: input.params,
      sessionId: auth.sessionId,
      userId: auth.user.id,
    };
    normalizeStepUpBinding(rawExpected);
  } catch {
    throw stepUpRequiredError();
  }
  let tokenHash: string;
  try {
    tokenHash = hashStepUpToken(token);
  } catch {
    throw stepUpRequiredError();
  }
  const found = await client.query<ChallengeRow>(
    `SELECT id, token_hash, purpose, action_digest, auth_session_id, internal_user_id,
            verified_at, expires_at, status, consumed_at
       FROM step_up_challenges
      WHERE token_hash = $1
      FOR UPDATE`,
    [tokenHash]
  );
  const row = found.rows[0];
  const record: StepUpRecord | null = row
    ? {
        id: row.id,
        tokenHash: row.token_hash,
        action: row.purpose,
        actionDigest: row.action_digest,
        sessionId: row.auth_session_id,
        userId: row.internal_user_id,
        issuedAt: row.verified_at,
        expiresAt: row.expires_at,
        status: row.status,
        consumedAt: row.consumed_at,
      }
    : null;

  const result = await consumeStepUpToken({
    token,
    key,
    record,
    expected: rawExpected,
    now: input.now ?? new Date(),
    markConsumed: async (normalized, consumedAt) => {
      const updated = await client.query<{ id: string }>(
        `UPDATE step_up_challenges
            SET status = 'CONSUMED', consumed_at = $2, consumed_action = $3
          WHERE token_hash = $1
            AND status = 'ACTIVE'
            AND consumed_at IS NULL
            AND expires_at > clock_timestamp()
          RETURNING id`,
        [normalized.tokenHash, consumedAt, normalized.action]
      );
      return updated.rowCount === 1;
    },
  });
  if (!result.ok) {
    throw stepUpRequiredError();
  }
  return {
    challengeId: result.record.id ?? '',
    action: result.binding.action,
    target: result.binding.target,
    actionDigest: result.binding.actionDigest,
    payload: result.payload,
  };
}

/**
 * Wraps a high-risk route handler: if the service throws `step_up_required`,
 * writes a non-sensitive failure audit row (best effort, outside the rolled
 * back business transaction) and rethrows. The business service itself still
 * consumes the challenge inside its transaction.
 */
export async function runHighRiskWithStepUpAudit<T>(
  pool: DbPool,
  auth: AuthContext,
  req: Request,
  input: { action: string; target: string },
  fn: () => Promise<T>
): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof HttpError && error.code === 'step_up_required') {
      let action = input.action;
      try {
        action = normalizeStepUpAction(input.action);
      } catch {
        // keep raw for audit
      }
      await writeAuthenticatedAudit(pool, auth, req, {
        action: 'STEP_UP_FAILED',
        targetType: 'step_up_action',
        targetId: action,
        details: { target: input.target.slice(0, 160) },
        source: 'api',
      }).catch(() => {});
    }
    throw error;
  }
}
