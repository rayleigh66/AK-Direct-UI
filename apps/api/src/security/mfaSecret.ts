import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import {
  SECURITY_KEY_PURPOSES,
  deriveSecuritySubkey,
  type SecurityKeyInput,
} from './keys.js';

/**
 * AES-256-GCM envelope for TOTP / MFA secrets at rest (R08).
 *
 * - Key: derived from the explicitly injected `SECURITY_ENCRYPTION_KEY` via
 *   HKDF (see keys.ts). No default or embedded key exists.
 * - Nonce: fresh random 96-bit IV on every encryption.
 * - AAD: mandatory caller context, normally `mfaSecretAad(internalUserId)` so
 *   ciphertext copied to another account fails authentication.
 * - Format: `v1.<iv base64url>.<ciphertext||tag base64url>`; the version prefix
 *   leaves room for a future key-rotation envelope.
 * - Errors are generic and never contain the secret, key or ciphertext.
 */

export const MFA_SECRET_PAYLOAD_VERSION = 'v1';
const IV_BYTES = 12;
const TAG_BYTES = 16;
const MAX_SECRET_LENGTH = 4096;
const MAX_PAYLOAD_LENGTH = 16_384;

export class MfaSecretError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MfaSecretError';
  }
}

/** Canonical AAD binding a stored secret to one internal account. */
export function mfaSecretAad(internalUserId: string): string {
  if (typeof internalUserId !== 'string') {
    throw new MfaSecretError('A valid internal account identifier is required for MFA secret binding.');
  }
  const id = internalUserId.trim();
  if (
    id.length === 0 ||
    id.length > 128 ||
    !/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/.test(id)
  ) {
    throw new MfaSecretError('A valid internal account identifier is required for MFA secret binding.');
  }
  return `mfa:internal_user:${id}`;
}

function resolveAad(aad: string): Buffer {
  if (
    typeof aad !== 'string' ||
    aad.length === 0 ||
    aad.length > 256 ||
    /[\u0000-\u001f\u007f]/.test(aad)
  ) {
    throw new MfaSecretError('A valid AAD context is required for MFA secret encryption.');
  }
  return Buffer.from(`aoking:mfa-secret:${MFA_SECRET_PAYLOAD_VERSION}|${aad}`, 'utf8');
}

export interface MfaSecretContext {
  /** Additional authenticated data; use `mfaSecretAad(internalUserId)`. */
  aad: string;
}

/** Encrypts a TOTP/2FA secret for storage. Returns the versioned envelope. */
export function encryptMfaSecret(
  secret: string,
  key: SecurityKeyInput,
  context: MfaSecretContext
): string {
  if (typeof secret !== 'string' || secret.length === 0 || secret.length > MAX_SECRET_LENGTH) {
    throw new MfaSecretError('MFA secret must be a non-empty string.');
  }
  if (!context || typeof context !== 'object') {
    throw new MfaSecretError('A valid AAD context is required for MFA secret encryption.');
  }
  const aad = resolveAad(context.aad);
  const encryptionKey = deriveSecuritySubkey(key, SECURITY_KEY_PURPOSES.MFA_SECRET_ENCRYPTION);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey, iv, { authTagLength: TAG_BYTES });
  cipher.setAAD(aad);
  const ciphertext = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [
    MFA_SECRET_PAYLOAD_VERSION,
    iv.toString('base64url'),
    Buffer.concat([ciphertext, tag]).toString('base64url'),
  ].join('.');
}

/**
 * Decrypts and authenticates a stored envelope. Throws `MfaSecretError` when
 * the payload is malformed, tampered, bound to another AAD or encrypted with a
 * different key. Key configuration errors surface as `SecurityKeyError`.
 */
export function decryptMfaSecret(
  payload: string,
  key: SecurityKeyInput,
  context: MfaSecretContext
): string {
  if (!context || typeof context !== 'object') {
    throw new MfaSecretError('A valid AAD context is required for MFA secret encryption.');
  }
  const aad = resolveAad(context.aad);
  const encryptionKey = deriveSecuritySubkey(key, SECURITY_KEY_PURPOSES.MFA_SECRET_ENCRYPTION);
  if (typeof payload !== 'string' || payload.length === 0 || payload.length > MAX_PAYLOAD_LENGTH) {
    throw new MfaSecretError('MFA secret payload is malformed.');
  }
  const parts = payload.split('.');
  if (parts.length !== 3) throw new MfaSecretError('MFA secret payload is malformed.');
  const [version, ivPart, dataPart] = parts;
  if (
    version !== MFA_SECRET_PAYLOAD_VERSION ||
    !ivPart ||
    !dataPart ||
    !/^[A-Za-z0-9_-]+$/.test(ivPart) ||
    !/^[A-Za-z0-9_-]+$/.test(dataPart)
  ) {
    throw new MfaSecretError('MFA secret payload is malformed.');
  }
  const iv = Buffer.from(ivPart, 'base64url');
  const data = Buffer.from(dataPart, 'base64url');
  // Reject non-canonical encodings and truncated envelopes.
  if (
    iv.toString('base64url') !== ivPart ||
    data.toString('base64url') !== dataPart ||
    iv.length !== IV_BYTES ||
    data.length <= TAG_BYTES
  ) {
    throw new MfaSecretError('MFA secret payload is malformed.');
  }
  const ciphertext = data.subarray(0, data.length - TAG_BYTES);
  const tag = data.subarray(data.length - TAG_BYTES);
  try {
    const decipher = createDecipheriv('aes-256-gcm', encryptionKey, iv, {
      authTagLength: TAG_BYTES,
    });
    decipher.setAAD(aad);
    decipher.setAuthTag(tag);
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    if (plaintext.length === 0) throw new MfaSecretError('MFA secret could not be decrypted.');
    return plaintext;
  } catch (error) {
    if (error instanceof MfaSecretError) throw error;
    throw new MfaSecretError('MFA secret could not be decrypted.');
  }
}
