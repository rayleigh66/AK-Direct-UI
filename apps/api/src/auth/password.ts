import { randomInt, scrypt, timingSafeEqual } from 'node:crypto';

const SCRYPT_N = 16_384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const KEY_LENGTH = 64;
const MAX_MEMORY = 64 * 1024 * 1024;

/**
 * R08-Q02 password policy (P09-G09):
 * - MFA enabled/verified -> minimum 12 characters.
 * - MFA not enabled / not verified -> minimum 15 characters.
 * - 128-character maximum, at least three of upper/lower/digit/symbol.
 * - Rejects common/leaked passwords and placeholder words, keyboard/alphabet/
 *   digit sequences, repeated patterns, low-diversity strings, and anything
 *   containing the username, e-mail local part or product name.
 *
 * The strictest minimum (15) is the default when callers omit options so a
 * new code path cannot accidentally weaken the policy.
 */
export const PASSWORD_MIN_LENGTH_WITH_MFA = 12;
export const PASSWORD_MIN_LENGTH_WITHOUT_MFA = 15;
export const PASSWORD_MAX_LENGTH = 128;

const WEAK_SUBSTRINGS = [
  'password',
  'passw0rd',
  'p@ssw0rd',
  'changeme',
  'change-me',
  'change_me',
  'aoking',
  'letmein',
  'welcome',
  'qwerty',
  'iloveyou',
  'monkey',
  'dragon',
  'football',
  'sunshine',
  'princess',
  'admin123',
  '123456',
  'abc123',
  '000000',
  '111111',
  'default',
  'secret',
];

const PRODUCT_WORDS = ['aoking', 'aokingdirect', 'aoking-direct', 'aoking_direct', 'akdirect'];

// Keyboard rows, alphabet and digits. A 4-character forward/backward run is
// treated as a predictable sequence.
const SEQUENCE_ROWS = [
  'abcdefghijklmnopqrstuvwxyz',
  '0123456789',
  'qwertyuiop',
  'asdfghjkl',
  'zxcvbnm',
];

export interface PasswordPolicyOptions {
  /** True only when the account has a verified/active second factor. */
  mfaEnabled?: boolean;
  /** Optional e-mail address whose local part must not appear in the password. */
  email?: string;
}

export interface PasswordPolicyResult {
  valid: boolean;
  error?: string;
  /** Minimum length applied to the password (12 with MFA, 15 without). */
  requiredMinLength: number;
}

function scryptAsync(password: string, salt: Buffer, keyLength: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(
      password,
      salt,
      keyLength,
      { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P, maxmem: MAX_MEMORY },
      (error, derivedKey) => {
        if (error) reject(error);
        else resolve(derivedKey);
      }
    );
  });
}

export async function hashPassword(password: string): Promise<string> {
  const salt = Buffer.from(
    Array.from({ length: 16 }, () => randomInt(0, 256))
  );
  const derivedKey = await scryptAsync(password, salt, KEY_LENGTH);
  return [
    'scrypt',
    SCRYPT_N,
    SCRYPT_R,
    SCRYPT_P,
    salt.toString('base64'),
    derivedKey.toString('base64'),
  ].join('$');
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  try {
    const [algorithm, nRaw, rRaw, pRaw, saltRaw, hashRaw] = stored.split('$');
    if (algorithm !== 'scrypt' || !saltRaw || !hashRaw) return false;
    if (Number(nRaw) !== SCRYPT_N || Number(rRaw) !== SCRYPT_R || Number(pRaw) !== SCRYPT_P) {
      return false;
    }
    const salt = Buffer.from(saltRaw, 'base64');
    const expected = Buffer.from(hashRaw, 'base64');
    if (expected.length !== KEY_LENGTH) return false;
    const actual = await scryptAsync(password, salt, expected.length);
    return timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

function hasSequentialRun(lower: string): boolean {
  for (const row of SEQUENCE_ROWS) {
    for (let start = 0; start + 4 <= row.length; start += 1) {
      const forward = row.slice(start, start + 4);
      const backward = [...forward].reverse().join('');
      if (lower.includes(forward) || lower.includes(backward)) return true;
    }
  }
  return false;
}

function hasRepeatedPattern(lower: string): boolean {
  if (/(.)\1{3,}/.test(lower)) return true;
  // 'abcabcabc', 'ababab', '123123123' style repetition.
  if (/(.{2,4})\1{2,}/.test(lower)) return true;
  return false;
}

function identityFragments(username: string | undefined, email: string | undefined): string[] {
  const fragments: string[] = [];
  const candidates = [username, email].filter(
    (value): value is string => typeof value === 'string' && value.trim().length > 0
  );
  for (const candidate of candidates) {
    const trimmed = candidate.trim().toLowerCase();
    if (trimmed.length >= 3) fragments.push(trimmed);
    const local = trimmed.split('@')[0];
    if (local && local.length >= 3) fragments.push(local);
    // "admin.one" -> also reject "adminone" style without separators.
    const compact = trimmed.replace(/[^a-z0-9]/g, '');
    if (compact.length >= 3) fragments.push(compact);
  }
  return [...new Set(fragments)];
}

export function validatePasswordPolicy(
  password: string,
  username?: string,
  options: PasswordPolicyOptions = {}
): PasswordPolicyResult {
  const mfaEnabled = options.mfaEnabled === true;
  const requiredMinLength = mfaEnabled
    ? PASSWORD_MIN_LENGTH_WITH_MFA
    : PASSWORD_MIN_LENGTH_WITHOUT_MFA;

  if (typeof password !== 'string' || password.length === 0) {
    return { valid: false, error: 'Password is required.', requiredMinLength };
  }
  if (password.trim().length === 0) {
    return { valid: false, error: 'Password must not be only whitespace.', requiredMinLength };
  }
  if (password.length < requiredMinLength) {
    return {
      valid: false,
      error: mfaEnabled
        ? `Password must be at least ${requiredMinLength} characters when two-factor authentication is enabled.`
        : `Password must be at least ${requiredMinLength} characters when two-factor authentication is not enabled.`,
      requiredMinLength,
    };
  }
  if (password.length > PASSWORD_MAX_LENGTH) {
    return {
      valid: false,
      error: `Password must be at most ${PASSWORD_MAX_LENGTH} characters.`,
      requiredMinLength,
    };
  }

  const classes = [
    /[A-Z]/.test(password),
    /[a-z]/.test(password),
    /[0-9]/.test(password),
    /[^A-Za-z0-9]/.test(password),
  ].filter(Boolean).length;
  if (classes < 3) {
    return {
      valid: false,
      error: 'Password must contain at least three of: uppercase letters, lowercase letters, numbers and symbols.',
      requiredMinLength,
    };
  }

  const lower = password.toLowerCase();
  if (new Set(password).size < 6) {
    return {
      valid: false,
      error: 'Password is too repetitive; use at least six distinct characters.',
      requiredMinLength,
    };
  }
  if (hasRepeatedPattern(lower)) {
    return {
      valid: false,
      error: 'Password must not contain repeated characters or repeated patterns.',
      requiredMinLength,
    };
  }
  if (hasSequentialRun(lower)) {
    return {
      valid: false,
      error: 'Password must not contain keyboard, alphabet or digit sequences.',
      requiredMinLength,
    };
  }
  for (const weak of [...WEAK_SUBSTRINGS, ...PRODUCT_WORDS]) {
    if (lower.includes(weak)) {
      return {
        valid: false,
        error: 'Password contains a common or placeholder word; choose a less predictable password.',
        requiredMinLength,
      };
    }
  }
  const fragments = identityFragments(username, options.email);
  if (fragments.length > 0) {
    const compactPassword = lower.replace(/[^a-z0-9]/g, '');
    for (const fragment of fragments) {
      if (lower.includes(fragment) || compactPassword.includes(fragment)) {
        return {
          valid: false,
          error: 'Password must not contain the username or e-mail address.',
          requiredMinLength,
        };
      }
    }
  }

  return { valid: true, requiredMinLength };
}

const INITIAL_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%&*';

/**
 * Cryptographically secure one-time initial password; never persisted in
 * plaintext. 16 characters satisfy the 15-character non-MFA minimum, and the
 * generator re-rolls until the policy accepts it.
 */
export function generateInitialPassword(length = 16): string {
  const effectiveLength = Math.max(16, length);
  for (;;) {
    let password = '';
    for (let i = 0; i < effectiveLength; i++) {
      password += INITIAL_ALPHABET[randomInt(0, INITIAL_ALPHABET.length)];
    }
    if (
      /[A-Z]/.test(password) &&
      /[a-z]/.test(password) &&
      /[0-9]/.test(password) &&
      /[^A-Za-z0-9]/.test(password) &&
      validatePasswordPolicy(password, undefined, { mfaEnabled: false }).valid
    ) {
      return password;
    }
  }
}
