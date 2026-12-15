/**
 * Workbench / derived to-do routes (P16).
 *
 * Mount points (Lead integration):
 *   app.use('/api/sales', createSalesWorkbenchRouter(pool, config));
 *   app.use('/api/admin', createAdminWorkbenchRouter(pool, config));
 *
 * `GET /api/sales/todos` and `GET /api/sales/workbench` return the same body;
 * likewise `GET /api/admin/todos` and `GET /api/admin/workbench`.
 */

import { Router, type Request } from 'express';
import { requireAuth, requirePermission, requireUserType } from '../auth/session.js';
import type { AuthConfig } from '../auth/types.js';
import type { DbPool } from '../db/pool.js';
import { asyncHandler } from '../http/errors.js';
import { parseLimit } from '../notifications/validation.js';
import {
  ADMIN_TODO_KINDS,
  SALES_TODO_KINDS,
  getWorkbench,
  parseWorkbenchKinds,
  type TodoKind,
} from './workbench.js';

function canReadAllOrders(permissions: readonly string[]): boolean {
  return permissions.includes('orders.read_all') || permissions.includes('sales.read_all');
}

function readLimit(req: Request): number {
  return parseLimit(req.query.limit, {
    fallback: 50,
    max: 100,
    code: 'invalid_limit',
    field: 'limit',
  });
}

function noStore(res: { setHeader(name: string, value: string): void }): void {
  res.setHeader('Cache-Control', 'no-store');
}

function workbenchHandler(
  pool: DbPool,
  config: AuthConfig,
  options: { mode: 'sales' | 'admin' }
) {
  return asyncHandler(async (req, res) => {
    const permissions = req.auth!.user.permissions;
    const readAll = canReadAllOrders(permissions);
    if (options.mode === 'admin' && !readAll) {
      res.status(403).json({
        error: {
          code: 'forbidden',
          message: 'Order supervision permission is required for the admin workbench.',
        },
      });
      return;
    }
    const allowedKinds: readonly TodoKind[] =
      options.mode === 'admin' ? ADMIN_TODO_KINDS : SALES_TODO_KINDS;
    const kinds = parseWorkbenchKinds(req.query.kind, allowedKinds);
    const limit = readLimit(req);
    const scope: 'self' | 'all' = options.mode === 'admin' || readAll ? 'all' : 'self';
    res.status(200).json(
      await getWorkbench(pool, {
        userId: req.auth!.user.id,
        scope,
        includeApprovals: options.mode === 'admin',
        kinds,
        limit,
        timeZone: config.orderNumberTimeZone,
      })
    );
  });
}

export function createSalesWorkbenchRouter(pool: DbPool, config: AuthConfig): Router {
  const router = Router();
  router.use(
    requireAuth(pool, config),
    requireUserType('internal'),
    requirePermission('notifications.read'),
    (_req, res, next) => {
      noStore(res);
      next();
    }
  );
  const handler = workbenchHandler(pool, config, { mode: 'sales' });
  router.get('/todos', handler);
  router.get('/workbench', handler);
  return router;
}

export function createAdminWorkbenchRouter(pool: DbPool, config: AuthConfig): Router {
  const router = Router();
  router.use(
    requireAuth(pool, config),
    requireUserType('internal'),
    requirePermission('notifications.read'),
    (_req, res, next) => {
      noStore(res);
      next();
    }
  );
  const handler = workbenchHandler(pool, config, { mode: 'admin' });
  router.get('/todos', handler);
  router.get('/workbench', handler);
  return router;
}
