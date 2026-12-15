import type { ApiEnv } from '../config/env.js';

export type UserType = 'customer' | 'internal';

export interface AuthUser {
  id: string;
  type: UserType;
  username: string;
  displayName: string;
  companyId?: string;
  companyCode?: string;
  companyName?: string;
  roles: string[];
  permissions: string[];
  preferredLocale?: 'en' | 'zh-CN' | 'es' | 'fr' | null;
  mustChangePassword: boolean;
  passwordReminderDismissed: boolean;
}

export type MfaState = 'not_required' | 'enrollment_required' | 'verify_required' | 'verified';

/** Server-derived MFA state for the current session (never trusted from client). */
export interface AuthMfaInfo {
  /** True for every internal account (R08-Q01) and for MFA-enabled customers. */
  required: boolean;
  /** True when an ACTIVE mfa_enrollments row exists for this account. */
  enrolled: boolean;
  /** True only when the session has mfa_verified_at and a live ACTIVE enrollment. */
  verified: boolean;
  state: MfaState;
}

export interface AuthSessionWindow {
  idleExpiresAt: Date;
  absoluteExpiresAt: Date;
}

export interface AuthContext {
  sessionId: string;
  sessionTokenHash: string;
  user: AuthUser;
  mfa: AuthMfaInfo;
  session: AuthSessionWindow;
}

export type AuthConfig = Pick<
  ApiEnv,
  | 'cookieSecure'
  | 'customerSessionIdleHours'
  | 'customerSessionAbsoluteDays'
  | 'internalSessionIdleHours'
  | 'internalSessionAbsoluteHours'
  | 'loginMaxAttempts'
  | 'loginWindowMinutes'
  | 'loginLockMinutes'
  | 'trustProxy'
  | 'orderNumberTimeZone'
  | 'securityEncryptionKey'
>;
