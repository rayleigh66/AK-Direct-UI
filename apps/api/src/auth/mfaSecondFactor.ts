import type { PoolClient } from 'pg';
import type { SecurityKeyInput } from '../security/keys.js';
import { decryptMfaSecret, mfaSecretAad } from '../security/mfaSecret.js';
import { consumeRecoveryCode } from '../security/recoveryCodes.js';
import { verifyTotpWithReplay } from '../security/totp.js';
import type { UserType } from './types.js';

/**
 * Shared second-factor verification for P09 login, step-up issuance and
 * recovery-code regeneration.
 *
 * Runs inside the caller's transaction and assumes the account row is already
 * locked; it locks the ACTIVE enrollment (`FOR UPDATE`) and advances
 * `last_used_step` with a strict `< newStep` compare-and-swap so concurrent
 * replays of the same TOTP step cannot both succeed. Recovery codes are
 * consumed through the keyed-hash CAS on `mfa_recovery_codes`.
 *
 * All failure modes surface as `MfaCodeError` (generic, no oracle) so callers
 * can map them to one HTTP error and rate-limit counter.
 */

export class MfaCodeError extends Error {
  constructor(message = 'The authentication code is invalid or has already been used.') {
    super(message);
    this.name = 'MfaCodeError';
  }
}

export interface SecondFactorInput {
  userType: UserType;
  userId: string;
  key: SecurityKeyInput;
  code?: unknown;
  recoveryCode?: unknown;
  ipHash?: string | null;
  now?: Date;
}

export interface SecondFactorSuccess {
  method: 'TOTP' | 'RECOVERY_CODE';
  enrollmentId?: string;
  recoveryCodeId?: string;
  recoveryCodesRemaining?: number;
}

function userColumn(userType: UserType): 'internal_user_id' | 'customer_user_id' {
  return userType === 'internal' ? 'internal_user_id' : 'customer_user_id';
}

function parseLastUsedStep(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const parsed = typeof value === 'string' ? Number(value) : value;
  if (typeof parsed !== 'number' || !Number.isSafeInteger(parsed) || parsed < 0) {
    throw new MfaCodeError();
  }
  return parsed;
}

export async function countRemainingRecoveryCodes(
  client: Pick<PoolClient, 'query'>,
  userType: UserType,
  userId: string
): Promise<number> {
  const column = userColumn(userType);
  const result = await client.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM mfa_recovery_codes
      WHERE user_type = $1 AND ${column} = $2 AND used_at IS NULL AND revoked_at IS NULL`,
    [userType, userId]
  );
  return Number(result.rows[0]?.n ?? 0);
}

async function verifyTotp(
  client: PoolClient,
  input: SecondFactorInput
): Promise<SecondFactorSuccess> {
  const column = userColumn(input.userType);
  const enrollment = await client.query<{
    id: string;
    secret_ciphertext: string;
    last_used_step: string | number | null;
  }>(
    `SELECT id, secret_ciphertext, last_used_step
       FROM mfa_enrollments
      WHERE user_type = $1 AND ${column} = $2 AND status = 'ACTIVE'
      FOR UPDATE`,
    [input.userType, input.userId]
  );
  const row = enrollment.rows[0];
  if (!row) throw new MfaCodeError();
  const now = input.now ?? new Date();
  let secret: string;
  try {
    secret = decryptMfaSecret(row.secret_ciphertext, input.key, {
      aad: mfaSecretAad(input.userId),
    });
  } catch {
    // Corrupt ciphertext / key mismatch: fail closed and do not leak why.
    throw new MfaCodeError();
  }
  const verification = verifyTotpWithReplay(
    secret,
    typeof input.code === 'string' ? input.code : '',
    parseLastUsedStep(row.last_used_step),
    { now }
  );
  if (!verification.valid) throw new MfaCodeError();
  const advanced = await client.query(
    `UPDATE mfa_enrollments
        SET last_used_step = $2, updated_at = now()
      WHERE id = $1
        AND (last_used_step IS NULL OR last_used_step < $2)
      RETURNING id`,
    [row.id, verification.nextLastAcceptedStep]
  );
  if (advanced.rowCount !== 1) {
    // Another concurrent request consumed this step first.
    throw new MfaCodeError();
  }
  return { method: 'TOTP', enrollmentId: row.id };
}

async function verifyRecovery(
  client: PoolClient,
  input: SecondFactorInput
): Promise<SecondFactorSuccess> {
  const column = userColumn(input.userType);
  const store = {
    async findByHash(codeHash: string) {
      const result = await client.query<{
        id: string;
        used_at: Date | null;
        revoked_at: Date | null;
      }>(
        `SELECT id, used_at, revoked_at FROM mfa_recovery_codes
          WHERE code_hash = $1 AND user_type = $2 AND ${column} = $3`,
        [codeHash, input.userType, input.userId]
      );
      const row = result.rows[0];
      return row ? { id: row.id, usedAt: row.used_at, revokedAt: row.revoked_at } : null;
    },
    async markUsedByHash(codeHash: string, usedAt: Date) {
      const result = await client.query(
        `UPDATE mfa_recovery_codes
            SET used_at = $2, used_ip_hash = $3
          WHERE code_hash = $1 AND user_type = $4 AND ${column} = $5
            AND used_at IS NULL AND revoked_at IS NULL
          RETURNING id`,
        [codeHash, usedAt, input.ipHash ?? null, input.userType, input.userId]
      );
      return result.rowCount === 1;
    },
  };
  const result = await consumeRecoveryCode({
    code: typeof input.recoveryCode === 'string' ? input.recoveryCode : '',
    key: input.key,
    store,
    now: input.now ?? new Date(),
  });
  if (result.status !== 'consumed') throw new MfaCodeError();
  const remaining = await countRemainingRecoveryCodes(client, input.userType, input.userId);
  return { method: 'RECOVERY_CODE', recoveryCodeId: result.id, recoveryCodesRemaining: remaining };
}

/**
 * Verifies exactly one supplied second factor. Prefers TOTP when `code` is
 * non-empty, otherwise consumes `recoveryCode`.
 */
export async function verifySecondFactor(
  client: PoolClient,
  input: SecondFactorInput
): Promise<SecondFactorSuccess> {
  const code = typeof input.code === 'string' ? input.code.trim() : '';
  const recoveryCode = typeof input.recoveryCode === 'string' ? input.recoveryCode.trim() : '';
  if (code) return verifyTotp(client, { ...input, code });
  if (recoveryCode) return verifyRecovery(client, { ...input, recoveryCode });
  throw new MfaCodeError('A TOTP or recovery code is required.');
}
