/**
 * P32 quick-order routes.
 *
 * Mount points (Lead integration):
 *   app.use('/api/customer/quick-order', createCustomerQuickOrderRouter(pool, config));
 *   app.use('/api/sales/quick-order', createSalesQuickOrderRouter(pool, config));
 *
 * Customer endpoints (session + CSRF on POST):
 *   GET  /reorder          own confirmed-order history → current-price preview
 *   POST /preview          {items:[{skuId, quantity}]} → current price/MOQ/stock/freeze/brand check
 *   POST /list-import      {text} or {rows:[{skuCode, quantity}]} → parse + resolve + preview
 *   POST /add-to-cart      {expectedRevision, items} → pre-validate all, then authoritative cart add
 * Sales endpoints (internal, analytics.read; current-owner check; read-only):
 *   GET  /reorder?companyId=...
 *   POST /preview          {companyId, items}
 *   POST /list-import      {companyId, text|rows}
 *
 * Historical paid prices are never reused: every preview quotes current prices
 * from the pricing engine and revalidates stock/freeze/brand/MOQ.
 */

import { Router } from 'express';
import { requireAuth, requirePermission, requireUserType } from '../auth/session.js';
import type { AuthConfig } from '../auth/types.js';
import type { DbPool } from '../db/pool.js';
import { requireCsrfForUnsafeMethods } from '../http/csrf.js';
import { asyncHandler } from '../http/errors.js';
import {
  addQuickOrderToCart,
  getQuickOrderReorder,
  previewQuickOrder,
  previewQuickOrderList,
} from './quickOrder.js';

function noStore(res: { setHeader(name: string, value: string): void }): void {
  res.setHeader('Cache-Control', 'no-store');
}

export function createCustomerQuickOrderRouter(pool: DbPool, config: AuthConfig): Router {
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
    '/reorder',
    asyncHandler(async (req, res) => {
      res.status(200).json(await getQuickOrderReorder(pool, req.auth!, { limit: req.query.limit }));
    })
  );
  router.post(
    '/preview',
    requireCsrfForUnsafeMethods(config.cookieSecure),
    asyncHandler(async (req, res) => {
      res.status(200).json(await previewQuickOrder(pool, req.auth!, req.body));
    })
  );
  router.post(
    '/list-import',
    requireCsrfForUnsafeMethods(config.cookieSecure),
    asyncHandler(async (req, res) => {
      res.status(200).json(await previewQuickOrderList(pool, req.auth!, req.body));
    })
  );
  router.post(
    '/add-to-cart',
    requireCsrfForUnsafeMethods(config.cookieSecure),
    asyncHandler(async (req, res) => {
      res.status(200).json(await addQuickOrderToCart(pool, req.auth!, req.body));
    })
  );
  return router;
}

export function createSalesQuickOrderRouter(pool: DbPool, config: AuthConfig): Router {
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
    '/reorder',
    asyncHandler(async (req, res) => {
      res.status(200).json(
        await getQuickOrderReorder(pool, req.auth!, { companyId: req.query.companyId, limit: req.query.limit })
      );
    })
  );
  router.post(
    '/preview',
    requireCsrfForUnsafeMethods(config.cookieSecure),
    asyncHandler(async (req, res) => {
      res.status(200).json(await previewQuickOrder(pool, req.auth!, req.body));
    })
  );
  router.post(
    '/list-import',
    requireCsrfForUnsafeMethods(config.cookieSecure),
    asyncHandler(async (req, res) => {
      res.status(200).json(await previewQuickOrderList(pool, req.auth!, req.body));
    })
  );
  return router;
}
