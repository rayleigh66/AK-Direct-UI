/**
 * P34 alert-incident administration (list / acknowledge / resolve).
 *
 * Incidents are created by alert producers (probe/backup/outbox monitors) and
 * follow open -> acknowledged -> resolved; a resolved incident is never
 * silently reopened (a new occurrence uses a new `incident_key`). Details are
 * masked before leaving the API. No external channel is sent from this module;
 * real WeCom WebSocket / email / webhook alert delivery is Owner/Environment
 * gate pending.
 */

import type { AuthContext } from '../auth/types.js';
import { writeAudit } from '../audit/audit.js';
import type { DbPool } from '../db/pool.js';
import { withTransaction } from '../db/transaction.js';
import { HttpError } from '../http/errors.js';
import { maskSensitiveFields } from './messages.js';
import { isUuid, parseLimit, toIso } from './validation.js';

const ALERT_CATEGORIES = ['system', 'finance', 'security', 'backup', 'outbox', 'external'] as const;
const ALERT_SEVERITIES = ['info', 'warning', 'critical'] as const;
const ALERT_STATUSES = ['open', 'acknowledged', 'resolved'] as const;

export interface AlertIncidentDto {
  id: string;
  incidentKey: string;
  category: string;
  severity: string;
  title: string;
  summary: string;
  status: string;
  source: string;
  details: unknown;
  detectedAt: string | null;
  firstNotifiedAt: string | null;
  acknowledgedByUserId: string | null;
  acknowledgedAt: string | null;
  resolvedByUserId: string | null;
  resolvedAt: string | null;
  resolutionNote: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

interface IncidentRow {
  id: string;
  incident_key: string;
  category: string;
  severity: string;
  title: string;
  summary: string;
  status: string;
  source: string;
  details: unknown;
  detected_at: Date;
  first_notified_at: Date | null;
  acknowledged_by_user_id: string | null;
  acknowledged_at: Date | null;
  resolved_by_user_id: string | null;
  resolved_at: Date | null;
  resolution_note: string | null;
  created_at: Date;
  updated_at: Date;
}

function bad(code: string, message: string): HttpError {
  return new HttpError(400, code, message);
}

function conflict(code: string, message: string): HttpError {
  return new HttpError(409, code, message);
}

function toIncidentDto(row: IncidentRow): AlertIncidentDto {
  return {
    id: row.id,
    incidentKey: row.incident_key,
    category: row.category,
    severity: row.severity,
    title: row.title,
    summary: row.summary,
    status: row.status,
    source: row.source,
    details: maskSensitiveFields(row.details ?? {}),
    detectedAt: toIso(row.detected_at),
    firstNotifiedAt: toIso(row.first_notified_at),
    acknowledgedByUserId: row.acknowledged_by_user_id,
    acknowledgedAt: toIso(row.acknowledged_at),
    resolvedByUserId: row.resolved_by_user_id,
    resolvedAt: toIso(row.resolved_at),
    resolutionNote: row.resolution_note,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

export async function listAlertIncidents(
  pool: DbPool,
  filters: { status?: string; category?: string; severity?: string; limit?: unknown }
): Promise<{ items: AlertIncidentDto[]; hasMore: boolean; limit: number }> {
  const limit = parseLimit(filters.limit, { fallback: 50, max: 200, code: 'invalid_limit', field: 'limit' });
  const clauses: string[] = ['TRUE'];
  const params: unknown[] = [];
  if (filters.status !== undefined) {
    if (!(ALERT_STATUSES as readonly string[]).includes(filters.status)) throw bad('invalid_filter', 'status filter is invalid.');
    params.push(filters.status);
    clauses.push(`status = $${params.length}`);
  }
  if (filters.category !== undefined) {
    if (!(ALERT_CATEGORIES as readonly string[]).includes(filters.category)) throw bad('invalid_filter', 'category filter is invalid.');
    params.push(filters.category);
    clauses.push(`category = $${params.length}`);
  }
  if (filters.severity !== undefined) {
    if (!(ALERT_SEVERITIES as readonly string[]).includes(filters.severity)) throw bad('invalid_filter', 'severity filter is invalid.');
    params.push(filters.severity);
    clauses.push(`severity = $${params.length}`);
  }
  params.push(limit + 1);
  const result = await pool.query<IncidentRow>(
    `SELECT * FROM alert_incidents WHERE ${clauses.join(' AND ')}
     ORDER BY detected_at DESC, id DESC LIMIT $${params.length}`,
    params
  );
  const hasMore = result.rows.length > limit;
  return {
    items: (hasMore ? result.rows.slice(0, limit) : result.rows).map(toIncidentDto),
    hasMore,
    limit,
  };
}

function incidentUuid(raw: string): string {
  if (!isUuid(raw)) throw new HttpError(404, 'incident_not_found', 'Alert incident not found.');
  return raw.toLowerCase();
}

export async function acknowledgeAlertIncident(
  pool: DbPool,
  auth: AuthContext,
  rawId: string
): Promise<AlertIncidentDto> {
  const id = incidentUuid(rawId);
  return withTransaction(pool, async client => {
    const found = await client.query<IncidentRow>('SELECT * FROM alert_incidents WHERE id = $1 FOR UPDATE', [id]);
    const row = found.rows[0];
    if (!row) throw new HttpError(404, 'incident_not_found', 'Alert incident not found.');
    if (row.status === 'resolved') {
      throw conflict('incident_already_resolved', 'A resolved incident cannot be acknowledged again.');
    }
    if (row.status === 'acknowledged') return toIncidentDto(row);
    const updated = await client.query<IncidentRow>(
      `UPDATE alert_incidents
       SET status = 'acknowledged', acknowledged_by_user_id = $2, acknowledged_at = now(), updated_at = now()
       WHERE id = $1 RETURNING *`,
      [id, auth.user.id]
    );
    await writeAudit(client, {
      actorType: 'internal',
      actorId: auth.user.id,
      actorLabel: auth.user.username,
      action: 'ALERT_INCIDENT_ACKNOWLEDGED',
      targetType: 'alert_incident',
      targetId: id,
      details: { incidentKey: row.incident_key, category: row.category, severity: row.severity },
    });
    return toIncidentDto(updated.rows[0]);
  });
}

export async function resolveAlertIncident(
  pool: DbPool,
  auth: AuthContext,
  rawId: string,
  body: unknown
): Promise<AlertIncidentDto> {
  const id = incidentUuid(rawId);
  const input = body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  const note = typeof input.resolutionNote === 'string' ? input.resolutionNote.trim() : '';
  if (note.length === 0 || note.length > 1000) {
    throw bad('invalid_resolution_note', 'resolutionNote is required (1..1000 characters).');
  }
  return withTransaction(pool, async client => {
    const found = await client.query<IncidentRow>('SELECT * FROM alert_incidents WHERE id = $1 FOR UPDATE', [id]);
    const row = found.rows[0];
    if (!row) throw new HttpError(404, 'incident_not_found', 'Alert incident not found.');
    if (row.status === 'resolved') {
      throw conflict('incident_already_resolved', 'The incident is already resolved.');
    }
    const updated = await client.query<IncidentRow>(
      `UPDATE alert_incidents
       SET status = 'resolved', resolved_by_user_id = $2, resolved_at = now(),
           resolution_note = $3, updated_at = now()
       WHERE id = $1 RETURNING *`,
      [id, auth.user.id, note]
    );
    await writeAudit(client, {
      actorType: 'internal',
      actorId: auth.user.id,
      actorLabel: auth.user.username,
      action: 'ALERT_INCIDENT_RESOLVED',
      targetType: 'alert_incident',
      targetId: id,
      details: {
        incidentKey: row.incident_key,
        category: row.category,
        severity: row.severity,
        previousStatus: row.status,
      },
    });
    return toIncidentDto(updated.rows[0]);
  });
}
