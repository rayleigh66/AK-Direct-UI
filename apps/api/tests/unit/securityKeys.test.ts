import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  SECURITY_ENCRYPTION_KEY_ENV,
  SECURITY_KEY_BYTES,
  SECURITY_KEY_PURPOSES,
  SecurityKeyError,
  deriveSecuritySubkey,
  loadSecurityEncryptionKey,
  parseSecurityEncryptionKey,
  resolveSecurityEncryptionKey,
  sha256Hex,
  signSecurityPayload,
  verifySecuritySignature,
} from '../../src/security/keys.js';

const FIXED_HEX = '00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff';
const FIXED_BYTES = Buffer.from(FIXED_HEX, 'hex');
const FIXED_BASE64 = FIXED_BYTES.toString('base64');
const FIXED_BASE64_URL = FIXED_BYTES.toString('base64url');

describe('security key loading (SECURITY_ENCRYPTION_KEY)', () => {
  it('parses the same 32-byte key from hex, base64, base64url and whitespace-wrapped input', () => {
    expect(parseSecurityEncryptionKey(FIXED_HEX)).toEqual(FIXED_BYTES);
    expect(parseSecurityEncryptionKey(FIXED_HEX.toUpperCase())).toEqual(FIXED_BYTES);
    expect(parseSecurityEncryptionKey(FIXED_BASE64)).toEqual(FIXED_BYTES);
    expect(parseSecurityEncryptionKey(FIXED_BASE64_URL)).toEqual(FIXED_BYTES);
    expect(parseSecurityEncryptionKey(`  ${FIXED_BASE64}\n`)).toEqual(FIXED_BYTES);
    // Unpadded base64 (43 characters for 32 bytes) is accepted.
    expect(parseSecurityEncryptionKey(FIXED_BASE64.replace(/=+$/, ''))).toEqual(FIXED_BYTES);
    expect(FIXED_BYTES).toHaveLength(SECURITY_KEY_BYTES);
  });

  it('requires an explicitly injected environment key and never invents a default', () => {
    expect(() => loadSecurityEncryptionKey({})).toThrow(SecurityKeyError);
    expect(() => loadSecurityEncryptionKey({})).toThrow(
      new RegExp(`${SECURITY_ENCRYPTION_KEY_ENV} is required`)
    );
    expect(() => loadSecurityEncryptionKey({ [SECURITY_ENCRYPTION_KEY_ENV]: '   ' })).toThrow(
      /required/
    );
    const loaded = loadSecurityEncryptionKey({ [SECURITY_ENCRYPTION_KEY_ENV]: FIXED_BASE64 });
    expect(loaded).toEqual(FIXED_BYTES);
    // A different random key produces different material every time it is injected.
    const random = randomBytes(32);
    expect(loadSecurityEncryptionKey({ [SECURITY_ENCRYPTION_KEY_ENV]: random.toString('base64') })).toEqual(
      random
    );
  });

  it('rejects missing, short, raw-passphrase, malformed and low-entropy keys without echoing them', () => {
    const cases: Array<[string, RegExp]> = [
      ['short-secret', /32 bytes|base64|entropy/],
      ['a'.repeat(32), /32 bytes|base64|entropy/],
      ['correct horse battery staple', /32 bytes|base64|entropy/],
      ['not base64 !!!', /32 bytes|base64|entropy/],
      ['A'.repeat(44), /32 bytes|base64|entropy/],
      [Buffer.alloc(32).toString('base64'), /entropy/],
      ['0'.repeat(64), /entropy/],
      ['ff'.repeat(32), /entropy/],
      ['abc', /32 bytes|base64|entropy/],
    ];
    for (const [raw, pattern] of cases) {
      let message = '';
      try {
        parseSecurityEncryptionKey(raw);
      } catch (error) {
        expect(error).toBeInstanceOf(SecurityKeyError);
        message = (error as Error).message;
      }
      expect(message).toMatch(pattern);
      expect(message).not.toContain(raw);
      expect(message).not.toContain('short-secret');
    }
    expect(() => parseSecurityEncryptionKey(undefined as unknown as string)).toThrow(SecurityKeyError);
    expect(() => loadSecurityEncryptionKey({ [SECURITY_ENCRYPTION_KEY_ENV]: 'too-short' })).toThrow(
      new RegExp(`${SECURITY_ENCRYPTION_KEY_ENV} is invalid`)
    );
  });

  it('resolves only explicitly supplied key material', () => {
    expect(resolveSecurityEncryptionKey(FIXED_BYTES)).toEqual(FIXED_BYTES);
    expect(resolveSecurityEncryptionKey(FIXED_BASE64)).toEqual(FIXED_BYTES);
    expect(() => resolveSecurityEncryptionKey(Buffer.alloc(16, 7))).toThrow(/32 bytes/);
    expect(() => resolveSecurityEncryptionKey(undefined as unknown as Buffer)).toThrow(SecurityKeyError);
    expect(() => resolveSecurityEncryptionKey(123 as unknown as Buffer)).toThrow(SecurityKeyError);
  });
});

describe('HKDF purpose separation, HMAC signing and token hashing', () => {
  it('derives stable, purpose-separated 32-byte subkeys without exposing the master key', () => {
    const master = randomBytes(32);
    const mfa = deriveSecuritySubkey(master, SECURITY_KEY_PURPOSES.MFA_SECRET_ENCRYPTION);
    const stepUp = deriveSecuritySubkey(master, SECURITY_KEY_PURPOSES.STEP_UP_SIGNING);
    const config = deriveSecuritySubkey(master, SECURITY_KEY_PURPOSES.CONFIG_SIGNING);
    expect(mfa).toHaveLength(32);
    expect(deriveSecuritySubkey(master, SECURITY_KEY_PURPOSES.MFA_SECRET_ENCRYPTION)).toEqual(mfa);
    expect(mfa.equals(stepUp)).toBe(false);
    expect(stepUp.equals(config)).toBe(false);
    expect(mfa.equals(master)).toBe(false);
    const otherMaster = randomBytes(32);
    expect(deriveSecuritySubkey(otherMaster, SECURITY_KEY_PURPOSES.MFA_SECRET_ENCRYPTION).equals(mfa)).toBe(
      false
    );
    expect(() => deriveSecuritySubkey(master, '')).toThrow(SecurityKeyError);
    expect(() => deriveSecuritySubkey(master, 'x'.repeat(129))).toThrow(SecurityKeyError);
  });

  it('signs and verifies payloads per purpose and rejects tampering, wrong purpose or wrong key', () => {
    const key = randomBytes(32);
    const payload = 'aoking:config:v1:{"version":"1.0.0"}';
    const signature = signSecurityPayload(payload, key, SECURITY_KEY_PURPOSES.CONFIG_SIGNING);
    expect(signature).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(signSecurityPayload(payload, key, SECURITY_KEY_PURPOSES.CONFIG_SIGNING)).toBe(signature);
    expect(verifySecuritySignature(payload, signature, key, SECURITY_KEY_PURPOSES.CONFIG_SIGNING)).toBe(true);
    expect(verifySecuritySignature(`${payload}!`, signature, key, SECURITY_KEY_PURPOSES.CONFIG_SIGNING)).toBe(
      false
    );
    expect(verifySecuritySignature(payload, signature, key, SECURITY_KEY_PURPOSES.STEP_UP_SIGNING)).toBe(false);
    expect(verifySecuritySignature(payload, signature, randomBytes(32), SECURITY_KEY_PURPOSES.CONFIG_SIGNING)).toBe(
      false
    );
    const lastChar = signature.slice(-1);
    const tamperedSignature = `${signature.slice(0, -1)}${lastChar === 'A' ? 'B' : 'A'}`;
    expect(tamperedSignature).not.toBe(signature);
    expect(verifySecuritySignature(payload, tamperedSignature, key, SECURITY_KEY_PURPOSES.CONFIG_SIGNING)).toBe(
      false
    );
    expect(verifySecuritySignature(payload, 'short', key, SECURITY_KEY_PURPOSES.CONFIG_SIGNING)).toBe(false);
    expect(verifySecuritySignature(payload, undefined as unknown as string, key, SECURITY_KEY_PURPOSES.CONFIG_SIGNING)).toBe(
      false
    );
    // Signing accepts Buffer payloads too.
    const bufferPayload = Buffer.from(payload, 'utf8');
    expect(verifySecuritySignature(bufferPayload, signature, key, SECURITY_KEY_PURPOSES.CONFIG_SIGNING)).toBe(
      true
    );
  });

  it('hashes tokens with SHA-256 hex', () => {
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(sha256Hex(Buffer.from('abc', 'utf8'))).toBe(sha256Hex('abc'));
    expect(sha256Hex('')).toHaveLength(64);
  });
});
