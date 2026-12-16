import { Router } from 'express';
import type { DbPool } from '../db/pool.js';
import { asyncHandler, HttpError } from '../http/errors.js';
import { requireAuth, requireUserType } from '../auth/session.js';
import type { AuthConfig } from '../auth/types.js';
import { getCustomerTierProgress } from './customerTier.js';

/**
 * P13 customer tier progress router. Mounted by the Lead at `/api/customer`
 * (`app.use('/api/customer', createCustomerTierRouter(auth.pool, auth.config))`)
 * so the canonical route is `GET /api/customer/tier`; the same payload is also
 * exposed as `GET /api/catalog/tier` from the customer catalogue router and as
 * internal catalogue preview data.
 */
export function createCustomerTierRouter(pool: DbPool, config: AuthConfig): Router {
  const router = Router();
  router.use(requireAuth(pool, config), requireUserType('customer'));
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  router.get(
    '/tier',
    asyncHandler(async (req, res) => {
      const auth = req.auth!;
      if (auth.user.type !== 'customer' || !auth.user.companyId) {
        throw new HttpError(403, 'forbidden', 'A customer company session is required.');
      }
      res.status(200).json(await getCustomerTierProgress(pool, auth.user.companyId));
    })
  );

  return router;
}
