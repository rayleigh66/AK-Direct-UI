import { Router } from 'express';
import type { DbPool } from '../db/pool.js';
import { asyncHandler } from '../http/errors.js';
import { requireCsrfForUnsafeMethods } from '../http/csrf.js';
import {
  requireAuth,
  requirePermission,
  requireUserType,
} from '../auth/session.js';
import type { AuthConfig } from '../auth/types.js';
import {
  adjustInventory,
  commitImport,
  createWarehouse,
  listInventory,
  listWarehouses,
  previewImport,
  registerInventory,
  updateWarehouse,
} from './service.js';
import {
  listDiscrepancies,
  listFreezes,
  recordDiscrepancy,
  releaseFreeze,
  resolveDiscrepancy,
} from './discrepancyService.js';

function textQuery(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

export function createAdminInventoryRouter(pool: DbPool, config: AuthConfig): Router {
  const router = Router();
  router.use(
    requireAuth(pool, config),
    requireCsrfForUnsafeMethods(config.cookieSecure)
  );

  // Legacy admin inventory surface. Reads stay on inventory.manage (the old
  // 4B-03 test asserts sales are denied here); managers/sales read stock via
  // GET /api/sales/inventory, which now also carries freeze/discrepancy state.
  const manage = requirePermission('inventory.manage');
  const adjust = requirePermission('inventory.adjust');
  const read = requirePermission('inventory.read');
  const discrepancyManage = requirePermission('inventory.discrepancy.manage');

  router.get('/warehouses', manage, asyncHandler(async (_req, res) => {
    res.status(200).json({ warehouses: await listWarehouses(pool) });
  }));

  router.post('/warehouses', manage, asyncHandler(async (req, res) => {
    res.status(201).json({
      warehouse: await createWarehouse(pool, req.auth!, {
        code: String(req.body?.code ?? ''),
        name: String(req.body?.name ?? ''),
        nameEn: String(req.body?.nameEn ?? ''),
        active: req.body?.active,
      }),
    });
  }));

  router.patch('/warehouses/:id', manage, asyncHandler(async (req, res) => {
    res.status(200).json({
      warehouse: await updateWarehouse(pool, req.auth!, req.params.id, req.body ?? {}),
    });
  }));

  router.get('/inventory', manage, asyncHandler(async (req, res) => {
    res.status(200).json({
      inventory: await listInventory(pool, {
        warehouseId: textQuery(req.query.warehouseId),
        skuId: textQuery(req.query.skuId),
        search: textQuery(req.query.search),
      }),
    });
  }));

  // --- Stock writes (inventory.adjust, P07 permission split) ----------------
  router.post('/inventory/register', adjust, asyncHandler(async (req, res) => {
    res.status(201).json({
      inventory: await registerInventory(pool, req.auth!, {
        skuId: String(req.body?.skuId ?? ''),
        warehouseId: String(req.body?.warehouseId ?? ''),
        onHand: Number(req.body?.onHand),
        unsellable: req.body?.unsellable === undefined ? 0 : Number(req.body.unsellable),
        reason: String(req.body?.reason ?? ''),
      }),
    });
  }));

  router.patch('/inventory/:skuId/:warehouseId', adjust, asyncHandler(async (req, res) => {
    res.status(200).json({
      inventory: await adjustInventory(pool, req.auth!, req.params.skuId, req.params.warehouseId, {
        onHand: req.body?.onHand,
        unsellable: req.body?.unsellable,
        expectedVersion: Number(req.body?.expectedVersion),
        reason: String(req.body?.reason ?? ''),
      }),
    });
  }));

  router.post('/inventory/import/preview', adjust, asyncHandler(async (req, res) => {
    res.status(201).json({
      preview: await previewImport(pool, req.auth!, {
        sourceName: req.body?.sourceName,
        idempotencyKey: String(req.body?.idempotencyKey ?? ''),
        rows: Array.isArray(req.body?.rows) ? req.body.rows : [],
      }),
    });
  }));

  router.post('/inventory/import/:batchId/commit', adjust, asyncHandler(async (req, res) => {
    res.status(200).json({
      result: await commitImport(pool, req.auth!, req.params.batchId),
    });
  }));

  // --- Stock-count discrepancies & SKU freezes (P07 / R09-Q09) --------------
  router.get('/inventory/discrepancies', read, asyncHandler(async (req, res) => {
    res.status(200).json({
      discrepancies: await listDiscrepancies(pool, {
        status: textQuery(req.query.status),
        skuId: textQuery(req.query.skuId),
        warehouseId: textQuery(req.query.warehouseId),
      }),
    });
  }));

  router.post('/inventory/discrepancies', adjust, asyncHandler(async (req, res) => {
    res.status(201).json(
      await recordDiscrepancy(pool, req.auth!, {
        skuId: req.body?.skuId,
        warehouseId: req.body?.warehouseId,
        countedOnHand: req.body?.countedOnHand,
        countedQty: req.body?.countedQty,
        countedAt: req.body?.countedAt,
        reason: req.body?.reason,
      })
    );
  }));

  router.patch('/inventory/discrepancies/:id/resolve', discrepancyManage, asyncHandler(async (req, res) => {
    res.status(200).json(
      await resolveDiscrepancy(pool, req.auth!, req.params.id, {
        status: req.body?.status,
        note: req.body?.note,
        resolutionCorrectionId: req.body?.resolutionCorrectionId,
        releaseFreeze: req.body?.releaseFreeze,
      })
    );
  }));

  // Compatibility alias from the earlier frontend contract: dismiss = DISMISSED.
  router.post('/inventory/discrepancies/:id/dismiss', discrepancyManage, asyncHandler(async (req, res) => {
    res.status(200).json(
      await resolveDiscrepancy(pool, req.auth!, req.params.id, {
        status: 'DISMISSED',
        note: req.body?.note,
        releaseFreeze: req.body?.releaseFreeze,
      })
    );
  }));

  const listFreezeHandler = asyncHandler(async (req, res) => {
    res.status(200).json({
      freezes: await listFreezes(pool, {
        status: textQuery(req.query.status),
        skuId: textQuery(req.query.skuId),
      }),
    });
  });
  const releaseFreezeHandler = asyncHandler(async (req, res) => {
    res.status(200).json(
      await releaseFreeze(pool, req.auth!, req.params.id, { reason: req.body?.reason })
    );
  });

  router.get('/inventory/sku-freezes', read, listFreezeHandler);
  router.post('/inventory/sku-freezes/:id/release', discrepancyManage, releaseFreezeHandler);
  // Compatibility aliases from the earlier frontend contract.
  router.get('/inventory/freezes', read, listFreezeHandler);
  router.post('/inventory/freezes/:id/release', discrepancyManage, releaseFreezeHandler);

  return router;
}

export function createSalesInventoryRouter(pool: DbPool, config: AuthConfig): Router {
  const router = Router();
  router.use(
    requireAuth(pool, config),
    requireUserType('internal')
  );

  // Internal stock read (admin/manager/sales/auditor with inventory.read).
  // Returns every warehouse row including frozen / activeFreezeId /
  // openDiscrepancyId so managers can populate discrepancy forms.
  router.get('/inventory', requirePermission('inventory.read'), asyncHandler(async (req, res) => {
    res.status(200).json({
      inventory: await listInventory(pool, {
        warehouseId: textQuery(req.query.warehouseId),
        skuId: textQuery(req.query.skuId),
        search: textQuery(req.query.search),
      }),
    });
  }));

  router.get('/warehouses', requirePermission('inventory.read'), asyncHandler(async (_req, res) => {
    res.status(200).json({ warehouses: await listWarehouses(pool) });
  }));

  return router;
}
