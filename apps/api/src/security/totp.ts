import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * RFC 6238 TOTP / RFC 4226 HOTP primitives for P09 (R08).
 *
 * Defaults match mainstream authenticator apps and the frozen spec:
 * SHA-1, 6 digits, 30-second period, ±1 time-step window. Every function is
 * pure and accepts an explicit clock (`now`) for deterministic tests.
 *
 * Replay protection is two-layered:
 * 1. `verifyTotpWithReplay` only accepts a time step strictly greater than the
 *    caller's last accepted step and returns `nextLastAcceptedStep`.
 * 2. The caller must persist that step atomically (for example
 *    `UPDATE mfa_enrollments SET last_used_step = $2 WHERE id = $1 AND
 *    (last_used_step IS NULL OR last_used_step < $2)`) and require one updated
 *    row in the same transaction that grants the session / consumes step-up /
 *    disables MFA. The pure function alone cannot prevent two concurrent
 *    requests from both verifying the same code.
 */

export type TotpAlgorithm = 'sha1' | 'sha256' | 'sha512';

export const TOTP_DEFAULT_DIGITS = 6;
export const TOTP_DEFAULT_PERIOD_SECONDS = 30;
export const TOTP_DEFAULT_WINDOW_STEPS = 1;
export const TOTP_DEFAULT_SECRET_BYTES = 20; // 160-bit base32 secret
export const TOTP_MIN_SECRET_BYTES = 16; // RFC 4226 minimum 128 bits
export const TOTP_MAX_SECRET_BYTES = 64;
export const TOTP_MAX_WINDOW_STEPS = 5;

const MIN_DIGITS = 6;
const MAX_DIGITS = 8;
const MIN_PERIOD_SECONDS = 15;
const MAX_PERIOD_SECONDS = 120;

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const BASE32_INDEX: Readonly<Record<string, number>> = Object.freeze(
  Object.fromEntries([...BASE32_ALPHABET].map((char, index) => [char, index]))
);

export type TotpFailureReason =
  | 'invalid_secret'
  | 'invalid_token'
  | 'invalid_code'
  | 'invalid_options'
  | 'replay';

export interface TotpOptions {
  /** Number of output digits. Default 6; supported 6–8. */
  digits?: number;
  /** Time-step length in seconds. Default 30; supported 15–120. */
  periodSeconds?: number;
  /** HMAC hash algorithm. Default `sha1`. */
  algorithm?: TotpAlgorithm;
}

export interface TotpVerifyOptions extends TotpOptions {
  /** Accepted drift in time steps on each side. Default 1; supported 0–5. */
  window?: number;
  /** Explicit clock; defaults to `Date.now()`. */
  now?: Date | number;
}

export interface TotpVerificationSuccess {
  valid: true;
  /** Matched TOTP time step (Unix epoch seconds / period). */
  timeStep: number;
  /** `timeStep - currentStep`; negative means an older code, positive a future one. */
  offset: number;
}

export interface TotpVerificationFailure {
  valid: false;
  reason: TotpFailureReason;
}

export type TotpVerificationResult = TotpVerificationSuccess | TotpVerificationFailure;

export interface TotpReplayVerificationSuccess extends TotpVerificationSuccess {
  /** Persist atomically as the enrollment's new `last_used_step`. */
  nextLastAcceptedStep: number;
}

export type TotpReplayVerificationResult =
  | TotpReplayVerificationSuccess
  | TotpVerificationFailure;

interface ResolvedTotpOptions {
  digits: number;
  periodSeconds: number;
  algorithm: TotpAlgorithm;
}

// --- Base32 (RFC 4648, unpadded) -----------------------------------------

function normalizeBase32Text(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) return '';
  // Authenticator apps and users often include spaces or hyphens; accept them
  // on input while always emitting canonical uppercase, unpadded base32.
  const compact = trimmed.replace(/[\s-]+/g, '').toUpperCase();
  const withoutPadding = compact.replace(/=+$/, '');
  if (withoutPadding.includes('=')) {
    throw new Error('Invalid base32 padding.');
  }
  return withoutPadding;
}

/** Encodes bytes as canonical uppercase, unpadded base32. */
export function base32Encode(bytes: Uint8Array): string {
  if (!(bytes instanceof Uint8Array)) {
    throw new TypeError('base32Encode expects a Uint8Array.');
  }
  let buffer = 0;
  let bits = 0;
  let output = '';
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(buffer >>> (bits - 5)) & 31];
      bits -= 5;
    }
    buffer &= (1 << bits) - 1;
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(buffer << (5 - bits)) & 31];
  }
  return output;
}

/**
 * Decodes canonical or user-typed base32 (case-insensitive, spaces, hyphens
 * and trailing padding accepted). Rejects invalid characters, impossible
 * lengths and non-zero trailing pad bits.
 */
export function base32Decode(input: string): Buffer {
  if (typeof input !== 'string') {
    throw new TypeError('base32Decode expects a string.');
  }
  const normalized = normalizeBase32Text(input);
  if (!normalized) return Buffer.alloc(0);
  const remainder = normalized.length % 8;
  if (remainder === 1 || remainder === 3 || remainder === 6) {
    throw new Error('Invalid base32 length.');
  }
  const bytes: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (const char of normalized) {
    const index = BASE32_INDEX[char];
    if (index === undefined) {
      throw new Error('Invalid base32 character.');
    }
    buffer = (buffer << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bytes.push((buffer >>> (bits - 8)) & 0xff);
      bits -= 8;
      buffer &= (1 << bits) - 1;
    }
  }
  if (bits > 0 && buffer !== 0) {
    throw new Error('Invalid base32 padding bits.');
  }
  return Buffer.from(bytes);
}

// --- TOTP secret handling -------------------------------------------------

/**
 * Decodes a TOTP secret into key bytes. Enforces RFC 4226's 128-bit minimum
 * (16 bytes) and a sane 64-byte maximum so truncated/oversized secrets are
 * rejected rather than silently weakening verification.
 */
export function decodeTotpSecret(secret: string): Buffer {
  if (typeof secret !== 'string') {
    throw new Error('Invalid TOTP secret.');
  }
  let key: Buffer;
  try {
    key = base32Decode(secret);
  } catch {
    throw new Error('Invalid TOTP secret.');
  }
  if (key.length < TOTP_MIN_SECRET_BYTES || key.length > TOTP_MAX_SECRET_BYTES) {
    throw new Error('Invalid TOTP secret length.');
  }
  return key;
}

export function isValidTotpSecret(secret: string): boolean {
  try {
    decodeTotpSecret(secret);
    return true;
  } catch {
    return false;
  }
}

/** Generates a fresh cryptographically random base32 TOTP secret. */
export function generateTotpSecret(byteLength: number = TOTP_DEFAULT_SECRET_BYTES): string {
  if (
    !Number.isInteger(byteLength) ||
    byteLength < TOTP_MIN_SECRET_BYTES ||
    byteLength > TOTP_MAX_SECRET_BYTES
  ) {
    throw new RangeError(
      `TOTP secret length must be an integer between ${TOTP_MIN_SECRET_BYTES} and ${TOTP_MAX_SECRET_BYTES} bytes.`
    );
  }
  return base32Encode(randomBytes(byteLength));
}

// --- TOTP generation and verification ------------------------------------

function resolveTotpOptions(options: TotpOptions | undefined): ResolvedTotpOptions {
  const digits = options?.digits ?? TOTP_DEFAULT_DIGITS;
  const periodSeconds = options?.periodSeconds ?? TOTP_DEFAULT_PERIOD_SECONDS;
  const algorithm = options?.algorithm ?? 'sha1';
  if (!Number.isInteger(digits) || digits < MIN_DIGITS || digits > MAX_DIGITS) {
    throw new RangeError(`TOTP digits must be an integer between ${MIN_DIGITS} and ${MAX_DIGITS}.`);
  }
  if (
    !Number.isInteger(periodSeconds) ||
    periodSeconds < MIN_PERIOD_SECONDS ||
    periodSeconds > MAX_PERIOD_SECONDS
  ) {
    throw new RangeError(
      `TOTP periodSeconds must be an integer between ${MIN_PERIOD_SECONDS} and ${MAX_PERIOD_SECONDS}.`
    );
  }
  if (algorithm !== 'sha1' && algorithm !== 'sha256' && algorithm !== 'sha512') {
    throw new RangeError('TOTP algorithm must be sha1, sha256 or sha512.');
  }
  return { digits, periodSeconds, algorithm };
}

function resolveEpochMs(now: Date | number | undefined): number {
  if (now === undefined) return Date.now();
  const ms = now instanceof Date ? now.getTime() : now;
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) {
    throw new RangeError('now must be a valid Date or a non-negative epoch millisecond value.');
  }
  return ms;
}

/** Maps an instant to its TOTP time step (floor(epoch seconds / period)). */
export function totpTimeStep(nowMs: number, periodSeconds: number = TOTP_DEFAULT_PERIOD_SECONDS): number {
  if (!Number.isFinite(nowMs) || nowMs < 0) {
    throw new RangeError('nowMs must be a non-negative finite number.');
  }
  if (!Number.isInteger(periodSeconds) || periodSeconds < MIN_PERIOD_SECONDS || periodSeconds > MAX_PERIOD_SECONDS) {
    throw new RangeError('periodSeconds is out of range.');
  }
  return Math.floor(nowMs / 1000 / periodSeconds);
}

/** Computes the TOTP for an explicit time step. */
export function generateTotpAtStep(
  secret: string,
  timeStep: number,
  options: TotpOptions = {}
): string {
  if (!Number.isSafeInteger(timeStep) || timeStep < 0) {
    throw new RangeError('timeStep must be a non-negative safe integer.');
  }
  const resolved = resolveTotpOptions(options);
  const key = decodeTotpSecret(secret);
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(timeStep));
  const digest = createHmac(resolved.algorithm, key).update(counter).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const binary =
    ((digest[offset] & 0x7f) << 24) |
    (digest[offset + 1] << 16) |
    (digest[offset + 2] << 8) |
    digest[offset + 3];
  return String(binary % 10 ** resolved.digits).padStart(resolved.digits, '0');
}

/** Computes the TOTP for an instant (default now). */
export function generateTotp(
  secret: string,
  options: TotpOptions & { now?: Date | number } = {}
): string {
  const resolved = resolveTotpOptions(options);
  const step = totpTimeStep(resolveEpochMs(options.now), resolved.periodSeconds);
  return generateTotpAtStep(secret, step, resolved);
}

function isTokenFormat(token: unknown, digits: number): token is string {
  return typeof token === 'string' && new RegExp(`^\\d{${digits}}$`).test(token.trim());
}

function codesEqual(expected: string, provided: string): boolean {
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(provided, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

/** True when `timeStep` has already been consumed under a monotonic marker. */
export function isTotpStepReplay(
  lastAcceptedStep: number | null | undefined,
  timeStep: number
): boolean {
  return lastAcceptedStep != null && timeStep <= lastAcceptedStep;
}

function resolveWindow(windowSteps: number | undefined): number | null {
  const window = windowSteps ?? TOTP_DEFAULT_WINDOW_STEPS;
  if (!Number.isInteger(window) || window < 0 || window > TOTP_MAX_WINDOW_STEPS) {
    return null;
  }
  return window;
}

function resolveLastAcceptedStep(
  lastAcceptedStep: number | null | undefined
): number | null | undefined {
  if (lastAcceptedStep === null || lastAcceptedStep === undefined) return null;
  if (!Number.isSafeInteger(lastAcceptedStep) || lastAcceptedStep < 0) return undefined;
  return lastAcceptedStep;
}

function safeWindowCandidates(currentStep: number, window: number): number[] {
  const candidates: number[] = [];
  // Newest first: a newer matching step always wins over an older one.
  for (let offset = window; offset >= -window; offset -= 1) {
    const step = currentStep + offset;
    if (step >= 0) candidates.push(step);
  }
  return candidates;
}

/**
 * Validates a TOTP without replay state. Prefer `verifyTotpWithReplay` for
 * authentication and high-risk actions.
 */
export function verifyTotp(
  secret: string,
  token: string,
  options: TotpVerifyOptions = {}
): TotpVerificationResult {
  let resolved: ResolvedTotpOptions;
  let window: number | null;
  let key: Buffer;
  try {
    resolved = resolveTotpOptions(options);
    window = resolveWindow(options.window);
  } catch {
    return { valid: false, reason: 'invalid_options' };
  }
  if (window === null) return { valid: false, reason: 'invalid_options' };
  try {
    key = decodeTotpSecret(secret);
  } catch {
    return { valid: false, reason: 'invalid_secret' };
  }
  if (!isTokenFormat(token, resolved.digits)) {
    return { valid: false, reason: 'invalid_token' };
  }
  let currentStep: number;
  try {
    currentStep = totpTimeStep(resolveEpochMs(options.now), resolved.periodSeconds);
  } catch {
    return { valid: false, reason: 'invalid_options' };
  }
  const provided = token.trim();
  for (const step of safeWindowCandidates(currentStep, window)) {
    const expected = computeTotpFromKey(key, step, resolved);
    if (codesEqual(expected, provided)) {
      return { valid: true, timeStep: step, offset: step - currentStep };
    }
  }
  return { valid: false, reason: 'invalid_code' };
}

/**
 * Validates a TOTP and rejects any time step that is not strictly newer than
 * `lastAcceptedStep`. The caller must atomically persist
 * `nextLastAcceptedStep`; see the module comment for the SQL contract.
 */
export function verifyTotpWithReplay(
  secret: string,
  token: string,
  lastAcceptedStep: number | null | undefined,
  options: TotpVerifyOptions = {}
): TotpReplayVerificationResult {
  let resolved: ResolvedTotpOptions;
  let window: number | null;
  let key: Buffer;
  try {
    resolved = resolveTotpOptions(options);
    window = resolveWindow(options.window);
  } catch {
    return { valid: false, reason: 'invalid_options' };
  }
  if (window === null) return { valid: false, reason: 'invalid_options' };
  const previousStep = resolveLastAcceptedStep(lastAcceptedStep);
  if (previousStep === undefined) return { valid: false, reason: 'invalid_options' };
  try {
    key = decodeTotpSecret(secret);
  } catch {
    return { valid: false, reason: 'invalid_secret' };
  }
  if (!isTokenFormat(token, resolved.digits)) {
    return { valid: false, reason: 'invalid_token' };
  }
  let currentStep: number;
  try {
    currentStep = totpTimeStep(resolveEpochMs(options.now), resolved.periodSeconds);
  } catch {
    return { valid: false, reason: 'invalid_options' };
  }
  const provided = token.trim();
  let replayed = false;
  for (const step of safeWindowCandidates(currentStep, window)) {
    const expected = computeTotpFromKey(key, step, resolved);
    if (!codesEqual(expected, provided)) continue;
    if (previousStep !== null && step <= previousStep) {
      // A code that exactly matches an already-consumed step: report replay
      // rather than a generic mismatch (the HTTP layer still returns one
      // generic step-up/MFA error).
      replayed = true;
      continue;
    }
    return {
      valid: true,
      timeStep: step,
      offset: step - currentStep,
      nextLastAcceptedStep: step,
    };
  }
  return { valid: false, reason: replayed ? 'replay' : 'invalid_code' };
}

function computeTotpFromKey(
  key: Buffer,
  timeStep: number,
  resolved: ResolvedTotpOptions
): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(timeStep));
  const digest = createHmac(resolved.algorithm, key).update(counter).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const binary =
    ((digest[offset] & 0x7f) << 24) |
    (digest[offset + 1] << 16) |
    (digest[offset + 2] << 8) |
    digest[offset + 3];
  return String(binary % 10 ** resolved.digits).padStart(resolved.digits, '0');
}

// --- otpauth:// provisioning URI -----------------------------------------

export interface OtpAuthUriInput {
  /** Issuer shown in the authenticator app, e.g. `AOKING Direct`. */
  issuer: string;
  /** Account label, e.g. the internal user's e-mail address. */
  accountName: string;
  /** Canonical or user-typed base32 TOTP secret. */
  secret: string;
  digits?: number;
  periodSeconds?: number;
  algorithm?: TotpAlgorithm;
}

function normalizeOtpLabel(value: unknown, field: string, maxLength: number, rejectColon = false): string {
  if (typeof value !== 'string') throw new Error(`otpauth ${field} is required.`);
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxLength || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    throw new Error(`otpauth ${field} is invalid.`);
  }
  if (rejectColon && trimmed.includes(':')) {
    throw new Error(`otpauth ${field} must not contain ':'.`);
  }
  return trimmed;
}

/**
 * Builds a standard `otpauth://totp/...` provisioning URI. The secret is
 * canonicalized and the issuer/account label is percent-encoded so spaces and
 * non-ASCII names survive round-tripping. Secrets are encoded in the URI by
 * design (this is the provisioning format); never log the returned URI.
 */
export function buildOtpAuthUri(input: OtpAuthUriInput): string {
  if (!input || typeof input !== 'object') {
    throw new Error('otpauth input is required.');
  }
  const issuer = normalizeOtpLabel(input.issuer, 'issuer', 100, true);
  const accountName = normalizeOtpLabel(input.accountName, 'accountName', 320, false);
  const resolved = resolveTotpOptions({
    digits: input.digits,
    periodSeconds: input.periodSeconds,
    algorithm: input.algorithm,
  });
  let key: Buffer;
  try {
    key = decodeTotpSecret(input.secret);
  } catch {
    throw new Error('otpauth secret is invalid.');
  }
  const secret = base32Encode(key);
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(accountName)}`;
  const parameters: Array<[string, string]> = [
    ['secret', secret],
    ['issuer', issuer],
    ['algorithm', resolved.algorithm.toUpperCase()],
    ['digits', String(resolved.digits)],
    ['period', String(resolved.periodSeconds)],
  ];
  const query = parameters
    .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
    .join('&');
  return `otpauth://totp/${label}?${query}`;
}
