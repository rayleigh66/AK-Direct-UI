#!/usr/bin/env node
/**
 * Dependency-free RFC 6238 TOTP helper for QA / E2E scripts (P09).
 *
 * There is NO test bypass or fixed secret: the secret is the one returned
 * once by `POST /api/auth/mfa/enroll/start` for a real account after password
 * login, and the generated code goes through the same verification/replay
 * checks as a human authenticator app. Never print or commit a production
 * secret; these helpers are for synthetic test accounts only.
 *
 * CLI:
 *   node scripts/v1/totp.mjs --generate
 *   node scripts/v1/totp.mjs --secret BASE32 [--at <epochMs|ISO>] [--step N]
 *                            [--digits 6] [--period 30] [--json]
 *   node scripts/v1/totp.mjs --secret BASE32 --otpauth --issuer "AOKING Direct" --account a@b.c
 *
 * Module:
 *   import { generateTotpSecret, generateTotp, generateTotpAtStep, base32Encode, base32Decode } from './totp.mjs';
 */

import { createHmac, randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const BASE32_INDEX = Object.fromEntries([...BASE32_ALPHABET].map((char, index) => [char, index]));

export function base32Encode(bytes) {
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
  if (bits > 0) output += BASE32_ALPHABET[(buffer << (5 - bits)) & 31];
  return output;
}

export function base32Decode(input) {
  const normalized = String(input).trim().replace(/[\s-]+/g, '').toUpperCase().replace(/=+$/, '');
  if (!normalized) return Buffer.alloc(0);
  if ([1, 3, 6].includes(normalized.length % 8)) {
    throw new Error('Invalid base32 length.');
  }
  const bytes = [];
  let buffer = 0;
  let bits = 0;
  for (const char of normalized) {
    const index = BASE32_INDEX[char];
    if (index === undefined) throw new Error('Invalid base32 character.');
    buffer = (buffer << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bytes.push((buffer >>> (bits - 8)) & 0xff);
      bits -= 8;
      buffer &= (1 << bits) - 1;
    }
  }
  if (bits > 0 && buffer !== 0) throw new Error('Invalid base32 padding bits.');
  return Buffer.from(bytes);
}

/** Generates a fresh 160-bit base32 secret (same parameters as the API). */
export function generateTotpSecret(byteLength = 20) {
  return base32Encode(randomBytes(byteLength));
}

function resolveOptions(options = {}) {
  const digits = options.digits ?? 6;
  const periodSeconds = options.periodSeconds ?? 30;
  const algorithm = options.algorithm ?? 'sha1';
  if (!Number.isInteger(digits) || digits < 6 || digits > 8) throw new Error('digits must be 6..8');
  if (!Number.isInteger(periodSeconds) || periodSeconds < 15 || periodSeconds > 120) {
    throw new Error('periodSeconds must be 15..120');
  }
  if (!['sha1', 'sha256', 'sha512'].includes(algorithm)) throw new Error('algorithm must be sha1/sha256/sha512');
  return { digits, periodSeconds, algorithm };
}

export function totpTimeStep(nowMs = Date.now(), periodSeconds = 30) {
  return Math.floor(nowMs / 1000 / periodSeconds);
}

/** Computes the TOTP for an explicit time step. */
export function generateTotpAtStep(secret, timeStep, options = {}) {
  const { digits, algorithm } = resolveOptions(options);
  const key = base32Decode(secret);
  if (key.length < 16) throw new Error('TOTP secret must be at least 16 bytes.');
  if (!Number.isSafeInteger(timeStep) || timeStep < 0) throw new Error('timeStep must be >= 0');
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(timeStep));
  const digest = createHmac(algorithm, key).update(counter).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const binary =
    ((digest[offset] & 0x7f) << 24) |
    (digest[offset + 1] << 16) |
    (digest[offset + 2] << 8) |
    digest[offset + 3];
  return String(binary % 10 ** digits).padStart(digits, '0');
}

/**
 * Computes the TOTP at an instant. `at` accepts epoch ms, a Date, or an ISO
 * string; defaults to now. `step` overrides the time step for deterministic
 * fixtures (e.g. after the server consumed the current step, pass the next
 * step within the ±1 window).
 */
export function generateTotp(secret, options = {}) {
  const { digits, periodSeconds, algorithm } = resolveOptions(options);
  let step;
  if (options.step !== undefined) {
    step = options.step;
  } else {
    let ms = Date.now();
    if (options.at instanceof Date) ms = options.at.getTime();
    else if (typeof options.at === 'number') ms = options.at;
    else if (typeof options.at === 'string') {
      const trimmed = options.at.trim();
      // A numeric string is epoch milliseconds; anything else is ISO/date text.
      const parsed = /^\d+$/.test(trimmed) ? Number(trimmed) : Date.parse(trimmed);
      if (!Number.isFinite(parsed)) throw new Error('at must be epoch ms or an ISO timestamp.');
      ms = parsed;
    }
    step = totpTimeStep(ms, periodSeconds);
  }
  return generateTotpAtStep(secret, step, { digits, algorithm });
}

export function buildOtpAuthUri({ issuer, accountName, secret, digits, periodSeconds, algorithm }) {
  const resolved = resolveOptions({ digits, periodSeconds, algorithm });
  const normalizedSecret = base32Encode(base32Decode(secret));
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(accountName)}`;
  const query = [
    ['secret', normalizedSecret],
    ['issuer', issuer],
    ['algorithm', resolved.algorithm.toUpperCase()],
    ['digits', String(resolved.digits)],
    ['period', String(resolved.periodSeconds)],
  ]
    .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
    .join('&');
  return `otpauth://totp/${label}?${query}`;
}

function parseArgs(argv) {
  const args = {};
  for (let index = 0; index < argv.length; index += 1) {
    const raw = argv[index];
    if (!raw.startsWith('--')) continue;
    const key = raw.slice(2);
    if (key === 'generate' || key === 'help' || key === 'json' || key === 'otpauth') {
      args[key] = true;
      continue;
    }
    const value = argv[index + 1];
    if (value === undefined || value.startsWith('--')) throw new Error(`Missing value for --${key}`);
    args[key] = value;
    index += 1;
  }
  return args;
}

function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exit(2);
  }
  if (args.help || (!args.generate && !args.secret)) {
    console.error(
      [
        'Usage:',
        '  node scripts/v1/totp.mjs --generate [--json]',
        '  node scripts/v1/totp.mjs --secret BASE32 [--at <epochMs|ISO>] [--step N] [--digits 6] [--period 30] [--json]',
        '  node scripts/v1/totp.mjs --secret BASE32 --otpauth --issuer "AOKING Direct" --account user@example.test',
        '',
        'The secret must come from POST /api/auth/mfa/enroll/start for a real test account;',
        'this tool has no fixed secret or bypass and is only for synthetic test accounts.',
      ].join('\n')
    );
    process.exit(2);
  }
  try {
    if (args.generate) {
      const secret = generateTotpSecret(Number(args.bytes ?? 20));
      if (args.json) console.log(JSON.stringify({ secret }));
      else console.log(secret);
      return;
    }
    if (args.otpauth) {
      const uri = buildOtpAuthUri({
        issuer: args.issuer ?? 'AOKING Direct',
        accountName: args.account ?? '',
        secret: args.secret,
        digits: args.digits ? Number(args.digits) : undefined,
        periodSeconds: args.period ? Number(args.period) : undefined,
        algorithm: args.algorithm,
      });
      if (args.json) console.log(JSON.stringify({ otpauthUri: uri }));
      else console.log(uri);
      return;
    }
    const options = {
      digits: args.digits ? Number(args.digits) : undefined,
      periodSeconds: args.period ? Number(args.period) : undefined,
      algorithm: args.algorithm,
      at: args.at,
      step: args.step !== undefined ? Number(args.step) : undefined,
    };
    const code = generateTotp(args.secret, options);
    if (args.json) {
      console.log(
        JSON.stringify({
          code,
          step: options.step !== undefined ? options.step : totpTimeStep(
            args.at === undefined ? Date.now() : /^\d+$/.test(String(args.at)) ? Number(args.at) : Date.parse(args.at),
            options.periodSeconds ?? 30
          ),
          digits: options.digits ?? 6,
          periodSeconds: options.periodSeconds ?? 30,
        })
      );
    } else {
      console.log(code);
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'TOTP computation failed.');
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
