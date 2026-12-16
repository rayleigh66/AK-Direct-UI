import { randomBytes, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { SecurityKeyError } from '../../src/security/keys.js';
import {
  MFA_SECRET_PAYLOAD_VERSION,
  MfaSecretError,
  decryptMfaSecret,
  encryptMfaSecret,
  mfaSecretAad,
} from '../../src/security/mfaSecret.js';
import { generateTotp, generateTotpSecret, verifyTotp } from '../../src/security/totp.js';

const key = () => randomBytes(32);
const USER_A = '11111111-1111-4111-8111-111111111111';
const USER_B = '22222222-2222-4222-8222-222222222222';

describe('AES-256-GCM MFA secret envelope', () => {
  it('round-trips a TOTP secret with account-bound AAD and a fresh IV per encryption', () => {
    const encryptionKey = key();
    const secret = generateTotpSecret();
    const aad = mfaSecretAad(USER_A);
    const first = encryptMfaSecret(secret, encryptionKey, { aad });
    const second = encryptMfaSecret(secret, encryptionKey, { aad });
    expect(first.startsWith(`${MFA_SECRET_PAYLOAD_VERSION}.`)).toBe(true);
    expect(first.split('.')).toHaveLength(3);
    expect(first).not.toBe(second);
    expect(first).not.toContain(secret);
    expect(decryptMfaSecret(first, encryptionKey, { aad })).toBe(secret);
    expect(decryptMfaSecret(second, encryptionKey, { aad })).toBe(secret);
  });

  it('supports an encrypted-secret round trip into TOTP verification', () => {
    const encryptionKey = key();
    const secret = generateTotpSecret();
    const stored = encryptMfaSecret(secret, encryptionKey, { aad: mfaSecretAad(USER_A) });
    const decrypted = decryptMfaSecret(stored, encryptionKey, { aad: mfaSecretAad(USER_A) });
    const now = 1_700_000_000_000;
    const code = generateTotp(decrypted, { now });
    expect(verifyTotp(decrypted, code, { now })).toMatchObject({ valid: true });
    expect(verifyTotp(secret, code, { now })).toMatchObject({ valid: true });
  });

  it('binds ciphertext to the account AAD so secrets cannot be swapped between accounts', () => {
    const encryptionKey = key();
    const secret = generateTotpSecret();
    const stored = encryptMfaSecret(secret, encryptionKey, { aad: mfaSecretAad(USER_A) });
    expect(() =>
      decryptMfaSecret(stored, encryptionKey, { aad: mfaSecretAad(USER_B) })
    ).toThrow(MfaSecretError);
    expect(() =>
      decryptMfaSecret(stored, encryptionKey, { aad: 'some-other-context' })
    ).toThrow(/could not be decrypted/);
    // Different accounts get different AAD strings.
    expect(mfaSecretAad(USER_A)).not.toBe(mfaSecretAad(USER_B));
    expect(mfaSecretAad(USER_A)).toContain(USER_A);
  });

  it('rejects tampering of IV, ciphertext and authentication tag without leaking details', () => {
    const encryptionKey = key();
    const secret = generateTotpSecret();
    const aad = mfaSecretAad(USER_A);
    const stored = encryptMfaSecret(secret, encryptionKey, { aad });
    const [version, ivPart, dataPart] = stored.split('.');
    const data = Buffer.from(dataPart, 'base64url');

    const flip = (input: Buffer, index: number): Buffer => {
      const copy = Buffer.from(input);
      copy[index] ^= 0x01;
      return copy;
    };
    const tamperedIv = Buffer.from(ivPart, 'base64url');
    tamperedIv[0] ^= 0x01;

    const variants = [
      `${version}.${tamperedIv.toString('base64url')}.${dataPart}`,
      `${version}.${ivPart}.${flip(data, 0).toString('base64url')}`,
      `${version}.${ivPart}.${flip(data, data.length - 1).toString('base64url')}`,
      `${version}.${ivPart}.${flip(data, Math.floor(data.length / 2)).toString('base64url')}`,
    ];
    for (const variant of variants) {
      let thrown: unknown;
      try {
        decryptMfaSecret(variant, encryptionKey, { aad });
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(MfaSecretError);
      const message = (thrown as Error).message;
      expect(message).toMatch(/could not be decrypted|malformed/);
      expect(message).not.toContain(secret);
      expect(message).not.toContain(encryptionKey.toString('base64'));
    }
  });

  it('rejects a different key and malformed/tampered envelopes', () => {
    const encryptionKey = key();
    const secret = generateTotpSecret();
    const aad = mfaSecretAad(USER_A);
    const stored = encryptMfaSecret(secret, encryptionKey, { aad });
    expect(() => decryptMfaSecret(stored, key(), { aad })).toThrow(/could not be decrypted/);

    const malformed = [
      '',
      'not-a-payload',
      'v1.only-two-parts',
      `v2.${stored.split('.')[1]}.${stored.split('.')[2]}`,
      `v1.!!!.${stored.split('.')[2]}`,
      `v1.${stored.split('.')[1]}.!!!`,
      `v1.${stored.split('.')[1]}.${Buffer.alloc(8).toString('base64url')}`,
      `${stored}.extra`,
      `v1.${'A'.repeat(16)}.${'A'.repeat(20)}`,
    ];
    for (const payload of malformed) {
      expect(() => decryptMfaSecret(payload, encryptionKey, { aad })).toThrow(MfaSecretError);
    }
    expect(() => decryptMfaSecret(undefined as unknown as string, encryptionKey, { aad })).toThrow(
      MfaSecretError
    );
  });

  it('validates secret, AAD context and key material', () => {
    const encryptionKey = key();
    const aad = mfaSecretAad(USER_A);
    expect(() => encryptMfaSecret('', encryptionKey, { aad })).toThrow(MfaSecretError);
    expect(() => encryptMfaSecret('x'.repeat(4097), encryptionKey, { aad })).toThrow(MfaSecretError);
    expect(() => encryptMfaSecret('secret', encryptionKey, { aad: '' })).toThrow(MfaSecretError);
    expect(() => encryptMfaSecret('secret', encryptionKey, { aad: 'bad\ncontext' })).toThrow(
      MfaSecretError
    );
    expect(() => encryptMfaSecret('secret', encryptionKey, undefined as unknown as { aad: string })).toThrow(
      MfaSecretError
    );
    expect(() => encryptMfaSecret('secret', Buffer.alloc(16, 3), { aad })).toThrow(SecurityKeyError);
    expect(() => decryptMfaSecret('v1.x.y', Buffer.alloc(16, 3), { aad })).toThrow(SecurityKeyError);
    expect(() => mfaSecretAad('')).toThrow(MfaSecretError);
    expect(() => mfaSecretAad('bad id')).toThrow(MfaSecretError);
    expect(() => mfaSecretAad(randomUUID())).not.toThrow();
  });

  it('produces a fresh nonce so identical secrets never produce identical ciphertext', () => {
    const encryptionKey = key();
    const aad = mfaSecretAad(USER_A);
    const ciphertexts = new Set(
      Array.from({ length: 8 }, () => encryptMfaSecret('JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP', encryptionKey, { aad }))
    );
    expect(ciphertexts.size).toBe(8);
  });
});
