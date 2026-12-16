import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { withTransaction } from '../db/transaction.js';
import type { DbPool } from '../db/pool.js';
import { HttpError } from '../http/errors.js';
import { writeAudit } from '../audit/audit.js';
import {
  checkLoginLock,
  clearLoginFailures,
  loginAttemptKey,
  recordLoginFailure,
} from './loginAttempts.js';
import {
  hashPassword,
  validatePasswordPolicy,
  verifyPassword,
  generateInitialPassword,
} from './password.js';
import {
  createSession,
  loadInternalAccess,
  revokeSession,
  revokeSessionsForCustomerUser,
  revokeSessionsForInternalUser,
  type CreatedSession,
} from './session.js';
import {
  loadMfaRequirement,
  publicMfa,
  type PublicMfaInfo,
} from './mfaService.js';
import { MfaCodeError, verifySecondFactor } from './mfaSecondFactor.js';
import { writeSecurityAudit } from '../security/audit.js';
import type { AuthConfig, AuthContext, AuthUser } from './types.js';

interface CustomerRow {
  id: string;
  company_id: string;
  username: string;
  password_hash: string;
  must_change_password: boolean;
  password_reminder_dismissed_at: Date | null;
  status: string;
  preferred_locale: AuthUser['preferredLocale'];
  company_status: string;
  customer_code: string;
  company_name: string;
}

interface InternalRow {
  id: string;
  email: string;
  name: string;
  password_hash: string;
  must_change_password: boolean;
  password_reminder_dismissed_at: Date | null;
  status: string;
}

export interface LoginInput {
  username: string;
  password: string;
  /** Optional TOTP code for one-step internal / MFA-enabled customer login. */
  totpCode?: string;
  ip?: string;
  userAgent?: string;
}

export type LoginOutput =
  | {
      kind: 'full';
      user: AuthUser;
      mfa: PublicMfaInfo;
      session: CreatedSession;
    }
  | {
      kind: 'mfa_pending';
      mfa: PublicMfaInfo;
      session: CreatedSession;
    };

let dummyHashPromise: Promise<string> | null = null;
async function getDummyHash(): Promise<string> {
  dummyHashPromise ??= hashPassword(randomUUID());
  return dummyHashPromise;
}

function customerAuthUser(row: CustomerRow): AuthUser {
  return {
    id: row.id,
    type: 'customer',
    username: row.username,
    displayName: row.username,
    companyId: row.company_id,
    preferredLocale: row.preferred_locale,
    companyCode: row.customer_code,
    companyName: row.company_name,
    roles: ['customer'],
    permissions: ['customer.self'],
    mustChangePassword: row.must_change_password,
    passwordReminderDismissed: row.password_reminder_dismissed_at != null,
  };
}

async function internalAuthUser(pool: Pick<DbPool, 'query'>, row: InternalRow): Promise<AuthUser> {
  const access = await loadInternalAccess(pool, row.id);
  return {
    id: row.id,
    type: 'internal',
    username: row.email,
    displayName: row.name,
    roles: access.roles,
    permissions: access.permissions,
    mustChangePassword: row.must_change_password,
    passwordReminderDismissed: row.password_reminder_dismissed_at != null,
  };
}

function invalidCredentials(): HttpError {
  return new HttpError(401, 'invalid_credentials', 'Invalid username or password.');
}

/** Account writers and issuers serialize company -> account -> sessions.
 * Scrypt stays outside these locks; the verified hash is rechecked inside them.
 */
async function lockCredentials(
  client: PoolClient,
  type: AuthUser['type'],
  userId: string,
  companyId?: string
): Promise<{ passwordHash: string; user: AuthUser } | null> {
  if (type === 'customer') {
    if (!companyId) return null;
    await client.query('SELECT id FROM customer_companies WHERE id = $1 FOR SHARE', [companyId]);
    const result = await client.query<CustomerRow>(
      `SELECT cu.id, cu.company_id, cu.username, cu.password_hash,
              cu.preferred_locale, cu.must_change_password, cu.password_reminder_dismissed_at, cu.status,
              c.status AS company_status, c.customer_code, c.short_name AS company_name
       FROM customer_users cu JOIN customer_companies c ON c.id = cu.company_id
       WHERE cu.id = $1 AND cu.company_id = $2 FOR UPDATE OF cu`,
      [userId, companyId]
    );
    const row = result.rows[0];
    if (!row || row.status !== 'active' || row.company_status !== 'active') return null;
    return { passwordHash: row.password_hash, user: customerAuthUser(row) };
  }
  const result = await client.query<InternalRow>(
    `SELECT id, email, name, password_hash, must_change_password, password_reminder_dismissed_at, status
     FROM internal_users WHERE id = $1 FOR UPDATE`, [userId]
  );
  const row = result.rows[0];
  if (!row || row.status !== 'active') return null;
  return { passwordHash: row.password_hash, user: await internalAuthUser(client, row) };
}

async function rejectLogin(pool: DbPool, key: string, config: AuthConfig): Promise<never> {
  const lock = await recordLoginFailure(pool, key, config);
  if (lock.locked) {
    throw new HttpError(429, 'rate_limited', 'Too many failed sign-in attempts. Try again later.', lock.retryAfterSeconds);
  }
  throw invalidCredentials();
}

function mfaFailureError(): HttpError {
  return new HttpError(
    401,
    'invalid_mfa_code',
    'The authentication code is invalid or has already been used.'
  );
}

async function rejectMfaLogin(
  pool: DbPool,
  attemptKey: string,
  config: AuthConfig,
  actor: { id: string; type: 'internal' | 'customer'; label: string },
  state: 'verify_required' | 'enrollment_required'
): Promise<never> {
  const lock = await recordLoginFailure(pool, attemptKey, config);
  await writeSecurityAudit(pool, {
    actorType: actor.type,
    actorId: actor.id,
    actorLabel: actor.label,
    action: 'LOGIN_MFA_FAILED',
    targetType: actor.type === 'internal' ? 'internal_user' : 'customer_user',
    targetId: actor.id,
    details: { state },
  }).catch(() => {});
  if (lock.locked) {
    throw new HttpError(
      429,
      'rate_limited',
      'Too many failed sign-in attempts. Try again later.',
      lock.retryAfterSeconds
    );
  }
  throw mfaFailureError();
}

export async function login(
  pool: DbPool,
  config: AuthConfig,
  input: LoginInput
): Promise<LoginOutput> {
  const username = input.username.trim();
  if (!username || !input.password) {
    throw new HttpError(400, 'invalid_request', 'Username and password are required.');
  }

  const attemptKey = loginAttemptKey(username, input.ip);
  const initialLock = await checkLoginLock(pool, attemptKey);
  if (initialLock.locked) {
    throw new HttpError(
      429,
      'rate_limited',
      'Too many failed sign-in attempts. Try again later.',
      initialLock.retryAfterSeconds
    );
  }

  const customer = await pool.query<CustomerRow>(
    `SELECT cu.id, cu.company_id, cu.username, cu.password_hash,
            cu.preferred_locale, cu.must_change_password, cu.password_reminder_dismissed_at, cu.status,
            c.status AS company_status, c.customer_code, c.short_name AS company_name
     FROM customer_users cu
     JOIN customer_companies c ON c.id = cu.company_id
     WHERE cu.username = $1
     LIMIT 1`,
    [username.toUpperCase()]
  );
  let internal: InternalRow | undefined;
  if (customer.rows.length === 0) {
    const internalResult = await pool.query<InternalRow>(
      `SELECT id, email, name, password_hash, must_change_password, password_reminder_dismissed_at, status
       FROM internal_users WHERE email = $1 LIMIT 1`,
      [username.toLowerCase()]
    );
    internal = internalResult.rows[0];
  }

  const customerRow = customer.rows[0];
  const row = customerRow ?? internal;
  const passwordHash = row?.password_hash ?? (await getDummyHash());
  const passwordValid = await verifyPassword(input.password, passwordHash);

  const eligible =
    (customerRow && customerRow.status === 'active' && customerRow.company_status === 'active') ||
    (internal && internal.status === 'active');

  if (!row || !eligible || !passwordValid) {
    return rejectLogin(pool, attemptKey, config);
  }

  const type: 'customer' | 'internal' = customerRow ? 'customer' : 'internal';
  const mfaRequirement = await loadMfaRequirement(pool, type, row.id);
  const totpCode = typeof input.totpCode === 'string' ? input.totpCode.trim() : '';

  // --- Internal or MFA-enabled customer: second factor is mandatory. -------
  if (mfaRequirement.required) {
    // One-step login with TOTP is only possible when an ACTIVE enrollment
    // exists. If it does not, the user still gets the enrollment flow (the
    // supplied code is ignored rather than treated as a valid factor).
    if (mfaRequirement.enrolled && totpCode) {
      try {
        return await withTransaction(pool, async client => {
          const current = await lockCredentials(client, type, row.id, customerRow?.company_id);
          if (!current || current.passwordHash !== passwordHash) throw invalidCredentials();
          const now = new Date();
          try {
            await verifySecondFactor(client, {
              userType: type,
              userId: row.id,
              key: config.securityEncryptionKey,
              code: totpCode,
              now,
            });
          } catch (error) {
            if (error instanceof MfaCodeError) throw mfaFailureError();
            throw error;
          }
          await clearLoginFailures(client, attemptKey);
          await client.query(
            `UPDATE ${type === 'customer' ? 'customer_users' : 'internal_users'}
             SET last_login_at = now(), updated_at = now() WHERE id = $1`, [row.id]
          );
          const session = await createSession(client, config, {
            userType: type,
            ...(type === 'customer'
              ? { customerUserId: row.id, companyId: customerRow!.company_id }
              : { internalUserId: row.id }),
            ip: input.ip,
            userAgent: input.userAgent,
            mfaPending: false,
            mfaVerifiedAt: now,
          });
          await writeAudit(client, {
            actorType: type, actorId: row.id, actorLabel: current.user.username,
            action: 'LOGIN_SUCCESS', targetType: type === 'customer' ? 'customer_user' : 'internal_user', targetId: row.id,
            details: { mfa: 'TOTP' },
          });
          return {
            kind: 'full' as const,
            user: current.user,
            mfa: {
              required: true,
              enrolled: true,
              verified: true,
              state: 'verified' as const,
              userType: type,
            },
            session,
          };
        });
      } catch (error) {
        if (error instanceof HttpError && error.code === 'invalid_mfa_code') {
          return rejectMfaLogin(pool, attemptKey, config, {
            id: row.id,
            type,
            label: customerRow ? customerRow.username : internal!.email,
          }, 'verify_required');
        }
        if (error instanceof HttpError && error.code === 'invalid_credentials') {
          return rejectLogin(pool, attemptKey, config);
        }
        throw error;
      }
    }

    // Password-only login: issue a short-lived MFA-pending session. No user
    // DTO/permissions are returned and no business API is reachable until the
    // second factor is verified.
    const pendingState = mfaRequirement.enrolled ? 'verify_required' : 'enrollment_required';
    return withTransaction(pool, async client => {
      const current = await lockCredentials(client, type, row.id, customerRow?.company_id);
      if (!current || current.passwordHash !== passwordHash) throw invalidCredentials();
      await clearLoginFailures(client, attemptKey);
      const session = await createSession(client, config, {
        userType: type,
        ...(type === 'customer'
          ? { customerUserId: row.id, companyId: customerRow!.company_id }
          : { internalUserId: row.id }),
        ip: input.ip,
        userAgent: input.userAgent,
        mfaPending: true,
        mfaVerifiedAt: null,
      });
      await writeAudit(client, {
        actorType: type, actorId: row.id, actorLabel: current.user.username,
        action: 'LOGIN_MFA_PENDING',
        targetType: type === 'customer' ? 'customer_user' : 'internal_user',
        targetId: row.id,
        details: { state: pendingState },
      });
      return {
        kind: 'mfa_pending' as const,
        mfa: {
          required: true,
          enrolled: mfaRequirement.enrolled,
          verified: false,
          state: pendingState,
          userType: type,
          expiresAt: session.absoluteExpiresAt.toISOString(),
        },
        session,
      };
    });
  }

  // --- Customer without MFA: unchanged 4B full login path. ------------------
  try {
    return await withTransaction(pool, async client => {
      const current = await lockCredentials(client, type, row.id, customerRow?.company_id);
      // A verified-but-stale password or suspended account cannot issue a session.
      if (!current || current.passwordHash !== passwordHash) throw invalidCredentials();
      await clearLoginFailures(client, attemptKey);
      await client.query(
        `UPDATE ${type === 'customer' ? 'customer_users' : 'internal_users'}
         SET last_login_at = now(), updated_at = now() WHERE id = $1`, [row.id]
      );
      const session = await createSession(client, config, {
        userType: type,
        ...(type === 'customer'
          ? { customerUserId: row.id, companyId: customerRow!.company_id }
          : { internalUserId: row.id }),
        ip: input.ip,
        userAgent: input.userAgent,
        mfaPending: false,
        mfaVerifiedAt: null,
      });
      await writeAudit(client, {
        actorType: type, actorId: row.id, actorLabel: current.user.username,
        action: 'LOGIN_SUCCESS', targetType: type === 'customer' ? 'customer_user' : 'internal_user', targetId: row.id,
        details: { mfa: 'none' },
      });
      return {
        kind: 'full' as const,
        user: current.user,
        mfa: {
          required: false,
          enrolled: false,
          verified: false,
          state: 'not_required' as const,
          userType: type,
        },
        session,
      };
    });
  } catch (error) {
    if (error instanceof HttpError && error.code === 'invalid_credentials') {
      return rejectLogin(pool, attemptKey, config);
    }
    throw error;
  }
}

export async function logout(
  pool: DbPool,
  auth: AuthContext
): Promise<void> {
  await revokeSession(pool, auth.sessionId);
  await writeAudit(pool, {
    actorType: auth.user.type,
    actorId: auth.user.id,
    actorLabel: auth.user.username,
    action: 'LOGOUT',
    targetType: 'auth_session',
    targetId: auth.sessionId,
  });
}

export interface ChangedPasswordOutput {
  user: AuthUser;
  mfa: PublicMfaInfo;
  session: CreatedSession;
}

export async function changePassword(
  pool: DbPool,
  config: AuthConfig,
  auth: AuthContext,
  currentPassword: string,
  newPassword: string,
  meta: { ip?: string; userAgent?: string }
): Promise<ChangedPasswordOutput> {
  if (!currentPassword || !newPassword) {
    throw new HttpError(400, 'invalid_request', 'Current and new passwords are required.');
  }

  if (currentPassword === newPassword) {
    throw new HttpError(400, 'same_password', 'The new password must differ from the current password.');
  }
  // R08-Q02: verified MFA -> 12-character minimum; otherwise 15 characters.
  const policy = validatePasswordPolicy(newPassword, auth.user.username, {
    mfaEnabled: auth.mfa.verified,
    email: auth.user.type === 'internal' ? auth.user.username : undefined,
  });
  if (!policy.valid) {
    throw new HttpError(
      400,
      'weak_password',
      policy.error ?? 'Password is not strong enough.',
      undefined,
      { requiredMinLength: policy.requiredMinLength }
    );
  }

  let storedHash: string | undefined;
  if (auth.user.type === 'customer') {
    const result = await pool.query<{ password_hash: string }>(
      'SELECT password_hash FROM customer_users WHERE id = $1 AND status = $2',
      [auth.user.id, 'active']
    );
    storedHash = result.rows[0]?.password_hash;
  } else {
    const result = await pool.query<{ password_hash: string }>(
      'SELECT password_hash FROM internal_users WHERE id = $1 AND status = $2',
      [auth.user.id, 'active']
    );
    storedHash = result.rows[0]?.password_hash;
  }
  if (!storedHash || !(await verifyPassword(currentPassword, storedHash))) {
    throw new HttpError(401, 'invalid_current_password', 'Current password is incorrect.');
  }

  const newHash = await hashPassword(newPassword);
  return withTransaction(pool, async client => {
    const current = await lockCredentials(client, auth.user.type, auth.user.id, auth.user.companyId);
    if (!current || current.passwordHash !== storedHash) {
      throw new HttpError(401, 'invalid_current_password', 'Current password is incorrect.');
    }
    // Middleware authentication may predate a concurrent revoke/logout. Check
    // the authenticating session again under the account lock before replacing it.
    const sessionRow = await client.query(
      `SELECT id FROM auth_sessions
       WHERE id = $1 AND token_hash = $2 AND user_type = $3
         AND ${auth.user.type === 'customer' ? 'customer_user_id' : 'internal_user_id'} = $4
         AND revoked_at IS NULL AND idle_expires_at > clock_timestamp()
         AND absolute_expires_at > clock_timestamp() FOR UPDATE`,
      [auth.sessionId, auth.sessionTokenHash, auth.user.type, auth.user.id]
    );
    if (sessionRow.rowCount !== 1) {
      throw new HttpError(401, 'session_expired', 'Your session has expired.');
    }
    await client.query(
      `UPDATE ${auth.user.type === 'customer' ? 'customer_users' : 'internal_users'}
       SET password_hash = $2, must_change_password = false, password_reminder_dismissed_at = NULL,
           password_changed_at = now(), updated_at = now() WHERE id = $1`,
      [auth.user.id, newHash]
    );
    if (auth.user.type === 'customer') {
      await revokeSessionsForCustomerUser(client, auth.user.id, 'password_changed');
    } else {
      await revokeSessionsForInternalUser(client, auth.user.id, 'password_changed');
    }
    // Preserve the caller's MFA verification level: a verified session stays
    // verified after a re-authenticated password change; an MFA-pending
    // session remains pending and cannot reach business APIs.
    const mfaPending = auth.mfa.required && !auth.mfa.verified;
    const session = await createSession(client, config, {
      userType: auth.user.type,
      ...(auth.user.type === 'customer'
        ? { customerUserId: auth.user.id, companyId: current.user.companyId }
        : { internalUserId: auth.user.id }),
      ip: meta.ip, userAgent: meta.userAgent,
      mfaPending,
      mfaVerifiedAt: auth.mfa.verified ? new Date() : null,
    });
    await writeAudit(client, {
      actorType: auth.user.type, actorId: auth.user.id, actorLabel: current.user.username,
      action: 'PASSWORD_CHANGED', targetType: auth.user.type === 'customer' ? 'customer_user' : 'internal_user', targetId: auth.user.id,
    });
    return {
      user: { ...current.user, mustChangePassword: false, passwordReminderDismissed: false },
      mfa: {
        required: auth.mfa.required,
        enrolled: auth.mfa.enrolled,
        verified: auth.mfa.verified,
        state: auth.mfa.verified ? 'verified' : auth.mfa.state,
        userType: auth.user.type,
      },
      session,
    };
  });
}

/** Dismiss only the caller's reminder, preserving the initial-password flag.
 * Serialize with password changes and recheck the active session under lock.
 */
export async function dismissPasswordReminder(pool: DbPool, auth: AuthContext): Promise<AuthUser> {
  return withTransaction(pool, async client => {
    const current = await lockCredentials(client, auth.user.type, auth.user.id, auth.user.companyId);
    if (!current) throw new HttpError(401, 'session_expired', 'Your session has expired.');
    const column = auth.user.type === 'customer' ? 'customer_user_id' : 'internal_user_id';
    const session = await client.query(
      `SELECT id FROM auth_sessions WHERE id = $1 AND token_hash = $2
       AND user_type = $3 AND ${column} = $4 AND revoked_at IS NULL
       AND idle_expires_at > clock_timestamp() AND absolute_expires_at > clock_timestamp() FOR UPDATE`,
      [auth.sessionId, auth.sessionTokenHash, auth.user.type, auth.user.id]
    );
    if (session.rowCount !== 1) throw new HttpError(401, 'session_expired', 'Your session has expired.');
    if (!current.user.mustChangePassword || current.user.passwordReminderDismissed) return current.user;
    const table = auth.user.type === 'customer' ? 'customer_users' : 'internal_users';
    await client.query(`UPDATE ${table} SET password_reminder_dismissed_at = now(), updated_at = now() WHERE id = $1`, [auth.user.id]);
    await writeAudit(client, {
      actorType: auth.user.type, actorId: auth.user.id, actorLabel: current.user.username,
      action: 'PASSWORD_REMINDER_DISMISSED', targetType: auth.user.type === 'customer' ? 'customer_user' : 'internal_user', targetId: auth.user.id,
    });
    return { ...current.user, passwordReminderDismissed: true };
  });
}

// Compare the account ID supplied by the open page to the live session. It
// is a precondition for stale tabs and never selects the account being updated.
export async function setCustomerLocale(pool: DbPool, auth: AuthContext, input: unknown) {
  if (auth.user.type !== 'customer' || !auth.user.companyId) {
    throw new HttpError(403, 'forbidden', 'Customer access required.');
  }
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).some(key => key !== 'locale' && key !== 'expectedAccountId')) {
    throw new HttpError(400, 'invalid_request', 'Invalid language preference.');
  }
  const { locale, expectedAccountId } = input as Record<string, unknown>;
  if (expectedAccountId !== auth.user.id) {
    throw new HttpError(409, 'session_changed', 'Please refresh this page.');
  }
  if (locale !== 'en' && locale !== 'zh-CN' && locale !== 'es' && locale !== 'fr') {
    throw new HttpError(400, 'invalid_locale', 'Unsupported language.');
  }
  return withTransaction(pool, async client => {
    const locked = await lockCredentials(client, 'customer', auth.user.id, auth.user.companyId);
    const session = await client.query(
      `SELECT id FROM auth_sessions WHERE id = $1 AND token_hash = $2
         AND user_type = 'customer' AND customer_user_id = $3 AND company_id = $4
         AND revoked_at IS NULL AND idle_expires_at > clock_timestamp()
         AND absolute_expires_at > clock_timestamp() FOR UPDATE`,
      [auth.sessionId, auth.sessionTokenHash, auth.user.id, auth.user.companyId]
    );
    if (!locked || session.rowCount !== 1) {
      throw new HttpError(401, 'session_expired', 'Your session has expired.');
    }
    if (locked.user.preferredLocale !== locale) {
      await client.query('UPDATE customer_users SET preferred_locale = $1, updated_at = now() WHERE id = $2',
        [locale, auth.user.id]);
      await writeAudit(client, {
        actorType: 'customer', actorId: auth.user.id, actorLabel: locked.user.username,
        action: 'LANGUAGE_CHANGED', targetType: 'customer_user', targetId: auth.user.id,
        details: { from: locked.user.preferredLocale, to: locale },
      });
    }
    return { locale };
  });
}

export { generateInitialPassword };
