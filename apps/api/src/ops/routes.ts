/**
 * P35/P36 operations metadata routes.
 *
 * Mount point (Lead integration):
 *   app.use('/api/admin/ops', createOpsAdminRouter(pool, config));
 *
 * Permissions: backups/restore drills -> `ops.backup.manage`; audit archive
 * requests -> `audit.archive.manage`; thresholds read -> either threshold
 * permission (or read-all); business threshold updates -> 
 * `thresholds.business.manage`; FINANCE/SECURITY/OPS thresholds require
 * step-up `SECURITY_POLICY_CHANGE` and are rejected here with 409
 * `step_up_required` until that step-up consumer is wired (not silently
 * allowed). No backup artifact is created and no restore is performed by this
 * API: it records/reads maintenance metadata only; real backup/restore and
 * audit archiving run through maintenance scripts (`scripts/v1/`).
 */

import { randomUUID } from 'node:crypto';
import { Router, type Request } from 'express';
import { requireAuth, requirePermission, requireUserType } from '../auth/session.js';
import type { AuthConfig } from '../auth/types.js';
import { writeAudit } from '../audit/audit.js';
import type { DbPool } from '../db/pool.js';
import { withTransaction } from '../db/transaction.js';
import { requireCsrfForUnsafeMethods } from '../http/csrf.js';
import { asyncHandler, HttpError } from '../http/errors.js';
import { isUuid, parseLimit, singleQueryValue, toIso } from '../notifications/validation.js';
import { createAuditExportJob, listExportJobs } from '../analytics/exports.js';
import {
  approveMaintenanceWindow,
  cancelMaintenanceWindow,
  endMaintenanceWindow,
  getMaintenanceWindow,
  listMaintenanceWindows,
  maintenanceStepUp,
  requestMaintenanceWindow,
  startMaintenanceWindow,
} from './maintenance.js';
import { runHighRiskWithStepUpAudit, consumeStepUpInTransaction } from '../security/stepUpService.js';
import { STEP_UP_ACTIONS, buildStepUpTarget } from '../security/stepUp.js';

const BACKUP_TYPES = ['daily_full', 'hourly_wal', 'pre_upgrade', 'restore_drill', 'manual_full'] as const;
const BACKUP_STATUSES = ['pending', 'running', 'completed', 'failed', 'verified'] as const;
const DRILL_STATUSES = ['planned', 'running', 'passed', 'failed'] as const;
const THRESHOLD_CATEGORIES = [
  'SALES', 'INVENTORY', 'CUSTOMER', 'FULFILLMENT', 'PRICING', 'FINANCE', 'SECURITY', 'OPS',
] as const;
const BUSINESS_THRESHOLD_CATEGORIES = ['SALES', 'INVENTORY', 'CUSTOMER', 'FULFILLMENT', 'PRICING'] as const;

function bad(code: string, message: string): HttpError {
  return new HttpError(400, code, message);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function q(req: Request, key: string): string | undefined {
  return singleQueryValue(req.query[key]);
}

function noStore(res: { setHeader(name: string, value: string): void }): void {
  res.setHeader('Cache-Control', 'no-store');
}

function optionalIso(value: unknown, field: string): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') throw bad('invalid_request', `${field} must be an ISO timestamp.`);
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime())) throw bad('invalid_request', `${field} must be an ISO timestamp.`);
  return parsed.toISOString();
}

function optionalInt(value: unknown, field: string, min = 0, max = Number.MAX_SAFE_INTEGER): number | null {
  if (value === undefined || value === null || value === '') return null;
  const number = Number(value);
  if (!Number.isInteger(number) || number < min || number > max) {
    throw bad('invalid_request', `${field} must be an integer between ${min} and ${max}.`);
  }
  return number;
}

export function createOpsAdminRouter(pool: DbPool, config: AuthConfig): Router {
  const router = Router();
  router.use(
    requireAuth(pool, config),
    requireUserType('internal'),
    requireCsrfForUnsafeMethods(config.cookieSecure),
    (_req, res, next) => {
      noStore(res);
      next();
    }
  );

  // ---- Backup / restore metadata (P36) -----------------------------------
  router.get(
    '/backups',
    requirePermission('ops.backup.manage'),
    asyncHandler(async (req, res) => {
      const limit = parseLimit(req.query.limit, { fallback: 50, max: 200, code: 'invalid_limit', field: 'limit' });
      const rows = await pool.query(
        `SELECT * FROM backup_runs ORDER BY created_at DESC, id DESC LIMIT $1`,
        [limit]
      );
      res.status(200).json({ backups: rows.rows.map(mapBackupRow), limit });
    })
  );
  router.post(
    '/backups',
    requirePermission('ops.backup.manage'),
    asyncHandler(async (req, res) => {
      const input = asRecord(req.body);
      if (!input) throw bad('invalid_request', 'Request body must be an object.');
      const backupType = typeof input.backupType === 'string' ? input.backupType : '';
      if (!(BACKUP_TYPES as readonly string[]).includes(backupType)) {
        throw bad('invalid_backup_type', 'backupType is invalid.');
      }
      const status = input.status === undefined ? 'pending' : String(input.status);
      if (!(BACKUP_STATUSES as readonly string[]).includes(status)) {
        throw bad('invalid_status', 'status is invalid.');
      }
      const checksum = typeof input.checksumSha256 === 'string' ? input.checksumSha256.trim() : null;
      if (checksum !== null && !/^[a-f0-9]{64}$/.test(checksum)) {
        throw bad('invalid_checksum', 'checksumSha256 must be 64 lower-case hex characters.');
      }
      const storageRef = typeof input.storageLocationRef === 'string' ? input.storageLocationRef.trim() : null;
      if (storageRef !== null && (storageRef.length === 0 || storageRef.length > 500)) {
        throw bad('invalid_storage_ref', 'storageLocationRef must be 1..500 characters.');
      }
      const terminal = status === 'completed' || status === 'verified';
      if (terminal && (!checksum || !storageRef)) {
        throw bad('invalid_request', 'completed/verified backups require checksumSha256 and storageLocationRef.');
      }
      const startedAt = optionalIso(input.startedAt, 'startedAt');
      const completedAt = optionalIso(input.completedAt, 'completedAt') ?? (terminal ? new Date().toISOString() : null);
      const sourceSnapshotAt = optionalIso(input.sourceSnapshotAt, 'sourceSnapshotAt');
      const sizeBytes = optionalInt(input.sizeBytes, 'sizeBytes', 0);
      const rpoMinutes = optionalInt(input.rpoMinutes, 'rpoMinutes', 0, 525600);
      const notes = typeof input.notes === 'string' ? input.notes.trim() : '';
      if (notes.length > 1000) throw bad('invalid_notes', 'notes must be at most 1000 characters.');
      const encryptionKeyRef =
        typeof input.encryptionKeyRef === 'string' ? input.encryptionKeyRef.trim().slice(0, 200) : null;
      const errorCode = typeof input.errorCode === 'string' ? input.errorCode.trim().slice(0, 64) : null;
      const manifest = asRecord(input.manifest) ?? {};
      return withTransaction(pool, async client => {
        const id = randomUUID();
        const inserted = await client.query(
          `INSERT INTO backup_runs
            (id, backup_type, status, started_at, completed_at, source_snapshot_at, size_bytes,
             checksum_sha256, storage_location_ref, encryption_key_ref, manifest, rpo_minutes,
             error_code, notes)
           VALUES ($1, $2, $3, $4::timestamptz, $5::timestamptz, $6::timestamptz, $7, $8, $9, $10,
                   $11::jsonb, $12, $13, $14)
           RETURNING *`,
          [id, backupType, status, startedAt, completedAt, sourceSnapshotAt, sizeBytes, checksum, storageRef, encryptionKeyRef, JSON.stringify(manifest), rpoMinutes, errorCode, notes]
        );
        await writeAudit(client, {
          actorType: 'internal',
          actorId: req.auth!.user.id,
          actorLabel: req.auth!.user.username,
          action: 'OPS_BACKUP_RUN_RECORDED',
          targetType: 'backup_run',
          targetId: id,
          details: { backupType, status, sizeBytes, rpoMinutes, hasChecksum: checksum !== null },
        });
        res.status(201).json({ backup: mapBackupRow(inserted.rows[0]) });
      });
    })
  );

  router.get(
    '/restore-drills',
    requirePermission('ops.backup.manage'),
    asyncHandler(async (req, res) => {
      const limit = parseLimit(req.query.limit, { fallback: 50, max: 200, code: 'invalid_limit', field: 'limit' });
      const rows = await pool.query(`SELECT * FROM restore_drills ORDER BY created_at DESC, id DESC LIMIT $1`, [limit]);
      res.status(200).json({ drills: rows.rows.map(mapDrillRow), limit });
    })
  );
  router.post(
    '/restore-drills',
    requirePermission('ops.backup.manage'),
    asyncHandler(async (req, res) => {
      const input = asRecord(req.body);
      if (!input) throw bad('invalid_request', 'Request body must be an object.');
      const status = input.status === undefined ? 'planned' : String(input.status);
      if (!(DRILL_STATUSES as readonly string[]).includes(status)) throw bad('invalid_status', 'status is invalid.');
      const backupRunId = input.backupRunId === undefined || input.backupRunId === null ? null : String(input.backupRunId);
      if (backupRunId !== null && !/^[0-9a-f-]{36}$/i.test(backupRunId)) {
        throw bad('invalid_backup_run', 'backupRunId must be a UUID.');
      }
      const terminal = status === 'passed' || status === 'failed';
      const startedAt = optionalIso(input.startedAt, 'startedAt');
      const completedAt = optionalIso(input.completedAt, 'completedAt') ?? (terminal ? new Date().toISOString() : null);
      const durationSeconds = optionalInt(input.durationSeconds, 'durationSeconds', 0);
      const rpoMinutes = optionalInt(input.rpoMinutes, 'rpoMinutes', 0, 525600);
      const rtoMinutes = optionalInt(input.rtoMinutes, 'rtoMinutes', 0, 525600);
      const verifiedChecks = asRecord(input.verifiedChecks) ?? {};
      const notes = typeof input.notes === 'string' ? input.notes.trim() : '';
      if (notes.length > 2000) throw bad('invalid_notes', 'notes must be at most 2000 characters.');
      return withTransaction(pool, async client => {
        if (backupRunId !== null) {
          const backup = await client.query(`SELECT id FROM backup_runs WHERE id = $1`, [backupRunId]);
          if (!backup.rows[0]) throw bad('invalid_backup_run', 'backupRunId does not exist.');
        }
        const id = randomUUID();
        const inserted = await client.query(
          `INSERT INTO restore_drills
            (id, backup_run_id, status, started_at, completed_at, duration_seconds, verified_checks,
             rpo_minutes, rto_minutes, performed_by_user_id, notes)
           VALUES ($1, $2, $3, $4::timestamptz, $5::timestamptz, $6, $7::jsonb, $8, $9, $10, $11)
           RETURNING *`,
          [id, backupRunId, status, startedAt, completedAt, durationSeconds, JSON.stringify(verifiedChecks), rpoMinutes, rtoMinutes, req.auth!.user.id, notes]
        );
        await writeAudit(client, {
          actorType: 'internal',
          actorId: req.auth!.user.id,
          actorLabel: req.auth!.user.username,
          action: 'OPS_RESTORE_DRILL_RECORDED',
          targetType: 'restore_drill',
          targetId: id,
          details: { backupRunId, status, rpoMinutes, rtoMinutes },
        });
        res.status(201).json({ drill: mapDrillRow(inserted.rows[0]) });
      });
    })
  );

  // ---- Audit archive requests (P35) --------------------------------------
  router.get(
    '/audit-archives',
    requirePermission('audit.archive.manage'),
    asyncHandler(async (req, res) => {
      const limit = parseLimit(req.query.limit, { fallback: 50, max: 200, code: 'invalid_limit', field: 'limit' });
      const rows = await pool.query(`SELECT * FROM audit_archive_runs ORDER BY created_at DESC, id DESC LIMIT $1`, [limit]);
      res.status(200).json({ runs: rows.rows.map(mapArchiveRow), limit });
    })
  );
  router.get(
    '/audit-archives/:id',
    asyncHandler(async (req, res) => {
      const permissions = req.auth!.user.permissions;
      if (!permissions.includes('audit.archive.manage') && !permissions.includes('audit.read')) {
        throw new HttpError(403, 'forbidden', 'Audit archive or audit read permission is required.');
      }
      if (!isUuid(req.params.id)) throw new HttpError(404, 'archive_run_not_found', 'Audit archive run not found.');
      const id = req.params.id.toLowerCase();
      const run = await pool.query(`SELECT * FROM audit_archive_runs WHERE id = $1`, [id]);
      if (!run.rows[0]) throw new HttpError(404, 'archive_run_not_found', 'Audit archive run not found.');
      const items = await pool.query(
        `SELECT audit_log_id, audit_created_at FROM audit_archive_items
         WHERE archive_run_id = $1 ORDER BY audit_created_at ASC, audit_log_id ASC LIMIT 500`,
        [id]
      );
      res.status(200).json({
        run: mapArchiveRow(run.rows[0]),
        items: items.rows.map(row => ({
          auditLogId: row.audit_log_id,
          auditCreatedAt: toIso(row.audit_created_at),
        })),
        itemsTruncated: Number(run.rows[0].row_count ?? 0) > items.rows.length,
        note: 'Archived evidence remains readable through GET /api/admin/audit-logs?archived=true&archiveRunId=<id>; archive completion is written back by scripts/v1/archive-audit.mjs --record-run.',
      });
    })
  );
  router.post(
    '/audit-archives',
    requirePermission('audit.archive.manage'),
    asyncHandler(async (req, res) => {
      const input = asRecord(req.body);
      if (!input) throw bad('invalid_request', 'Request body must be an object.');
      const category = typeof input.category === 'string' ? input.category : 'STANDARD';
      const periodStart = optionalIso(input.periodStart, 'periodStart');
      const periodEnd = optionalIso(input.periodEnd, 'periodEnd');
      if (!periodStart || !periodEnd) throw bad('invalid_request', 'periodStart and periodEnd are required.');
      if (new Date(periodEnd).getTime() <= new Date(periodStart).getTime()) {
        throw bad('invalid_period', 'periodEnd must be after periodStart.');
      }
      return withTransaction(pool, async client => {
        const policy = await client.query(`SELECT category FROM audit_retention_policies WHERE category = $1`, [category]);
        if (!policy.rows[0]) throw bad('invalid_category', 'category is not an audit retention policy.');
        const id = randomUUID();
        const inserted = await client.query(
          `INSERT INTO audit_archive_runs (id, category, period_start, period_end, status, triggered_by_user_id)
           VALUES ($1, $2, $3::timestamptz, $4::timestamptz, 'pending', $5) RETURNING *`,
          [id, category, periodStart, periodEnd, req.auth!.user.id]
        );
        await writeAudit(client, {
          actorType: 'internal',
          actorId: req.auth!.user.id,
          actorLabel: req.auth!.user.username,
          action: 'AUDIT_ARCHIVE_REQUESTED',
          targetType: 'audit_archive_run',
          targetId: id,
          details: { category, periodStart, periodEnd },
        });
        res.status(201).json({ run: mapArchiveRow(inserted.rows[0]) });
      });
    })
  );

  // ---- Audit exports (P35) ------------------------------------------------
  router.get(
    '/audit-exports',
    requirePermission('audit.export'),
    asyncHandler(async (req, res) => {
      res.status(200).json(
        await listExportJobs(pool, req.auth!, {
          reportType: 'AUDIT_LOGS',
          limit: req.query.limit,
          offset: req.query.offset,
        })
      );
    })
  );
  router.post(
    '/audit-exports',
    requirePermission('audit.export'),
    asyncHandler(async (req, res) => {
      const result = await createAuditExportJob(pool, req.auth!, req.body);
      res.status(result.idempotentReplay ? 200 : 201).json(result);
    })
  );

  // ---- Maintenance / restore windows (P35/P36) ----------------------------
  router.get(
    '/maintenance-windows',
    requirePermission('ops.maintenance.manage'),
    asyncHandler(async (req, res) => {
      res.status(200).json({
        windows: await listMaintenanceWindows(pool, { status: req.query.status, limit: req.query.limit }),
      });
    })
  );
  router.post(
    '/maintenance-windows',
    requirePermission('ops.maintenance.manage'),
    asyncHandler(async (req, res) => {
      res.status(201).json({ window: await requestMaintenanceWindow(pool, req.auth!, req.body) });
    })
  );
  router.get(
    '/maintenance-windows/:id',
    requirePermission('ops.maintenance.manage'),
    asyncHandler(async (req, res) => {
      res.status(200).json({ window: await getMaintenanceWindow(pool, req.params.id) });
    })
  );
  router.post(
    '/maintenance-windows/:id/approve',
    requirePermission('ops.maintenance.manage'),
    asyncHandler(async (req, res) => {
      await getMaintenanceWindow(pool, req.params.id);
      const ctx = maintenanceStepUp(req.params.id.toLowerCase());
      const window = await runHighRiskWithStepUpAudit(pool, req.auth!, req, ctx, () =>
        approveMaintenanceWindow(pool, config, req, req.params.id)
      );
      res.status(200).json({ window });
    })
  );
  router.post(
    '/maintenance-windows/:id/start',
    requirePermission('ops.maintenance.manage'),
    asyncHandler(async (req, res) => {
      await getMaintenanceWindow(pool, req.params.id);
      const ctx = maintenanceStepUp(req.params.id.toLowerCase());
      const window = await runHighRiskWithStepUpAudit(pool, req.auth!, req, ctx, () =>
        startMaintenanceWindow(pool, config, req, req.params.id)
      );
      res.status(200).json({ window });
    })
  );
  router.post(
    '/maintenance-windows/:id/end',
    requirePermission('ops.maintenance.manage'),
    asyncHandler(async (req, res) => {
      res.status(200).json({ window: await endMaintenanceWindow(pool, req.auth!, req.params.id, req.body) });
    })
  );
  router.post(
    '/maintenance-windows/:id/cancel',
    requirePermission('ops.maintenance.manage'),
    asyncHandler(async (req, res) => {
      res.status(200).json({ window: await cancelMaintenanceWindow(pool, req.auth!, req.params.id) });
    })
  );

  // ---- Thresholds (P35) --------------------------------------------------
  const thresholdRead = (
    req: Request,
    res: { status(code: number): { json(body: unknown): void } },
    next: () => void
  ): void => {
    const permissions = req.auth?.user.permissions ?? [];
    if (
      !permissions.includes('thresholds.business.manage') &&
      !permissions.includes('thresholds.finance_security.manage')
    ) {
      res.status(403).json({ error: { code: 'forbidden', message: 'Threshold read permission is required.' } });
      return;
    }
    next();
  };
  router.get(
    '/thresholds',
    thresholdRead,
    asyncHandler(async (req, res) => {
      const category = q(req, 'category');
      if (category !== undefined && !(THRESHOLD_CATEGORIES as readonly string[]).includes(category)) {
        throw bad('invalid_category', 'category filter is invalid.');
      }
      const rows = await pool.query(
        `SELECT category, threshold_key, value, description, updated_by_user_id, updated_at
         FROM threshold_settings ${category ? 'WHERE category = $1' : ''}
         ORDER BY category, threshold_key`,
        category ? [category] : []
      );
      res.status(200).json({
        thresholds: rows.rows.map(row => ({
          category: row.category,
          thresholdKey: row.threshold_key,
          value: row.value,
          description: row.description,
          updatedByUserId: row.updated_by_user_id,
          updatedAt: toIso(row.updated_at),
        })),
      });
    })
  );
  router.patch(
    '/thresholds',
    asyncHandler(async (req, res) => {
      const input = asRecord(req.body);
      const updates = input?.updates;
      if (!Array.isArray(updates) || updates.length === 0) {
        throw bad('invalid_request', 'updates must be a non-empty array.');
      }
      if (updates.length > 50) throw bad('invalid_request', 'At most 50 threshold updates are allowed per request.');
      const categories: string[] = [];
      for (const entry of updates) {
        const row = asRecord(entry);
        if (!row) throw bad('invalid_request', 'Each threshold update must be an object.');
        const category = typeof row.category === 'string' ? row.category : '';
        if (!(THRESHOLD_CATEGORIES as readonly string[]).includes(category)) {
          throw bad('invalid_category', 'threshold category is invalid.');
        }
        categories.push(category);
      }
      const permissions = req.auth!.user.permissions;
      const hasAdminCategory = categories.some(
        category => !(BUSINESS_THRESHOLD_CATEGORIES as readonly string[]).includes(category)
      );
      if (hasAdminCategory) {
        if (!permissions.includes('thresholds.finance_security.manage')) {
          throw new HttpError(
            403,
            'forbidden',
            'FINANCE/SECURITY/OPS thresholds require thresholds.finance_security.manage (admin only).'
          );
        }
      } else if (!permissions.includes('thresholds.business.manage')) {
        throw new HttpError(403, 'forbidden', 'Business threshold updates require thresholds.business.manage.');
      }
      // Validate before consuming a one-time step-up token so a malformed
      // request cannot burn the challenge.
      const validated: Array<{ category: string; thresholdKey: string; value: unknown }> = [];
      for (const entry of updates) {
        const row = asRecord(entry)!;
        const category = String(row.category);
        const thresholdKey = typeof row.thresholdKey === 'string' ? row.thresholdKey.trim() : '';
        if (!/^[a-z][a-z0-9_]{1,63}$/.test(thresholdKey)) {
          throw bad('invalid_threshold_key', 'thresholdKey is invalid.');
        }
        if (row.value === undefined) throw bad('invalid_request', 'threshold value is required.');
        const valueType = typeof row.value;
        if (!['number', 'string', 'boolean'].includes(valueType)) {
          throw bad('invalid_threshold_value', 'threshold value must be a number, string or boolean.');
        }
        if (typeof row.value === 'number' && !Number.isFinite(row.value)) {
          throw bad('invalid_threshold_value', 'threshold value must be finite.');
        }
        if (JSON.stringify(row.value).length > 200) {
          throw bad('invalid_threshold_value', 'threshold value is too long.');
        }
        validated.push({ category, thresholdKey, value: row.value });
      }
      const run = async () =>
        withTransaction(pool, async client => {
          let stepUpChallengeId: string | null = null;
          if (hasAdminCategory) {
            const consumed = await consumeStepUpInTransaction(
              client,
              req.auth!,
              config.securityEncryptionKey,
              {
                action: STEP_UP_ACTIONS.SECURITY_POLICY_CHANGE,
                target: buildStepUpTarget('thresholds', 'policy'),
                params: { updates },
                token: req.get('X-Step-Up-Token') ?? undefined,
              }
            );
            stepUpChallengeId = consumed.challengeId;
          }
          const changed: Array<{ category: string; thresholdKey: string }> = [];
          for (const item of validated) {
            const updated = await client.query(
              `UPDATE threshold_settings SET value = $3::jsonb, updated_by_user_id = $4, updated_at = now()
               WHERE category = $1 AND threshold_key = $2 RETURNING category, threshold_key`,
              [item.category, item.thresholdKey, JSON.stringify(item.value), req.auth!.user.id]
            );
            if (!updated.rows[0]) {
              throw bad('invalid_threshold_key', 'Threshold does not exist; create it through a migration/seed first.');
            }
            changed.push({ category: item.category, thresholdKey: item.thresholdKey });
          }
          await writeAudit(client, {
            actorType: 'internal',
            actorId: req.auth!.user.id,
            actorLabel: req.auth!.user.username,
            action: 'THRESHOLD_UPDATED',
            targetType: 'threshold_settings',
            details: {
              changed,
              categories: [...new Set(categories)],
              stepUpChallengeId,
            },
          });
          return { updated: changed, stepUpChallengeId };
        });
      const result = hasAdminCategory
        ? await runHighRiskWithStepUpAudit(
            pool,
            req.auth!,
            req,
            { action: STEP_UP_ACTIONS.SECURITY_POLICY_CHANGE, target: buildStepUpTarget('thresholds', 'policy') },
            run
          )
        : await run();
      res.status(200).json(result);
    })
  );

  return router;
}

function mapBackupRow(row: Record<string, any>) {
  return {
    id: row.id,
    backupType: row.backup_type,
    status: row.status,
    startedAt: toIso(row.started_at),
    completedAt: toIso(row.completed_at),
    sourceSnapshotAt: toIso(row.source_snapshot_at),
    sizeBytes: row.size_bytes === null || row.size_bytes === undefined ? null : Number(row.size_bytes),
    checksumSha256: row.checksum_sha256,
    storageLocationRef: row.storage_location_ref,
    encryptionKeyRef: row.encryption_key_ref,
    manifest: row.manifest ?? {},
    rpoMinutes: row.rpo_minutes === null || row.rpo_minutes === undefined ? null : Number(row.rpo_minutes),
    errorCode: row.error_code,
    notes: row.notes,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

function mapDrillRow(row: Record<string, any>) {
  return {
    id: row.id,
    backupRunId: row.backup_run_id,
    status: row.status,
    startedAt: toIso(row.started_at),
    completedAt: toIso(row.completed_at),
    durationSeconds: row.duration_seconds === null || row.duration_seconds === undefined ? null : Number(row.duration_seconds),
    verifiedChecks: row.verified_checks ?? {},
    rpoMinutes: row.rpo_minutes === null || row.rpo_minutes === undefined ? null : Number(row.rpo_minutes),
    rtoMinutes: row.rto_minutes === null || row.rto_minutes === undefined ? null : Number(row.rto_minutes),
    performedByUserId: row.performed_by_user_id,
    notes: row.notes,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

function mapArchiveRow(row: Record<string, any>) {
  return {
    id: row.id,
    category: row.category,
    periodStart: toIso(row.period_start),
    periodEnd: toIso(row.period_end),
    status: row.status,
    rowCount: Number(row.row_count ?? 0),
    archiveStorageKey: row.archive_storage_key,
    archiveSha256: row.archive_sha256,
    encryptionKeyRef: row.encryption_key_ref,
    manifest: row.manifest ?? {},
    startedAt: toIso(row.started_at),
    completedAt: toIso(row.completed_at),
    errorCode: row.error_code,
    triggeredByUserId: row.triggered_by_user_id,
    createdAt: toIso(row.created_at),
  };
}
