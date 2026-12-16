import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { readCookie, setCookie } from './cookies.js';

export const CSRF_COOKIE = 'aoking_csrf';
const CSRF_TTL_SECONDS = 24 * 60 * 60;

/**
 * RC hardening (task-31/F): server-authenticated double-submit CSRF token.
 *
 * - Server-issued tokens are `v1.<nonce b64url 43>.<hmac-sha256 b64url 43>`.
 *   The HMAC key is derived from `SECURITY_ENCRYPTION_KEY` (loaded fail-closed
 *   in production by env.ts). A cookie/header pair is accepted only when BOTH
 *   match and the token carries a valid server signature, so an attacker-
 *   chosen cookie value no longer works in production.
 * - Origin/Host same-origin and `Sec-Fetch-Site` (when present) are enforced
 *   on state-changing requests; supertest/curl clients that omit Origin and
 *   Sec-Fetch-Site keep working, and same-origin browsers pass.
 * - Legacy unsigned tokens (32–128 chars `[A-Za-z0-9_-]`) remain accepted only
 *   outside production so existing test harnesses that inject a custom CSRF
 *   token keep working; production rejects any unsigned token.
 * - Full session-bound rotation (rotate on login/2FA and bind to session id)
 *   is recorded as a follow-up residual: it requires a frontend token refresh
 *   after login and config plumbing across every router, which is out of scope
 *   for RC and riskier than the signed double-submit + origin checks here.
 */

const CSRF_TOKEN_VERSION = 'v1';
const SIGNED_TOKEN_PATTERN = /^v1\.([A-Za-z0-9_-]{43})\.([A-Za-z0-9_-]{43})$/;
const LEGACY_TOKEN_PATTERN = /^[A-Za-z0-9_-]{32,128}$/;
const DEV_FALLBACK_KEY = 'aoking-dev-test-csrf-key-not-for-production';

function safeEqual(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);
  return (
    leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer)
  );
}

function csrfSigningKey(): Buffer | null {
  const configured = process.env.SECURITY_ENCRYPTION_KEY?.trim();
  if (configured) {
    return createHash('sha256').update(`aoking:csrf:v1|${configured}`, 'utf8').digest();
  }
  // Production must never sign with a fallback; env.ts already requires the
  // key at startup, so a missing key here is a fail-closed condition.
  if (process.env.NODE_ENV === 'production') return null;
  return createHash('sha256').update(`aoking:csrf:v1|${DEV_FALLBACK_KEY}`, 'utf8').digest();
}

function csrfSignature(nonce: string): string | null {
  const key = csrfSigningKey();
  if (!key) return null;
  return createHmac('sha256', key)
    .update(`aoking:csrf:token:v1:${nonce}`, 'utf8')
    .digest('base64url');
}

/** Issues a fresh signed server-side CSRF token. */
export function createCsrfToken(): string {
  const nonce = randomBytes(32).toString('base64url');
  const signature = csrfSignature(nonce);
  if (!signature) {
    throw new Error('CSRF token signing is unavailable.');
  }
  return `${CSRF_TOKEN_VERSION}.${nonce}.${signature}`;
}

/**
 * True when the token is a server-signed token (verified with the configured
 * key) or, outside production only, a legacy unsigned token shape used by the
 * existing test harnesses.
 */
export function isCsrfTokenValid(token: string | undefined): boolean {
  if (typeof token !== 'string' || token.length === 0) return false;
  const match = SIGNED_TOKEN_PATTERN.exec(token);
  if (match) {
    const expected = csrfSignature(match[1]);
    if (!expected) return false;
    return safeEqual(expected, match[2]);
  }
  if (process.env.NODE_ENV === 'production') return false;
  return LEGACY_TOKEN_PATTERN.test(token);
}

function normalizeHostPort(rawHost: string): { host: string; port: string } | null {
  const value = rawHost.trim().toLowerCase();
  if (!value) return null;
  if (value.startsWith('[')) {
    const end = value.indexOf(']');
    if (end < 0) return null;
    const host = value.slice(0, end + 1);
    const rest = value.slice(end + 1);
    if (!rest) return { host, port: '' };
    if (!rest.startsWith(':')) return null;
    return { host, port: rest.slice(1) };
  }
  const colon = value.indexOf(':');
  if (colon < 0) return { host: value, port: '' };
  // More than one colon without brackets is not a valid Host header.
  if (value.indexOf(':', colon + 1) >= 0) return null;
  return { host: value.slice(0, colon), port: value.slice(colon + 1) };
}

/**
 * Compares a browser Origin with the request Host header. Host may omit the
 * default port for the origin protocol; any explicit port must match.
 */
export function originMatchesHost(
  origin: string | undefined,
  hostHeader: string | undefined,
  forwardedProto?: string
): boolean {
  if (!origin || !hostHeader) return false;
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  // Reject opaque origins (`null`), userinfo, paths, queries and fragments; a
  // serialized Origin header is only scheme://host[:port].
  if (!parsed.hostname || parsed.username || parsed.password) return false;
  if (parsed.pathname !== '/' || parsed.search || parsed.hash) return false;
  // When the trusted reverse proxy reports the client-facing scheme, require
  // the Origin scheme to match it (production is HTTPS-only behind Caddy).
  if (forwardedProto) {
    const first = forwardedProto.split(',')[0].trim().toLowerCase();
    if (first && first !== parsed.protocol.replace(':', '')) return false;
  }
  const normalized = normalizeHostPort(hostHeader);
  if (!normalized) return false;
  const originHost = parsed.hostname.toLowerCase();
  if (normalized.host !== originHost) return false;
  const defaultPort = parsed.protocol === 'https:' ? '443' : '80';
  const originPort = parsed.port || defaultPort;
  if (!normalized.port) return originPort === defaultPort;
  return normalized.port === originPort;
}

function isAllowedFetchSite(req: Request): boolean {
  const site = req.get('sec-fetch-site');
  if (site === undefined) return true;
  const normalized = site.trim().toLowerCase();
  return normalized === 'same-origin' || normalized === 'none';
}

function rejectCsrf(res: Response): void {
  res.status(403).json({
    error: {
      code: 'csrf_failed',
      message: 'CSRF validation failed. Refresh the page and try again.',
    },
  });
}

export function ensureCsrfToken(req: Request, res: Response, secure: boolean): string {
  const existing = readCookie(req, CSRF_COOKIE);
  if (existing && isCsrfTokenValid(existing)) return existing;
  const token = createCsrfToken();
  setCookie(res, CSRF_COOKIE, token, {
    httpOnly: false,
    secure,
    maxAgeSeconds: CSRF_TTL_SECONDS,
    sameSite: 'lax',
  });
  return token;
}

export function requireCsrf(cookieSecure: boolean) {
  return (req: Request, res: Response, next: NextFunction): void => {
    // Defense in depth: cross-site browser requests are rejected even if a
    // custom header were somehow attached. Non-browser clients (supertest/
    // curl) that omit these headers keep the existing double-submit contract.
    const origin = req.get('origin');
    if (
      origin !== undefined &&
      !originMatchesHost(origin, req.get('host'), req.get('x-forwarded-proto'))
    ) {
      rejectCsrf(res);
      return;
    }
    if (!isAllowedFetchSite(req)) {
      rejectCsrf(res);
      return;
    }
    const cookieToken = readCookie(req, CSRF_COOKIE);
    const headerToken = req.get('x-csrf-token');
    if (
      !cookieToken ||
      !headerToken ||
      !isCsrfTokenValid(cookieToken) ||
      !safeEqual(cookieToken, headerToken)
    ) {
      rejectCsrf(res);
      return;
    }
    // Keep the double-submit cookie alive on state-changing requests.
    setCookie(res, CSRF_COOKIE, cookieToken, {
      httpOnly: false,
      secure: cookieSecure,
      maxAgeSeconds: CSRF_TTL_SECONDS,
      sameSite: 'lax',
    });
    next();
  };
}

const UNSAFE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * Applies the double-submit check to every state-changing method so a router
 * cannot forget it on an individual route. Safe methods pass through.
 */
export function requireCsrfForUnsafeMethods(cookieSecure: boolean) {
  const check = requireCsrf(cookieSecure);
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!UNSAFE_METHODS.has(req.method.toUpperCase())) {
      next();
      return;
    }
    check(req, res, next);
  };
}
