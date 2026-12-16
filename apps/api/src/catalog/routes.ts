import express, { Router, type NextFunction, type Request, type Response } from 'express';
import type { DbPool } from '../db/pool.js';
import { HttpError, asyncHandler } from '../http/errors.js';
import { requireCsrfForUnsafeMethods } from '../http/csrf.js';
import {
  requireAuth,
  requirePermission,
  requireUserType,
} from '../auth/session.js';
import type { AuthConfig } from '../auth/types.js';
import {
  createProduct,
  createSeries,
  createSku,
  createTag,
  deleteCategoryTranslation,
  deleteProductTranslation,
  deleteSeriesTranslation,
  deleteSkuTranslation,
  deleteTagTranslation,
  getAdminProduct,
  getCustomerProduct,
  getCataloguePreview,
  getCataloguePreviewTier,
  getCustomerTier,
  getEffectivePackagingForSku,
  listCataloguePreviewCompanies,
  listAdminProducts,
  listBrands,
  listCategories,
  listCustomerBrands,
  listCustomerProducts,
  listCustomerSeries,
  listCustomerTags,
  listEffectivePackagingForProduct,
  listSeries,
  listTags,
  removeProductImage,
  reorderProductImages,
  setCategoryTranslations,
  setPrimaryImage,
  setProductPublished,
  setProductTranslations,
  setSeriesTranslations,
  setSkuTranslations,
  setTagTranslations,
  updateProduct,
  updateProductImage,
  updateSku,
  updateSeries,
  updateTag,
  uploadProductImage,
} from './service.js';
import {
  updateProductPackaging,
  updateSkuPackaging,
} from './packaging.js';
import {
  listImageHistory,
  listProductHistory,
  listSkuHistory,
} from './history.js';
import { suggestImageMatches } from './mediaWorkbench.js';
import {
  cancelMediaBatch,
  confirmMediaItem,
  createMediaBatch,
  getMediaBatch,
  matchMediaBatch,
  rejectMediaItem,
  stageMediaItem,
} from './mediaBatchService.js';
import {
  PRODUCT_IMPORT_TEMPLATE,
  buildImportTemplateCsv,
  cancelProductImport,
  commitProductImport,
  getProductImport,
  previewProductImport,
} from '../productImports/service.js';

function queryString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

/**
 * Field-level permissions (P06): a route lets any of its relevant granular
 * keys through and the service enforces the exact combination per field, so a
 * price-only PATCH does not require catalog.write and a content-only PATCH
 * does not require pricing.base.write.
 */
function requireAnyPermission(permissions: string[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.auth) {
      res.status(401).json({ error: { code: 'authentication_required', message: 'Sign in is required.' } });
      return;
    }
    if (!permissions.some(permission => req.auth!.user.permissions.includes(permission))) {
      res.status(403).json({
        error: {
          code: 'forbidden',
          message: `You do not have permission for this action (requires one of: ${permissions.join(', ')}).`,
        },
      });
      return;
    }
    next();
  };
}

export function createAdminCatalogRouter(
  pool: DbPool,
  config: AuthConfig,
  mediaRoot: string
): Router {
  const router = Router();
  router.use(
    requireAuth(pool, config),
    requireCsrfForUnsafeMethods(config.cookieSecure)
  );

  const read = requirePermission('catalog.read');
  const write = requirePermission('catalog.write');
  const publish = requirePermission('catalog.publish');
  const mediaWrite = requirePermission('media.write');
  const skuWrite = requireAnyPermission(['catalog.write', 'pricing.base.write', 'media.write']);

  const rawImage = express.raw({
    type: ['image/jpeg', 'image/png', 'image/webp', 'application/octet-stream'],
    limit: '5mb',
  });

  // Read-only catalogue preview; no impersonation, customer session, cart or
  // order access.
  router.get('/preview/companies', requireUserType('internal'),
    asyncHandler(async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      res.json({ companies: await listCataloguePreviewCompanies(pool, req.auth!) });
    }));
  router.get('/preview/companies/:companyId', requireUserType('internal'),
    asyncHandler(async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      res.json(await getCataloguePreview(pool, req.auth!, req.params.companyId));
    }));
  router.get('/preview/companies/:companyId/tier', requireUserType('internal'),
    asyncHandler(async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      res.json({ tier: await getCataloguePreviewTier(pool, req.auth!, req.params.companyId) });
    }));

  // --- Catalogue reads ------------------------------------------------------
  router.get('/brands', read, asyncHandler(async (_req, res) => {
    res.status(200).json({ brands: await listBrands(pool) });
  }));

  router.get('/products', read, asyncHandler(async (_req, res) => {
    res.status(200).json({ products: await listAdminProducts(pool) });
  }));

  router.get('/products/:id', read, asyncHandler(async (req, res) => {
    res.status(200).json({ product: await getAdminProduct(pool, req.params.id) });
  }));

  // --- Products -------------------------------------------------------------
  router.post('/products', write, asyncHandler(async (req, res) => {
    res.status(201).json({
      product: await createProduct(pool, req.auth!, {
        brandId: String(req.body?.brandId ?? ''),
        productCode: String(req.body?.productCode ?? ''),
        title: String(req.body?.title ?? ''),
        titleEn: String(req.body?.titleEn ?? ''),
        description: queryString(req.body?.description),
        descriptionEn: queryString(req.body?.descriptionEn),
        category: String(req.body?.category ?? ''),
        style: queryString(req.body?.style),
        material: queryString(req.body?.material),
        capacityOrSize: queryString(req.body?.capacityOrSize),
        seriesId: req.body?.seriesId ?? null,
        tagIds: Array.isArray(req.body?.tagIds) ? req.body.tagIds : [],
        translations: req.body?.translations,
      }),
    });
  }));

  router.patch('/products/:id', write, asyncHandler(async (req, res) => {
    const body = req.body ?? {};
    res.status(200).json({
      product: await updateProduct(pool, req.auth!, req.params.id, {
        brandId: body.brandId,
        productCode: body.productCode,
        title: body.title,
        titleEn: body.titleEn,
        description: body.description,
        descriptionEn: body.descriptionEn,
        category: body.category,
        style: body.style,
        material: body.material,
        capacityOrSize: body.capacityOrSize,
        seriesId: body.seriesId,
        tagIds: body.tagIds,
        translations: body.translations,
      }),
    });
  }));

  router.post('/products/:id/publish', publish, asyncHandler(async (req, res) => {
    res.status(200).json({
      product: await setProductPublished(pool, req.auth!, req.params.id, true),
    });
  }));

  router.post('/products/:id/unpublish', publish, asyncHandler(async (req, res) => {
    res.status(200).json({
      product: await setProductPublished(pool, req.auth!, req.params.id, false, {
        confirmAffectedOrders: req.body?.confirmAffectedOrders === true,
        impactToken: typeof req.body?.impactToken === 'string' ? req.body.impactToken : undefined,
      }),
    });
  }));

  // --- Translations (P03) ---------------------------------------------------
  router.put('/products/:id/translations', write, asyncHandler(async (req, res) => {
    res.status(200).json(await setProductTranslations(pool, req.auth!, req.params.id, req.body ?? {}));
  }));
  router.delete('/products/:id/translations/:locale', write, asyncHandler(async (req, res) => {
    res.status(200).json(await deleteProductTranslation(pool, req.auth!, req.params.id, req.params.locale));
  }));
  router.put('/skus/:id/translations', write, asyncHandler(async (req, res) => {
    res.status(200).json(await setSkuTranslations(pool, req.auth!, req.params.id, req.body ?? {}));
  }));
  router.delete('/skus/:id/translations/:locale', write, asyncHandler(async (req, res) => {
    res.status(200).json(await deleteSkuTranslation(pool, req.auth!, req.params.id, req.params.locale));
  }));
  router.put('/series/:id/translations', write, asyncHandler(async (req, res) => {
    res.status(200).json(await setSeriesTranslations(pool, req.auth!, req.params.id, req.body ?? {}));
  }));
  router.delete('/series/:id/translations/:locale', write, asyncHandler(async (req, res) => {
    res.status(200).json(await deleteSeriesTranslation(pool, req.auth!, req.params.id, req.params.locale));
  }));
  router.put('/tags/:id/translations', write, asyncHandler(async (req, res) => {
    res.status(200).json(await setTagTranslations(pool, req.auth!, req.params.id, req.body ?? {}));
  }));
  router.delete('/tags/:id/translations/:locale', write, asyncHandler(async (req, res) => {
    res.status(200).json(await deleteTagTranslation(pool, req.auth!, req.params.id, req.params.locale));
  }));
  router.put('/categories/:categoryKey/translations', write, asyncHandler(async (req, res) => {
    res.status(200).json(await setCategoryTranslations(pool, req.auth!, req.params.categoryKey, req.body ?? {}));
  }));
  router.delete('/categories/:categoryKey/translations/:locale', write, asyncHandler(async (req, res) => {
    res.status(200).json(await deleteCategoryTranslation(pool, req.auth!, req.params.categoryKey, req.params.locale));
  }));
  router.get('/categories', read, asyncHandler(async (_req, res) => {
    res.status(200).json({ categories: await listCategories(pool) });
  }));

  // --- Packaging (P03) ------------------------------------------------------
  router.put('/products/:id/packaging', write, asyncHandler(async (req, res) => {
    res.status(200).json({ packaging: await updateProductPackaging(pool, req.auth!, req.params.id, req.body ?? {}) });
  }));
  router.get('/products/:id/packaging/effective', read, asyncHandler(async (req, res) => {
    res.status(200).json(await listEffectivePackagingForProduct(pool, req.params.id));
  }));
  router.put('/skus/:id/packaging', write, asyncHandler(async (req, res) => {
    res.status(200).json(await updateSkuPackaging(pool, req.auth!, req.params.id, req.body ?? {}));
  }));
  router.get('/skus/:id/packaging/effective', read, asyncHandler(async (req, res) => {
    res.status(200).json(await getEffectivePackagingForSku(pool, req.params.id));
  }));

  // --- History (P03/P04/P06) ------------------------------------------------
  router.get('/products/:id/history', read, asyncHandler(async (req, res) => {
    res.status(200).json(
      await listProductHistory(pool, req.params.id, {
        limit: req.query.limit,
        offset: req.query.offset,
        entityType: queryString(req.query.entityType),
        skuId: queryString(req.query.skuId),
      })
    );
  }));
  router.get('/products/:id/images/history', read, asyncHandler(async (req, res) => {
    res.status(200).json(
      await listImageHistory(pool, req.params.id, {
        limit: req.query.limit,
        offset: req.query.offset,
        imageId: queryString(req.query.imageId),
      })
    );
  }));
  router.get('/skus/:id/history', read, asyncHandler(async (req, res) => {
    res.status(200).json(
      await listSkuHistory(pool, req.params.id, {
        limit: req.query.limit,
        offset: req.query.offset,
        entityType: queryString(req.query.entityType),
      })
    );
  }));

  // --- SKUs -----------------------------------------------------------------
  const skuPayload = (body: Record<string, any>) => ({
    skuCode: String(body?.skuCode ?? ''),
    colorName: String(body?.colorName ?? ''),
    colorNameEn: String(body?.colorNameEn ?? ''),
    colorHex: String(body?.colorHex ?? ''),
    basePriceCents: Number(body?.basePriceCents),
    sellableStatus: body?.sellableStatus,
    imageId: body?.imageId ?? null,
    sortOrder: body?.sortOrder,
    translations: body?.translations,
    initialInventory:
      body?.initialInventory && typeof body.initialInventory === 'object'
        ? {
            warehouseId: String(body.initialInventory.warehouseId ?? ''),
            onHand: Number(body.initialInventory.onHand),
            unsellable:
              body.initialInventory.unsellable === undefined
                ? 0
                : Number(body.initialInventory.unsellable),
          }
        : undefined,
  });

  router.post('/products/:id/skus', skuWrite, asyncHandler(async (req, res) => {
    res.status(201).json({
      sku: await createSku(pool, req.auth!, req.params.id, skuPayload(req.body ?? {})),
    });
  }));

  // §4.3 mentions POST /skus; keep it as an alias with productId in the body.
  router.post('/skus', skuWrite, asyncHandler(async (req, res) => {
    const productId = typeof req.body?.productId === 'string' ? req.body.productId : '';
    if (!productId) throw new HttpError(400, 'invalid_request', 'productId is required.');
    res.status(201).json({
      sku: await createSku(pool, req.auth!, productId, skuPayload(req.body ?? {})),
    });
  }));

  router.patch('/skus/:id', skuWrite, asyncHandler(async (req, res) => {
    const body = req.body ?? {};
    res.status(200).json({
      sku: await updateSku(pool, req.auth!, req.params.id, {
        skuCode: body.skuCode,
        colorName: body.colorName,
        colorNameEn: body.colorNameEn,
        colorHex: body.colorHex,
        basePriceCents: body.basePriceCents,
        sellableStatus: body.sellableStatus,
        imageId: body.imageId,
        sortOrder: body.sortOrder,
        translations: body.translations,
        reason: body.reason,
        confirmAffectedOrders: body.confirmAffectedOrders === true,
        impactToken: typeof body.impactToken === 'string' ? body.impactToken : undefined,
      }),
    });
  }));

  // --- Images (P04) ---------------------------------------------------------
  router.post(
    '/products/:id/images',
    mediaWrite,
    rawImage,
    asyncHandler(async (req, res) => {
      if (!Buffer.isBuffer(req.body)) {
        res.status(415).json({
          error: { code: 'unsupported_image', message: 'Send the image bytes with an image content type.' },
        });
        return;
      }
      res.status(201).json({
        image: await uploadProductImage(
          pool,
          req.auth!,
          req.params.id,
          req.body,
          req.get('content-type'),
          mediaRoot,
          {
            category: queryString(req.query.category),
            originalFilename: queryString(req.query.filename) ?? queryString(req.get('x-filename')),
            skuCode: queryString(req.query.skuCode),
            skuId: queryString(req.query.skuId),
            source: queryString(req.query.source),
          }
        ),
      });
    })
  );

  router.post('/image-matches', mediaWrite, asyncHandler(async (req, res) => {
    res.status(200).json({ suggestions: await suggestImageMatches(pool, req.body?.filenames) });
  }));

  // Image workbench batches (§4.3 media/batches).
  router.post('/media/batches', mediaWrite, asyncHandler(async (req, res) => {
    res.status(201).json(await createMediaBatch(pool, req.auth!, req.body ?? {}));
  }));
  router.get('/media/batches/:batchId', mediaWrite, asyncHandler(async (req, res) => {
    res.status(200).json(await getMediaBatch(pool, req.auth!, req.params.batchId));
  }));
  router.post('/media/batches/:batchId/items', mediaWrite, rawImage, asyncHandler(async (req, res) => {
    if (!Buffer.isBuffer(req.body)) {
      res.status(415).json({
        error: { code: 'unsupported_image', message: 'Send the image bytes with an image content type.' },
      });
      return;
    }
    res.status(201).json(
      await stageMediaItem(pool, req.auth!, req.params.batchId, req.body, req.get('content-type'), mediaRoot, {
        filename: queryString(req.query.filename) ?? queryString(req.get('x-filename')),
        category: queryString(req.query.category),
      })
    );
  }));
  router.post('/media/batches/:batchId/match', mediaWrite, asyncHandler(async (req, res) => {
    res.status(200).json(await matchMediaBatch(pool, req.auth!, req.params.batchId, req.body ?? {}));
  }));
  router.post('/media/batches/:batchId/cancel', mediaWrite, asyncHandler(async (req, res) => {
    res.status(200).json(await cancelMediaBatch(pool, req.auth!, req.params.batchId));
  }));
  router.post('/media/items/:itemId/confirm', mediaWrite, asyncHandler(async (req, res) => {
    res.status(200).json(await confirmMediaItem(pool, req.auth!, req.params.itemId, req.body ?? {}));
  }));
  router.post('/media/items/:itemId/reject', mediaWrite, asyncHandler(async (req, res) => {
    res.status(200).json(await rejectMediaItem(pool, req.auth!, req.params.itemId, req.body ?? {}));
  }));

  router.patch(
    '/products/:id/images/order',
    mediaWrite,
    asyncHandler(async (req, res) => {
      const imageIds = Array.isArray(req.body?.imageIds) ? req.body.imageIds.map(String) : [];
      res.status(200).json({
        images: await reorderProductImages(pool, req.auth!, req.params.id, imageIds),
      });
    })
  );

  router.put(
    '/products/:id/images/:imageId/primary',
    mediaWrite,
    asyncHandler(async (req, res) => {
      res.status(200).json({
        images: await setPrimaryImage(pool, req.auth!, req.params.id, req.params.imageId),
      });
    })
  );

  router.patch(
    '/products/:id/images/:imageId',
    mediaWrite,
    asyncHandler(async (req, res) => {
      res.status(200).json({
        image: await updateProductImage(pool, req.auth!, req.params.id, req.params.imageId, {
          category: req.body?.category,
          originalFilename: req.body?.originalFilename,
        }),
      });
    })
  );

  router.delete(
    '/products/:id/images/:imageId',
    mediaWrite,
    asyncHandler(async (req, res) => {
      res.status(200).json({
        images: await removeProductImage(
          pool,
          req.auth!,
          req.params.id,
          req.params.imageId,
          queryString(req.query.reason) ?? ''
        ),
      });
    })
  );

  // --- Product imports (P05) ------------------------------------------------
  const importPreview = asyncHandler(async (req, res) => {
    const idempotencyKey =
      (typeof req.body?.idempotencyKey === 'string' ? req.body.idempotencyKey : undefined) ??
      (typeof req.get('idempotency-key') === 'string' ? req.get('idempotency-key')! : '');
    res.status(201).json(
      await previewProductImport(pool, req.auth!, {
        sourceName: req.body?.sourceName,
        format: req.body?.format,
        mode: req.body?.mode,
        sheets: req.body?.sheets,
        idempotencyKey,
      })
    );
  });
  const importGet = asyncHandler(async (req, res) => {
    res.status(200).json(await getProductImport(pool, req.auth!, req.params.batchId));
  });
  const importCommit = asyncHandler(async (req, res) => {
    res.status(200).json(await commitProductImport(pool, req.auth!, req.params.batchId));
  });
  const importCancel = asyncHandler(async (req, res) => {
    res.status(200).json(await cancelProductImport(pool, req.auth!, req.params.batchId));
  });
  const importTemplate = asyncHandler(async (req, res) => {
    const format = (queryString(req.query.format) ?? 'json').toLowerCase();
    if (format === 'csv') {
      const sheetRaw = (queryString(req.query.sheet) ?? 'Products').toLowerCase();
      const map: Record<string, keyof typeof PRODUCT_IMPORT_TEMPLATE.sheets> = {
        products: 'Products',
        skus: 'SKUs',
        packaging: 'Packaging',
        instructions: 'Instructions',
      };
      const sheet = map[sheetRaw];
      if (!sheet) {
        res.status(400).json({ error: { code: 'invalid_sheet', message: 'sheet must be Products, SKUs, Packaging or Instructions.' } });
        return;
      }
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="aoking-product-import-${sheet.toLowerCase()}-v1.csv"`);
      res.status(200).send(buildImportTemplateCsv(sheet));
      return;
    }
    if (format !== 'json') {
      res.status(400).json({ error: { code: 'invalid_request', message: "format must be 'json' or 'csv'." } });
      return;
    }
    res.status(200).json(PRODUCT_IMPORT_TEMPLATE);
  });

  // Canonical architecture paths (§4.3).
  router.post('/product-imports/preview', write, importPreview);
  router.get('/product-imports/template', read, importTemplate);
  router.get('/product-imports/:batchId', read, importGet);
  router.post('/product-imports/:batchId/commit', write, importCommit);
  router.post('/product-imports/:batchId/cancel', write, importCancel);
  // Compatibility aliases from the earlier frontend contract.
  router.post('/imports/preview', write, importPreview);
  router.get('/imports/template', read, importTemplate);
  router.get('/imports/:batchId', read, importGet);
  router.post('/imports/:batchId/commit', write, importCommit);
  router.post('/imports/:batchId/cancel', write, importCancel);

  // --- Taxonomy -------------------------------------------------------------
  router.get('/series', read, asyncHandler(async (_req, res) => {
    res.status(200).json({ series: await listSeries(pool) });
  }));
  router.post('/series', write, asyncHandler(async (req, res) => {
    res.status(201).json({
      series: await createSeries(pool, req.auth!, {
        nameZh: String(req.body?.nameZh ?? ''),
        nameEn: String(req.body?.nameEn ?? ''),
        sortOrder: req.body?.sortOrder,
      }),
    });
  }));
  router.patch('/series/:id', write, asyncHandler(async (req, res) => {
    res.status(200).json({ series: await updateSeries(pool, req.auth!, req.params.id, req.body ?? {}) });
  }));

  router.get('/tags', read, asyncHandler(async (_req, res) => {
    res.status(200).json({ tags: await listTags(pool) });
  }));
  router.post('/tags', write, asyncHandler(async (req, res) => {
    res.status(201).json({
      tag: await createTag(pool, req.auth!, {
        code: String(req.body?.code ?? ''),
        nameZh: String(req.body?.nameZh ?? ''),
        nameEn: String(req.body?.nameEn ?? ''),
        tone: req.body?.tone,
        sortOrder: req.body?.sortOrder,
      }),
    });
  }));
  router.patch('/tags/:id', write, asyncHandler(async (req, res) => {
    res.status(200).json({ tag: await updateTag(pool, req.auth!, req.params.id, req.body ?? {}) });
  }));

  return router;
}

export function createCustomerCatalogRouter(pool: DbPool, config: AuthConfig): Router {
  const router = Router();
  router.use(requireAuth(pool, config), requireUserType('customer'));
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  router.get('/products', asyncHandler(async (req, res) => {
    res.status(200).json({
      products: await listCustomerProducts(pool, req.auth!, {
        brandId: queryString(req.query.brandId),
        seriesId: queryString(req.query.seriesId),
        tagId: queryString(req.query.tagId),
        category: queryString(req.query.category),
        search: queryString(req.query.search),
      }),
    });
  }));

  router.get('/products/:id', asyncHandler(async (req, res) => {
    res.status(200).json({ product: await getCustomerProduct(pool, req.auth!, req.params.id) });
  }));

  router.get('/brands', asyncHandler(async (req, res) => {
    res.status(200).json({ brands: await listCustomerBrands(pool, req.auth!) });
  }));

  router.get('/series', asyncHandler(async (req, res) => {
    res.status(200).json({ series: await listCustomerSeries(pool, req.auth!) });
  }));

  router.get('/tags', asyncHandler(async (req, res) => {
    res.status(200).json({ tags: await listCustomerTags(pool, req.auth!) });
  }));

  // P13 tier progress alias; canonical path is GET /api/customer/tier.
  router.get('/tier', asyncHandler(async (req, res) => {
    res.status(200).json(await getCustomerTier(pool, req.auth!));
  }));

  return router;
}
