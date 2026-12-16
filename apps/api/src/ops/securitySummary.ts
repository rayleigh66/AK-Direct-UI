/**
 * P35 security centre summary (minimal, real SQL, no PII/secrets).
 *
 * Aggregates account/2FA coverage, active sessions, aggregated login-attempt
 * counters, alert incidents, audit retention/archive state, maintenance mode,
 * backup freshness, notification channel configuration and delivery backlog so
 * the security/ops centre can render a single overview without a dozen round
 * trips. Never returns secrets, hashes, IPs or user agent strings.
 *
 * Mount: app.use('/api/admin/security', createSecuritySummaryRouter(pool, config));
 * (before the generic /api/admin router; existing `/security/users/:id` routes
 * remain untouched).
 */

import { Router } from 'express';
import { requireAuth, requireUserType } from '../auth/session.js';
import type { AuthConfig } from '../auth/types.js';
import type { DbPool } from '../db/pool.js';
import { asyncHandler, HttpError } from '../http/errors.js';
import { toIso } from '../notifications/validation.js';
import { getActiveMaintenanceWindow } from './maintenance.js';

export interface SecuritySummary {
  generatedAt: string;
  accounts: {
    internalTotal: number;
    internalActive: number;
    internalMfaActive: number;
    internalMfaCoveragePercent: number | null;
    customerTotal: number;
    customerActive: number;
    customerMfaActive: number;
  };
  sessions: { activeInternal: number; activeCustomer: number };
  loginSecurity: {
    failedAttemptsLast24h: number;
    lockedKeysNow: number;
    note: string;
  };
  alerts: {
    open: number;
    acknowledged: number;
    resolved: number;
    openCritical: number;
    openWarning: number;
    total: number;
  };
  audit: {
    total: number;
    last24h: number;
    archived: number;
    unarchived: number;
    pendingArchiveRuns: number;
    lastArchiveCompletedAt: string | null;
  };
  maintenance: {
    active: { id: string; mode: string; startedAt: string | null } | null;
    requested: number;
    approved: number;
  };
  backups: {
    lastCompletedAt: string | null;
    lastCompletedType: string | null;
    ageHours: number | null;
    ageAlertThresholdHours: number;
    ageBreach: boolean | null;
    failedLast7d: number;
  };
  notifications: {
    channelsTotal: number;
    channelsEnabled: number;
    deliveriesPending: number;
    deliveriesRetry: number;
    deliveriesDeadLetter: number;
    deliveriesUncertain: number;
  };
  notes: string[];
}

async function scalar(db: Pick<DbPool, 'query'>, sql: string, params: unknown[] = []): Promise<number> {
  const result = await db.query<{ count: string | number }>(sql, params);
  return Number(result.rows[0]?.count ?? 0);
}

export async function getSecuritySummary(pool: DbPool): Promise<SecuritySummary> {
  const now = new Date();
  const [
    internalTotal,
    internalActive,
    internalMfaActive,
    customerTotal,
    customerActive,
    customerMfaActive,
    activeInternal,
    activeCustomer,
    failedAttemptsLast24h,
    lockedKeysNow,
    alertOpen,
    alertAck,
    alertResolved,
    alertOpenCritical,
    alertOpenWarning,
    auditTotal,
    auditLast24h,
    auditArchived,
    pendingArchiveRuns,
    lastArchive,
    maintenanceRequested,
    maintenanceApproved,
    channelsTotal,
    channelsEnabled,
    deliveriesPending,
    deliveriesRetry,
    deliveriesDeadLetter,
    deliveriesUncertain,
    failedBackups7d,
    backupThresholdRow,
    latestBackup,
  ] = await Promise.all([
    scalar(pool, `SELECT COUNT(*) AS count FROM internal_users`),
    scalar(pool, `SELECT COUNT(*) AS count FROM internal_users WHERE status = 'active'`),
    scalar(
      pool,
      `SELECT COUNT(DISTINCT m.internal_user_id) AS count FROM mfa_enrollments m
       JOIN internal_users iu ON iu.id = m.internal_user_id
       WHERE m.user_type = 'internal' AND m.status = 'ACTIVE' AND m.internal_user_id IS NOT NULL AND iu.status = 'active'`
    ),
    scalar(pool, `SELECT COUNT(*) AS count FROM customer_users`),
    scalar(pool, `SELECT COUNT(*) AS count FROM customer_users WHERE status = 'active'`),
    scalar(
      pool,
      `SELECT COUNT(DISTINCT m.customer_user_id) AS count FROM mfa_enrollments m
       JOIN customer_users cu ON cu.id = m.customer_user_id
       WHERE m.user_type = 'customer' AND m.status = 'ACTIVE' AND m.customer_user_id IS NOT NULL AND cu.status = 'active'`
    ),
    scalar(
      pool,
      `SELECT COUNT(*) AS count FROM auth_sessions
       WHERE user_type = 'internal' AND revoked_at IS NULL
         AND idle_expires_at > now() AND absolute_expires_at > now()`
    ),
    scalar(
      pool,
      `SELECT COUNT(*) AS count FROM auth_sessions
       WHERE user_type = 'customer' AND revoked_at IS NULL
         AND idle_expires_at > now() AND absolute_expires_at > now()`
    ),
    scalar(
      pool,
      `SELECT COALESCE(SUM(failed_count), 0) AS count FROM login_attempts
       WHERE updated_at >= now() - interval '24 hours'`
    ),
    scalar(pool, `SELECT COUNT(*) AS count FROM login_attempts WHERE locked_until IS NOT NULL AND locked_until > now()`),
    scalar(pool, `SELECT COUNT(*) AS count FROM alert_incidents WHERE status = 'open'`),
    scalar(pool, `SELECT COUNT(*) AS count FROM alert_incidents WHERE status = 'acknowledged'`),
    scalar(pool, `SELECT COUNT(*) AS count FROM alert_incidents WHERE status = 'resolved'`),
    scalar(pool, `SELECT COUNT(*) AS count FROM alert_incidents WHERE status = 'open' AND severity = 'critical'`),
    scalar(pool, `SELECT COUNT(*) AS count FROM alert_incidents WHERE status = 'open' AND severity = 'warning'`),
    scalar(pool, `SELECT COUNT(*) AS count FROM audit_logs`),
    scalar(pool, `SELECT COUNT(*) AS count FROM audit_logs WHERE created_at >= now() - interval '24 hours'`),
    scalar(pool, `SELECT COUNT(*) AS count FROM audit_logs WHERE archived_at IS NOT NULL`),
    scalar(pool, `SELECT COUNT(*) AS count FROM audit_archive_runs WHERE status IN ('pending', 'running')`),
    pool.query<{ completed_at: Date | null }>(
      `SELECT completed_at FROM audit_archive_runs WHERE status = 'completed' ORDER BY completed_at DESC NULLS LAST LIMIT 1`
    ),
    scalar(pool, `SELECT COUNT(*) AS count FROM maintenance_windows WHERE status = 'REQUESTED'`),
    scalar(pool, `SELECT COUNT(*) AS count FROM maintenance_windows WHERE status = 'APPROVED'`),
    scalar(pool, `SELECT COUNT(*) AS count FROM notification_channels`),
    scalar(pool, `SELECT COUNT(*) AS count FROM notification_channels WHERE status = 'enabled'`),
    scalar(pool, `SELECT COUNT(*) AS count FROM notification_deliveries WHERE status = 'pending'`),
    scalar(pool, `SELECT COUNT(*) AS count FROM notification_deliveries WHERE status = 'retry'`),
    scalar(pool, `SELECT COUNT(*) AS count FROM notification_deliveries WHERE status = 'dead_letter'`),
    scalar(pool, `SELECT COUNT(*) AS count FROM notification_deliveries WHERE status = 'uncertain'`),
    scalar(pool, `SELECT COUNT(*) AS count FROM backup_runs WHERE status = 'failed' AND created_at >= now() - interval '7 days'`),
    pool.query<{ value: unknown }>(
      `SELECT value FROM threshold_settings WHERE category = 'OPS' AND threshold_key = 'backup_age_alert_hours'`
    ),
    pool.query<{ backup_type: string; completed_at: Date }>(
      `SELECT backup_type, completed_at FROM backup_runs
       WHERE status IN ('completed', 'verified') AND completed_at IS NOT NULL
       ORDER BY completed_at DESC LIMIT 1`
    ),
  ]);

  const rawThreshold = backupThresholdRow.rows[0]?.value;
  const thresholdNumber = typeof rawThreshold === 'number' ? rawThreshold : Number(rawThreshold);
  const backupAgeThresholdHours = Number.isFinite(thresholdNumber) && thresholdNumber > 0 ? thresholdNumber : 26;
  const latest = latestBackup.rows[0] ?? null;
  const ageHours = latest
    ? Math.round(((now.getTime() - latest.completed_at.getTime()) / 3_600_000) * 100) / 100
    : null;
  const active = await getActiveMaintenanceWindow(pool);

  return {
    generatedAt: now.toISOString(),
    accounts: {
      internalTotal,
      internalActive,
      internalMfaActive,
      internalMfaCoveragePercent:
        internalActive > 0 ? Math.round((internalMfaActive / internalActive) * 10_000) / 100 : null,
      customerTotal,
      customerActive,
      customerMfaActive,
    },
    sessions: { activeInternal, activeCustomer },
    loginSecurity: {
      failedAttemptsLast24h,
      lockedKeysNow,
      note: 'failedAttemptsLast24h sums the aggregated failed_count of login_attempts keys updated in the last 24 hours; no usernames/IPs are returned.',
    },
    alerts: {
      open: alertOpen,
      acknowledged: alertAck,
      resolved: alertResolved,
      openCritical: alertOpenCritical,
      openWarning: alertOpenWarning,
      total: alertOpen + alertAck + alertResolved,
    },
    audit: {
      total: auditTotal,
      last24h: auditLast24h,
      archived: auditArchived,
      unarchived: Math.max(0, auditTotal - auditArchived),
      pendingArchiveRuns,
      lastArchiveCompletedAt: toIso(lastArchive.rows[0]?.completed_at),
    },
    maintenance: {
      active: active ? { id: active.id, mode: active.mode, startedAt: active.startedAt } : null,
      requested: maintenanceRequested,
      approved: maintenanceApproved,
    },
    backups: {
      lastCompletedAt: latest ? latest.completed_at.toISOString() : null,
      lastCompletedType: latest ? latest.backup_type : null,
      ageHours,
      ageAlertThresholdHours: backupAgeThresholdHours,
      ageBreach: ageHours === null ? null : ageHours >= backupAgeThresholdHours,
      failedLast7d: failedBackups7d,
    },
    notifications: {
      channelsTotal,
      channelsEnabled,
      deliveriesPending,
      deliveriesRetry,
      deliveriesDeadLetter,
      deliveriesUncertain,
    },
    notes: [
      'N/A is returned as null (e.g. internalMfaCoveragePercent when no active internal accounts, backup age when no completed backup exists, ageBreach when no backup exists).',
      'The security summary is read-only; all state changes happen through their audited endpoints. "No completed backup yet" is shown as N/A rather than an alert incident.',
    ],
  };
}

export function createSecuritySummaryRouter(pool: DbPool, config: AuthConfig): Router {
  const router = Router();
  router.use(
    requireAuth(pool, config),
    requireUserType('internal'),
    (_req, res, next) => {
      res.setHeader('Cache-Control', 'no-store');
      next();
    }
  );
  router.get(
    '/summary',
    asyncHandler(async (req, res) => {
      const permissions = req.auth!.user.permissions;
      const allowed = [
        'security.manage',
        'audit.read',
        'ops.maintenance.manage',
        'ops.backup.manage',
        'thresholds.finance_security.manage',
      ];
      if (!permissions.some(permission => allowed.includes(permission))) {
        throw new HttpError(403, 'forbidden', 'Security centre access is required.');
      }
      res.status(200).json(await getSecuritySummary(pool));
    })
  );
  return router;
}
