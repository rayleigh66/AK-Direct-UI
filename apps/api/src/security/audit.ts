import { createHash, randomUUID } from 'node:crypto';
import type { Request } from 'express';
import type { DbPool } from '../db/pool.js';
import type { AuthContext, UserType } from '../auth/types.js';

/**
 * V1 audit writer extension for P09–P11 (migration 011 audit columns).
 *
 * `audit_logs` is append-only for the runtime role. This writer records the
 * actor/role/session/request correlation, step-up challenge reference,
 * privileged/on-behalf metadata, reason and before/after snapshots required
 * by R08-Q04/Q07. Existing `writeAudit` remains untouched for 4B callers.
 *
 * Sensitive values (passwords, TOTP secrets, recovery codes, raw tokens, full
 * bank credentials) must never be passed in `details`/`beforeData`/`afterData`.
 */

export interface SecurityAuditInput {
  actorType: UserType | 'system';
  actorId?: string | null;
  actorLabel: string;
  actorRole?: string | null;
  action: string;
  targetType?: string | null;
  targetId?: string | null;
  details?: Record<string, unknown>;
  reason?: string | null;
  sessionId?: string | null;
  requestId?: string | null;
  ipHash?: string | null;
  userAgentHash?: string | null;
  onBehalfOfUserId?: string | null;
  stepUpChallengeId?: string | null;
  privileged?: boolean;
  source?: 'api' | 'worker' | 'cli' | 'system';
  beforeData?: unknown;
  afterData?: unknown;
}

export type AuditSink = Pick<DbPool, 'query'>;

export function hashAuditValue(value: string | undefined | null): string | null {
  if (!value) return null;
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

export function auditRequestMeta(req: Request): {
  ipHash: string | null;
  userAgentHash: string | null;
  requestId: string;
} {
  const providedRequestId = req.get('x-request-id');
  const requestId =
    typeof providedRequestId === 'string' && /^[A-Za-z0-9_.:-]{8,128}$/.test(providedRequestId.trim())
      ? providedRequestId.trim()
      : randomUUID();
  return {
    ipHash: hashAuditValue(req.ip || req.socket.remoteAddress || undefined),
    userAgentHash: hashAuditValue(req.get('user-agent')?.slice(0, 512) || undefined),
    requestId,
  };
}

export interface ActorAuditFields {
  actorType: UserType;
  actorId: string;
  actorLabel: string;
  actorRole: string | null;
  sessionId: string | null;
}

/** Actor fields derived from the server-side session (never from request body). */
export function auditActor(auth: AuthContext): ActorAuditFields {
  return {
    actorType: auth.user.type,
    actorId: auth.user.id,
    actorLabel: auth.user.username,
    actorRole: auth.user.roles.length ? auth.user.roles.join(',') : null,
    sessionId: auth.sessionId,
  };
}

/** Writes one audit row with the V1 columns and returns its id. */
export async function writeSecurityAudit(
  sink: AuditSink,
  input: SecurityAuditInput
): Promise<string> {
  const id = randomUUID();
  await sink.query(
    `INSERT INTO audit_logs
      (id, actor_type, actor_id, actor_label, actor_role, action, target_type, target_id,
       details, reason, session_id, request_id, ip_hash, user_agent_hash,
       on_behalf_of_user_id, step_up_challenge_id, privileged, source,
       before_data, after_data)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11, $12, $13, $14,
             $15, $16, $17, $18, $19::jsonb, $20::jsonb)`,
    [
      id,
      input.actorType,
      input.actorId ?? null,
      input.actorLabel,
      input.actorRole ?? null,
      input.action,
      input.targetType ?? null,
      input.targetId ?? null,
      JSON.stringify(input.details ?? {}),
      input.reason ?? null,
      input.sessionId ?? null,
      input.requestId ?? null,
      input.ipHash ?? null,
      input.userAgentHash ?? null,
      input.onBehalfOfUserId ?? null,
      input.stepUpChallengeId ?? null,
      input.privileged === true,
      input.source ?? 'api',
      input.beforeData === undefined ? null : JSON.stringify(input.beforeData),
      input.afterData === undefined ? null : JSON.stringify(input.afterData),
    ]
  );
  return id;
}

/** Convenience: derive actor + request metadata and write in one call. */
export async function writeAuthenticatedAudit(
  sink: AuditSink,
  auth: AuthContext,
  req: Request,
  input: Omit<SecurityAuditInput, 'actorType' | 'actorId' | 'actorLabel' | 'actorRole' | 'sessionId' | 'requestId' | 'ipHash' | 'userAgentHash'>
): Promise<string> {
  const actor = auditActor(auth);
  const meta = auditRequestMeta(req);
  return writeSecurityAudit(sink, {
    ...input,
    ...actor,
    requestId: meta.requestId,
    ipHash: meta.ipHash,
    userAgentHash: meta.userAgentHash,
  });
}
