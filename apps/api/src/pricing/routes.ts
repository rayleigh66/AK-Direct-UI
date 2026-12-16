import { Router } from 'express';
import type { DbPool } from '../db/pool.js';
import { asyncHandler } from '../http/errors.js';
import { requireCsrfForUnsafeMethods } from '../http/csrf.js';
import { requireAuth, requirePermission } from '../auth/session.js';
import type { AuthConfig } from '../auth/types.js';
import { STEP_UP_HEADER } from '../security/stepUp.js';
import {
  computeCompanyQuotes,
  createFloorException,
  createPromotion,
  createTier,
  deactivateTier,
  listFloorExceptions,
  listPolicyVersions,
  listPricingHistory,
  listPromotions,
  listSkuPriceHistory,
  listTiers,
  revokeFloorException,
  setBasePrice,
  setFloorPrice,
  setPromotionStatus,
  updatePromotion,
  updateTier,
} from './service.js';

function queryString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function stepUpTokenFrom(req: { get(name: string): string | undefined; body?: any }): string | undefined {
  const header = req.get(STEP_UP_HEADER);
  if (typeof header === 'string' && header.trim()) return header.trim();
  const bodyToken = req.body?.stepUpToken;
  return typeof bodyToken === 'string' && bodyToken.trim() ? bodyToken.trim() : undefined;
}

function positiveIntQuery(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
}

/**
 * P12–P15 commercial pricing router, mounted by the Lead at
 * `/api/admin/pricing`:
 *   PUT  /skus/:skuId/base-price
 *   PUT  /skus/:skuId/floor-price            (step-up FLOOR_PRICE_CHANGE)
 *   GET  /skus/:skuId/floor-price/history
 *   GET  /history
 *   GET/POST /floor-exceptions; POST /floor-exceptions/:id/revoke (step-up)
 *   GET/POST /tiers; PATCH /tiers/:id; POST /tiers/:id/deactivate
 *   GET/POST /promotions; PATCH /promotions/:id; POST /promotions/:id/status
 *   GET  /policy-versions
 *   GET  /quote?companyId=...&skuIds=a,b   (engine preview)
 */
export function createAdminPricingRouter(pool: DbPool, config: AuthConfig): Router {
  const router = Router();
  router.use(
    requireAuth(pool, config),
    requireCsrfForUnsafeMethods(config.cookieSecure)
  );

  const read = requirePermission('catalog.read');
  const baseWrite = requirePermission('pricing.base.write');
  const floorWrite = requirePermission('pricing.floor.write');
  const exceptionApprove = requirePermission('pricing.exception.approve');
  const tierManage = requirePermission('pricing.tier.manage');
  const promotionManage = requirePermission('promotions.manage');

  // --- P12: base price / floor price / history ------------------------------
  router.put('/skus/:skuId/base-price', baseWrite, asyncHandler(async (req, res) => {
    res.status(200).json(
      await setBasePrice(pool, req.auth!, req.params.skuId, {
        basePriceCents: req.body?.basePriceCents,
        reason: req.body?.reason,
        idempotencyKey: req.body?.idempotencyKey,
      })
    );
  }));

  router.put('/skus/:skuId/floor-price', floorWrite, asyncHandler(async (req, res) => {
    res.status(200).json(
      await setFloorPrice(pool, req.auth!, config, req.params.skuId, {
        floorPriceCents: req.body?.floorPriceCents,
        reason: req.body?.reason,
        stepUpToken: stepUpTokenFrom(req),
      })
    );
  }));

  router.get('/skus/:skuId/floor-price/history', read, asyncHandler(async (req, res) => {
    res.status(200).json(await listSkuPriceHistory(pool, req.params.skuId));
  }));

  router.get('/history', read, asyncHandler(async (req, res) => {
    res.status(200).json(
      await listPricingHistory(pool, {
        skuId: queryString(req.query.skuId),
        limit: positiveIntQuery(req.query.limit),
      })
    );
  }));

  // --- P14: floor exceptions -------------------------------------------------
  router.get('/floor-exceptions', exceptionApprove, asyncHandler(async (req, res) => {
    res.status(200).json({
      exceptions: await listFloorExceptions(pool, {
        skuId: queryString(req.query.skuId),
        status: queryString(req.query.status),
        companyId: queryString(req.query.companyId),
      }),
    });
  }));

  router.post('/floor-exceptions', exceptionApprove, asyncHandler(async (req, res) => {
    res.status(201).json(
      await createFloorException(pool, req.auth!, config, {
        skuId: req.body?.skuId,
        companyId: req.body?.companyId,
        tierId: req.body?.tierId,
        promotionId: req.body?.promotionId,
        allowedMinUnitPriceCents: req.body?.allowedMinUnitPriceCents,
        validFrom: req.body?.validFrom,
        validUntil: req.body?.validUntil,
        reason: req.body?.reason,
        stepUpToken: stepUpTokenFrom(req),
      })
    );
  }));

  router.post('/floor-exceptions/:id/revoke', exceptionApprove, asyncHandler(async (req, res) => {
    res.status(200).json(
      await revokeFloorException(pool, req.auth!, config, req.params.id, {
        reason: req.body?.reason,
        stepUpToken: stepUpTokenFrom(req),
      })
    );
  }));

  // --- P13: customer tiers ---------------------------------------------------
  router.get('/tiers', tierManage, asyncHandler(async (_req, res) => {
    res.status(200).json({ tiers: await listTiers(pool) });
  }));

  router.post('/tiers', tierManage, asyncHandler(async (req, res) => {
    res.status(201).json(
      await createTier(pool, req.auth!, {
        code: req.body?.code,
        name: req.body?.name,
        nameEn: req.body?.nameEn,
        discountBp: req.body?.discountBp,
        minPurchaseCents: req.body?.minPurchaseCents,
        sortOrder: req.body?.sortOrder,
      })
    );
  }));

  router.patch('/tiers/:id', tierManage, asyncHandler(async (req, res) => {
    res.status(200).json(
      await updateTier(pool, req.auth!, req.params.id, {
        code: req.body?.code,
        name: req.body?.name,
        nameEn: req.body?.nameEn,
        discountBp: req.body?.discountBp,
        minPurchaseCents: req.body?.minPurchaseCents,
        sortOrder: req.body?.sortOrder,
      })
    );
  }));

  router.post('/tiers/:id/deactivate', tierManage, asyncHandler(async (req, res) => {
    res.status(200).json(
      await deactivateTier(pool, req.auth!, req.params.id, {
        replacementTierId: req.body?.replacementTierId,
        reason: req.body?.reason,
      })
    );
  }));

  // --- P14: promotions -------------------------------------------------------
  router.get('/promotions', promotionManage, asyncHandler(async (_req, res) => {
    res.status(200).json({ promotions: await listPromotions(pool) });
  }));

  router.post('/promotions', promotionManage, asyncHandler(async (req, res) => {
    res.status(201).json(
      await createPromotion(pool, req.auth!, {
        name: req.body?.name,
        note: req.body?.note,
        discountType: req.body?.discountType,
        fixedUnitPriceCents: req.body?.fixedUnitPriceCents,
        discountBp: req.body?.discountBp,
        startsAt: req.body?.startsAt,
        endsAt: req.body?.endsAt,
        timezone: req.body?.timezone,
        tierStackable: req.body?.tierStackable,
        status: req.body?.status,
        skuIds: req.body?.skuIds,
      })
    );
  }));

  router.patch('/promotions/:id', promotionManage, asyncHandler(async (req, res) => {
    res.status(200).json(
      await updatePromotion(pool, req.auth!, req.params.id, {
        name: req.body?.name,
        note: req.body?.note,
        discountType: req.body?.discountType,
        fixedUnitPriceCents: req.body?.fixedUnitPriceCents,
        discountBp: req.body?.discountBp,
        startsAt: req.body?.startsAt,
        endsAt: req.body?.endsAt,
        timezone: req.body?.timezone,
        tierStackable: req.body?.tierStackable,
        status: req.body?.status,
        skuIds: req.body?.skuIds,
      })
    );
  }));

  router.post('/promotions/:id/status', promotionManage, asyncHandler(async (req, res) => {
    res.status(200).json(
      await setPromotionStatus(pool, req.auth!, req.params.id, {
        status: req.body?.status,
        reason: req.body?.reason,
      })
    );
  }));

  // --- P15: policy versions & engine quote preview ---------------------------
  router.get('/policy-versions', read, asyncHandler(async (req, res) => {
    res.status(200).json({
      versions: await listPolicyVersions(pool, {
        policyType: queryString(req.query.policyType),
        policyId: queryString(req.query.policyId),
        limit: positiveIntQuery(req.query.limit),
      }),
    });
  }));

  router.get('/quote', read, asyncHandler(async (req, res) => {
    const companyId = queryString(req.query.companyId);
    if (!companyId) {
      res.status(400).json({ error: { code: 'invalid_request', message: 'companyId is required.' } });
      return;
    }
    const skuIds = (queryString(req.query.skuIds) ?? '')
      .split(',')
      .map(value => value.trim())
      .filter(Boolean);
    if (skuIds.length === 0 || skuIds.length > 200) {
      res.status(400).json({ error: { code: 'invalid_request', message: 'skuIds must list 1-200 SKU UUIDs.' } });
      return;
    }
    res.status(200).json(await computeCompanyQuotes(pool, companyId, skuIds));
  }));

  return router;
}
