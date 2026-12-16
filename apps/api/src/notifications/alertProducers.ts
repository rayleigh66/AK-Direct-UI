/**
 * P34 alert producers: outbox lag and backup age → `alert_incidents` +
 * in-app admin notifications (`SYSTEM_ALERT_RAISED` / `SYSTEM_ALERT_RESOLVED`,
 * both mandatory, recipients = `alerts.manage` holders + admins).
 *
 * Design:
 *  - each producer has a stable base `incident_key` (`ops:outbox_lag`,
 *    `ops:backup_age`, `external:probe`);
 *  - a breaching condition keeps/updates ONE open or acknowledged incident;
 *    recovery auto-resolves it (with a resolution note + audit + resolved
 *    notification) and never reopens it; a later recurrence creates a new
 *    incident with a timestamped key (`<base>:<ISO>`) so the history is
 *    preserved;
 *  - thresholds are read from `threshold_settings` (OPS):
 *    `outbox_lag_alert_minutes` (default 15) and `backup_age_alert_hours`
 *    (default 26). They only drive alerting, never business authorization;
 *  - backup age is evaluated only when at least one completed/verified backup
 *    exists: "no backup ever" is shown as N/A in the security summary rather
 *    than auto-raising an incident on a fresh environment;
 *  - all writes are transactional; notifications are enqueued through the
 *    outbox in the same transaction (no external send here).
 */

import { randomUUID } from 'node:crypto';
import { writeAudit } from '../audit/audit.js';
import type { DbPool } from '../db/pool.js';
import { withTransaction } from '../db/transaction.js';
import { enqueueOutbox } from './outbox.js';
import { redactErrorForLog } from './security.js';

const OUTBOX_LAG_INCIDENT_KEY = 'ops:outbox_lag';
const BACKUP_AGE_INCIDENT_KEY = 'ops:backup_age';

export interface AlertProducerIncidentResult {
  key: string;
  breach: boolean;
  raised: number;
  resolved: number;
  incidentId: string | null;
  summary: string;
}

export interface AlertProducerSummary {
  raised: number;
  resolved: number;
  checked: {
    outboxLag: AlertProducerIncidentResult;
    backupAge: AlertProducerIncidentResult;
  };
}

export interface AlertProducerOptions {
  now?: Date;
  logger?: { info(message: string): void; error(message: string): void };
}

async function readOpsThreshold(
  db: Pick<DbPool, 'query'>,
  key: string,
  fallback: number
): Promise<number> {
  const result = await db.query<{ value: unknown }>(
    `SELECT value FROM threshold_settings WHERE category = 'OPS' AND threshold_key = $1`,
    [key]
  );
  const raw = result.rows[0]?.value;
  const value = typeof raw === 'number' ? raw : Number(raw);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

interface ProducerEvaluation {
  baseKey: string;
  category: 'outbox' | 'backup' | 'external';
  severity: 'warning' | 'critical';
  title: string;
  breach: boolean;
  summary: string;
  details: Record<string, unknown>;
}

interface ActiveIncidentRow {
  id: string;
  incident_key: string;
  title: string;
  summary: string;
  severity: string;
}

/**
 * Keep (or create) an open incident for a breach; auto-resolve active ones on
 * recovery. Emits notification only on transition (new incident / resolved).
 */
async function syncIncident(
  pool: DbPool,
  evaluation: ProducerEvaluation,
  now: Date
): Promise<Pick<AlertProducerIncidentResult, 'raised' | 'resolved' | 'incidentId'>> {
  return withTransaction(pool, async client => {
    const active = await client.query<ActiveIncidentRow>(
      `SELECT id, incident_key, title, summary, severity FROM alert_incidents
       WHERE (incident_key = $1 OR incident_key LIKE $1 || ':%')
         AND status IN ('open', 'acknowledged')
       ORDER BY detected_at DESC, id DESC
       FOR UPDATE`,
      [evaluation.baseKey]
    );
    if (evaluation.breach) {
      if (active.rows[0]) {
        const current = active.rows[0];
        if (current.summary !== evaluation.summary || current.severity !== evaluation.severity) {
          await client.query(
            `UPDATE alert_incidents SET summary = $2, severity = $3, details = $4::jsonb, updated_at = $5
             WHERE id = $1`,
            [current.id, evaluation.summary, evaluation.severity, JSON.stringify(evaluation.details), now]
          );
        }
        return { raised: 0, resolved: 0, incidentId: current.id };
      }
      // No active incident: use the base key once, then timestamped keys for recurrences.
      const used = await client.query('SELECT 1 FROM alert_incidents WHERE incident_key LIKE $1 || \'%\'', [evaluation.baseKey]);
      const incidentKey =
        used.rowCount && used.rowCount > 0
          ? `${evaluation.baseKey}:${now.toISOString()}`
          : evaluation.baseKey;
      const id = randomUUID();
      await client.query(
        `INSERT INTO alert_incidents
          (id, incident_key, category, severity, title, summary, status, source, details, detected_at, first_notified_at)
         VALUES ($1, $2, $3, $4, $5, $6, 'open', $7, $8::jsonb, $9, $9)`,
        [
          id,
          incidentKey,
          evaluation.category,
          evaluation.severity,
          evaluation.title,
          evaluation.summary,
          'alert-producer',
          JSON.stringify(evaluation.details),
          now,
        ]
      );
      await enqueueOutbox(client, {
        eventType: 'SYSTEM_ALERT_RAISED',
        aggregateType: 'alert_incident',
        aggregateId: id,
        data: { alertTitle: evaluation.title.slice(0, 120), alertSummary: evaluation.summary.slice(0, 900) },
        dedupeSeed: `alert-raised:${id}`,
      });
      await writeAudit(client, {
        actorType: 'system',
        actorLabel: 'alert-producer',
        action: 'ALERT_INCIDENT_RAISED',
        targetType: 'alert_incident',
        targetId: id,
        details: {
          incidentKey,
          category: evaluation.category,
          severity: evaluation.severity,
          source: 'alert-producer',
        },
      });
      return { raised: 1, resolved: 0, incidentId: id };
    }
    if (active.rows.length === 0) return { raised: 0, resolved: 0, incidentId: null };
    let resolvedCount = 0;
    let lastId: string | null = null;
    for (const row of active.rows) {
      await client.query(
        `UPDATE alert_incidents
         SET status = 'resolved', resolved_at = $2, resolution_note = $3, updated_at = $2
         WHERE id = $1`,
        [row.id, now, 'Auto-resolved: condition recovered.']
      );
      await enqueueOutbox(client, {
        eventType: 'SYSTEM_ALERT_RESOLVED',
        aggregateType: 'alert_incident',
        aggregateId: row.id,
        data: {
          alertTitle: row.title.slice(0, 120),
          alertSummary: `Recovered: ${evaluation.summary}`.slice(0, 900),
        },
        dedupeSeed: `alert-resolved:${row.id}`,
      });
      await writeAudit(client, {
        actorType: 'system',
        actorLabel: 'alert-producer',
        action: 'ALERT_INCIDENT_AUTO_RESOLVED',
        targetType: 'alert_incident',
        targetId: row.id,
        details: { incidentKey: row.incident_key, category: evaluation.category },
      });
      resolvedCount += 1;
      lastId = row.id;
    }
    return { raised: 0, resolved: resolvedCount, incidentId: lastId };
  });
}

async function evaluateOutboxLag(
  pool: DbPool,
  now: Date
): Promise<ProducerEvaluation> {
  const thresholdMinutes = await readOpsThreshold(pool, 'outbox_lag_alert_minutes', 15);
  const result = await pool.query<{ due_count: number; oldest_created_at: Date | null }>(
    `SELECT COUNT(*)::int AS due_count, MIN(created_at) AS oldest_created_at
     FROM domain_outbox
     WHERE status IN ('pending', 'retry') AND next_attempt_at <= $1`,
    [now]
  );
  const dueCount = Number(result.rows[0]?.due_count ?? 0);
  const oldest = result.rows[0]?.oldest_created_at ?? null;
  const ageMinutes = oldest ? Math.max(0, Math.floor((now.getTime() - oldest.getTime()) / 60_000)) : 0;
  const breach = dueCount > 0 && ageMinutes >= thresholdMinutes;
  return {
    baseKey: OUTBOX_LAG_INCIDENT_KEY,
    category: 'outbox',
    severity: 'critical',
    title: 'Outbox lag high',
    breach,
    summary: breach
      ? `Oldest due outbox event is ${ageMinutes} minute(s) old (${dueCount} due row(s)); threshold ${thresholdMinutes} minute(s). Notifications may be delayed.`
      : `Outbox lag normal: ${dueCount} due row(s), oldest ${ageMinutes} minute(s) old (threshold ${thresholdMinutes}).`,
    details: {
      dueCount,
      oldestCreatedAt: oldest ? oldest.toISOString() : null,
      ageMinutes,
      thresholdMinutes,
    },
  };
}

async function evaluateBackupAge(pool: DbPool, now: Date): Promise<ProducerEvaluation> {
  const thresholdHours = await readOpsThreshold(pool, 'backup_age_alert_hours', 26);
  const result = await pool.query<{ id: string; backup_type: string; completed_at: Date }>(
    `SELECT id, backup_type, completed_at FROM backup_runs
     WHERE status IN ('completed', 'verified') AND completed_at IS NOT NULL
     ORDER BY completed_at DESC LIMIT 1`
  );
  const latest = result.rows[0];
  if (!latest) {
    return {
      baseKey: BACKUP_AGE_INCIDENT_KEY,
      category: 'backup',
      severity: 'warning',
      title: 'Backup age high',
      breach: false,
      summary: 'No completed backup is recorded yet (N/A).',
      details: { latestBackupId: null, ageHours: null, thresholdHours, skipped: 'no_backup_history' },
    };
  }
  const ageHours = Math.max(0, (now.getTime() - latest.completed_at.getTime()) / 3_600_000);
  const breach = ageHours >= thresholdHours;
  const roundedAge = Math.round(ageHours * 100) / 100;
  return {
    baseKey: BACKUP_AGE_INCIDENT_KEY,
    category: 'backup',
    severity: 'warning',
    title: 'Backup age high',
    breach,
    summary: breach
      ? `Latest completed backup (${latest.backup_type}) is ${roundedAge} hour(s) old; threshold ${thresholdHours} hour(s).`
      : `Latest completed backup (${latest.backup_type}) is ${roundedAge} hour(s) old (threshold ${thresholdHours}).`,
    details: {
      latestBackupId: latest.id,
      latestBackupType: latest.backup_type,
      latestCompletedAt: latest.completed_at.toISOString(),
      ageHours: roundedAge,
      thresholdHours,
    },
  };
}

/**
 * Evaluate alert producers once. Never throws for a single producer failure:
 * failures are counted in `errors` so one broken probe cannot stop outbox
 * delivery; callers should log them.
 */
export async function evaluateAlertProducers(
  pool: DbPool,
  options: AlertProducerOptions = {}
): Promise<AlertProducerSummary & { errors: number }> {
  const now = options.now ?? new Date();
  let errors = 0;
  const runEvaluation = async (
    evaluate: () => Promise<ProducerEvaluation>
  ): Promise<AlertProducerIncidentResult> => {
    let evaluation: ProducerEvaluation | null = null;
    try {
      evaluation = await evaluate();
      const sync = await syncIncident(pool, evaluation, now);
      return {
        key: evaluation.baseKey,
        breach: evaluation.breach,
        raised: sync.raised,
        resolved: sync.resolved,
        incidentId: sync.incidentId,
        summary: evaluation.summary,
      };
    } catch (error) {
      errors += 1;
      options.logger?.error(
        `[outbox-worker] alert producer failed: ${redactErrorForLog(error, { includeStack: false }).message}`
      );
      return {
        key: evaluation?.baseKey ?? 'unknown',
        breach: false,
        raised: 0,
        resolved: 0,
        incidentId: null,
        summary: 'producer failed',
      };
    }
  };
  const outboxLag = await runEvaluation(() => evaluateOutboxLag(pool, now));
  const backupAge = await runEvaluation(() => evaluateBackupAge(pool, now));
  return {
    raised: outboxLag.raised + backupAge.raised,
    resolved: outboxLag.resolved + backupAge.resolved,
    checked: { outboxLag, backupAge },
    errors,
  };
}

export { OUTBOX_LAG_INCIDENT_KEY, BACKUP_AGE_INCIDENT_KEY };
