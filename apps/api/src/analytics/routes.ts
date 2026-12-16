/**
 * P30/P31 routes.
 *
 * Mount points (Lead integration):
 *   app.use('/api/admin/analytics', createAdminAnalyticsRouter(pool, config));
 *   app.use('/api/sales/analytics', createSalesAnalyticsRouter(pool, config));
 *   app.use('/api/admin/sales-targets', createAdminSalesTargetsRouter(pool, config));
 *   app.use('/api/sales/sales-targets', createSalesSalesTargetsRouter(pool, config));
 *   app.use('/api/admin/customers', createCrmRouter(pool, config, 'admin'));
 *   app.use('/api/sales/customers', createCrmRouter(pool, config, 'sales'));
 *   app.use('/api/admin', createFollowupCompleteRouter(pool, config));
 *   app.use('/api/sales', createFollowupCompleteRouter(pool, config));
 *   app.use('/api/customer/notes', createCustomerNotesRouter(pool, config));
 *
 * Mount CRM routers before the legacy `/api/admin` and `/api/sales` routers
 * (only `/:companyId/followups*` and `/:companyId/notes*` are matched; unmatched
 * paths pass through).
 */

import { Router, type Request } from 'express';
import { requireAuth, requirePermission, requireUserType } from '../auth/session.js';
import type { AuthConfig } from '../auth/types.js';
import type { DbPool } from '../db/pool.js';
import { requireCsrfForUnsafeMethods } from '../http/csrf.js';
import { asyncHandler, HttpError } from '../http/errors.js';
import { parseLimit, singleQueryValue } from '../notifications/validation.js';
import {
  getAfterSalesReport,
  getCustomersReport,
  getInventoryReport,
  getOrdersReport,
  getSkusReport,
} from './reports.js';
import {
  canDownloadReport,
  createAnalyticsExportJob,
  downloadExportJob,
  getExportJob,
  listExportJobs,
} from './exports.js';
import {
  completeCustomerFollowup,
  createCustomerFollowup,
  createCustomerNote,
  getAnalyticsOverview,
  getPerformance,
  hasReadAll,
  listCustomerFollowups,
  listCustomerNoteVersions,
  listCustomerNotes,
  listSalesTargets,
  updateCustomerFollowup,
  updateCustomerNote,
  upsertSalesTarget,
} from './service.js';

function noStore(res: { setHeader(name: string, value: string): void }): void {
  res.setHeader('Cache-Control', 'no-store');
}

function q(req: Request, key: string): string | undefined {
  return singleQueryValue(req.query[key]);
}

function requireReadAll(req: Request, res: { status(code: number): { json(body: unknown): void } }, next: () => void): void {
  if (!req.auth || !hasReadAll(req.auth)) {
    res.status(403).json({
      error: { code: 'forbidden', message: 'Order supervision permission is required for this analytics view.' },
    });
    return;
  }
  next();
}

export function createAdminAnalyticsRouter(pool: DbPool, config: AuthConfig): Router {
  const router = Router();
  router.use(
    requireAuth(pool, config),
    requireUserType('internal'),
    requirePermission('analytics.read'),
    requireReadAll,
    (_req, res, next) => {
      noStore(res);
      next();
    }
  );
  router.get(
    '/overview',
    asyncHandler(async (req, res) => {
      res.status(200).json(await getAnalyticsOverview(pool, req.auth!, { from: req.query.from, to: req.query.to }));
    })
  );
  router.get(
    '/performance',
    asyncHandler(async (req, res) => {
      res.status(200).json(
        await getPerformance(pool, req.auth!, {
          from: req.query.from,
          to: req.query.to,
          limit: req.query.limit,
        })
      );
    })
  );
  router.get(
    '/orders',
    asyncHandler(async (req, res) => {
      res.status(200).json(await getOrdersReport(pool, req.auth!, req.query as Record<string, unknown>));
    })
  );
  router.get(
    '/customers',
    asyncHandler(async (req, res) => {
      res.status(200).json(await getCustomersReport(pool, req.auth!, req.query as Record<string, unknown>));
    })
  );
  router.get(
    '/skus',
    asyncHandler(async (req, res) => {
      res.status(200).json(await getSkusReport(pool, req.auth!, req.query as Record<string, unknown>));
    })
  );
  router.get(
    '/inventory',
    asyncHandler(async (req, res) => {
      res.status(200).json(await getInventoryReport(pool, req.auth!, req.query as Record<string, unknown>));
    })
  );
  router.get(
    '/after-sales',
    asyncHandler(async (req, res) => {
      res.status(200).json(await getAfterSalesReport(pool, req.auth!, req.query as Record<string, unknown>));
    })
  );
  router.post(
    '/exports',
    requirePermission('analytics.export'),
    requireCsrfForUnsafeMethods(config.cookieSecure),
    asyncHandler(async (req, res) => {
      const result = await createAnalyticsExportJob(pool, req.auth!, req.body);
      res.status(result.idempotentReplay ? 200 : 201).json(result);
    })
  );
  return router;
}

export function createSalesAnalyticsRouter(pool: DbPool, config: AuthConfig): Router {
  const router = Router();
  router.use(
    requireAuth(pool, config),
    requireUserType('internal'),
    requirePermission('analytics.read'),
    (_req, res, next) => {
      noStore(res);
      next();
    }
  );
  router.get(
    '/overview',
    asyncHandler(async (req, res) => {
      res.status(200).json(await getAnalyticsOverview(pool, req.auth!, { from: req.query.from, to: req.query.to }));
    })
  );
  router.get(
    '/performance',
    asyncHandler(async (req, res) => {
      res.status(200).json(
        await getPerformance(pool, req.auth!, {
          from: req.query.from,
          to: req.query.to,
          limit: req.query.limit,
        })
      );
    })
  );
  router.get(
    '/orders',
    asyncHandler(async (req, res) => {
      res.status(200).json(await getOrdersReport(pool, req.auth!, req.query as Record<string, unknown>));
    })
  );
  router.get(
    '/customers',
    asyncHandler(async (req, res) => {
      res.status(200).json(await getCustomersReport(pool, req.auth!, req.query as Record<string, unknown>));
    })
  );
  router.get(
    '/skus',
    asyncHandler(async (req, res) => {
      res.status(200).json(await getSkusReport(pool, req.auth!, req.query as Record<string, unknown>));
    })
  );
  router.get(
    '/inventory',
    asyncHandler(async (req, res) => {
      res.status(200).json(await getInventoryReport(pool, req.auth!, req.query as Record<string, unknown>));
    })
  );
  router.get(
    '/after-sales',
    asyncHandler(async (req, res) => {
      res.status(200).json(await getAfterSalesReport(pool, req.auth!, req.query as Record<string, unknown>));
    })
  );
  router.post(
    '/exports',
    requirePermission('analytics.export'),
    requireCsrfForUnsafeMethods(config.cookieSecure),
    asyncHandler(async (req, res) => {
      const result = await createAnalyticsExportJob(pool, req.auth!, req.body);
      res.status(result.idempotentReplay ? 200 : 201).json(result);
    })
  );
  return router;
}

export function createAdminSalesTargetsRouter(pool: DbPool, config: AuthConfig): Router {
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
  router.get(
    '/',
    requirePermission('analytics.read'),
    requireReadAll,
    asyncHandler(async (req, res) => {
      res.status(200).json({
        targets: await listSalesTargets(pool, req.auth!, {
          periodType: req.query.periodType,
          salesUserId: req.query.salesUserId,
          all: true,
        }),
      });
    })
  );
  router.put(
    '/',
    requirePermission('targets.manage'),
    requireReadAll,
    asyncHandler(async (req, res) => {
      res.status(200).json({ target: await upsertSalesTarget(pool, req.auth!, req.body) });
    })
  );
  return router;
}

export function createSalesSalesTargetsRouter(pool: DbPool, config: AuthConfig): Router {
  const router = Router();
  router.use(
    requireAuth(pool, config),
    requireUserType('internal'),
    requirePermission('analytics.read'),
    (_req, res, next) => {
      noStore(res);
      next();
    }
  );
  router.get(
    '/',
    asyncHandler(async (req, res) => {
      res.status(200).json({
        targets: await listSalesTargets(pool, req.auth!, {
          periodType: req.query.periodType,
          all: hasReadAll(req.auth!),
        }),
      });
    })
  );
  return router;
}

export function createCrmRouter(
  pool: DbPool,
  config: AuthConfig,
  mode: 'admin' | 'sales'
): Router {
  const router = Router();
  router.use(
    requireAuth(pool, config),
    requireUserType('internal'),
    requirePermission('followups.write'),
    requireCsrfForUnsafeMethods(config.cookieSecure),
    (_req, res, next) => {
      noStore(res);
      next();
    }
  );
  // In admin mode a salesperson with followups.write must not use the admin
  // surface to reach customers they do not own; listSales/notes still enforce
  // current-owner scope, and the admin surface additionally requires read-all.
  if (mode === 'admin') router.use(requireReadAll);

  router.get(
    '/:companyId/followups',
    asyncHandler(async (req, res) => {
      res.status(200).json({
        followups: await listCustomerFollowups(pool, req.auth!, req.params.companyId, { status: q(req, 'status') }),
      });
    })
  );
  router.post(
    '/:companyId/followups',
    asyncHandler(async (req, res) => {
      res.status(201).json({
        followup: await createCustomerFollowup(pool, req.auth!, req.params.companyId, req.body),
      });
    })
  );
  router.patch(
    '/:companyId/followups/:followupId',
    asyncHandler(async (req, res) => {
      res.status(200).json({
        followup: await updateCustomerFollowup(pool, req.auth!, req.params.followupId, req.body),
      });
    })
  );

  router.get(
    '/:companyId/notes',
    asyncHandler(async (req, res) => {
      res.status(200).json({
        notes: await listCustomerNotes(pool, req.auth!, req.params.companyId, { visibility: q(req, 'visibility') }),
      });
    })
  );
  router.post(
    '/:companyId/notes',
    asyncHandler(async (req, res) => {
      res.status(201).json({
        note: await createCustomerNote(pool, req.auth!, req.params.companyId, req.body),
      });
    })
  );
  router.patch(
    '/:companyId/notes/:noteId',
    asyncHandler(async (req, res) => {
      res.status(200).json({ note: await updateCustomerNote(pool, req.auth!, req.params.noteId, req.body) });
    })
  );
  router.get(
    '/:companyId/notes/:noteId/versions',
    asyncHandler(async (req, res) => {
      res.status(200).json({ versions: await listCustomerNoteVersions(pool, req.auth!, req.params.noteId) });
    })
  );
  return router;
}

export function createFollowupCompleteRouter(pool: DbPool, config: AuthConfig): Router {
  const router = Router();
  router.use(
    requireAuth(pool, config),
    requireUserType('internal'),
    requirePermission('followups.write'),
    requireCsrfForUnsafeMethods(config.cookieSecure),
    (_req, res, next) => {
      noStore(res);
      next();
    }
  );
  // Mounted at `/api/admin/followups` and `/api/sales/followups`; a broad
  // `/api/admin` or `/api/sales` mount would run the `followups.write`
  // middleware on every downstream route and break least-privilege roles.
  router.post(
    '/:id/complete',
    asyncHandler(async (req, res) => {
      res.status(200).json({ followup: await completeCustomerFollowup(pool, req.auth!, req.params.id) });
    })
  );
  return router;
}

/** Customer-visible notes only (`visibility = 'CUSTOMER'`), own company. */
export function createCustomerNotesRouter(pool: DbPool, config: AuthConfig): Router {
  const router = Router();
  router.use(
    requireAuth(pool, config),
    requireUserType('customer'),
    (_req, res, next) => {
      noStore(res);
      next();
    }
  );
  router.get(
    '/',
    asyncHandler(async (req, res) => {
      const companyId = req.auth!.user.companyId;
      if (!companyId) {
        res.status(403).json({ error: { code: 'forbidden', message: 'A customer company is required.' } });
        return;
      }
      const limit = parseLimit(req.query.limit, { fallback: 50, max: 100, code: 'invalid_limit', field: 'limit' });
      const status = await pool.query<{ status: string }>(
        'SELECT status FROM customer_companies WHERE id = $1',
        [companyId]
      );
      if (!status.rows[0] || status.rows[0].status !== 'active') {
        res.status(403).json({ error: { code: 'account_inactive', message: 'The customer account is not active.' } });
        return;
      }
      const rows = await pool.query<{
        id: string;
        order_id: string | null;
        content: string;
        version: number;
        created_by_label: string;
        created_at: Date;
        updated_at: Date;
      }>(
        `SELECT id, order_id, content, version, created_by_label, created_at, updated_at
         FROM customer_notes WHERE company_id = $1 AND visibility = 'CUSTOMER'
         ORDER BY created_at DESC, id DESC LIMIT $2`,
        [companyId, limit]
      );
      res.status(200).json({
        notes: rows.rows.map(row => ({
          id: row.id,
          orderId: row.order_id,
          content: row.content,
          version: Number(row.version),
          createdAt: row.created_at?.toISOString?.() ?? null,
          updatedAt: row.updated_at?.toISOString?.() ?? null,
        })),
        limit,
      });
    })
  );
  return router;
}

/* -------------------------------------------------------------------------- */
/* P30/P35 · private export list/detail/download                              */
/* -------------------------------------------------------------------------- */

export interface ExportRouterOptions {
  exportRoot?: string;
}

function requireExportPermission(
  req: Request,
  res: { status(code: number): { json(body: unknown): void } },
  next: () => void
): void {
  const permissions = req.auth?.user.permissions ?? [];
  if (!permissions.includes('analytics.export') && !permissions.includes('audit.export')) {
    res.status(403).json({ error: { code: 'forbidden', message: 'Export permission is required.' } });
    return;
  }
  next();
}

export function createExportsRouter(
  pool: DbPool,
  config: AuthConfig,
  options: ExportRouterOptions = {}
): Router {
  const router = Router();
  router.use(
    requireAuth(pool, config),
    requireUserType('internal'),
    requireExportPermission,
    (_req, res, next) => {
      noStore(res);
      next();
    }
  );
  router.get(
    '/',
    asyncHandler(async (req, res) => {
      res.status(200).json(
        await listExportJobs(pool, req.auth!, {
          reportType: req.query.reportType,
          limit: req.query.limit,
          offset: req.query.offset,
        })
      );
    })
  );
  router.get(
    '/:id',
    asyncHandler(async (req, res) => {
      const dto = await getExportJob(pool, req.auth!, req.params.id);
      if (!canDownloadReport(req.auth!.user.permissions, dto.reportType)) {
        res.status(403).json({ error: { code: 'forbidden', message: 'Export permission is required for this report type.' } });
        return;
      }
      res.status(200).json({ export: dto });
    })
  );
  router.get(
    '/:id/download',
    asyncHandler(async (req, res) => {
      const dto = await getExportJob(pool, req.auth!, req.params.id);
      if (!canDownloadReport(req.auth!.user.permissions, dto.reportType)) {
        res.status(403).json({ error: { code: 'forbidden', message: 'Export permission is required for this report type.' } });
        return;
      }
      const result = await downloadExportJob(pool, req.auth!, req.params.id, options);
      res.setHeader('Content-Type', result.mimeType);
      res.setHeader('Content-Disposition', `attachment; filename="${result.fileName}"`);
      res.setHeader('Content-Length', String(result.buffer.length));
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.status(200).send(result.buffer);
    })
  );
  return router;
}

/* -------------------------------------------------------------------------- */
/* P35 · audit log query (superset of legacy /api/admin/audit-logs)           */
/* -------------------------------------------------------------------------- */

export function createAuditLogsRouter(pool: DbPool, config: AuthConfig): Router {
  const router = Router();
  router.use(
    requireAuth(pool, config),
    requireUserType('internal'),
    requirePermission('audit.read'),
    (_req, res, next) => {
      noStore(res);
      next();
    }
  );
  router.get(
    '/',
    asyncHandler(async (req, res) => {
      const query = req.query as Record<string, unknown>;
      const rawLimit = query.limit === undefined || query.limit === '' ? 50 : Number(query.limit);
      if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 200) {
        res.status(400).json({ error: { code: 'invalid_limit', message: 'limit must be an integer between 1 and 200.' } });
        return;
      }
      const rawOffset = query.offset === undefined || query.offset === '' ? 0 : Number(query.offset);
      if (!Number.isInteger(rawOffset) || rawOffset < 0 || rawOffset > 10_000_000) {
        res.status(400).json({ error: { code: 'invalid_pagination', message: 'offset must be an integer >= 0.' } });
        return;
      }
      const clauses: string[] = ['TRUE'];
      const values: unknown[] = [];
      const text = (key: string, max = 160): string | null => {
        const raw = query[key];
        if (raw === undefined || raw === null || raw === '') return null;
        if (typeof raw !== 'string') {
          throw new HttpError(400, 'invalid_filter', `${key} must be a string.`);
        }
        const trimmed = raw.trim();
        if (trimmed.length === 0) return null;
        if (trimmed.length > max) throw new HttpError(400, 'invalid_filter', `${key} is too long.`);
        return trimmed;
      };
      for (const [key, column] of [
        ['action', 'action'],
        ['targetType', 'target_type'],
        ['targetId', 'target_id'],
        ['source', 'source'],
      ] as const) {
        const value = text(key);
        if (value) {
          values.push(value);
          clauses.push(`${column} = $${values.length}`);
        }
      }
      for (const [key, column, op] of [
        ['from', 'created_at', '>='],
        ['to', 'created_at', '<'],
      ] as const) {
        const value = text(key, 40);
        if (value) {
          if (!/^\d{4}-\d{2}-\d{2}(T[0-9:.Z+-]+)?$/.test(value)) {
            throw new HttpError(400, 'invalid_filter', `${key} must be YYYY-MM-DD or an ISO timestamp.`);
          }
          const date = new Date(value);
          if (!Number.isFinite(date.getTime())) throw new HttpError(400, 'invalid_filter', `${key} is invalid.`);
          values.push(date.toISOString());
          clauses.push(`${column} ${op} $${values.length}::timestamptz`);
        }
      }
      const actor = text('actor');
      if (actor) {
        values.push(`%${actor.replace(/[\\%_]/g, m => `\\${m}`)}%`);
        clauses.push(`actor_label ILIKE $${values.length} ESCAPE '\\'`);
      }
      const archived = text('archived', 8);
      if (archived) {
        if (!['true', 'false'].includes(archived)) {
          throw new HttpError(400, 'invalid_filter', 'archived must be true or false.');
        }
        clauses.push(archived === 'true' ? 'archived_at IS NOT NULL' : 'archived_at IS NULL');
      }
      const archiveRunId = text('archiveRunId', 64);
      if (archiveRunId) {
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(archiveRunId)) {
          throw new HttpError(400, 'invalid_filter', 'archiveRunId must be a UUID.');
        }
        values.push(archiveRunId.toLowerCase());
        clauses.push(`archive_run_id = $${values.length}`);
      }
      const privileged = text('privileged', 8);
      if (privileged) {
        if (!['true', 'false'].includes(privileged)) {
          throw new HttpError(400, 'invalid_filter', 'privileged must be true or false.');
        }
        clauses.push(privileged === 'true' ? 'privileged = true' : 'privileged = false');
      }
      const q = text('q');
      if (q) {
        values.push(`%${q.replace(/[\\%_]/g, m => `\\${m}`)}%`);
        const idx = values.length;
        clauses.push(`(action ILIKE $${idx} ESCAPE '\\' OR actor_label ILIKE $${idx} ESCAPE '\\' OR COALESCE(target_id, '') ILIKE $${idx} ESCAPE '\\' OR COALESCE(target_type, '') ILIKE $${idx} ESCAPE '\\')`);
      }
      const whereSql = clauses.join(' AND ');
      const totalResult = await pool.query<{ total: number }>(
        `SELECT COUNT(*)::int AS total FROM audit_logs WHERE ${whereSql}`,
        values
      );
      const total = totalResult.rows[0]?.total ?? 0;
      const logs = await pool.query<Record<string, unknown>>(
        `SELECT id, actor_type, actor_id, actor_label, actor_role, action, target_type, target_id,
                details, reason, on_behalf_of_user_id, step_up_challenge_id, privileged, source,
                before_data, after_data, created_at, archived_at, archive_run_id
         FROM audit_logs WHERE ${whereSql}
         ORDER BY created_at DESC, id DESC
         LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
        [...values, rawLimit, rawOffset]
      );
      res.status(200).json({
        logs: logs.rows,
        total,
        limit: rawLimit,
        offset: rawOffset,
        hasMore: rawOffset + logs.rows.length < total,
        filters: {
          from: text('from', 40),
          to: text('to', 40),
          action: text('action'),
          actor: text('actor'),
          targetType: text('targetType'),
          targetId: text('targetId'),
          archived: text('archived', 8),
          archiveRunId: text('archiveRunId', 64),
          privileged: text('privileged', 8),
          q: text('q'),
        },
      });
    })
  );
  return router;
}
