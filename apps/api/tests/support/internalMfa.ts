import { createHash, randomUUID } from 'node:crypto';
import type pg from 'pg';
import { encryptMfaSecret, mfaSecretAad } from '../../src/security/mfaSecret.js';
import { base32Encode, generateTotp } from '../../src/security/totp.js';

/**
 * Test-only MFA fixtures for the 4B regression suites (P09).
 *
 * Production code has NO test bypass or fixed TOTP: internal users created by
 * fixtures get a real ACTIVE `mfa_enrollments` row whose secret is encrypted
 * with the explicitly configured test key, and logins go through the real
 * `/api/auth/login` + TOTP verification/replay path. The only fixture
 * assistance is:
 *  - a deterministic per-email secret so the test helper can compute a real
 *    RFC 6238 code, and
 *  - `prepareInternalSecondFactor` setting `last_used_step = NULL` before a
 *    fixture login/step-up, which simulates waiting for the next 30-second
 *    time step (old tests perform many logins inside one 30s window). The P09
 *    security tests never call it and verify strict replay/race rejection.
 */

/** Explicit, test-only 32-byte key (never a production value). */
export const TEST_SECURITY_KEY = Buffer.from('aoking-test-security-key-32bytes', 'utf8');
if (TEST_SECURITY_KEY.length !== 32) {
  throw new Error('TEST_SECURITY_KEY must be exactly 32 bytes.');
}

/** Deterministic 160-bit fixture secret derived from the internal e-mail. */
export function fixtureTotpSecret(email: string): string {
  const digest = createHash('sha256')
    .update(`aoking-test-mfa-fixture:v1:${email.trim().toLowerCase()}`, 'utf8')
    .digest();
  return base32Encode(digest.subarray(0, 20));
}

/**
 * Ensures the internal user has an ACTIVE TOTP enrollment encrypted under the
 * test key (AAD bound to the user id). Safe to call repeatedly; resets the
 * fixture enrollment to ACTIVE with a clean replay counter.
 */
export async function ensureInternalMfaEnrollment(
  pool: Pick<pg.Pool, 'query'>,
  userId: string,
  email: string
): Promise<string> {
  const secret = fixtureTotpSecret(email);
  const ciphertext = encryptMfaSecret(secret, TEST_SECURITY_KEY, {
    aad: mfaSecretAad(userId),
  });
  const existing = await pool.query<{ id: string }>(
    `SELECT id FROM mfa_enrollments
      WHERE user_type = 'internal' AND internal_user_id = $1 AND status IN ('PENDING', 'ACTIVE')
      LIMIT 1`,
    [userId]
  );
  if (existing.rows[0]) {
    await pool.query(
      `UPDATE mfa_enrollments
          SET status = 'ACTIVE', method = 'TOTP', secret_ciphertext = $2,
              secret_key_version = 1, last_used_step = NULL, verified_at = now(),
              revoked_at = NULL, revoked_by_user_id = NULL, revoke_reason = NULL,
              updated_at = now()
        WHERE id = $1`,
      [existing.rows[0].id, ciphertext]
    );
  } else {
    await pool.query(
      `INSERT INTO mfa_enrollments
        (id, user_type, internal_user_id, method, status, secret_ciphertext,
         secret_key_version, last_used_step, verified_at, created_at, updated_at)
       VALUES ($1, 'internal', $2, 'TOTP', 'ACTIVE', $3, 1, NULL, now(), now(), now())`,
      [randomUUID(), userId, ciphertext]
    );
  }
  return secret;
}

/**
 * Simulates the clock advancing to a fresh TOTP step for fixture logins and
 * clears the fixture replay marker, then returns the current valid code.
 */
export async function prepareInternalSecondFactor(
  pool: Pick<pg.Pool, 'query'>,
  email: string
): Promise<string> {
  await pool.query(
    `UPDATE mfa_enrollments e
        SET last_used_step = NULL, updated_at = now()
       FROM internal_users u
      WHERE u.id = e.internal_user_id
        AND u.email = $1
        AND e.user_type = 'internal'
        AND e.status = 'ACTIVE'`,
    [email.trim().toLowerCase()]
  );
  return generateTotp(fixtureTotpSecret(email));
}

/** AuthConfig overrides required by P09 (explicit key + frozen 30m idle). */
export const TEST_AUTH_OVERRIDES = {
  internalSessionIdleHours: 0.5,
  securityEncryptionKey: TEST_SECURITY_KEY,
} as const;
