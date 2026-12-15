import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_RECOVERY_CODE_COUNT,
  MAX_RECOVERY_CODE_COUNT,
  RECOVERY_CODE_ALPHABET,
  RECOVERY_CODE_HASH_PATTERN,
  RecoveryCodeError,
  consumeRecoveryCode,
  generateRecoveryCodes,
  hashRecoveryCode,
  hashRecoveryCodes,
  isValidRecoveryCodeFormat,
  normalizeRecoveryCode,
  recoveryCodeHash,
  verifyRecoveryCode,
  type RecoveryCodeConsumptionStore,
  type RecoveryCodeLookup,
} from '../../src/security/recoveryCodes.js';

const key = () => randomBytes(32);

interface MemoryStore extends RecoveryCodeConsumptionStore {
  rows: Map<string, RecoveryCodeLookup & { usedAt: Date | null; revokedAt: Date | null }>;
  markCalls: number;
}

function memoryStore(): MemoryStore {
  const rows = new Map<string, RecoveryCodeLookup & { usedAt: Date | null; revokedAt: Date | null }>();
  const store: MemoryStore = {
    rows,
    markCalls: 0,
    findByHash(codeHash) {
      const row = rows.get(codeHash);
      return row ? { ...row } : null;
    },
    markUsedByHash(codeHash, usedAt) {
      store.markCalls += 1;
      const row = rows.get(codeHash);
      // Atomic compare-and-swap: check + set with no await in between. The SQL
      // implementation is UPDATE ... WHERE used_at IS NULL AND revoked_at IS NULL.
      if (!row || row.usedAt !== null || row.revokedAt !== null) return false;
      row.usedAt = usedAt;
      return true;
    },
  };
  return store;
}

describe('recovery code generation and normalization (mfa_recovery_codes.code_hash)', () => {
  it('generates 10 unique 16-symbol codes from an unambiguous alphabet in XXXX-XXXX-XXXX-XXXX form', () => {
    expect(DEFAULT_RECOVERY_CODE_COUNT).toBe(10);
    const codes = generateRecoveryCodes();
    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(10);
    expect(RECOVERY_CODE_ALPHABET).toHaveLength(32);
    for (const ambiguous of ['0', 'O', '1', 'I']) {
      expect(RECOVERY_CODE_ALPHABET).not.toContain(ambiguous);
    }
    for (const code of codes) {
      expect(code).toMatch(
        /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}-[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}-[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}-[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}$/
      );
      expect(normalizeRecoveryCode(code)).toBe(code.replace(/-/g, ''));
    }
    expect(generateRecoveryCodes(1)).toHaveLength(1);
    expect(generateRecoveryCodes(MAX_RECOVERY_CODE_COUNT)).toHaveLength(MAX_RECOVERY_CODE_COUNT);
    expect(() => generateRecoveryCodes(0)).toThrow(RangeError);
    expect(() => generateRecoveryCodes(MAX_RECOVERY_CODE_COUNT + 1)).toThrow(RangeError);
    expect(() => generateRecoveryCodes(1.5)).toThrow(RangeError);
  });

  it('normalizes case, spaces and hyphens and rejects ambiguous characters', () => {
    const canonical = 'ABCDEFGHJKMNPQRS';
    expect(normalizeRecoveryCode('abcd-efgh-jkmn-pqrs')).toBe(canonical);
    expect(normalizeRecoveryCode('  ABCD EFGH JKMN PQRS  ')).toBe(canonical);
    expect(normalizeRecoveryCode(canonical)).toBe(canonical);
    expect(normalizeRecoveryCode('ABCD-EFGH-JKMN-PQRS')).toBe(canonical);
    expect(isValidRecoveryCodeFormat('ABCD-EFGH-JKMN-PQRS')).toBe(true);

    // 0/O/1/I are not part of the alphabet and are rejected, not auto-corrected.
    for (const bad of ['ABCD-EFGH-JKMN-PQR0', 'ABCD-EFGH-JKMN-PQRO', 'ABCD-EFGH-JKMN-PQR1', 'ABCD-EFGH-JKMN-PQRI']) {
      expect(normalizeRecoveryCode(bad)).toBeNull();
      expect(isValidRecoveryCodeFormat(bad)).toBe(false);
    }
    for (const bad of ['', 'ABCD-EFGH-JKMN-PQR', 'ABCD-EFGH-JKMN-PQRSX', 'ABCD-EFGH-JKMN-PQR!', null, 123]) {
      expect(normalizeRecoveryCode(bad as unknown as string)).toBeNull();
    }
  });
});

describe('keyed HMAC recovery code hashing and verification', () => {
  it('produces the 64-hex code_hash required by mfa_recovery_codes and never stores plaintext', () => {
    const encryptionKey = key();
    const [code] = generateRecoveryCodes(1);
    const first = hashRecoveryCode(code, encryptionKey);
    const second = hashRecoveryCode(code, encryptionKey);
    expect(first).toMatch(RECOVERY_CODE_HASH_PATTERN);
    expect(first).toMatch(/^[a-f0-9]{64}$/);
    expect(first).toBe(second);
    expect(first).not.toContain(code);
    expect(first).not.toContain(code.replace(/-/g, ''));
    expect(recoveryCodeHash(code, encryptionKey)).toBe(first);
    expect(recoveryCodeHash('not-a-code', encryptionKey)).toBeNull();
    expect(() => hashRecoveryCode('not-a-code', encryptionKey)).toThrow(RecoveryCodeError);

    // A different server key gives a different hash for the same code, so a
    // stolen database row cannot be attacked offline without SECURITY_ENCRYPTION_KEY.
    const otherKeyHash = hashRecoveryCode(code, key());
    expect(otherKeyHash).not.toBe(first);
    expect(verifyRecoveryCode(code, first, encryptionKey)).toBe(true);
    expect(verifyRecoveryCode(code, first, key())).toBe(false);
    expect(verifyRecoveryCode(code, otherKeyHash, encryptionKey)).toBe(false);
  });

  it('verifies normalized variants in constant time and rejects malformed stored hashes', () => {
    const encryptionKey = key();
    const [code] = generateRecoveryCodes(1);
    const hash = hashRecoveryCode(code, encryptionKey);
    expect(verifyRecoveryCode(code.toLowerCase(), hash, encryptionKey)).toBe(true);
    expect(verifyRecoveryCode(code.replace(/-/g, ' '), hash, encryptionKey)).toBe(true);
    expect(verifyRecoveryCode(code.replace(/-/g, ''), hash, encryptionKey)).toBe(true);
    expect(verifyRecoveryCode(generateRecoveryCodes(1)[0], hash, encryptionKey)).toBe(false);
    for (const malformed of ['', 'plaintext', 'A'.repeat(64), hash.toUpperCase(), `${hash}0`, 'not-a-hash']) {
      expect(verifyRecoveryCode(code, malformed, encryptionKey)).toBe(false);
    }
    expect(verifyRecoveryCode('not-a-code', hash, encryptionKey)).toBe(false);
  });

  it('hashes a batch of codes and validates the batch bounds', () => {
    const encryptionKey = key();
    const codes = generateRecoveryCodes(4);
    const hashes = hashRecoveryCodes(codes, encryptionKey);
    expect(hashes).toHaveLength(4);
    expect(new Set(hashes).size).toBe(4);
    hashes.forEach((hash, index) => {
      expect(hash).toMatch(RECOVERY_CODE_HASH_PATTERN);
      expect(verifyRecoveryCode(codes[index], hash, encryptionKey)).toBe(true);
    });
    expect(() => hashRecoveryCodes([], encryptionKey)).toThrow(RecoveryCodeError);
    expect(() =>
      hashRecoveryCodes(Array.from({ length: MAX_RECOVERY_CODE_COUNT * 5 + 1 }, () => codes[0]), encryptionKey)
    ).toThrow(RecoveryCodeError);
    expect(() => hashRecoveryCodes(['bad-code'], encryptionKey)).toThrow(RecoveryCodeError);
  });
});

describe('one-time recovery code consumption (compare-and-swap on code_hash)', () => {
  async function seed(count = 3): Promise<{
    codes: string[];
    hashes: string[];
    store: MemoryStore;
    encryptionKey: Buffer;
  }> {
    const encryptionKey = key();
    const codes = generateRecoveryCodes(count);
    const hashes = hashRecoveryCodes(codes, encryptionKey);
    const store = memoryStore();
    hashes.forEach((codeHash, index) => {
      store.rows.set(codeHash, {
        id: `code-${index + 1}`,
        usedAt: null,
        revokedAt: null,
      });
    });
    return { codes, hashes, store, encryptionKey };
  }

  it('consumes a valid unused code exactly once and records the consumption time', async () => {
    const { codes, hashes, store, encryptionKey } = await seed(2);
    const now = new Date('2026-12-15T12:00:00.000Z');
    const first = await consumeRecoveryCode({ code: codes[0], key: encryptionKey, store, now });
    expect(first).toEqual({ status: 'consumed', id: 'code-1' });
    expect(store.rows.get(hashes[0])?.usedAt).toEqual(now);
    expect(store.markCalls).toBe(1);

    // Replaying the same code reports already_used and never reaches markUsed.
    const replay = await consumeRecoveryCode({ code: codes[0], key: encryptionKey, store, now });
    expect(replay).toEqual({ status: 'already_used', id: 'code-1' });
    expect(store.markCalls).toBe(1);
    // Case/space variants of the consumed code are still the same hash.
    expect(
      await consumeRecoveryCode({ code: codes[0].toLowerCase().replace(/-/g, ' '), key: encryptionKey, store, now })
    ).toEqual({ status: 'already_used', id: 'code-1' });

    // The other code remains usable.
    expect(await consumeRecoveryCode({ code: codes[1], key: encryptionKey, store, now })).toEqual({
      status: 'consumed',
      id: 'code-2',
    });
    expect(store.markCalls).toBe(2);
  });

  it('routes unknown codes and codes from another key to invalid without any write', async () => {
    const { codes, store, encryptionKey } = await seed(2);
    expect(await consumeRecoveryCode({ code: 'not-a-code', key: encryptionKey, store })).toEqual({
      status: 'invalid',
    });
    expect(
      await consumeRecoveryCode({ code: generateRecoveryCodes(1)[0], key: encryptionKey, store })
    ).toEqual({ status: 'invalid' });
    // A code hashed under a different server key does not exist in this store.
    expect(await consumeRecoveryCode({ code: codes[0], key: key(), store })).toEqual({ status: 'invalid' });
    expect(store.markCalls).toBe(0);
  });

  it('refuses revoked rows and never calls markUsed for them', async () => {
    const { codes, hashes, store, encryptionKey } = await seed(1);
    store.rows.get(hashes[0])!.revokedAt = new Date();
    expect(await consumeRecoveryCode({ code: codes[0], key: encryptionKey, store })).toEqual({
      status: 'revoked',
      id: 'code-1',
    });
    expect(store.markCalls).toBe(0);
  });

  it('treats a lost compare-and-swap as already_used even when the local row looked unused', async () => {
    const { codes, hashes, store, encryptionKey } = await seed(1);
    // Simulate another transaction winning between our read and our CAS.
    const originalMarkUsed = store.markUsedByHash.bind(store);
    store.markUsedByHash = (codeHash, usedAt) => {
      originalMarkUsed(codeHash, usedAt);
      return false;
    };
    const result = await consumeRecoveryCode({ code: codes[0], key: encryptionKey, store });
    expect(result).toEqual({ status: 'already_used', id: 'code-1' });
    expect(store.rows.get(hashes[0])?.usedAt).not.toBeNull();
  });

  it('allows exactly one winner when several requests race for the same code', async () => {
    const { codes, hashes, store, encryptionKey } = await seed(2);
    const results = await Promise.all([
      consumeRecoveryCode({ code: codes[0], key: encryptionKey, store }),
      consumeRecoveryCode({ code: codes[0], key: encryptionKey, store }),
      consumeRecoveryCode({ code: codes[0], key: encryptionKey, store }),
    ]);
    const consumed = results.filter(result => result.status === 'consumed');
    const alreadyUsed = results.filter(result => result.status === 'already_used');
    expect(consumed).toHaveLength(1);
    expect(alreadyUsed).toHaveLength(2);
    expect(store.rows.get(hashes[0])?.usedAt).not.toBeNull();
    // Other codes are unaffected by the race.
    expect(store.rows.get(hashes[1])?.usedAt).toBeNull();
  });

  it('propagates store failures so the caller transaction can roll back', async () => {
    const { codes, store, encryptionKey } = await seed(1);
    store.markUsedByHash = () => {
      throw new Error('database write failed');
    };
    await expect(consumeRecoveryCode({ code: codes[0], key: encryptionKey, store })).rejects.toThrow(
      'database write failed'
    );
  });
});
