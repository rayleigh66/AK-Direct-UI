import { createHash, createHmac, hkdfSync, timingSafeEqual } from 'node:crypto';

/**
 * Security key material (P09 / R08).
 *
 * `SECURITY_ENCRYPTION_KEY` is a single 32-byte master key injected through
 * the environment (base64 or 64 hex characters). There is deliberately no
 * default, generated fallback or development value: a missing or weak key is a
 * startup/configuration failure. The master key is never used directly; every
 * purpose derives its own 32-byte subkey with HKDF-SHA256 so that TOTP secret
 * encryption, step-up token signing and configuration signing are
 * cryptographically separated.
 *
 * Key material must never be logged, returned in API responses or embedded in
 * error messages. Errors below describe the shape of the key only.
 */

export const SECURITY_ENCRYPTION_KEY_ENV = 'SECURITY_ENCRYPTION_KEY';
export const SECURITY_KEY_BYTES = 32;

const HKDF_SALT = Buffer.from('aoking-direct:security-key:v1', 'utf8');
const MIN_DISTINCT_KEY_BYTES = 8;

export const SECURITY_KEY_PURPOSES = {
  /** AES-256-GCM key for encrypted TOTP secrets (mfa_enrollments). */
  MFA_SECRET_ENCRYPTION: 'aoking:mfa-secret-encryption:v1',
  /** HMAC-SHA256 key for signed, one-time step-up tokens. */
  STEP_UP_SIGNING: 'aoking:step-up-signing:v1',
  /** HMAC-SHA256 key for one-time recovery-code hashes stored in mfa_recovery_codes. */
  RECOVERY_CODE_HASH: 'aoking:recovery-code-hash:v1',
  /** HMAC-SHA256 key for signed configuration/export manifests (P35+). */
  CONFIG_SIGNING: 'aoking:config-signing:v1',
} as const;

export type SecurityKeyInput = Buffer | string;
export type SecurityKeyPurpose = (typeof SECURITY_KEY_PURPOSES)[keyof typeof SECURITY_KEY_PURPOSES];

export class SecurityKeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SecurityKeyError';
  }
}

function assertKeyMaterial(key: Buffer): Buffer {
  if (!Buffer.isBuffer(key) || key.length !== SECURITY_KEY_BYTES) {
    throw new SecurityKeyError('Security encryption key must be exactly 32 bytes.');
  }
  const distinct = new Set(key.values()).size;
  if (distinct < MIN_DISTINCT_KEY_BYTES) {
    throw new SecurityKeyError(
      'Security encryption key has insufficient entropy; generate 32 random bytes.'
    );
  }
  return key;
}

/**
 * Parses an explicitly supplied key: 64 hex characters or canonical base64 /
 * base64url encoding of exactly 32 bytes. Raw passphrases are rejected.
 */
export function parseSecurityEncryptionKey(raw: string): Buffer {
  if (typeof raw !== 'string') {
    throw new SecurityKeyError(
      'Security encryption key must be 32 bytes encoded as base64 or 64 hex characters.'
    );
  }
  const compact = raw.trim().replace(/\s+/g, '');
  if (!compact) {
    throw new SecurityKeyError('Security encryption key is empty.');
  }

  if (/^[0-9a-fA-F]{64}$/.test(compact)) {
    return assertKeyMaterial(Buffer.from(compact, 'hex'));
  }

  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(compact)) {
    throw new SecurityKeyError(
      'Security encryption key must be 32 bytes encoded as base64 or 64 hex characters.'
    );
  }
  const unpadded = compact.replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/, '');
  if (unpadded.length % 4 === 1) {
    throw new SecurityKeyError('Security encryption key is not valid base64.');
  }
  const padded = unpadded + '='.repeat((4 - (unpadded.length % 4)) % 4);
  const decoded = Buffer.from(padded, 'base64');
  // Reject non-canonical encodings (stray characters that Node would ignore).
  if (decoded.toString('base64') !== padded) {
    throw new SecurityKeyError('Security encryption key is not valid base64.');
  }
  return assertKeyMaterial(decoded);
}

/** Loads the explicitly injected environment key. Never falls back to a default. */
export function loadSecurityEncryptionKey(
  source: NodeJS.ProcessEnv = process.env
): Buffer {
  const raw = source[SECURITY_ENCRYPTION_KEY_ENV];
  if (typeof raw !== 'string' || raw.trim() === '') {
    throw new SecurityKeyError(
      `${SECURITY_ENCRYPTION_KEY_ENV} is required. Provide a 32-byte key encoded as base64 or 64 hexadecimal characters; no default key exists.`
    );
  }
  try {
    return parseSecurityEncryptionKey(raw);
  } catch (error) {
    const detail = error instanceof Error ? error.message : 'invalid key';
    throw new SecurityKeyError(`${SECURITY_ENCRYPTION_KEY_ENV} is invalid: ${detail}`);
  }
}

/**
 * Resolves an explicitly supplied key (Buffer or encoded string). Helpers never
 * read the environment implicitly; callers pass `loadSecurityEncryptionKey()`
 * at composition time so missing keys fail startup instead of per request.
 */
export function resolveSecurityEncryptionKey(key: SecurityKeyInput): Buffer {
  if (Buffer.isBuffer(key)) return assertKeyMaterial(key);
  if (typeof key === 'string') return parseSecurityEncryptionKey(key);
  throw new SecurityKeyError('Security encryption key is required.');
}

/** Derives a purpose-specific 32-byte subkey with HKDF-SHA256. */
export function deriveSecuritySubkey(key: SecurityKeyInput, purpose: string): Buffer {
  const master = resolveSecurityEncryptionKey(key);
  if (typeof purpose !== 'string' || purpose.trim() === '' || purpose.length > 128) {
    throw new SecurityKeyError('A non-empty key purpose is required.');
  }
  const derived = hkdfSync(
    'sha256',
    master,
    HKDF_SALT,
    Buffer.from(purpose, 'utf8'),
    SECURITY_KEY_BYTES
  );
  return Buffer.from(derived);
}

/** SHA-256 hex digest used for opaque token hashes and record lookups. */
export function sha256Hex(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

function safeEqualText(left: string, right: string): boolean {
  const a = Buffer.from(left, 'utf8');
  const b = Buffer.from(right, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * HMAC-SHA256 signature (base64url, 43 characters) under a purpose-derived
 * subkey. Used for signed step-up tokens and configuration manifests.
 */
export function signSecurityPayload(
  payload: string | Buffer,
  key: SecurityKeyInput,
  purpose: string
): string {
  const subkey = deriveSecuritySubkey(key, purpose);
  return createHmac('sha256', subkey).update(payload).digest('base64url');
}

export function verifySecuritySignature(
  payload: string | Buffer,
  signature: string,
  key: SecurityKeyInput,
  purpose: string
): boolean {
  if (typeof signature !== 'string') return false;
  const expected = signSecurityPayload(payload, key, purpose);
  // Compare the encoded signatures in constant time; both are fixed-length
  // base64url strings for a valid signature and a mismatched length fails now.
  return safeEqualText(expected, signature);
}

export { safeEqualText as safeEqualSecurityText };
