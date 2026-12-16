import { randomUUID } from 'node:crypto';
import type { DbPool } from '../db/pool.js';
import type { UserType } from '../auth/types.js';
import { redactAuditActorLabel, redactAuditRecord } from '../security/audit.js';

export type AuditSink = Pick<DbPool, 'query'>;

export interface OperationAuditInput {
  actorType: UserType | 'system';
  actorId?: string;
  actorLabel: string;
  action: string;
  targetType?: string;
  targetId?: string;
  details?: Record<string, unknown>;
  /** P11/P15: privileged audit columns (011 audit_logs extension). */
  privileged?: boolean;
  onBehalfOfUserId?: string | null;
  reason?: string | null;
  stepUpChallengeId?: string | null;
  sessionId?: string | null;
  actorRole?: string | null;
  requestId?: string | null;
  beforeData?: unknown;
  afterData?: unknown;
}

/**
 * Writes an audit row including the 011 privileged/on-behalf/step-up columns.
 * Used for admin proxy operations and BELOW_FLOOR price approvals so the
 * append-only `audit_logs` evidence carries the real actor, the salesperson
 * acted for, the reason and the consumed step-up challenge. The legacy
 * `writeAudit` writer remains unchanged for ordinary operations.
 */
export async function writeOperationAudit(sink: AuditSink, input: OperationAuditInput): Promise<string> {
  const id = randomUUID();
  await sink.query(
    `INSERT INTO audit_logs
      (id, actor_type, actor_id, actor_label, action, target_type, target_id, details,
       actor_role, session_id, request_id, on_behalf_of_user_id, step_up_challenge_id,
       reason, privileged, source, before_data, after_data)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $11, $12, $13, $14, $15,
             'api', $16::jsonb, $17::jsonb)`,
    [
      id,
      input.actorType,
      input.actorId ?? null,
      redactAuditActorLabel(input.actorLabel, input.actorType),
      input.action,
      input.targetType ?? null,
      input.targetId ?? null,
      JSON.stringify(redactAuditRecord(input.details ?? {})),
      input.actorRole ?? null,
      input.sessionId ?? null,
      input.requestId ?? null,
      input.onBehalfOfUserId ?? null,
      input.stepUpChallengeId ?? null,
      input.reason ?? null,
      input.privileged === true,
      input.beforeData === undefined ? null : JSON.stringify(redactAuditRecord(input.beforeData)),
      input.afterData === undefined ? null : JSON.stringify(redactAuditRecord(input.afterData)),
    ]
  );
  return id;
}
