import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { DbPool } from '../db/pool.js';
import { withTransaction } from '../db/transaction.js';
import { HttpError } from '../http/errors.js';
import {
  auditActor,
  hashAuditValue,
  writeSecurityAudit,
  type SecurityAuditInput,
} from '../security/audit.js';
import { enqueueSecurityOutbox } from '../security/outbox.js';
import {
  decryptMfaSecret,
  encryptMfaSecret,
  mfaSecretAad,
} from '../security/mfaSecret.js';
import {
  buildOtpAuthUri,
  generateTotpSecret,
  verifyTotpWithReplay,
} from '../security/totp.js';
import {
  generateRecoveryCodes,
  hashRecoveryCodes,
} from '../security/recoveryCodes.js';
import {
  STEP_UP_ACTIONS,
  buildStepUpTarget,
} from '../security/stepUp.js';
import { consumeStepUpInTransaction } from '../security/stepUpService.js';
import {
  checkLoginLock,
  clearLoginFailures,
  recordLoginFailure,
  scopedAttemptKey,
} from './loginAttempts.js';
import { loadAuthUser } from './authUser.js';
import {
  MfaCodeError,
  countRemainingRecoveryCodes,
  verifySecondFactor,
} from './mfaSecondFactor.js';
import { validatePasswordPolicy, verifyPassword } from './password.js';
import {
  createSession,
  PENDING_MFA_SESSION_MINUTES,
  type CreatedSession,
} from './session.js';
import type { AuthConfig, AuthContext, AuthUser, MfaState, UserType } from './types.js';

export const MFA_ISSUER = 'AOKING Direct';
export const PENDING_ENROLLMENT_MINUTES = 15;
export const RECOVERY_CODE_BATCH_SIZE = 10;

export interface MfaRequestMeta {
  ip?: string;
  userAgent?: string;
  requestId?: string;
}

export interface PublicMfaInfo {
  required: boolean;
  enrolled: boolean;
  verified: boolean;
  state: MfaState;
  /** Lets the login UI pick internal vs customer locale before a user DTO exists. */
  userType: UserType;
  /** Present for pending (password-only) sessions. */
  expiresAt?: string;
  recoveryCodesRemaining?: number;
}

function userColumn(userType: UserType): 'internal_user_id' | 'customer_user_id' {
  return userType === 'internal' ? 'internal_user_id' : 'customer_user_id';
}

function metaHashes(meta: MfaRequestMeta): {
  ipHash: string | null;
  userAgentHash: string | null;
  requestId: string | null;
} {
  return {
    ipHash: hashAuditValue(meta.ip),
    userAgentHash: hashAuditValue(meta.userAgent?.slice(0, 512)),
    requestId:
      typeof meta.requestId === 'string' && /^[A-Za-z0-9_.:-]{8,128}$/.test(meta.requestId)
        ? meta.requestId
        : null,
  };
}

function auditFields(
  auth: AuthContext,
  meta: MfaRequestMeta
): Pick<
  SecurityAuditInput,
  'actorType' | 'actorId' | 'actorLabel' | 'actorRole' | 'sessionId' | 'requestId' | 'ipHash' | 'userAgentHash'
> {
  const actor = auditActor(auth);
  const hashes = metaHashes(meta);
  return {
    ...actor,
    requestId: hashes.requestId,
    ipHash: hashes.ipHash,
    userAgentHash: hashes.userAgentHash,
  };
}

/** Public MFA block returned in login/session/verify responses. */
export function publicMfa(
  auth: AuthContext,
  options: { expiresAt?: Date; recoveryCodesRemaining?: number } = {}
): PublicMfaInfo {
  const info: PublicMfaInfo = {
    required: auth.mfa.required,
    enrolled: auth.mfa.enrolled,
    verified: auth.mfa.verified,
    state: auth.mfa.state,
    userType: auth.user.type,
  };
  if (options.expiresAt) info.expiresAt = options.expiresAt.toISOString();
  if (options.recoveryCodesRemaining !== undefined) {
    info.recoveryCodesRemaining = options.recoveryCodesRemaining;
  }
  return info;
}

export async function loadMfaRequirement(
  queryable: Pick<DbPool, 'query'>,
  userType: UserType,
  userId: string
): Promise<{ required: boolean; enrolled: boolean }> {
  const column = userColumn(userType);
  const [userResult, enrollmentResult] = await Promise.all([
    userType === 'internal'
      ? queryable.query<{ mfa_required: boolean }>(
          'SELECT mfa_required FROM internal_users WHERE id = $1',
          [userId]
        )
      : queryable.query<{ mfa_required: boolean }>(
          'SELECT mfa_required FROM customer_users WHERE id = $1',
          [userId]
        ),
    queryable.query<{ one: number }>(
      `SELECT 1 AS one FROM mfa_enrollments
        WHERE user_type = $1 AND ${column} = $2 AND status = 'ACTIVE' LIMIT 1`,
      [userType, userId]
    ),
  ]);
  const required = userType === 'internal' ? true : userResult.rows[0]?.mfa_required === true;
  return { required, enrolled: enrollmentResult.rows.length > 0 };
}

async function auditFailure(
  pool: DbPool,
  auth: AuthContext,
  meta: MfaRequestMeta,
  action: string,
  details: Record<string, unknown>
): Promise<void> {
  await writeSecurityAudit(pool, {
    ...auditFields(auth, meta),
    action,
    targetType: auth.user.type === 'internal' ? 'internal_user' : 'customer_user',
    targetId: auth.user.id,
    details,
  }).catch(() => {});
}

async function handleFailureRateLimit(
  pool: DbPool,
  config: AuthConfig,
  attemptKey: string,
  auth: AuthContext,
  meta: MfaRequestMeta,
  auditAction: string,
  details: Record<string, unknown>,
  failure: HttpError
): Promise<never> {
  const lock = await recordLoginFailure(pool, attemptKey, config);
  await auditFailure(pool, auth, meta, auditAction, { ...details, reason: failure.code });
  if (lock.locked) {
    throw new HttpError(
      429,
      'rate_limited',
      'Too many failed authentication attempts. Try again later.',
      lock.retryAfterSeconds
    );
  }
  throw failure;
}

function invalidMfaCode(): HttpError {
  return new HttpError(
    401,
    'invalid_mfa_code',
    'The authentication code is invalid or has already been used.'
  );
}

function mapSecondFactorError(error: unknown): never {
  if (error instanceof MfaCodeError) throw invalidMfaCode();
  throw error;
}

async function lockUserRow(
  client: PoolClient,
  userType: UserType,
  userId: string
): Promise<{ status: string; mfa_required?: boolean; name?: string; email?: string; username?: string } | null> {
  if (userType === 'internal') {
    const result = await client.query<{
      status: string;
      mfa_required: boolean;
      name: string;
      email: string;
    }>(
      'SELECT status, mfa_required, name, email FROM internal_users WHERE id = $1 FOR UPDATE',
      [userId]
    );
    return result.rows[0] ?? null;
  }
  const result = await client.query<{
    status: string;
    mfa_required: boolean;
    username: string;
  }>('SELECT status, mfa_required, username FROM customer_users WHERE id = $1 FOR UPDATE', [userId]);
  return result.rows[0] ?? null;
}

async function insertRecoveryCodes(
  client: PoolClient,
  key: Buffer,
  userType: UserType,
  userId: string
): Promise<string[]> {
  const codes = generateRecoveryCodes(RECOVERY_CODE_BATCH_SIZE);
  const hashes = hashRecoveryCodes(codes, key);
  const batchId = randomUUID();
  const column = userColumn(userType);
  for (const codeHash of hashes) {
    await client.query(
      `INSERT INTO mfa_recovery_codes
        (id, user_type, ${column}, batch_id, code_hash, created_at)
       VALUES ($1, $2, $3, $4, $5, now())`,
      [randomUUID(), userType, userId, batchId, codeHash]
    );
  }
  return codes;
}

async function revokeUnusedRecoveryCodes(
  client: PoolClient,
  userType: UserType,
  userId: string
): Promise<number> {
  const column = userColumn(userType);
  const result = await client.query(
    `UPDATE mfa_recovery_codes
        SET revoked_at = now()
      WHERE user_type = $1 AND ${column} = $2 AND used_at IS NULL AND revoked_at IS NULL`,
    [userType, userId]
  );
  return result.rowCount ?? 0;
}

export interface EnrollStartResult {
  secret: string;
  otpauthUri: string;
  issuer: string;
  accountName: string;
  expiresAt: string;
}

/**
 * Starts (or restarts) TOTP enrollment for the authenticated account. A
 * PENDING row is created/updated; only a valid TOTP confirmation activates it.
 * The secret is returned once for manual entry / QR generation and is never
 * logged, audited or returned again after verification.
 */
export async function startMfaEnrollment(
  pool: DbPool,
  auth: AuthContext,
  config: AuthConfig,
  meta: MfaRequestMeta
): Promise<EnrollStartResult> {
  const userType = auth.user.type;
  const userId = auth.user.id;
  const column = userColumn(userType);
  const secret = generateTotpSecret();
  const ciphertext = encryptMfaSecret(secret, config.securityEncryptionKey, {
    aad: mfaSecretAad(userId),
  });

  return withTransaction(pool, async client => {
    const user = await lockUserRow(client, userType, userId);
    if (!user || user.status !== 'active') {
      throw new HttpError(401, 'session_expired', 'Your session is no longer valid.');
    }
    const active = await client.query(
      `SELECT id FROM mfa_enrollments
        WHERE user_type = $1 AND ${column} = $2 AND status = 'ACTIVE'`,
      [userType, userId]
    );
    if (active.rowCount) {
      throw new HttpError(
        409,
        'mfa_already_enrolled',
        'Two-factor authentication is already enabled for this account.'
      );
    }
    const pending = await client.query<{ id: string }>(
      `SELECT id FROM mfa_enrollments
        WHERE user_type = $1 AND ${column} = $2 AND status = 'PENDING'
        FOR UPDATE`,
      [userType, userId]
    );
    // SECURITY (H-1): the runtime role must never be able to rewrite an
    // existing TOTP secret. A superseded PENDING enrollment is revoked (status
    // update only) and a fresh PENDING row is inserted, so the column grant for
    // mfa_enrollments no longer needs secret_ciphertext / secret_key_version on
    // UPDATE. ACTIVE secrets therefore stay immutable to the API role.
    if (pending.rows[0]) {
      await client.query(
        `UPDATE mfa_enrollments
            SET status = 'REVOKED', revoked_at = clock_timestamp(),
                revoke_reason = 'superseded_pending', updated_at = clock_timestamp()
          WHERE id = $1 AND status = 'PENDING'`,
        [pending.rows[0].id]
      );
    }
    const enrollmentId = randomUUID();
    const inserted = await client.query<{ updated_at: Date }>(
      `INSERT INTO mfa_enrollments
        (id, user_type, ${column}, method, status, secret_ciphertext, secret_key_version,
         created_at, updated_at)
       VALUES ($1, $2, $3, 'TOTP', 'PENDING', $4, 1, clock_timestamp(), clock_timestamp())
       RETURNING updated_at`,
      [enrollmentId, userType, userId, ciphertext]
    );
    const updatedAt = inserted.rows[0].updated_at;
    const expiresAt = new Date(
      new Date(updatedAt).getTime() + PENDING_ENROLLMENT_MINUTES * 60_000
    );
    await writeSecurityAudit(client, {
      ...auditFields(auth, meta),
      action: 'MFA_ENROLL_STARTED',
      targetType: userType === 'internal' ? 'internal_user' : 'customer_user',
      targetId: userId,
      details: { method: 'TOTP', expiresAt: expiresAt.toISOString() },
    });
    return {
      secret,
      otpauthUri: buildOtpAuthUri({
        issuer: MFA_ISSUER,
        accountName: auth.user.username,
        secret,
      }),
      issuer: MFA_ISSUER,
      accountName: auth.user.username,
      expiresAt: expiresAt.toISOString(),
    };
  });
}

export interface VerifiedMfaResult {
  user: AuthUser;
  /** Fresh rotated session; absent when the session was already verified. */
  session?: CreatedSession;
  mfa: PublicMfaInfo;
  recoveryCodes?: string[];
  recoveryCodesRemaining?: number;
}

/**
 * Confirms a PENDING enrollment with a valid TOTP code: activates the
 * enrollment, generates a one-time recovery-code batch, rotates the session
 * into a fully verified one and returns the plaintext recovery codes exactly
 * once.
 */
export async function verifyMfaEnrollment(
  pool: DbPool,
  auth: AuthContext,
  config: AuthConfig,
  input: { code: unknown },
  meta: MfaRequestMeta
): Promise<VerifiedMfaResult> {
  const userType = auth.user.type;
  const userId = auth.user.id;
  const column = userColumn(userType);
  const code = typeof input.code === 'string' ? input.code.trim() : '';
  if (!code) throw new HttpError(400, 'invalid_request', 'A TOTP code is required.');

  const attemptKey = scopedAttemptKey('mfa:enroll', userId, meta.ip);
  const initialLock = await checkLoginLock(pool, attemptKey);
  if (initialLock.locked) {
    throw new HttpError(
      429,
      'rate_limited',
      'Too many failed authentication attempts. Try again later.',
      initialLock.retryAfterSeconds
    );
  }

  try {
    const result = await withTransaction(pool, async client => {
      const user = await lockUserRow(client, userType, userId);
      if (!user || user.status !== 'active') {
        throw new HttpError(401, 'session_expired', 'Your session is no longer valid.');
      }
      const pending = await client.query<{
        id: string;
        secret_ciphertext: string;
        last_used_step: string | number | null;
        updated_at: Date;
        status: string;
      }>(
        `SELECT id, secret_ciphertext, last_used_step, updated_at, status
           FROM mfa_enrollments
          WHERE user_type = $1 AND ${column} = $2 AND status IN ('PENDING', 'ACTIVE')
          FOR UPDATE`,
        [userType, userId]
      );
      const enrollment = pending.rows[0];
      if (!enrollment || enrollment.status !== 'PENDING') {
        if (enrollment?.status === 'ACTIVE') {
          throw new HttpError(
            409,
            'mfa_already_enrolled',
            'Two-factor authentication is already enabled for this account.'
          );
        }
        throw new HttpError(
          409,
          'mfa_enrollment_expired',
          'The enrollment has expired. Start enrollment again.'
        );
      }
      const nowRow = await client.query<{ now: Date }>('SELECT clock_timestamp() AS now');
      const now = new Date(nowRow.rows[0].now);
      if (
        now.getTime() - new Date(enrollment.updated_at).getTime() >
        PENDING_ENROLLMENT_MINUTES * 60_000
      ) {
        throw new HttpError(
          409,
          'mfa_enrollment_expired',
          'The enrollment has expired. Start enrollment again.'
        );
      }
      let secret: string;
      try {
        secret = decryptMfaSecret(enrollment.secret_ciphertext, config.securityEncryptionKey, {
          aad: mfaSecretAad(userId),
        });
      } catch {
        throw invalidMfaCode();
      }
      const previousStep =
        enrollment.last_used_step === null || enrollment.last_used_step === undefined
          ? null
          : Number(enrollment.last_used_step);
      const verification = verifyTotpWithReplay(
        secret,
        code,
        previousStep !== null && Number.isSafeInteger(previousStep) && previousStep >= 0
          ? previousStep
          : null,
        { now }
      );
      if (!verification.valid) throw invalidMfaCode();
      const activated = await client.query(
        `UPDATE mfa_enrollments
            SET status = 'ACTIVE', verified_at = $2, last_used_step = $3, updated_at = $2
          WHERE id = $1 AND status = 'PENDING'
            AND (last_used_step IS NULL OR last_used_step < $3)
          RETURNING id`,
        [enrollment.id, now, verification.nextLastAcceptedStep]
      );
      if (activated.rowCount !== 1) throw invalidMfaCode();

      const recoveryCodes = await insertRecoveryCodes(
        client,
        config.securityEncryptionKey,
        userType,
        userId
      );
      if (userType === 'customer') {
        await client.query(
          'UPDATE customer_users SET mfa_required = true, updated_at = now() WHERE id = $1',
          [userId]
        );
      } else {
        await client.query(
          'UPDATE internal_users SET mfa_required = true, updated_at = now() WHERE id = $1',
          [userId]
        );
      }
      // Rotate the session: the password-only session is revoked and a fresh
      // fully verified session is issued.
      await client.query(
        `UPDATE auth_sessions
            SET revoked_at = COALESCE(revoked_at, now()),
                revoked_reason = COALESCE(revoked_reason, 'mfa_completed')
          WHERE id = $1 AND revoked_at IS NULL`,
        [auth.sessionId]
      );
      const session = await createSession(client, config, {
        userType,
        ...(userType === 'customer'
          ? { customerUserId: userId, companyId: auth.user.companyId }
          : { internalUserId: userId }),
        ip: meta.ip,
        userAgent: meta.userAgent,
        mfaPending: false,
        mfaVerifiedAt: now,
      });
      const refreshed = await loadAuthUser(client, userType, userId);
      if (!refreshed) {
        throw new HttpError(401, 'session_expired', 'Your session is no longer valid.');
      }
      await writeSecurityAudit(client, {
        ...auditFields(auth, meta),
        action: 'MFA_ENROLLED',
        targetType: userType === 'internal' ? 'internal_user' : 'customer_user',
        targetId: userId,
        details: { method: 'TOTP', recoveryCodesGenerated: recoveryCodes.length },
      });
      await writeSecurityAudit(client, {
        ...auditFields(auth, meta),
        action: 'MFA_RECOVERY_CODES_GENERATED',
        targetType: userType === 'internal' ? 'internal_user' : 'customer_user',
        targetId: userId,
        details: { count: recoveryCodes.length, reason: 'enrollment' },
      });
      return {
        user: refreshed,
        session,
        recoveryCodes,
        recoveryCodesRemaining: recoveryCodes.length,
      };
    });
    await clearLoginFailures(pool, attemptKey);
    const mfa: PublicMfaInfo = {
      required: true,
      enrolled: true,
      verified: true,
      state: 'verified',
      userType,
      recoveryCodesRemaining: result.recoveryCodesRemaining,
    };
    return {
      user: result.user,
      session: result.session,
      mfa,
      recoveryCodes: result.recoveryCodes,
      recoveryCodesRemaining: result.recoveryCodesRemaining,
    };
  } catch (error) {
    if (error instanceof HttpError && error.code === 'invalid_mfa_code') {
      return handleFailureRateLimit(
        pool,
        config,
        attemptKey,
        auth,
        meta,
        'MFA_ENROLL_FAILED',
        { method: 'TOTP' },
        error
      );
    }
    throw error;
  }
}

/**
 * Completes a password-only (mfa_pending) login session with a TOTP code or a
 * one-time recovery code. Rotates the session token and marks it verified.
 */
export async function verifyPendingMfa(
  pool: DbPool,
  auth: AuthContext,
  config: AuthConfig,
  input: { code?: unknown; recoveryCode?: unknown },
  meta: MfaRequestMeta
): Promise<VerifiedMfaResult> {
  if (auth.mfa.verified) {
    return { user: auth.user, mfa: publicMfa(auth) };
  }
  if (auth.mfa.state === 'enrollment_required') {
    throw new HttpError(
      409,
      'mfa_enrollment_required',
      'Two-factor authentication enrollment is required before verification.'
    );
  }
  const code = typeof input.code === 'string' ? input.code.trim() : '';
  const recoveryCode =
    typeof input.recoveryCode === 'string' ? input.recoveryCode.trim() : '';
  if (!code && !recoveryCode) {
    throw new HttpError(400, 'invalid_request', 'A TOTP or recovery code is required.');
  }
  if (code && recoveryCode) {
    throw new HttpError(400, 'invalid_request', 'Provide either a TOTP code or a recovery code.');
  }

  const userType = auth.user.type;
  const userId = auth.user.id;
  const attemptKey = scopedAttemptKey('mfa:verify', userId, meta.ip);
  const initialLock = await checkLoginLock(pool, attemptKey);
  if (initialLock.locked) {
    throw new HttpError(
      429,
      'rate_limited',
      'Too many failed authentication attempts. Try again later.',
      initialLock.retryAfterSeconds
    );
  }

  try {
    const result = await withTransaction(pool, async client => {
      const user = await lockUserRow(client, userType, userId);
      if (!user || user.status !== 'active') {
        throw new HttpError(401, 'session_expired', 'Your session is no longer valid.');
      }
      const sessionRow = await client.query<{
        id: string;
        revoked_at: Date | null;
        mfa_pending: boolean;
        mfa_verified_at: Date | null;
        idle_expires_at: Date;
        absolute_expires_at: Date;
        db_now: Date;
      }>(
        `SELECT id, revoked_at, mfa_pending, mfa_verified_at,
                idle_expires_at, absolute_expires_at, clock_timestamp() AS db_now
           FROM auth_sessions
          WHERE id = $1 AND token_hash = $2 AND user_type = $3
            AND ${userColumn(userType)} = $4
          FOR UPDATE`,
        [auth.sessionId, auth.sessionTokenHash, userType, userId]
      );
      const sessionRowData = sessionRow.rows[0];
      const nowMs = sessionRowData ? new Date(sessionRowData.db_now).getTime() : 0;
      if (
        !sessionRowData ||
        sessionRowData.revoked_at !== null ||
        new Date(sessionRowData.idle_expires_at).getTime() <= nowMs ||
        new Date(sessionRowData.absolute_expires_at).getTime() <= nowMs
      ) {
        throw new HttpError(401, 'session_expired', 'Your session is no longer valid.');
      }
      const now = new Date(nowMs);
      let secondFactor: Awaited<ReturnType<typeof verifySecondFactor>>;
      try {
        secondFactor = await verifySecondFactor(client, {
          userType,
          userId,
          key: config.securityEncryptionKey,
          code: code || undefined,
          recoveryCode: recoveryCode || undefined,
          ipHash: hashAuditValue(meta.ip),
          now,
        });
      } catch (error) {
        mapSecondFactorError(error);
      }
      await client.query(
        `UPDATE auth_sessions
            SET revoked_at = COALESCE(revoked_at, now()),
                revoked_reason = COALESCE(revoked_reason, 'mfa_completed')
          WHERE id = $1 AND revoked_at IS NULL`,
        [auth.sessionId]
      );
      const session = await createSession(client, config, {
        userType,
        ...(userType === 'customer'
          ? { customerUserId: userId, companyId: auth.user.companyId }
          : { internalUserId: userId }),
        ip: meta.ip,
        userAgent: meta.userAgent,
        mfaPending: false,
        mfaVerifiedAt: now,
      });
      const refreshed = await loadAuthUser(client, userType, userId);
      if (!refreshed) {
        throw new HttpError(401, 'session_expired', 'Your session is no longer valid.');
      }
      await writeSecurityAudit(client, {
        ...auditFields(auth, meta),
        action: secondFactor.method === 'RECOVERY_CODE' ? 'MFA_RECOVERY_CODE_USED' : 'MFA_VERIFIED',
        targetType: userType === 'internal' ? 'internal_user' : 'customer_user',
        targetId: userId,
        details: {
          method: secondFactor.method,
          ...(secondFactor.recoveryCodesRemaining !== undefined
            ? { recoveryCodesRemaining: secondFactor.recoveryCodesRemaining }
            : {}),
        },
      });
      return {
        user: refreshed,
        session,
        recoveryCodesRemaining: secondFactor.recoveryCodesRemaining,
        method: secondFactor.method,
      };
    });
    await clearLoginFailures(pool, attemptKey);
    return {
      user: result.user,
      session: result.session,
      mfa: {
        required: true,
        enrolled: true,
        verified: true,
        state: 'verified',
        userType,
        ...(result.recoveryCodesRemaining !== undefined
          ? { recoveryCodesRemaining: result.recoveryCodesRemaining }
          : {}),
      },
      recoveryCodesRemaining: result.recoveryCodesRemaining,
    };
  } catch (error) {
    if (error instanceof HttpError && error.code === 'invalid_mfa_code') {
      return handleFailureRateLimit(
        pool,
        config,
        attemptKey,
        auth,
        meta,
        'MFA_VERIFY_FAILED',
        { method: code ? 'TOTP' : 'RECOVERY_CODE' },
        error
      );
    }
    throw error;
  }
}

export interface RegenerateRecoveryCodesInput {
  password: unknown;
  code?: unknown;
  totpCode?: unknown;
  recoveryCode?: unknown;
}

/**
 * Regenerates the caller's recovery-code batch after re-verifying the current
 * password and a second factor. All unused previous codes are revoked; the new
 * plaintext batch is returned exactly once.
 */
export async function regenerateRecoveryCodes(
  pool: DbPool,
  auth: AuthContext,
  config: AuthConfig,
  input: RegenerateRecoveryCodesInput,
  meta: MfaRequestMeta
): Promise<{ recoveryCodes: string[]; recoveryCodesRemaining: number }> {
  if (!auth.mfa.verified || !auth.mfa.enrolled) {
    throw new HttpError(403, 'mfa_required', 'Two-factor authentication must be verified first.');
  }
  const userType = auth.user.type;
  const userId = auth.user.id;
  const column = userColumn(userType);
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
  if (!password) throw new HttpError(400, 'invalid_request', 'Current password is required.');
  if (!code && !recoveryCode) {
    throw new HttpError(400, 'invalid_request', 'A TOTP or recovery code is required.');
  }

  const attemptKey = scopedAttemptKey('mfa:regenerate', userId, meta.ip);
  const initialLock = await checkLoginLock(pool, attemptKey);
  if (initialLock.locked) {
    throw new HttpError(
      429,
      'rate_limited',
      'Too many failed authentication attempts. Try again later.',
      initialLock.retryAfterSeconds
    );
  }
  const table = userType === 'internal' ? 'internal_users' : 'customer_users';
  const stored = await pool.query<{ password_hash: string; status: string }>(
    `SELECT password_hash, status FROM ${table} WHERE id = $1`,
    [userId]
  );
  const storedHash = stored.rows[0]?.password_hash;
  if (
    stored.rows[0]?.status !== 'active' ||
    !storedHash ||
    !(await verifyPassword(password, storedHash))
  ) {
    return handleFailureRateLimit(
      pool,
      config,
      attemptKey,
      auth,
      meta,
      'MFA_RECOVERY_CODES_REGENERATE_FAILED',
      { reason: 'invalid_current_password' },
      new HttpError(401, 'invalid_current_password', 'Current password is incorrect.')
    );
  }

  try {
    const result = await withTransaction(pool, async client => {
      const user = await lockUserRow(client, userType, userId);
      if (!user || user.status !== 'active') {
        throw new HttpError(401, 'session_expired', 'Your session is no longer valid.');
      }
      const current = await client.query<{ password_hash: string }>(
        `SELECT password_hash FROM ${table} WHERE id = $1`,
        [userId]
      );
      if (current.rows[0]?.password_hash !== storedHash) {
        throw new HttpError(401, 'invalid_current_password', 'Current password is incorrect.');
      }
      const nowRow = await client.query<{ now: Date }>('SELECT clock_timestamp() AS now');
      const now = new Date(nowRow.rows[0].now);
      try {
        await verifySecondFactor(client, {
          userType,
          userId,
          key: config.securityEncryptionKey,
          code: code || undefined,
          recoveryCode: recoveryCode || undefined,
          ipHash: hashAuditValue(meta.ip),
          now,
        });
      } catch (error) {
        mapSecondFactorError(error);
      }
      const revoked = await revokeUnusedRecoveryCodes(client, userType, userId);
      const recoveryCodes = await insertRecoveryCodes(
        client,
        config.securityEncryptionKey,
        userType,
        userId
      );
      const remaining = await countRemainingRecoveryCodes(client, userType, userId);
      await writeSecurityAudit(client, {
        ...auditFields(auth, meta),
        action: 'MFA_RECOVERY_CODES_REGENERATED',
        targetType: userType === 'internal' ? 'internal_user' : 'customer_user',
        targetId: userId,
        details: { count: recoveryCodes.length, revokedPrevious: revoked },
      });
      return { recoveryCodes, recoveryCodesRemaining: remaining };
    });
    await clearLoginFailures(pool, attemptKey);
    return result;
  } catch (error) {
    if (error instanceof HttpError && error.code === 'invalid_mfa_code') {
      return handleFailureRateLimit(
        pool,
        config,
        attemptKey,
        auth,
        meta,
        'MFA_RECOVERY_CODES_REGENERATE_FAILED',
        { method: code ? 'TOTP' : 'RECOVERY_CODE' },
        error
      );
    }
    throw error;
  }
}

export interface DisableMfaInput {
  password: unknown;
  code?: unknown;
  totpCode?: unknown;
  recoveryCode?: unknown;
}

/**
 * Customer-initiated 2FA disable (R08-Q02/Q03). Requires the current password
 * to satisfy the 15-character non-MFA policy (otherwise `password_upgrade_required`
 * asks the customer to change the password first), plus a current TOTP or
 * recovery code. Internal accounts can never self-disable MFA.
 */
export async function disableCustomerMfa(
  pool: DbPool,
  auth: AuthContext,
  config: AuthConfig,
  input: DisableMfaInput,
  meta: MfaRequestMeta
): Promise<{ user: AuthUser; session: CreatedSession; mfa: PublicMfaInfo }> {
  if (auth.user.type !== 'customer') {
    throw new HttpError(
      403,
      'internal_mfa_required',
      'Internal accounts must keep two-factor authentication enabled.'
    );
  }
  if (!auth.mfa.required || !auth.mfa.enrolled || !auth.mfa.verified) {
    throw new HttpError(409, 'mfa_not_enabled', 'Two-factor authentication is not enabled.');
  }
  const userId = auth.user.id;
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
  if (!password) throw new HttpError(400, 'invalid_request', 'Current password is required.');
  if (!code && !recoveryCode) {
    throw new HttpError(400, 'invalid_request', 'A TOTP or recovery code is required.');
  }

  const attemptKey = scopedAttemptKey('mfa:disable', userId, meta.ip);
  const initialLock = await checkLoginLock(pool, attemptKey);
  if (initialLock.locked) {
    throw new HttpError(
      429,
      'rate_limited',
      'Too many failed authentication attempts. Try again later.',
      initialLock.retryAfterSeconds
    );
  }
  const stored = await pool.query<{ password_hash: string; status: string }>(
    'SELECT password_hash, status FROM customer_users WHERE id = $1',
    [userId]
  );
  const storedHash = stored.rows[0]?.password_hash;
  if (
    stored.rows[0]?.status !== 'active' ||
    !storedHash ||
    !(await verifyPassword(password, storedHash))
  ) {
    return handleFailureRateLimit(
      pool,
      config,
      attemptKey,
      auth,
      meta,
      'MFA_DISABLE_FAILED',
      { reason: 'invalid_current_password' },
      new HttpError(401, 'invalid_current_password', 'Current password is incorrect.')
    );
  }
  // R08-Q02: disabling 2FA is only allowed when the current password already
  // satisfies the stricter 15-character non-MFA policy.
  const policy = validatePasswordPolicy(password, auth.user.username, { mfaEnabled: false });
  if (!policy.valid) {
    throw new HttpError(
      400,
      'password_upgrade_required',
      'Change your password to at least 15 characters before disabling two-factor authentication.',
      undefined,
      { requiredMinLength: policy.requiredMinLength }
    );
  }

  try {
    const result = await withTransaction(pool, async client => {
      const user = await client.query<{ status: string; password_hash: string }>(
        'SELECT status, password_hash FROM customer_users WHERE id = $1 FOR UPDATE',
        [userId]
      );
      if (user.rows[0]?.status !== 'active' || user.rows[0]?.password_hash !== storedHash) {
        throw new HttpError(401, 'invalid_current_password', 'Current password is incorrect.');
      }
      const nowRow = await client.query<{ now: Date }>('SELECT clock_timestamp() AS now');
      const now = new Date(nowRow.rows[0].now);
      try {
        await verifySecondFactor(client, {
          userType: 'customer',
          userId,
          key: config.securityEncryptionKey,
          code: code || undefined,
          recoveryCode: recoveryCode || undefined,
          ipHash: hashAuditValue(meta.ip),
          now,
        });
      } catch (error) {
        mapSecondFactorError(error);
      }
      await client.query(
        'UPDATE customer_users SET mfa_required = false, updated_at = now() WHERE id = $1',
        [userId]
      );
      const revokedEnrollments = await client.query(
        `UPDATE mfa_enrollments
            SET status = 'REVOKED', revoked_at = now(), revoke_reason = 'customer_disabled',
                updated_at = now()
          WHERE user_type = 'customer' AND customer_user_id = $1 AND status IN ('PENDING', 'ACTIVE')`,
        [userId]
      );
      const revokedCodes = await revokeUnusedRecoveryCodes(client, 'customer', userId);
      await client.query(
        `UPDATE auth_sessions
            SET revoked_at = COALESCE(revoked_at, now()),
                revoked_reason = COALESCE(revoked_reason, 'mfa_disabled')
          WHERE customer_user_id = $1 AND revoked_at IS NULL`,
        [userId]
      );
      const session = await createSession(client, config, {
        userType: 'customer',
        customerUserId: userId,
        companyId: auth.user.companyId,
        ip: meta.ip,
        userAgent: meta.userAgent,
        mfaPending: false,
        mfaVerifiedAt: null,
      });
      const refreshed = await loadAuthUser(client, 'customer', userId);
      if (!refreshed) {
        throw new HttpError(401, 'session_expired', 'Your session is no longer valid.');
      }
      await writeSecurityAudit(client, {
        ...auditFields(auth, meta),
        action: 'MFA_DISABLED',
        targetType: 'customer_user',
        targetId: userId,
        details: {
          revokedEnrollments: revokedEnrollments.rowCount ?? 0,
          revokedRecoveryCodes: revokedCodes,
        },
      });
      return { user: refreshed, session };
    });
    await clearLoginFailures(pool, attemptKey);
    return {
      user: result.user,
      session: result.session,
      mfa: {
        required: false,
        enrolled: false,
        verified: false,
        state: 'not_required',
        userType: 'customer',
      },
    };
  } catch (error) {
    if (error instanceof HttpError && error.code === 'invalid_mfa_code') {
      return handleFailureRateLimit(
        pool,
        config,
        attemptKey,
        auth,
        meta,
        'MFA_DISABLE_FAILED',
        { method: code ? 'TOTP' : 'RECOVERY_CODE' },
        error
      );
    }
    throw error;
  }
}

// --- Administrative security operations -----------------------------------

export interface AdminResetMfaInput {
  reason: unknown;
  stepUpToken: unknown;
}

/**
 * Admin MFA reset (P09-G12 / R08-Q05): `security.manage` + step-up (validated
 * by the route and consumed inside this transaction), reason required. Revokes
 * the target's enrollments, unused recovery codes and all sessions; the next
 * login must enroll from scratch. The actor's step-up is consumed atomically
 * with the change; failure rolls everything back.
 */
export async function adminResetUserMfa(
  pool: DbPool,
  auth: AuthContext,
  config: AuthConfig,
  targetUserId: string,
  input: AdminResetMfaInput,
  meta: MfaRequestMeta
): Promise<{ revokedSessions: number; revokedRecoveryCodes: number; revokedEnrollments: number }> {
  const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
  if (!reason || reason.length > 500) {
    throw new HttpError(400, 'invalid_request', 'A reason (1-500 characters) is required to reset MFA.');
  }
  const stepUpToken =
    typeof input.stepUpToken === 'string' ? input.stepUpToken : undefined;

  return withTransaction(pool, async client => {
    const challenge = await consumeStepUpInTransaction(
      client,
      auth,
      config.securityEncryptionKey,
      {
        action: STEP_UP_ACTIONS.SECURITY_RESET,
        target: buildStepUpTarget('internal_user', targetUserId),
        params: { operation: 'MFA_RESET' },
        token: stepUpToken,
      }
    );
    const target = await client.query<{ id: string; name: string; email: string; status: string }>(
      'SELECT id, name, email, status FROM internal_users WHERE id = $1 FOR UPDATE',
      [targetUserId]
    );
    const user = target.rows[0];
    if (!user) throw new HttpError(404, 'user_not_found', 'Internal user not found.');
    if (user.status !== 'active') {
      // Resetting a suspended account is pointless and could confuse lifecycle;
      // allow it only as an explicit reset? Fail closed with a clear error.
      throw new HttpError(409, 'account_inactive', 'The target account is not active.');
    }
    const enrollments = await client.query(
      `UPDATE mfa_enrollments
          SET status = 'REVOKED', revoked_at = now(), revoked_by_user_id = $2,
              revoke_reason = $3, updated_at = now()
        WHERE user_type = 'internal' AND internal_user_id = $1
          AND status IN ('PENDING', 'ACTIVE')`,
      [targetUserId, auth.user.id, reason]
    );
    const codes = await revokeUnusedRecoveryCodes(client, 'internal', targetUserId);
    const sessions = await client.query(
      `UPDATE auth_sessions
          SET revoked_at = COALESCE(revoked_at, now()),
              revoked_reason = COALESCE(revoked_reason, 'mfa_reset')
        WHERE internal_user_id = $1 AND revoked_at IS NULL`,
      [targetUserId]
    );
    await writeSecurityAudit(client, {
      ...auditFields(auth, meta),
      action: 'MFA_RESET',
      targetType: 'internal_user',
      targetId: targetUserId,
      reason,
      stepUpChallengeId: challenge.challengeId,
      details: {
        targetEmail: user.email,
        revokedEnrollments: enrollments.rowCount ?? 0,
        revokedRecoveryCodes: codes,
        revokedSessions: sessions.rowCount ?? 0,
      },
    });
    await enqueueSecurityOutbox(client, {
      eventType: 'SECURITY_2FA_RESET',
      aggregateType: 'internal_user',
      aggregateId: targetUserId,
      dedupeSeed: `mfa-reset:${targetUserId}:${challenge.challengeId}`,
      data: { targetName: user.name, actorName: auth.user.username },
      recipients: {
        internalUserIds: [targetUserId],
        permissionKeys: ['security.manage'],
        admins: true,
      },
    });
    return {
      revokedSessions: sessions.rowCount ?? 0,
      revokedRecoveryCodes: codes,
      revokedEnrollments: enrollments.rowCount ?? 0,
    };
  });
}

export interface AdminRevokeSessionsInput {
  scope: unknown;
  sessionId?: unknown;
  reason?: unknown;
  stepUpToken: unknown;
}

export async function adminRevokeUserSessions(
  pool: DbPool,
  auth: AuthContext,
  config: AuthConfig,
  targetUserId: string,
  input: AdminRevokeSessionsInput,
  meta: MfaRequestMeta
): Promise<{ revokedSessions: number }> {
  const scope = input.scope === 'SESSION' ? 'SESSION' : input.scope === 'ALL' ? 'ALL' : null;
  if (!scope) {
    throw new HttpError(400, 'invalid_request', 'scope must be ALL or SESSION.');
  }
  const sessionId = typeof input.sessionId === 'string' ? input.sessionId.trim() : '';
  if (scope === 'SESSION' && !/^[0-9a-f-]{36}$/i.test(sessionId)) {
    throw new HttpError(400, 'invalid_request', 'A valid sessionId is required for scope SESSION.');
  }
  const reason =
    typeof input.reason === 'string' && input.reason.trim()
      ? input.reason.trim().slice(0, 500)
      : 'Revoked by administrator';
  const stepUpToken =
    typeof input.stepUpToken === 'string' ? input.stepUpToken : undefined;
  const params = scope === 'SESSION' ? { scope, sessionId } : { scope };

  return withTransaction(pool, async client => {
    const challenge = await consumeStepUpInTransaction(
      client,
      auth,
      config.securityEncryptionKey,
      {
        action: STEP_UP_ACTIONS.SECURITY_RESET,
        target: buildStepUpTarget('internal_user', targetUserId),
        params,
        token: stepUpToken,
      }
    );
    const target = await client.query<{ id: string; email: string }>(
      'SELECT id, email FROM internal_users WHERE id = $1 FOR UPDATE',
      [targetUserId]
    );
    if (!target.rows[0]) throw new HttpError(404, 'user_not_found', 'Internal user not found.');
    let revoked = 0;
    if (scope === 'ALL') {
      const result = await client.query(
        `UPDATE auth_sessions
            SET revoked_at = COALESCE(revoked_at, now()),
                revoked_reason = COALESCE(revoked_reason, 'admin_revoked')
          WHERE internal_user_id = $1 AND revoked_at IS NULL`,
        [targetUserId]
      );
      revoked = result.rowCount ?? 0;
    } else {
      const result = await client.query(
        `UPDATE auth_sessions
            SET revoked_at = COALESCE(revoked_at, now()),
                revoked_reason = COALESCE(revoked_reason, 'admin_revoked')
          WHERE id = $1 AND internal_user_id = $2 AND revoked_at IS NULL`,
        [sessionId, targetUserId]
      );
      if ((result.rowCount ?? 0) === 0) {
        throw new HttpError(404, 'session_not_found', 'Session not found for that user.');
      }
      revoked = 1;
    }
    await writeSecurityAudit(client, {
      ...auditFields(auth, meta),
      action: 'ADMIN_SESSIONS_REVOKED',
      targetType: 'internal_user',
      targetId: targetUserId,
      reason,
      stepUpChallengeId: challenge.challengeId,
      details: { scope, sessionId: scope === 'SESSION' ? sessionId : null, revokedSessions: revoked },
    });
    return { revokedSessions: revoked };
  });
}

export interface SecurityUserView {
  user: {
    id: string;
    name: string;
    email: string;
    status: string;
    roles: string[];
    mfaRequired: boolean;
    lastLoginAt: string | null;
    createdAt: string;
  };
  mfa: {
    state: 'not_enrolled' | 'pending' | 'active' | 'revoked';
    enrolledAt: string | null;
    lastUsedStep: string | null;
  };
  recoveryCodes: { remaining: number; used: number; revoked: number };
  sessions: Array<{
    id: string;
    current: boolean;
    createdAt: string;
    lastSeenAt: string;
    idleExpiresAt: string;
    absoluteExpiresAt: string;
    mfaVerified: boolean;
  }>;
}

/** Security-centre view of one internal user (never returns secrets/tokens). */
export async function getInternalSecurityView(
  pool: DbPool,
  auth: AuthContext,
  targetUserId: string
): Promise<SecurityUserView> {
  const userResult = await pool.query<{
    id: string;
    name: string;
    email: string;
    status: string;
    mfa_required: boolean;
    last_login_at: Date | null;
    created_at: Date;
  }>(
    `SELECT id, name, email, status, mfa_required, last_login_at, created_at
       FROM internal_users WHERE id = $1`,
    [targetUserId]
  );
  const user = userResult.rows[0];
  if (!user) throw new HttpError(404, 'user_not_found', 'Internal user not found.');
  const roles = await pool.query<{ role_id: string }>(
    'SELECT role_id FROM internal_user_roles WHERE internal_user_id = $1 ORDER BY role_id',
    [targetUserId]
  );
  const enrollment = await pool.query<{
    status: string;
    verified_at: Date | null;
    last_used_step: string | null;
    updated_at: Date;
  }>(
    `SELECT status, verified_at, last_used_step, updated_at
       FROM mfa_enrollments
      WHERE user_type = 'internal' AND internal_user_id = $1
      ORDER BY created_at DESC LIMIT 1`,
    [targetUserId]
  );
  const enrollmentRow = enrollment.rows[0];
  const recovery = await pool.query<{ remaining: number; used: number; revoked: number }>(
    `SELECT
       count(*) FILTER (WHERE used_at IS NULL AND revoked_at IS NULL)::int AS remaining,
       count(*) FILTER (WHERE used_at IS NOT NULL)::int AS used,
       count(*) FILTER (WHERE revoked_at IS NOT NULL)::int AS revoked
     FROM mfa_recovery_codes
     WHERE user_type = 'internal' AND internal_user_id = $1`,
    [targetUserId]
  );
  const sessions = await pool.query<{
    id: string;
    created_at: Date;
    last_seen_at: Date;
    idle_expires_at: Date;
    absolute_expires_at: Date;
    mfa_verified_at: Date | null;
    mfa_pending: boolean;
  }>(
    `SELECT id, created_at, last_seen_at, idle_expires_at, absolute_expires_at,
            mfa_verified_at, mfa_pending
       FROM auth_sessions
      WHERE internal_user_id = $1 AND revoked_at IS NULL
        AND idle_expires_at > clock_timestamp() AND absolute_expires_at > clock_timestamp()
      ORDER BY created_at DESC`,
    [targetUserId]
  );
  const mfaState: SecurityUserView['mfa']['state'] =
    enrollmentRow?.status === 'ACTIVE'
      ? 'active'
      : enrollmentRow?.status === 'PENDING'
        ? 'pending'
        : enrollmentRow?.status === 'REVOKED'
          ? 'revoked'
          : 'not_enrolled';
  return {
    user: {
      id: user.id,
      name: user.name,
      email: user.email,
      status: user.status,
      roles: roles.rows.map(row => row.role_id),
      mfaRequired: user.mfa_required,
      lastLoginAt: user.last_login_at ? new Date(user.last_login_at).toISOString() : null,
      createdAt: new Date(user.created_at).toISOString(),
    },
    mfa: {
      state: mfaState,
      enrolledAt: enrollmentRow?.verified_at ? new Date(enrollmentRow.verified_at).toISOString() : null,
      lastUsedStep: enrollmentRow?.last_used_step ?? null,
    },
    recoveryCodes: {
      remaining: Number(recovery.rows[0]?.remaining ?? 0),
      used: Number(recovery.rows[0]?.used ?? 0),
      revoked: Number(recovery.rows[0]?.revoked ?? 0),
    },
    sessions: sessions.rows.map(row => ({
      id: row.id,
      current: row.id === auth.sessionId,
      createdAt: new Date(row.created_at).toISOString(),
      lastSeenAt: new Date(row.last_seen_at).toISOString(),
      idleExpiresAt: new Date(row.idle_expires_at).toISOString(),
      absoluteExpiresAt: new Date(row.absolute_expires_at).toISOString(),
      mfaVerified: row.mfa_verified_at !== null && row.mfa_pending !== true,
    })),
  };
}

// --- Self-service session management -------------------------------------

export interface OwnSessionDto {
  id: string;
  current: boolean;
  createdAt: string;
  lastSeenAt: string;
  idleExpiresAt: string;
  absoluteExpiresAt: string;
  mfaVerified: boolean;
  userAgentHash: string | null;
  ipHash: string | null;
}

export async function listOwnSessions(
  pool: DbPool,
  auth: AuthContext
): Promise<OwnSessionDto[]> {
  const column = auth.user.type === 'internal' ? 'internal_user_id' : 'customer_user_id';
  const result = await pool.query<{
    id: string;
    created_at: Date;
    last_seen_at: Date;
    idle_expires_at: Date;
    absolute_expires_at: Date;
    mfa_verified_at: Date | null;
    mfa_pending: boolean;
    ip_hash: string | null;
    user_agent_hash: string | null;
  }>(
    `SELECT id, created_at, last_seen_at, idle_expires_at, absolute_expires_at,
            mfa_verified_at, mfa_pending, ip_hash, user_agent_hash
       FROM auth_sessions
      WHERE ${column} = $1 AND revoked_at IS NULL
        AND idle_expires_at > clock_timestamp() AND absolute_expires_at > clock_timestamp()
      ORDER BY created_at DESC`,
    [auth.user.id]
  );
  return result.rows.map(row => ({
    id: row.id,
    current: row.id === auth.sessionId,
    createdAt: new Date(row.created_at).toISOString(),
    lastSeenAt: new Date(row.last_seen_at).toISOString(),
    idleExpiresAt: new Date(row.idle_expires_at).toISOString(),
    absoluteExpiresAt: new Date(row.absolute_expires_at).toISOString(),
    mfaVerified: row.mfa_verified_at !== null && row.mfa_pending !== true,
    userAgentHash: row.user_agent_hash,
    ipHash: row.ip_hash,
  }));
}

export async function revokeOwnSession(
  pool: DbPool,
  auth: AuthContext,
  sessionId: string,
  meta: MfaRequestMeta
): Promise<{ revokedCurrent: boolean }> {
  if (!/^[0-9a-f-]{36}$/i.test(sessionId)) {
    throw new HttpError(400, 'invalid_request', 'id must be a UUID.');
  }
  const column = auth.user.type === 'internal' ? 'internal_user_id' : 'customer_user_id';
  const result = await pool.query(
    `UPDATE auth_sessions
        SET revoked_at = COALESCE(revoked_at, now()),
            revoked_reason = COALESCE(revoked_reason, 'user_revoked')
      WHERE id = $1 AND ${column} = $2 AND revoked_at IS NULL
      RETURNING id`,
    [sessionId, auth.user.id]
  );
  if (result.rowCount !== 1) {
    throw new HttpError(404, 'session_not_found', 'Session not found.');
  }
  await writeSecurityAudit(pool, {
    ...auditFields(auth, meta),
    action: 'SESSION_REVOKED',
    targetType: 'auth_session',
    targetId: sessionId,
    details: { current: sessionId === auth.sessionId },
  });
  return { revokedCurrent: sessionId === auth.sessionId };
}

/** Remaining unused recovery codes for the authenticated account. */
export async function remainingRecoveryCodes(
  pool: Pick<DbPool, 'query'>,
  auth: AuthContext
): Promise<number> {
  return countRemainingRecoveryCodes(pool as unknown as PoolClient, auth.user.type, auth.user.id);
}

export type { UserType };
