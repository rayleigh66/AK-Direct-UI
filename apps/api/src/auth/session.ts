import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type { DbPool } from '../db/pool.js';
import { clearCookie, readCookie, setCookie } from '../http/cookies.js';
import type {
  AuthConfig,
  AuthContext,
  AuthMfaInfo,
  AuthUser,
  MfaState,
  UserType,
} from './types.js';

export const SESSION_COOKIE = 'aoking_session';
const INTERNAL_ABSOLUTE_HOURS_DEFAULT = 12;
/** Pending (password-only, MFA-incomplete) sessions live at most 15 minutes. */
export const PENDING_MFA_SESSION_MINUTES = 15;
/** Explicit user-activity signal for otherwise safe (GET) requests. */
export const ACTIVITY_HEADER = 'x-aoking-activity';
const UNSAFE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

interface SessionRow {
  id: string;
  user_type: UserType;
  customer_user_id: string | null;
  internal_user_id: string | null;
  company_id: string | null;
  idle_expires_at: Date;
  absolute_expires_at: Date;
  mfa_pending: boolean;
  mfa_verified_at: Date | null;
  mfa_enrolled: boolean;
  customer_mfa_required: boolean | null;
  internal_mfa_required: boolean | null;
  db_now: Date;
  preferred_locale: AuthUser['preferredLocale'];
  customer_username: string | null;
  customer_status: string | null;
  customer_must_change: boolean | null;
  customer_reminder_dismissed: boolean | null;
  customer_code: string | null;
  company_name: string | null;
  company_status: string | null;
  internal_name: string | null;
  internal_email: string | null;
  internal_status: string | null;
  internal_must_change: boolean | null;
  internal_reminder_dismissed: boolean | null;
}

interface CreateSessionInput {
  userType: UserType;
  customerUserId?: string;
  internalUserId?: string;
  companyId?: string;
  ip?: string;
  userAgent?: string;
  /** Password-only session that may only reach the MFA/auth flow endpoints. */
  mfaPending?: boolean;
  /** Set when the session is allowed to access business APIs (MFA verified). */
  mfaVerifiedAt?: Date | null;
}

export interface CreatedSession {
  sessionId: string;
  token: string;
  idleExpiresAt: Date;
  absoluteExpiresAt: Date;
  mfaPending: boolean;
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

function hashOptional(value: string | undefined): string | null {
  if (!value) return null;
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function sessionDurations(
  config: AuthConfig,
  userType: UserType,
  mfaPending = false
): { idleHours: number; absoluteHours: number } {
  const base =
    userType === 'internal'
      ? {
          idleHours: config.internalSessionIdleHours,
          absoluteHours:
            config.internalSessionAbsoluteHours || INTERNAL_ABSOLUTE_HOURS_DEFAULT,
        }
      : {
          idleHours: config.customerSessionIdleHours,
          absoluteHours: config.customerSessionAbsoluteDays * 24,
        };
  if (!mfaPending) return base;
  const pendingHours = PENDING_MFA_SESSION_MINUTES / 60;
  return {
    idleHours: Math.min(base.idleHours, pendingHours),
    absoluteHours: Math.min(base.absoluteHours, pendingHours),
  };
}

export async function createSession(
  pool: Pick<DbPool, 'query'>,
  config: AuthConfig,
  input: CreateSessionInput
): Promise<CreatedSession> {
  const token = randomBytes(32).toString('base64url');
  const tokenHash = hashToken(token);
  const sessionId = randomUUID();
  const now = new Date();
  const mfaPending = input.mfaPending === true;
  const durations = sessionDurations(config, input.userType, mfaPending);
  const idleExpiresAt = new Date(now.getTime() + durations.idleHours * 3_600_000);
  const absoluteExpiresAt = new Date(now.getTime() + durations.absoluteHours * 3_600_000);

  await pool.query(
    `INSERT INTO auth_sessions
      (id, token_hash, user_type, customer_user_id, internal_user_id, company_id,
       created_at, last_seen_at, idle_expires_at, absolute_expires_at, ip_hash, user_agent_hash,
       mfa_pending, mfa_verified_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $7, $8, $9, $10, $11, $12, $13)`,
    [
      sessionId,
      tokenHash,
      input.userType,
      input.customerUserId ?? null,
      input.internalUserId ?? null,
      input.companyId ?? null,
      now,
      idleExpiresAt,
      absoluteExpiresAt,
      hashOptional(input.ip),
      hashOptional(input.userAgent),
      mfaPending,
      input.mfaVerifiedAt ?? null,
    ]
  );

  return { sessionId, token, idleExpiresAt, absoluteExpiresAt, mfaPending };
}

export async function loadInternalAccess(
  pool: Pick<DbPool, 'query'>,
  internalUserId: string
): Promise<{ roles: string[]; permissions: string[] }> {
  const [roles, permissions] = await Promise.all([
    pool.query<{ role_id: string }>(
      'SELECT role_id FROM internal_user_roles WHERE internal_user_id = $1',
      [internalUserId]
    ),
    pool.query<{ permission_id: string }>(
      `SELECT DISTINCT permission_id FROM (
         SELECT rp.permission_id
         FROM internal_user_roles ur
         JOIN role_permissions rp ON rp.role_id = ur.role_id
         WHERE ur.internal_user_id = $1
         UNION
         SELECT permission_id
         FROM internal_user_permissions
         WHERE internal_user_id = $1
       ) access
       ORDER BY permission_id`,
      [internalUserId]
    ),
  ]);
  return {
    roles: roles.rows.map(row => row.role_id),
    permissions: permissions.rows.map(row => row.permission_id),
  };
}

export interface FindSessionOptions {
  /**
   * True only for real user interactions. Background polling/heartbeats pass
   * false so idle expiry is not extended (R08-Q03 / P09-G14).
   */
  activity?: boolean;
}

function computeMfaInfo(row: SessionRow): AuthMfaInfo {
  // Every internal account is always MFA-required (R08-Q01) regardless of a
  // stale/incorrect mfa_required flag; customers are required only when their
  // own account enabled MFA.
  const required = row.user_type === 'internal' ? true : row.customer_mfa_required === true;
  const enrolled = row.mfa_enrolled === true;
  // mfa_pending=false alone is NOT sufficient: pre-migration sessions default
  // to false. A live ACTIVE enrollment and a verified timestamp are required.
  const verified = enrolled && row.mfa_verified_at !== null && row.mfa_pending !== true;
  let state: MfaState;
  if (!required) state = 'not_required';
  else if (verified) state = 'verified';
  else if (enrolled) state = 'verify_required';
  else state = 'enrollment_required';
  return { required, enrolled, verified, state };
}

export async function findSession(
  pool: DbPool,
  config: AuthConfig,
  token: string,
  options: FindSessionOptions = {}
): Promise<AuthContext | null> {
  const tokenHash = hashToken(token);
  const result = await pool.query<SessionRow>(
    `SELECT s.id, s.user_type, s.customer_user_id, s.internal_user_id, s.company_id,
            s.idle_expires_at, s.absolute_expires_at, s.mfa_pending, s.mfa_verified_at,
            clock_timestamp() AS db_now,
            EXISTS (
              SELECT 1 FROM mfa_enrollments e
               WHERE e.status = 'ACTIVE'
                 AND (
                   (s.user_type = 'internal' AND e.internal_user_id = s.internal_user_id)
                   OR (s.user_type = 'customer' AND e.customer_user_id = s.customer_user_id)
                 )
            ) AS mfa_enrolled,
            cu.mfa_required AS customer_mfa_required,
            iu.mfa_required AS internal_mfa_required,
            cu.preferred_locale, cu.username AS customer_username, cu.status AS customer_status,
            cu.must_change_password AS customer_must_change,
            (cu.password_reminder_dismissed_at IS NOT NULL) AS customer_reminder_dismissed,
            c.customer_code, c.short_name AS company_name, c.status AS company_status,
            iu.name AS internal_name, iu.email AS internal_email,
            iu.status AS internal_status, iu.must_change_password AS internal_must_change,
            (iu.password_reminder_dismissed_at IS NOT NULL) AS internal_reminder_dismissed
     FROM auth_sessions s
     LEFT JOIN customer_users cu ON cu.id = s.customer_user_id
     LEFT JOIN customer_companies c ON c.id = s.company_id
     LEFT JOIN internal_users iu ON iu.id = s.internal_user_id
     WHERE s.token_hash = $1 AND s.revoked_at IS NULL`,
    [tokenHash]
  );
  const row = result.rows[0];
  if (!row) return null;

  // Database clock is authoritative (AT42: no application-clock drift).
  const nowMs = new Date(row.db_now).getTime();
  const idleExpired = new Date(row.idle_expires_at).getTime() <= nowMs;
  const absoluteExpired = new Date(row.absolute_expires_at).getTime() <= nowMs;
  const inactive =
    (row.user_type === 'customer' &&
      (row.customer_status !== 'active' || row.company_status !== 'active')) ||
    (row.user_type === 'internal' && row.internal_status !== 'active');
  if (idleExpired || absoluteExpired || inactive) {
    await pool.query(
      `UPDATE auth_sessions
          SET revoked_at = COALESCE(revoked_at, now()),
              revoked_reason = COALESCE(revoked_reason, $2)
        WHERE id = $1`,
      [row.id, inactive ? 'account_inactive' : 'expired']
    );
    return null;
  }

  const mfa = computeMfaInfo(row);

  // Only real user interactions extend the idle window; absolute is a hard
  // ceiling and is never extended. Background polling leaves idle untouched.
  if (options.activity === true) {
    const durations = sessionDurations(config, row.user_type, row.mfa_pending === true);
    const idleMs = Math.round(durations.idleHours * 3_600_000);
    await pool.query(
      `UPDATE auth_sessions
          SET last_seen_at = clock_timestamp(),
              idle_expires_at = LEAST(
                clock_timestamp() + ($2::double precision * interval '1 millisecond'),
                absolute_expires_at
              )
        WHERE id = $1`,
      [row.id, idleMs]
    );
  }

  let user: AuthUser;
  if (row.user_type === 'customer') {
    if (!row.customer_user_id || !row.company_id || !row.customer_username) return null;
    user = {
      id: row.customer_user_id,
      type: 'customer',
      username: row.customer_username,
      displayName: row.customer_username,
      preferredLocale: row.preferred_locale,
      companyId: row.company_id,
      companyCode: row.customer_code ?? undefined,
      companyName: row.company_name ?? undefined,
      roles: ['customer'],
      permissions: ['customer.self'],
      mustChangePassword: row.customer_must_change === true,
      passwordReminderDismissed: row.customer_reminder_dismissed === true,
    };
  } else {
    if (!row.internal_user_id || !row.internal_email) return null;
    const access = await loadInternalAccess(pool, row.internal_user_id);
    user = {
      id: row.internal_user_id,
      type: 'internal',
      username: row.internal_email,
      displayName: row.internal_name ?? row.internal_email,
      roles: access.roles,
      permissions: access.permissions,
      mustChangePassword: row.internal_must_change === true,
      passwordReminderDismissed: row.internal_reminder_dismissed === true,
    };
  }

  return {
    sessionId: row.id,
    sessionTokenHash: tokenHash,
    user,
    mfa,
    session: {
      idleExpiresAt: new Date(row.idle_expires_at),
      absoluteExpiresAt: new Date(row.absolute_expires_at),
    },
  };
}

export function setSessionCookie(
  res: Response,
  config: AuthConfig,
  token: string,
  absoluteExpiresAt: Date
): void {
  setCookie(res, SESSION_COOKIE, token, {
    httpOnly: true,
    secure: config.cookieSecure,
    maxAgeSeconds: Math.max(
      60,
      Math.floor((absoluteExpiresAt.getTime() - Date.now()) / 1000)
    ),
    sameSite: 'lax',
  });
}

export function clearSessionCookie(res: Response, config: AuthConfig): void {
  clearCookie(res, SESSION_COOKIE, config.cookieSecure);
}

export async function revokeSession(
  pool: Pick<DbPool, 'query'>,
  sessionId: string,
  reason?: string
): Promise<void> {
  await pool.query(
    `UPDATE auth_sessions
        SET revoked_at = COALESCE(revoked_at, now()),
            revoked_reason = COALESCE(revoked_reason, $2)
      WHERE id = $1`,
    [sessionId, reason ?? 'logout']
  );
}

export async function revokeSessionsForCustomerUser(
  pool: Pick<DbPool, 'query'>,
  customerUserId: string,
  reason?: string
): Promise<void> {
  await pool.query(
    `UPDATE auth_sessions
        SET revoked_at = COALESCE(revoked_at, now()),
            revoked_reason = COALESCE(revoked_reason, $2)
      WHERE customer_user_id = $1 AND revoked_at IS NULL`,
    [customerUserId, reason ?? 'sessions_revoked']
  );
}

export async function revokeSessionsForCompany(
  pool: Pick<DbPool, 'query'>,
  companyId: string,
  reason?: string
): Promise<void> {
  await pool.query(
    `UPDATE auth_sessions
        SET revoked_at = COALESCE(revoked_at, now()),
            revoked_reason = COALESCE(revoked_reason, $2)
      WHERE company_id = $1 AND revoked_at IS NULL`,
    [companyId, reason ?? 'company_suspended']
  );
}

export async function revokeSessionsForInternalUser(
  pool: Pick<DbPool, 'query'>,
  internalUserId: string,
  reason?: string
): Promise<void> {
  await pool.query(
    `UPDATE auth_sessions
        SET revoked_at = COALESCE(revoked_at, now()),
            revoked_reason = COALESCE(revoked_reason, $2)
      WHERE internal_user_id = $1 AND revoked_at IS NULL`,
    [internalUserId, reason ?? 'sessions_revoked']
  );
}

export interface RequireAuthOptions {
  /**
   * Allow password-only / MFA-incomplete sessions. Only auth-flow endpoints
   * (session, logout, MFA enroll/verify/recover, password change, reminder,
   * locale) may pass this; every business router uses the default (false).
   */
  allowMfaIncomplete?: boolean;
  /** Force activity extension on/off; default auto-detects user activity. */
  activity?: boolean;
}

function isActivityRequest(req: Request): boolean {
  if (UNSAFE_METHODS.has(req.method.toUpperCase())) return true;
  const header = req.get(ACTIVITY_HEADER);
  return typeof header === 'string' && header.trim().toLowerCase() === 'user';
}

export function requireAuth(pool: DbPool, config: AuthConfig, options: RequireAuthOptions = {}) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const token = readCookie(req, SESSION_COOKIE);
    if (!token) {
      res.status(401).json({
        error: { code: 'authentication_required', message: 'Sign in is required.' },
      });
      return;
    }
    const activity = options.activity ?? isActivityRequest(req);
    findSession(pool, config, token, { activity })
      .then(auth => {
        if (!auth) {
          clearSessionCookie(res, config);
          res.status(401).json({
            error: { code: 'session_expired', message: 'Your session has expired.' },
          });
          return;
        }
        // Global fail-closed MFA gate: every business router uses requireAuth
        // without allowMfaIncomplete, so an internal (or MFA-enabled customer)
        // session that has not completed MFA cannot reach any business API.
        if (!options.allowMfaIncomplete && auth.mfa.required && !auth.mfa.verified) {
          res.status(403).json({
            error: {
              code:
                auth.mfa.state === 'enrollment_required'
                  ? 'mfa_enrollment_required'
                  : 'mfa_required',
              message:
                auth.mfa.state === 'enrollment_required'
                  ? 'Two-factor authentication enrollment is required before continuing.'
                  : 'Two-factor authentication verification is required before continuing.',
            },
          });
          return;
        }
        req.auth = auth;
        next();
      })
      .catch(next);
  };
}

export function hasPermission(auth: AuthContext | undefined, permission: string): boolean {
  return auth?.user.permissions.includes(permission) ?? false;
}

export function hasAnyPermission(auth: AuthContext | undefined, permissions: string[]): boolean {
  return permissions.some(permission => hasPermission(auth, permission));
}

export function requirePermission(permission: string) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.auth) {
      res.status(401).json({
        error: { code: 'authentication_required', message: 'Sign in is required.' },
      });
      return;
    }
    if (!hasPermission(req.auth, permission)) {
      res.status(403).json({
        error: { code: 'forbidden', message: 'You do not have permission for this action.' },
      });
      return;
    }
    next();
  };
}

/** Accepts any one of the listed permissions (used for old/new key compatibility). */
export function requireAnyPermission(permissions: string[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.auth) {
      res.status(401).json({
        error: { code: 'authentication_required', message: 'Sign in is required.' },
      });
      return;
    }
    if (!hasAnyPermission(req.auth, permissions)) {
      res.status(403).json({
        error: { code: 'forbidden', message: 'You do not have permission for this action.' },
      });
      return;
    }
    next();
  };
}

export function requireUserType(type: UserType) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (req.auth?.user.type !== type) {
      res.status(403).json({
        error: { code: 'forbidden', message: 'This resource is not available for your account type.' },
      });
      return;
    }
    next();
  };
}
