/**
 * Encryption at rest for notification channel credentials (P33/P34, R08).
 *
 * - Key: derived from the explicitly injected `SECURITY_ENCRYPTION_KEY` via
 *   HKDF (purpose `aoking:channel-credentials:v1`); no default key exists.
 * - AES-256-GCM with a fresh 96-bit nonce; ciphertext+tag in `v1.<iv>.<data>`.
 * - AAD binds the ciphertext to `(channelType, channelId)` so a credential blob
 *   copied to another channel fails authentication.
 * - Credentials are write-only: nothing here is ever logged or returned by an
 *   API response. Error messages never echo secrets, URLs, keys or ciphertext.
 */

import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import {
  deriveSecuritySubkey,
  loadSecurityEncryptionKey,
  type SecurityKeyInput,
} from '../security/keys.js';

export const CHANNEL_CREDENTIALS_KEY_VERSION = 1;
const CHANNEL_CREDENTIALS_PURPOSE = 'aoking:channel-credentials:v1';
const ENVELOPE_VERSION = 'v1';
const IV_BYTES = 12;
const TAG_BYTES = 16;
const MAX_PLAINTEXT_BYTES = 16_384;
const MAX_CIPHERTEXT_LENGTH = 24_000;

export class ChannelCredentialError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ChannelCredentialError';
  }
}

export type ChannelCredentialPayload = Record<string, unknown>;

function resolveAad(channelType: string, channelId: string): Buffer {
  if (
    typeof channelType !== 'string' ||
    !/^[a-z][a-z0-9_]{1,40}$/.test(channelType) ||
    typeof channelId !== 'string' ||
    channelId.length === 0 ||
    channelId.length > 128
  ) {
    throw new ChannelCredentialError('A valid channel type and id are required.');
  }
  return Buffer.from(`aoking:channel-credentials:${ENVELOPE_VERSION}|${channelType}|${channelId}`, 'utf8');
}

function resolveKey(key?: SecurityKeyInput): Buffer {
  return deriveSecuritySubkey(key ?? loadSecurityEncryptionKey(), CHANNEL_CREDENTIALS_PURPOSE);
}

/** Encrypt a non-empty credential object for `notification_channels`. */
export function encryptChannelCredentials(
  payload: ChannelCredentialPayload,
  channelType: string,
  channelId: string,
  key?: SecurityKeyInput
): { ciphertext: string; keyVersion: number } {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new ChannelCredentialError('Channel credentials must be an object.');
  }
  const plaintext = JSON.stringify(payload);
  if (plaintext.length === 0 || Buffer.byteLength(plaintext, 'utf8') > MAX_PLAINTEXT_BYTES) {
    throw new ChannelCredentialError('Channel credentials are too large.');
  }
  const encryptionKey = resolveKey(key);
  const aad = resolveAad(channelType, channelId);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey, iv, { authTagLength: TAG_BYTES });
  cipher.setAAD(aad);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    ciphertext: [
      ENVELOPE_VERSION,
      iv.toString('base64url'),
      Buffer.concat([ciphertext, tag]).toString('base64url'),
    ].join('.'),
    keyVersion: CHANNEL_CREDENTIALS_KEY_VERSION,
  };
}

/** Decrypt and authenticate a stored channel credential envelope. */
export function decryptChannelCredentials<T extends ChannelCredentialPayload = ChannelCredentialPayload>(
  ciphertext: string,
  channelType: string,
  channelId: string,
  key?: SecurityKeyInput
): T {
  if (typeof ciphertext !== 'string' || ciphertext.length === 0 || ciphertext.length > MAX_CIPHERTEXT_LENGTH) {
    throw new ChannelCredentialError('Channel credential payload is malformed.');
  }
  const parts = ciphertext.split('.');
  if (parts.length !== 3) throw new ChannelCredentialError('Channel credential payload is malformed.');
  const [version, ivPart, dataPart] = parts;
  if (
    version !== ENVELOPE_VERSION ||
    !/^[A-Za-z0-9_-]+$/.test(ivPart) ||
    !/^[A-Za-z0-9_-]+$/.test(dataPart)
  ) {
    throw new ChannelCredentialError('Channel credential payload is malformed.');
  }
  const iv = Buffer.from(ivPart, 'base64url');
  const data = Buffer.from(dataPart, 'base64url');
  if (iv.length !== IV_BYTES || data.length <= TAG_BYTES) {
    throw new ChannelCredentialError('Channel credential payload is malformed.');
  }
  const encryptionKey = resolveKey(key);
  const aad = resolveAad(channelType, channelId);
  try {
    const decipher = createDecipheriv('aes-256-gcm', encryptionKey, iv, { authTagLength: TAG_BYTES });
    decipher.setAAD(aad);
    decipher.setAuthTag(data.subarray(data.length - TAG_BYTES));
    const plaintext = Buffer.concat([
      decipher.update(data.subarray(0, data.length - TAG_BYTES)),
      decipher.final(),
    ]).toString('utf8');
    const parsed = JSON.parse(plaintext) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new ChannelCredentialError('Channel credential payload is malformed.');
    }
    return parsed as T;
  } catch (error) {
    if (error instanceof ChannelCredentialError) throw error;
    throw new ChannelCredentialError('Channel credential payload could not be decrypted.');
  }
}

/** Plaintext that must never appear in API responses, logs or audit details. */
export const CREDENTIAL_FIELD_NAMES = [
  'webhookUrl',
  'url',
  'key',
  'secret',
  'token',
  'password',
  'smtpPassword',
  'botSecret',
  'credentials',
] as const;

/** Recursively reject credential-looking fields in non-secret `config`. */
export function findForbiddenConfigKeys(value: unknown, path = ''): string[] {
  if (!value || typeof value !== 'object') return [];
  if (Array.isArray(value)) {
    return value.flatMap((entry, index) => findForbiddenConfigKeys(entry, `${path}[${index}]`));
  }
  const found: string[] = [];
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    const here = path ? `${path}.${key}` : key;
    if (/secret|token|password|passwd|credential|webhook[-_]?url|private[-_]?key|api[-_]?key|^key$|^url$/i.test(key)) {
      found.push(here);
    }
    found.push(...findForbiddenConfigKeys(entry, here));
  }
  return found;
}
