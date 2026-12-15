export interface AuthUserDto {
  id: string;
  type: 'customer' | 'internal';
  username: string;
  displayName: string;
  companyId?: string;
  companyCode?: string;
  companyName?: string;
  roles: string[];
  permissions: string[];
  preferredLocale?: 'en' | 'zh-CN' | 'es' | 'fr' | null;
  mustChangePassword: boolean;
  passwordReminderDismissed?: boolean;
}

/** P09 MFA state returned alongside the login/session/verify responses. */
export interface MfaStateDto {
  required: boolean;
  enrolled: boolean;
  verified: boolean;
  state: 'not_required' | 'enrollment_required' | 'verify_required' | 'verified';
  expiresAt?: string;
  /**
   * Optional hints for the sign-in challenge UI (pending sessions have no
   * user object yet): whether the account is internal (bilingual UI) and its
   * saved UI locale. Used when the backend provides them; otherwise the gate
   * falls back to safe heuristics / the device locale.
   */
  userType?: 'internal' | 'customer';
  preferredLocale?: 'en' | 'zh-CN' | 'es' | 'fr' | null;
}

export interface MfaEnrollStartResult {
  secret: string;
  otpauthUri: string;
  issuer?: string;
  accountName?: string;
  expiresAt?: string;
}

export interface MfaVerifyResult {
  user: AuthUserDto;
  mfa: MfaStateDto;
  recoveryCodes?: string[];
  recoveryCodesRemaining?: number;
}

export interface StepUpTokenResult {
  stepUpToken: string;
  expiresAt: string;
  action: string;
  target: string;
  actionDigest?: string;
}

export interface AuthSessionDto {
  id: string;
  current: boolean;
  createdAt: string;
  lastSeenAt?: string | null;
  idleExpiresAt?: string | null;
  absoluteExpiresAt?: string | null;
  mfaVerified?: boolean;
  userAgent?: string | null;
  ipHash?: string | null;
}

export type LoginOutcome =
  | { kind: 'authenticated'; user: AuthUserDto; mfa: MfaStateDto | null }
  | { kind: 'mfa_required'; mfa: MfaStateDto };

export type SessionState =
  | { user: AuthUserDto; mfa: MfaStateDto | null }
  | { user: null; mfa: MfaStateDto | null };

export class AuthApiError extends Error {
  readonly status: number;
  readonly code: string;
  /** Extra server fields such as the latest cart or affected pending orders. */
  readonly details: Record<string, unknown>;

  constructor(
    status: number,
    code: string,
    message: string,
    details: Record<string, unknown> = {}
  ) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export interface ApiRequestOptions {
  /** Short-lived step-up token; sent only in the `X-Step-Up-Token` header. */
  stepUpToken?: string;
  headers?: Record<string, string>;
}

let csrfToken: string | null = null;

async function readJson<T>(response: Response): Promise<T> {
  const body = (await response.json().catch(() => ({}))) as {
    error?: { code?: string; message?: string };
  } & T;
  if (!response.ok) {
    throw new AuthApiError(
      response.status,
      body.error?.code ?? 'request_failed',
      body.error?.message ?? 'The request failed.',
      body as Record<string, unknown>
    );
  }
  return body;
}

async function fetchCsrf(force = false): Promise<string> {
  if (!csrfToken || force) {
    const response = await fetch('/api/auth/csrf', {
      credentials: 'include',
      headers: { Accept: 'application/json' },
    });
    const body = await readJson<{ csrfToken: string }>(response);
    csrfToken = body.csrfToken;
  }
  return csrfToken;
}

async function sendWithCsrf(
  method: string,
  path: string,
  build: (token: string) => RequestInit
): Promise<Response> {
  let response = await fetch(path, build(await fetchCsrf()));
  if (response.status === 403) {
    const parsed = (await response.clone().json().catch(() => ({}))) as {
      error?: { code?: string };
    };
    if (parsed.error?.code === 'csrf_failed') {
      response = await fetch(path, build(await fetchCsrf(true)));
    }
  }
  return response;
}

function buildHeaders(
  csrf: string,
  options: ApiRequestOptions | undefined,
  withJsonBody: boolean
): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
  };
  if (withJsonBody) headers['Content-Type'] = 'application/json';
  headers['X-CSRF-Token'] = csrf;
  if (options?.stepUpToken) headers['X-Step-Up-Token'] = options.stepUpToken;
  if (options?.headers) Object.assign(headers, options.headers);
  return headers;
}

async function mutate<T>(
  path: string,
  body: Record<string, unknown>,
  options?: ApiRequestOptions
): Promise<T> {
  const response = await sendWithCsrf('POST', path, token => ({
    method: 'POST',
    credentials: 'include',
    headers: buildHeaders(token, options, true),
    body: JSON.stringify(body),
  }));
  return readJson<T>(response);
}

/**
 * JSON request helper for authenticated business APIs (cookie + CSRF).
 * High-risk operations receive a short-lived step-up token through the
 * `X-Step-Up-Token` header only (never a URL or body field).
 */
export async function apiJson<T>(
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  path: string,
  body?: unknown,
  options?: ApiRequestOptions
): Promise<T> {
  if (method === 'GET') {
    const headers: Record<string, string> = {
      Accept: 'application/json',
      ...(options?.headers ?? {}),
    };
    const response = await fetch(path, {
      credentials: 'include',
      headers,
    });
    return readJson<T>(response);
  }
  const response = await sendWithCsrf(method, path, token => ({
    method,
    credentials: 'include',
    headers: buildHeaders(token, options, body !== undefined),
    body: body === undefined ? undefined : JSON.stringify(body),
  }));
  return readJson<T>(response);
}

/** Raw image upload with the same CSRF handling. */
export async function apiUpload<T>(path: string, file: File): Promise<T> {
  const response = await sendWithCsrf('POST', path, token => ({
    method: 'POST',
    credentials: 'include',
    headers: {
      Accept: 'application/json',
      'Content-Type': file.type || 'application/octet-stream',
      'X-CSRF-Token': token,
    },
    body: file,
  }));
  return readJson<T>(response);
}

/* -------------------------------------------------------------------------- */
/* Session / login / password                                                 */
/* -------------------------------------------------------------------------- */

/**
 * Fetches the full session state including the P09 MFA state. Pending
 * (password-verified, MFA not yet completed) sessions return `{ user: null,
 * mfa: { state: 'verify_required' | 'enrollment_required' } }`.
 */
export async function getSessionState(): Promise<SessionState | null> {
  const response = await fetch('/api/auth/session', {
    credentials: 'include',
    headers: { Accept: 'application/json' },
  });
  if (response.status === 401) return null;
  const body = await readJson<{ user?: AuthUserDto | null; mfa?: MfaStateDto | null }>(response);
  if (body.user) return { user: body.user, mfa: body.mfa ?? null };
  if (body.mfa) return { user: null, mfa: body.mfa };
  return null;
}

/** Backwards-compatible user-only session read (existing callers/tests). */
export async function getSession(): Promise<AuthUserDto | null> {
  const state = await getSessionState();
  return state?.user ?? null;
}

/**
 * Password sign-in. Returns either the full user (with the MFA state) or the
 * restricted MFA challenge state. The caller (RealAuthGate) must complete the
 * second factor before entering the workspace.
 */
export async function beginLogin(
  username: string,
  password: string,
  totpCode?: string
): Promise<LoginOutcome> {
  const body = await mutate<{ user?: AuthUserDto; mfa?: MfaStateDto }>('/api/auth/login', {
    username,
    password,
    ...(totpCode ? { totpCode } : {}),
  });
  if (body.user) return { kind: 'authenticated', user: body.user, mfa: body.mfa ?? null };
  if (body.mfa) return { kind: 'mfa_required', mfa: body.mfa };
  throw new AuthApiError(500, 'invalid_response', 'The sign-in response was incomplete.');
}

/**
 * Legacy password-only helper kept for existing callers/tests: resolves the
 * user for a complete login and throws `mfa_required` when a second factor is
 * needed. RealAuthGate uses `beginLogin` instead.
 */
export async function login(username: string, password: string): Promise<AuthUserDto> {
  const outcome = await beginLogin(username, password);
  if (outcome.kind === 'authenticated') return outcome.user;
  throw new AuthApiError(401, 'mfa_required', 'Two-step verification is required.');
}

export async function changePassword(
  currentPassword: string,
  newPassword: string
): Promise<AuthUserDto> {
  const body = await mutate<{ user: AuthUserDto }>('/api/auth/change-password', {
    currentPassword,
    newPassword,
  });
  return body.user;
}

export async function dismissPasswordReminder(): Promise<AuthUserDto> {
  const body = await mutate<{ user: AuthUserDto }>('/api/auth/dismiss-password-reminder', {});
  return body.user;
}

export async function logout(): Promise<void> {
  await mutate<{ status: string }>('/api/auth/logout', {});
}

export function resetCsrfForTests(): void {
  csrfToken = null;
}

/** Account-scoped preference. The account ID is a stale-tab precondition, not a target selector. */
export function saveCustomerLocale(locale: NonNullable<AuthUserDto['preferredLocale']>, expectedAccountId: string) {
  return apiJson<{ locale: NonNullable<AuthUserDto['preferredLocale']> }>('PUT', '/api/auth/locale', { locale, expectedAccountId });
}

/* -------------------------------------------------------------------------- */
/* P09 · MFA enrollment / challenge / recovery / step-up                      */
/* -------------------------------------------------------------------------- */

export const MFA_STEP_UP_PATH = '/api/auth/mfa/step-up';

export async function startMfaEnrollment(): Promise<MfaEnrollStartResult> {
  return mutate<MfaEnrollStartResult>('/api/auth/mfa/enroll/start', {});
}

export async function verifyMfaEnrollment(code: string): Promise<MfaVerifyResult> {
  const body = await mutate<MfaVerifyResult>('/api/auth/mfa/enroll/verify', { code });
  return body;
}

/** Second-factor verification for a pending login session (TOTP or recovery code). */
export async function verifyMfa(input: { code?: string; recoveryCode?: string }): Promise<MfaVerifyResult> {
  const payload: Record<string, unknown> = {};
  if (input.code) payload.code = input.code;
  if (input.recoveryCode) payload.recoveryCode = input.recoveryCode;
  const body = await mutate<MfaVerifyResult>('/api/auth/mfa/verify', payload);
  return body;
}

/** Recovery-code sign-in (semantic alias of verify with a recovery code). */
export async function recoverMfa(recoveryCode: string): Promise<MfaVerifyResult> {
  const body = await mutate<MfaVerifyResult>('/api/auth/mfa/recover', { recoveryCode });
  return body;
}

export interface MfaStepUpInput {
  password: string;
  action: string;
  target: string;
  params?: unknown;
  /** TOTP code (6 digits). */
  code?: string;
  /** One-time recovery code. */
  recoveryCode?: string;
}

/**
 * Issues a short-lived step-up token bound to actor + session + action +
 * target + params. Requires the current password plus TOTP or a recovery code.
 */
export async function stepUp(input: MfaStepUpInput): Promise<StepUpTokenResult> {
  const payload: Record<string, unknown> = {
    password: input.password,
    action: input.action,
    target: input.target,
    params: input.params ?? {},
  };
  if (input.code) payload.code = input.code;
  if (input.recoveryCode) payload.recoveryCode = input.recoveryCode;
  return mutate<StepUpTokenResult>(MFA_STEP_UP_PATH, payload);
}

export async function regenerateRecoveryCodes(input: {
  password: string;
  code?: string;
  recoveryCode?: string;
}): Promise<{ recoveryCodes: string[]; recoveryCodesRemaining: number }> {
  const payload: Record<string, unknown> = { password: input.password };
  if (input.code) payload.code = input.code;
  if (input.recoveryCode) payload.recoveryCode = input.recoveryCode;
  return mutate<{ recoveryCodes: string[]; recoveryCodesRemaining: number }>(
    '/api/auth/mfa/recovery-codes/regenerate',
    payload
  );
}

export async function disableMfa(input: {
  password: string;
  code?: string;
  recoveryCode?: string;
}): Promise<{ user: AuthUserDto; mfa: MfaStateDto }> {
  const payload: Record<string, unknown> = { password: input.password };
  if (input.code) payload.code = input.code;
  if (input.recoveryCode) payload.recoveryCode = input.recoveryCode;
  return mutate<{ user: AuthUserDto; mfa: MfaStateDto }>('/api/auth/mfa/disable', payload);
}

export async function listMySessions(): Promise<AuthSessionDto[]> {
  return (await apiJson<{ sessions: AuthSessionDto[] }>('GET', '/api/auth/sessions')).sessions;
}

export async function revokeMySession(sessionId: string): Promise<{ status: string; revokedCurrent?: boolean }> {
  return apiJson<{ status: string; revokedCurrent?: boolean }>(
    'POST',
    `/api/auth/sessions/${encodeURIComponent(sessionId)}/revoke`,
    {}
  );
}
