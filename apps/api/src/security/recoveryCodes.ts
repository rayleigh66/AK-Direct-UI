import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import {
  SECURITY_KEY_PURPOSES,
  deriveSecuritySubkey,
  type SecurityKeyInput,
} from './keys.js';

/**
 * One-time TOTP recovery codes (R08-Q05, AT41), aligned with migration 011's
 * `mfa_recovery_codes` table.
 *
 * - 16 symbols from a 32-symbol unambiguous alphabet (80 bits of entropy),
 *   displayed as `XXXX-XXXX-XXXX-XXXX`.
 * - Stored only as a keyed HMAC-SHA256 hash (64 lowercase hex characters),
 *   matching `mfa_recovery_codes.code_hash ~ '^[a-f0-9]{64}$'`. The HMAC key is
 *   derived from the explicitly injected `SECURITY_ENCRYPTION_KEY`; a database
 *   leak alone does not allow offline guessing. Plaintext codes are never
 *   persisted or logged.
 * - Consumption is a compare-and-swap on `code_hash`:
 *
 *     UPDATE mfa_recovery_codes
 *        SET used_at = $2, used_ip_hash = $3
 *      WHERE code_hash = $1 AND used_at IS NULL AND revoked_at IS NULL
 *     RETURNING id
 *
 *   `consumeRecoveryCode` performs lookup + CAS through a tiny store interface;
 *   the P09 DB layer implements it inside the login/reset transaction (with
 *   `SELECT ... FOR UPDATE` or a single conditional UPDATE). Two concurrent
 *   requests with the same code can never both observe `consumed`.
 */

export const RECOVERY_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const RECOVERY_CODE_LENGTH = 16;
export const RECOVERY_CODE_GROUP_SIZE = 4;
export const DEFAULT_RECOVERY_CODE_COUNT = 10;
export const MAX_RECOVERY_CODE_COUNT = 20;
export const RECOVERY_CODE_HASH_PATTERN = /^[a-f0-9]{64}$/;

const RECOVERY_CODE_PATTERN = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{16}$/;
const HASH_CONTEXT = 'aoking:recovery-code:v1:';

export class RecoveryCodeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RecoveryCodeError';
  }
}

export interface RecoveryCodeLookup {
  id: string;
  usedAt?: Date | string | null;
  revokedAt?: Date | string | null;
}

/**
 * Storage adapter for `mfa_recovery_codes`. `markUsedByHash` MUST be an atomic
 * conditional update that returns true only for the single winner.
 */
export interface RecoveryCodeConsumptionStore {
  /** Returns the row for this hash (used, revoked or unused), or null. */
  findByHash(codeHash: string): Promise<RecoveryCodeLookup | null> | RecoveryCodeLookup | null;
  /** Atomically mark unused + non-revoked row used; true iff this call won. */
  markUsedByHash(codeHash: string, usedAt: Date): Promise<boolean> | boolean;
}

export interface ConsumeRecoveryCodeInput {
  code: string;
  /** Explicit key material; never read implicitly from the environment. */
  key: SecurityKeyInput;
  store: RecoveryCodeConsumptionStore;
  now?: Date;
}

export type RecoveryCodeConsumptionResult =
  | { status: 'consumed'; id: string }
  | { status: 'already_used'; id: string }
  | { status: 'revoked'; id: string }
  | { status: 'invalid' };

function formatRecoveryCode(normalized: string): string {
  const groups: string[] = [];
  for (let index = 0; index < normalized.length; index += RECOVERY_CODE_GROUP_SIZE) {
    groups.push(normalized.slice(index, index + RECOVERY_CODE_GROUP_SIZE));
  }
  return groups.join('-');
}

/**
 * Normalizes user input (case, spaces, hyphens) to the canonical 16-symbol
 * form, or returns null if it cannot be a valid recovery code. Ambiguous
 * characters (0/O/1/I) are rejected rather than auto-corrected.
 */
export function normalizeRecoveryCode(input: string): string | null {
  if (typeof input !== 'string') return null;
  const compact = input.replace(/[\s-]+/g, '').toUpperCase();
  if (!RECOVERY_CODE_PATTERN.test(compact)) return null;
  return compact;
}

export function isValidRecoveryCodeFormat(input: string): boolean {
  return normalizeRecoveryCode(input) !== null;
}

/** Generates `count` unique plaintext recovery codes (formatted for display). */
export function generateRecoveryCodes(count: number = DEFAULT_RECOVERY_CODE_COUNT): string[] {
  if (!Number.isInteger(count) || count < 1 || count > MAX_RECOVERY_CODE_COUNT) {
    throw new RangeError(
      `Recovery code count must be an integer between 1 and ${MAX_RECOVERY_CODE_COUNT}.`
    );
  }
  const seen = new Set<string>();
  const codes: string[] = [];
  while (codes.length < count) {
    let raw = '';
    for (let index = 0; index < RECOVERY_CODE_LENGTH; index += 1) {
      raw += RECOVERY_CODE_ALPHABET[randomInt(0, RECOVERY_CODE_ALPHABET.length)];
    }
    if (seen.has(raw)) continue;
    seen.add(raw);
    codes.push(formatRecoveryCode(raw));
  }
  return codes;
}

function recoveryHmacKey(key: SecurityKeyInput): Buffer {
  return deriveSecuritySubkey(key, SECURITY_KEY_PURPOSES.RECOVERY_CODE_HASH);
}

function computeRecoveryCodeHash(normalized: string, key: SecurityKeyInput): string {
  return createHmac('sha256', recoveryHmacKey(key)).update(HASH_CONTEXT + normalized, 'utf8').digest('hex');
}

/**
 * Computes the 64-hex `mfa_recovery_codes.code_hash` value for a presented
 * code, or null when the code is not in the canonical 16-symbol format.
 */
export function recoveryCodeHash(code: string, key: SecurityKeyInput): string | null {
  const normalized = normalizeRecoveryCode(code);
  if (!normalized) return null;
  return computeRecoveryCodeHash(normalized, key);
}

/** Like `recoveryCodeHash` but throws `RecoveryCodeError` on invalid format. */
export function hashRecoveryCode(code: string, key: SecurityKeyInput): string {
  const hash = recoveryCodeHash(code, key);
  if (!hash) throw new RecoveryCodeError('Invalid recovery code format.');
  return hash;
}

/** Hashes a batch of plaintext recovery codes. */
export function hashRecoveryCodes(codes: readonly string[], key: SecurityKeyInput): string[] {
  if (!Array.isArray(codes) || codes.length < 1 || codes.length > MAX_RECOVERY_CODE_COUNT * 5) {
    throw new RecoveryCodeError('A bounded list of recovery codes is required.');
  }
  return codes.map(code => hashRecoveryCode(code, key));
}

/** Constant-time comparison of a presented code against a stored 64-hex hash. */
export function verifyRecoveryCode(code: string, storedHash: string, key: SecurityKeyInput): boolean {
  if (typeof storedHash !== 'string' || !RECOVERY_CODE_HASH_PATTERN.test(storedHash)) return false;
  const actual = recoveryCodeHash(code, key);
  if (!actual) return false;
  return timingSafeEqual(Buffer.from(actual, 'hex'), Buffer.from(storedHash, 'hex'));
}

/** True when a stored 64-hex hash matches the presented code. */
export function isRecoveryCodeHashMatch(code: string, storedHash: string, key: SecurityKeyInput): boolean {
  return verifyRecoveryCode(code, storedHash, key);
}

function isTimestampSet(value: Date | string | null | undefined): boolean {
  return value !== null && value !== undefined;
}

/**
 * Verifies and atomically consumes a one-time recovery code through the
 * supplied store. A code for another key/account cannot match because the
 * lookup is by the keyed hash; a used or revoked row never reaches `markUsedByHash`.
 */
export async function consumeRecoveryCode(
  input: ConsumeRecoveryCodeInput
): Promise<RecoveryCodeConsumptionResult> {
  const codeHash = recoveryCodeHash(input.code, input.key);
  if (!codeHash) return { status: 'invalid' };
  const row = await input.store.findByHash(codeHash);
  if (!row) return { status: 'invalid' };
  if (isTimestampSet(row.revokedAt)) return { status: 'revoked', id: row.id };
  if (isTimestampSet(row.usedAt)) return { status: 'already_used', id: row.id };
  const usedAt = input.now ?? new Date();
  const won = await input.store.markUsedByHash(codeHash, usedAt);
  if (!won) return { status: 'already_used', id: row.id };
  return { status: 'consumed', id: row.id };
}
