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
import { asyncHandler } from '../http/errors.js';
import { parseLimit, singleQueryValue } from '../notifications/validation.js';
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
  router.post(
    '/followups/:id/complete',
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
