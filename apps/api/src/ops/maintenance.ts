/**
 * P35/P36 maintenance & restore windows (maintenance mode).
 *
 * State machine: REQUESTED → APPROVED → ACTIVE → COMPLETED, or
 * REQUESTED/APPROVED → CANCELLED. Only one ACTIVE window may exist (DB partial
 * unique index). Approve and start each consume a one-time step-up token
 * (action `MAINTENANCE_APPROVE`, target `maintenance:<windowId>`, params `{}`).
 *
 * While an ACTIVE window exists, `maintenanceGuard` fails closed for business
 * writes: any unsafe method (POST/PUT/PATCH/DELETE) outside the exempt
 * prefixes (`/api/auth/`, `/api/admin/ops/`, `/api/admin/security/`, plus
 * `/api/health` & `/api/ready` which are GET anyway) returns 503
 * `maintenance_mode`. Reads are unaffected, so health checks, login/re-auth,
 * maintenance control and the security centre remain available.
 *
 * Lead integration (app.ts): mount `app.use(maintenanceGuard(auth.pool))`
 * after `express.json()` and before the API routers (or at least before the
 * business routers; `/api/auth` is exempt). Reads/health/ops are exempt by
 * design; the guard only queries the DB for unsafe methods.
 */

import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type { AuthConfig } from '../auth/types.js';
import { writeAudit } from '../audit/audit.js';
import type { DbPool } from '../db/pool.js';
import { withTransaction } from '../db/transaction.js';
import { HttpError } from '../http/errors.js';
import { isUuid, parseLimit, toIso } from '../notifications/validation.js';
import { enqueueOutbox } from '../notifications/outbox.js';
import { consumeStepUpInTransaction } from '../security/stepUpService.js';
import { STEP_UP_ACTIONS, buildStepUpTarget } from '../security/stepUp.js';

export const MAINTENANCE_MODES = ['MAINTENANCE', 'RESTORE'] as const;
export type MaintenanceMode = (typeof MAINTENANCE_MODES)[number];
export const MAINTENANCE_STATUSES = ['REQUESTED', 'APPROVED', 'ACTIVE', 'COMPLETED', 'CANCELLED'] as const;
export type MaintenanceStatus = (typeof MAINTENANCE_STATUSES)[number];

/** Default unsafe-method exemptions while maintenance mode is ACTIVE. */
export const DEFAULT_MAINTENANCE_EXEMPT_PREFIXES: readonly string[] = [
  '/api/health',
  '/api/ready',
  '/api/auth/',
  '/api/admin/ops/',
  '/api/admin/security/',
];

export interface MaintenanceWindowDto {
  id: string;
  mode: MaintenanceMode;
  status: MaintenanceStatus;
  reason: string;
  requestedByUserId: string;
  requestedByLabel: string;
  requestedAt: string | null;
  approvedByUserId: string | null;
  approvedByLabel: string | null;
  approvedAt: string | null;
  stepUpChallengeId: string | null;
  startedAt: string | null;
  endedAt: string | null;
  backupRunId: string | null;
  restoreDrillId: string | null;
  notes: string;
  createdAt: string | null;
  updatedAt: string | null;
}

interface MaintenanceRow {
  id: string;
  mode: MaintenanceMode;
  status: MaintenanceStatus;
  reason: string;
  requested_by_user_id: string;
  requested_by_label: string;
  requested_at: Date;
  approved_by_user_id: string | null;
  approved_by_label: string | null;
  approved_at: Date | null;
  step_up_challenge_id: string | null;
  started_at: Date | null;
  ended_at: Date | null;
  backup_run_id: string | null;
  restore_drill_id: string | null;
  notes: string;
  created_at: Date;
  updated_at: Date;
}

function bad(code: string, message: string): HttpError {
  return new HttpError(400, code, message);
}

function conflict(code: string, message: string): HttpError {
  return new HttpError(409, code, message);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function toDto(row: MaintenanceRow): MaintenanceWindowDto {
  return {
    id: row.id,
    mode: row.mode,
    status: row.status,
    reason: row.reason,
    requestedByUserId: row.requested_by_user_id,
    requestedByLabel: row.requested_by_label,
    requestedAt: toIso(row.requested_at),
    approvedByUserId: row.approved_by_user_id,
    approvedByLabel: row.approved_by_label,
    approvedAt: toIso(row.approved_at),
    stepUpChallengeId: row.step_up_challenge_id,
    startedAt: toIso(row.started_at),
    endedAt: toIso(row.ended_at),
    backupRunId: row.backup_run_id,
    restoreDrillId: row.restore_drill_id,
    notes: row.notes,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

function windowUuid(raw: string): string {
  if (!isUuid(raw)) throw new HttpError(404, 'maintenance_window_not_found', 'Maintenance window not found.');
  return raw.toLowerCase();
}

function stepUpTarget(windowId: string): string {
  return buildStepUpTarget('maintenance', windowId);
}

/** Step-up context for routes (approve/start). */
export function maintenanceStepUp(windowId: string): { action: string; target: string } {
  return { action: STEP_UP_ACTIONS.MAINTENANCE_APPROVE, target: stepUpTarget(windowId) };
}

/** Params bound into the step-up token for approve/start. */
export const MAINTENANCE_STEP_UP_PARAMS: Record<string, never> = {};

async function consumeMaintenanceStepUp(
  client: Parameters<typeof consumeStepUpInTransaction>[0],
  req: Request & { auth?: import('../auth/types.js').AuthContext },
  config: AuthConfig,
  windowId: string
): Promise<string> {
  if (!req.auth) throw new HttpError(401, 'authentication_required', 'Sign in is required.');
  const consumed = await consumeStepUpInTransaction(client, req.auth, config.securityEncryptionKey, {
    action: STEP_UP_ACTIONS.MAINTENANCE_APPROVE,
    target: stepUpTarget(windowId),
    params: MAINTENANCE_STEP_UP_PARAMS,
    token: req.get('X-Step-Up-Token') ?? undefined,
  });
  return consumed.challengeId;
}

export async function listMaintenanceWindows(
  pool: DbPool,
  query: { status?: unknown; limit?: unknown } = {}
): Promise<MaintenanceWindowDto[]> {
  const limit = parseLimit(query.limit, { fallback: 50, max: 200, code: 'invalid_limit', field: 'limit' });
  const params: unknown[] = [limit];
  let statusSql = '';
  if (query.status !== undefined && query.status !== '') {
    const status = String(query.status);
    if (!(MAINTENANCE_STATUSES as readonly string[]).includes(status)) {
      throw bad('invalid_filter', 'status filter is invalid.');
    }
    params.unshift(status);
    statusSql = 'WHERE status = $1';
  }
  const result = await pool.query<MaintenanceRow>(
    `SELECT * FROM maintenance_windows ${statusSql}
     ORDER BY created_at DESC, id DESC LIMIT $${params.length}`,
    params
  );
  return result.rows.map(toDto);
}

export async function getMaintenanceWindow(pool: DbPool, rawId: string): Promise<MaintenanceWindowDto> {
  const id = windowUuid(rawId);
  const result = await pool.query<MaintenanceRow>('SELECT * FROM maintenance_windows WHERE id = $1', [id]);
  if (!result.rows[0]) throw new HttpError(404, 'maintenance_window_not_found', 'Maintenance window not found.');
  return toDto(result.rows[0]);
}

export async function getActiveMaintenanceWindow(
  db: Pick<DbPool, 'query'>
): Promise<MaintenanceWindowDto | null> {
  const result = await db.query<MaintenanceRow>(
    `SELECT * FROM maintenance_windows WHERE status = 'ACTIVE' ORDER BY started_at DESC LIMIT 1`
  );
  return result.rows[0] ? toDto(result.rows[0]) : null;
}

export async function requestMaintenanceWindow(
  pool: DbPool,
  auth: import('../auth/types.js').AuthContext,
  body: unknown
): Promise<MaintenanceWindowDto> {
  const input = asRecord(body);
  if (!input) throw bad('invalid_request', 'Request body must be an object.');
  const mode = input.mode === undefined ? 'MAINTENANCE' : String(input.mode);
  if (!(MAINTENANCE_MODES as readonly string[]).includes(mode)) {
    throw bad('invalid_mode', 'mode must be MAINTENANCE or RESTORE.');
  }
  const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
  if (reason.length < 1 || reason.length > 1000) {
    throw bad('invalid_reason', 'reason must be 1..1000 characters.');
  }
  const notes = typeof input.notes === 'string' ? input.notes.trim() : '';
  if (notes.length > 2000) throw bad('invalid_notes', 'notes must be at most 2000 characters.');
  let backupRunId: string | null = null;
  let restoreDrillId: string | null = null;
  for (const [field, value] of [
    ['backupRunId', input.backupRunId],
    ['restoreDrillId', input.restoreDrillId],
  ] as const) {
    if (value !== undefined && value !== null && value !== '') {
      if (typeof value !== 'string' || !isUuid(value)) throw bad('invalid_request', `${field} must be a UUID.`);
      if (field === 'backupRunId') backupRunId = value.toLowerCase();
      else restoreDrillId = value.toLowerCase();
    }
  }
  return withTransaction(pool, async client => {
    if (backupRunId) {
      const backup = await client.query('SELECT id FROM backup_runs WHERE id = $1', [backupRunId]);
      if (!backup.rows[0]) throw bad('invalid_backup_run', 'backupRunId does not exist.');
    }
    if (restoreDrillId) {
      const drill = await client.query('SELECT id FROM restore_drills WHERE id = $1', [restoreDrillId]);
      if (!drill.rows[0]) throw bad('invalid_restore_drill', 'restoreDrillId does not exist.');
    }
    if (mode === 'RESTORE' && !backupRunId && !restoreDrillId) {
      throw bad('invalid_request', 'RESTORE windows require a backupRunId or restoreDrillId.');
    }
    const id = randomUUID();
    const inserted = await client.query<MaintenanceRow>(
      `INSERT INTO maintenance_windows
        (id, mode, status, reason, requested_by_user_id, requested_by_label, backup_run_id, restore_drill_id, notes)
       VALUES ($1, $2, 'REQUESTED', $3, $4, $5, $6, $7, $8)
       RETURNING *`,
      [id, mode, reason, auth.user.id, auth.user.username, backupRunId, restoreDrillId, notes]
    );
    await writeAudit(client, {
      actorType: 'internal',
      actorId: auth.user.id,
      actorLabel: auth.user.username,
      action: 'MAINTENANCE_WINDOW_REQUESTED',
      targetType: 'maintenance_window',
      targetId: id,
      details: { mode, backupRunId, restoreDrillId },
    });
    return toDto(inserted.rows[0]);
  });
}

export async function approveMaintenanceWindow(
  pool: DbPool,
  config: AuthConfig,
  req: Request & { auth?: import('../auth/types.js').AuthContext },
  rawId: string
): Promise<MaintenanceWindowDto> {
  const auth = req.auth;
  if (!auth) throw new HttpError(401, 'authentication_required', 'Sign in is required.');
  const id = windowUuid(rawId);
  return withTransaction(pool, async client => {
    const found = await client.query<MaintenanceRow>('SELECT * FROM maintenance_windows WHERE id = $1 FOR UPDATE', [id]);
    const row = found.rows[0];
    if (!row) throw new HttpError(404, 'maintenance_window_not_found', 'Maintenance window not found.');
    if (row.status !== 'REQUESTED') {
      throw conflict('invalid_maintenance_transition', `Only REQUESTED windows can be approved (current: ${row.status}).`);
    }
    const challengeId = await consumeMaintenanceStepUp(client, req, config, id);
    const updated = await client.query<MaintenanceRow>(
      `UPDATE maintenance_windows
       SET status = 'APPROVED', approved_by_user_id = $2, approved_by_label = $3,
           approved_at = now(), step_up_challenge_id = $4, updated_at = now()
       WHERE id = $1 RETURNING *`,
      [id, auth.user.id, auth.user.username, challengeId]
    );
    await writeAudit(client, {
      actorType: 'internal',
      actorId: auth.user.id,
      actorLabel: auth.user.username,
      action: 'MAINTENANCE_WINDOW_APPROVED',
      targetType: 'maintenance_window',
      targetId: id,
      details: { mode: row.mode, stepUpChallengeId: challengeId },
    });
    return toDto(updated.rows[0]);
  });
}

export async function startMaintenanceWindow(
  pool: DbPool,
  config: AuthConfig,
  req: Request & { auth?: import('../auth/types.js').AuthContext },
  rawId: string
): Promise<MaintenanceWindowDto> {
  const auth = req.auth;
  if (!auth) throw new HttpError(401, 'authentication_required', 'Sign in is required.');
  const id = windowUuid(rawId);
  return withTransaction(pool, async client => {
    const found = await client.query<MaintenanceRow>('SELECT * FROM maintenance_windows WHERE id = $1 FOR UPDATE', [id]);
    const row = found.rows[0];
    if (!row) throw new HttpError(404, 'maintenance_window_not_found', 'Maintenance window not found.');
    if (row.status !== 'APPROVED') {
      throw conflict('invalid_maintenance_transition', `Only APPROVED windows can be started (current: ${row.status}).`);
    }
    const active = await client.query('SELECT id FROM maintenance_windows WHERE status = \'ACTIVE\' LIMIT 1');
    if (active.rows[0]) {
      throw conflict('maintenance_active_exists', 'Another maintenance window is already ACTIVE.');
    }
    const challengeId = await consumeMaintenanceStepUp(client, req, config, id);
    let updated: MaintenanceRow;
    try {
      const result = await client.query<MaintenanceRow>(
        `UPDATE maintenance_windows
         SET status = 'ACTIVE', started_at = now(), updated_at = now()
         WHERE id = $1 RETURNING *`,
        [id]
      );
      updated = result.rows[0];
    } catch (error) {
      if ((error as { code?: string }).code === '23505') {
        throw conflict('maintenance_active_exists', 'Another maintenance window is already ACTIVE.');
      }
      throw error;
    }
    // Record the maintenance state as a system alert incident (audit + alert).
    const incidentId = randomUUID();
    await client.query(
      `INSERT INTO alert_incidents
        (id, incident_key, category, severity, title, summary, status, source, details, detected_at, first_notified_at)
       VALUES ($1, $2, 'system', 'warning', $3, $4, 'open', 'maintenance-window', $5::jsonb, now(), now())`,
      [
        incidentId,
        `maintenance:active:${id}`,
        `Maintenance mode active (${row.mode})`,
        `Maintenance window ${id} started. Business writes return 503 maintenance_mode until the window is completed.`,
        JSON.stringify({ windowId: id, mode: row.mode, startedAt: updated.started_at?.toISOString() ?? null }),
      ]
    );
    await enqueueOutbox(client, {
      eventType: 'SYSTEM_ALERT_RAISED',
      aggregateType: 'maintenance_window',
      aggregateId: id,
      data: {
        alertTitle: `Maintenance mode active (${row.mode})`.slice(0, 120),
        alertSummary: `Maintenance window started; business writes are temporarily unavailable until it is completed.`.slice(0, 900),
      },
      dedupeSeed: `maintenance-raised:${id}`,
    });
    await writeAudit(client, {
      actorType: 'internal',
      actorId: auth.user.id,
      actorLabel: auth.user.username,
      action: 'MAINTENANCE_WINDOW_STARTED',
      targetType: 'maintenance_window',
      targetId: id,
      details: { mode: row.mode, stepUpChallengeId: challengeId, alertIncidentId: incidentId },
    });
    return toDto(updated);
  });
}

export async function endMaintenanceWindow(
  pool: DbPool,
  auth: import('../auth/types.js').AuthContext,
  rawId: string,
  body: unknown
): Promise<MaintenanceWindowDto> {
  const id = windowUuid(rawId);
  const input = asRecord(body ?? {}) ?? {};
  const notes = typeof input.notes === 'string' ? input.notes.trim() : '';
  if (notes.length > 1500) throw bad('invalid_notes', 'notes must be at most 1500 characters.');
  let verification: Record<string, unknown> | null = null;
  if (input.verification !== undefined && input.verification !== null) {
    if (typeof input.verification !== 'object' || Array.isArray(input.verification)) {
      throw bad('invalid_verification', 'verification must be an object.');
    }
    verification = input.verification as Record<string, unknown>;
    if (JSON.stringify(verification).length > 1500) throw bad('invalid_verification', 'verification is too large.');
  }
  return withTransaction(pool, async client => {
    const found = await client.query<MaintenanceRow>('SELECT * FROM maintenance_windows WHERE id = $1 FOR UPDATE', [id]);
    const row = found.rows[0];
    if (!row) throw new HttpError(404, 'maintenance_window_not_found', 'Maintenance window not found.');
    if (row.status !== 'ACTIVE') {
      throw conflict('invalid_maintenance_transition', `Only ACTIVE windows can be completed (current: ${row.status}).`);
    }
    let backupRunId = row.backup_run_id;
    let restoreDrillId = row.restore_drill_id;
    for (const [field, value] of [
      ['backupRunId', input.backupRunId],
      ['restoreDrillId', input.restoreDrillId],
    ] as const) {
      if (value !== undefined && value !== null && value !== '') {
        if (typeof value !== 'string' || !isUuid(value)) throw bad('invalid_request', `${field} must be a UUID.`);
        if (field === 'backupRunId') {
          const backup = await client.query('SELECT id FROM backup_runs WHERE id = $1', [value.toLowerCase()]);
          if (!backup.rows[0]) throw bad('invalid_backup_run', 'backupRunId does not exist.');
          backupRunId = value.toLowerCase();
        } else {
          const drill = await client.query('SELECT id FROM restore_drills WHERE id = $1', [value.toLowerCase()]);
          if (!drill.rows[0]) throw bad('invalid_restore_drill', 'restoreDrillId does not exist.');
          restoreDrillId = value.toLowerCase();
        }
      }
    }
    if (row.mode === 'RESTORE' && !backupRunId && !restoreDrillId) {
      throw bad('invalid_request', 'RESTORE windows must reference a backupRunId or restoreDrillId before completion.');
    }
    const notesParts = [row.notes, notes, verification ? `Verification: ${JSON.stringify(verification)}` : '']
      .filter(part => part.length > 0);
    const combinedNotes = notesParts.join('\n').slice(0, 2000);
    let updated: MaintenanceRow;
    try {
      const result = await client.query<MaintenanceRow>(
        `UPDATE maintenance_windows
         SET status = 'COMPLETED', ended_at = now(), notes = $2, backup_run_id = $3, restore_drill_id = $4, updated_at = now()
         WHERE id = $1 RETURNING *`,
        [id, combinedNotes, backupRunId, restoreDrillId]
      );
      updated = result.rows[0];
    } catch (error) {
      if ((error as { code?: string }).code === '23514') {
        throw bad('invalid_request', 'RESTORE completion requires a linked backup run or restore drill.');
      }
      throw error;
    }
    await client.query(
      `UPDATE alert_incidents
       SET status = 'resolved', resolved_at = now(), resolution_note = $2, updated_at = now()
       WHERE incident_key = $1 AND status IN ('open', 'acknowledged')`,
      [`maintenance:active:${id}`, 'Maintenance window completed.']
    );
    await enqueueOutbox(client, {
      eventType: 'SYSTEM_ALERT_RESOLVED',
      aggregateType: 'maintenance_window',
      aggregateId: id,
      data: {
        alertTitle: `Maintenance mode ended (${row.mode})`.slice(0, 120),
        alertSummary: 'Maintenance window completed; business writes are available again.'.slice(0, 900),
      },
      dedupeSeed: `maintenance-resolved:${id}`,
    });
    await writeAudit(client, {
      actorType: 'internal',
      actorId: auth.user.id,
      actorLabel: auth.user.username,
      action: 'MAINTENANCE_WINDOW_COMPLETED',
      targetType: 'maintenance_window',
      targetId: id,
      details: {
        mode: row.mode,
        backupRunId,
        restoreDrillId,
        verificationProvided: verification !== null,
      },
    });
    return toDto(updated);
  });
}

export async function cancelMaintenanceWindow(
  pool: DbPool,
  auth: import('../auth/types.js').AuthContext,
  rawId: string
): Promise<MaintenanceWindowDto> {
  const id = windowUuid(rawId);
  return withTransaction(pool, async client => {
    const found = await client.query<MaintenanceRow>('SELECT * FROM maintenance_windows WHERE id = $1 FOR UPDATE', [id]);
    const row = found.rows[0];
    if (!row) throw new HttpError(404, 'maintenance_window_not_found', 'Maintenance window not found.');
    if (!['REQUESTED', 'APPROVED'].includes(row.status)) {
      throw conflict('invalid_maintenance_transition', `Only REQUESTED or APPROVED windows can be cancelled (current: ${row.status}).`);
    }
    const updated = await client.query<MaintenanceRow>(
      `UPDATE maintenance_windows SET status = 'CANCELLED', updated_at = now() WHERE id = $1 RETURNING *`,
      [id]
    );
    await writeAudit(client, {
      actorType: 'internal',
      actorId: auth.user.id,
      actorLabel: auth.user.username,
      action: 'MAINTENANCE_WINDOW_CANCELLED',
      targetType: 'maintenance_window',
      targetId: id,
      details: { mode: row.mode, previousStatus: row.status },
    });
    return toDto(updated.rows[0]);
  });
}

export interface MaintenanceGuardOptions {
  exemptPrefixes?: readonly string[];
  retryAfterSeconds?: number;
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Express middleware: while a maintenance window is ACTIVE, block unsafe
 * methods outside exempt prefixes with 503 `maintenance_mode` (fail-closed).
 * Safe methods and exempt prefixes continue to work. DB failures fail open
 * (the request's own DB access will surface the outage) so a broken probe can
 * never lock operators out of ending maintenance.
 */
export function maintenanceGuard(pool: DbPool, options: MaintenanceGuardOptions = {}) {
  const exemptPrefixes = options.exemptPrefixes ?? DEFAULT_MAINTENANCE_EXEMPT_PREFIXES;
  const retryAfter = String(options.retryAfterSeconds ?? 60);
  return async function maintenanceGuardMiddleware(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (SAFE_METHODS.has(req.method.toUpperCase())) {
        next();
        return;
      }
      const requestPath = req.originalUrl.split('?')[0] ?? req.path;
      if (exemptPrefixes.some(prefix => requestPath === prefix || requestPath.startsWith(prefix))) {
        next();
        return;
      }
      const result = await pool.query<{ id: string; mode: string; started_at: Date | null }>(
        `SELECT id, mode, started_at FROM maintenance_windows WHERE status = 'ACTIVE' ORDER BY started_at DESC LIMIT 1`
      );
      const active = result.rows[0];
      if (!active) {
        next();
        return;
      }
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Retry-After', retryAfter);
      res.status(503).json({
        error: {
          code: 'maintenance_mode',
          message:
            'The service is in maintenance mode; business write operations are temporarily unavailable. Reads, health checks and operator endpoints remain available.',
        },
        maintenance: {
          id: active.id,
          mode: active.mode,
          startedAt: toIso(active.started_at),
        },
      });
    } catch {
      // Fail open: never let the guard itself become an outage/lockout.
      next();
    }
  };
}
