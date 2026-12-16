/**
 * Idempotency for non-order V1 finance actions, backed by
 * `v1_action_idempotency` (011). Scope names follow V1_ARCHITECTURE §10.2:
 * `finance.receipt.create`, `finance.fee.create|decision`, `finance.settle`,
 * `finance.refund.create|decision|execute`, `finance.reversal.create|decision|execute`,
 * `finance.review.create|close`, `finance.anomaly.resolve`, `finance.freeze.release`,
 * `finance.offline.create|decision`, `finance.export.create`.
 *
 * Replay rules:
 *  - the same actor + scope + key + payload digest returns the stored result
 *    WITHOUT re-running the business action (and without consuming a step-up
 *    token again);
 *  - the same actor + scope + key with a different payload digest is a
 *    409 `idempotency_conflict`;
 *  - a transaction-scoped advisory lock serialises concurrent retries of the
 *    same key so only one request performs the action.
 */
import { createHash, randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { AuthContext } from '../auth/types.js';
import { HttpError } from '../http/errors.js';

export interface IdempotencyResource {
  type: string;
  id: string;
}

interface IdempotencyRow {
  payload_digest: string;
  result: unknown;
}

function canonicalize(value: unknown, depth: number): unknown {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('Idempotency payload must be finite JSON.');
    return value;
  }
  if (value === undefined) return null;
  if (Array.isArray(value)) return value.map(item => canonicalize(item, depth + 1));
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    const source = value as Record<string, unknown>;
    for (const key of Object.keys(source).sort()) {
      const entry = source[key];
      if (entry === undefined) continue;
      out[key] = canonicalize(entry, depth + 1);
    }
    return out;
  }
  throw new Error('Idempotency payload must be plain JSON.');
}

/** Deterministic JSON (recursively sorted object keys) for payload digests. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalize(value ?? null, 0));
}

export function payloadDigest(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value), 'utf8').digest('hex');
}

/** Accepts body `idempotencyKey` or `Idempotency-Key` header; 8–128 chars. */
export function resolveIdempotencyKey(bodyKey: unknown, headerKey: string | undefined): string {
  const raw = bodyKey !== undefined && bodyKey !== null && bodyKey !== ''
    ? bodyKey
    : headerKey;
  if (typeof raw !== 'string') {
    throw new HttpError(
      400,
      'invalid_idempotency_key',
      'idempotencyKey is required for finance write operations (8–128 characters).'
    );
  }
  const key = raw.trim();
  if (key.length < 8 || key.length > 128) {
    throw new HttpError(
      400,
      'invalid_idempotency_key',
      'idempotencyKey must be between 8 and 128 characters.'
    );
  }
  return key;
}

function actorType(auth: AuthContext): 'internal' | 'customer' {
  return auth.user.type === 'internal' ? 'internal' : 'customer';
}

function conflict(): HttpError {
  return new HttpError(
    409,
    'idempotency_conflict',
    'This idempotency key was already used for a different payload.'
  );
}

/**
 * Serialises concurrent retries of the same key for the rest of the current
 * transaction. Call after locks and before the replay lookup.
 */
export async function lockIdempotencyKey(
  client: PoolClient,
  scope: string,
  auth: AuthContext,
  key: string
): Promise<void> {
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
    `finance-idem|${scope}|${actorType(auth)}|${auth.user.id}|${key}`,
  ]);
}

/** Replay lookup: returns the stored result or null; digest mismatch → 409. */
export async function replayV1Idempotent<T>(
  client: PoolClient,
  scope: string,
  auth: AuthContext,
  key: string,
  digest: string
): Promise<T | null> {
  const result = await client.query<IdempotencyRow>(
    `SELECT payload_digest, result FROM v1_action_idempotency
      WHERE scope = $1 AND actor_type = $2 AND actor_id = $3 AND idempotency_key = $4`,
    [scope, actorType(auth), auth.user.id, key]
  );
  const row = result.rows[0];
  if (!row) return null;
  if (row.payload_digest !== digest) throw conflict();
  return row.result as T;
}

/**
 * Store the first successful result inside the same transaction as the state
 * change. A concurrent insert for the same key is re-read and compared.
 */
export async function storeV1Idempotent<T>(
  client: PoolClient,
  scope: string,
  auth: AuthContext,
  key: string,
  digest: string,
  resource: IdempotencyResource,
  result: T
): Promise<T> {
  const inserted = await client.query(
    `INSERT INTO v1_action_idempotency
      (id, scope, actor_type, actor_id, idempotency_key, payload_digest,
       resource_type, resource_id, result)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)
     ON CONFLICT (scope, actor_type, actor_id, idempotency_key) DO NOTHING`,
    [
      randomUUID(),
      scope,
      actorType(auth),
      auth.user.id,
      key,
      digest,
      resource.type,
      resource.id,
      JSON.stringify(result),
    ]
  );
  if (inserted.rowCount === 1) return result;
  const existing = await client.query<IdempotencyRow>(
    `SELECT payload_digest, result FROM v1_action_idempotency
      WHERE scope = $1 AND actor_type = $2 AND actor_id = $3 AND idempotency_key = $4`,
    [scope, actorType(auth), auth.user.id, key]
  );
  const row = existing.rows[0];
  if (!row) throw new Error('Idempotency result could not be stored.');
  if (row.payload_digest !== digest) throw conflict();
  return row.result as T;
}

/** Adds the replay marker without mutating the stored original result. */
export function markReplay<T>(stored: T): T & { idempotentReplay: true } {
  if (stored && typeof stored === 'object' && !Array.isArray(stored)) {
    return { ...(stored as Record<string, unknown>), idempotentReplay: true } as T & {
      idempotentReplay: true;
    };
  }
  return stored as T & { idempotentReplay: true };
}
