/**
 * P24–P29 fulfilment / after-sales / inventory-correction routers.
 *
 * Mount plan (Lead wires in app.ts):
 *   app.use('/api/admin/fulfillment', createAdminFulfillmentRouter(pool, config, { mediaRoot: imageRoot }));
 *   app.use('/api/admin/after-sales', createAdminAfterSalesRouter(pool, config));
 *   app.use('/api/admin/inventory/corrections', createAdminCorrectionsRouter(pool, config, { mediaRoot: imageRoot }));
 *   app.use('/api/sales', createSalesFulfillmentRouter(pool, config, { mediaRoot: imageRoot })); // before generic /api/sales router
 *   app.use('/api/customer', createCustomerFulfillmentRouter(pool, config, { mediaRoot: imageRoot }));
 *
 * Read endpoints live under /api/admin/* and enforce permission + current
 * assignment scope in the service layer (salespeople can call them for their
 * own assigned orders). Sales writes use /api/sales/orders/:id/* and
 * /api/sales/after-sales. Customer endpoints are strictly company-scoped and
 * expose only de-identified public fields.
 */
import path from 'node:path';
import express, { Router, type Request, type Response } from 'express';
import type { DbPool } from '../db/pool.js';
import { asyncHandler } from '../http/errors.js';
import { requireCsrfForUnsafeMethods } from '../http/csrf.js';
import {
  requireAnyPermission,
  requireAuth,
  requirePermission,
  requireUserType,
} from '../auth/session.js';
import type { AuthConfig } from '../auth/types.js';
import { metaOf } from './shared.js';
import {
  afterSalesStats,
  confirmDeliveryInternal,
  confirmLiability,
  confirmReceiptCustomer,
  createCorrection,
  createDocumentTemplate,
  createDocumentTemplateVersion,
  decideCorrection,
  downloadCorrectionEvidence,
  downloadCustomsPrint,
  downloadCustomerDocument,
  downloadDocumentForInternal,
  executeCorrection,
  generateDocument,
  getAfterSales,
  getBusinessDefaults,
  getCustomerTimeline,
  getDispatchQueue,
  getDocumentRules,
  getLogistics,
  getOrderFulfillmentDetail,
  getOrderLogisticsForAuth,
  getPacking,
  issueDocument,
  listAfterSales,
  listCorrections,
  listCustomerAfterSales,
  listCustomerDocuments,
  listDocumentTemplates,
  listDocumentsIndex,
  listOrderDocuments,
  parseDocumentDownloadFormat,
  patchDocument,
  patchLogistics,
  postDispatch,
  publishDocument,
  publishDocumentTemplateVersion,
  putBusinessDefaults,
  putDocumentRules,
  registerAfterSales,
  registerCustomerAfterSales,
  savePacking,
  storeFulfillmentAttachment,
  supersedeDocument,
  updateAfterSalesStatus,
  attachmentDisposition,
  type CreateCorrectionInput,
  type CorrectionDecisionInput,
  type DeliveryConfirmationInput,
  type LiabilityInput,
  type PatchLogisticsInput,
  type PostDispatchInput,
  type RegisterAfterSalesInput,
  type SavePackingInput,
} from './service.js';
import { runAfterSalesOverdueScan, runShipmentOverdueScan } from './reminders.js';
import {
  listDispatchAnomalies,
  registerDispatchLoss,
  reportDispatchAnomaly,
} from './anomalies.js';

export interface FulfillmentRouterOptions {
  /** Root for private fulfilment files; defaults to `MEDIA_ROOT` or `./media`. */
  mediaRoot?: string;
}

function resolveMediaRoot(options?: FulfillmentRouterOptions): string {
  return path.resolve(options?.mediaRoot ?? process.env.MEDIA_ROOT ?? './media');
}

function body(req: Request): Record<string, unknown> {
  return req.body && typeof req.body === 'object' && !Array.isArray(req.body)
    ? (req.body as Record<string, unknown>)
    : {};
}

function queryString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function sendPrivateFile(
  res: Response,
  file: { buffer: Buffer; mimeType: string; fileName: string }
): void {
  res.setHeader('Content-Type', file.mimeType);
  res.setHeader('Content-Disposition', attachmentDisposition(file.fileName));
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Length', String(file.buffer.length));
  res.status(200).send(file.buffer);
}

const RAW_ATTACHMENT_TYPES = [
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/octet-stream',
];

const FULFILLMENT_READ_PERMISSIONS = [
  'fulfillment.dispatch',
  'fulfillment.pack',
  'fulfillment.document.write',
  'fulfillment.logistics.write',
  'fulfillment.template.manage',
  'fulfillment.defaults.manage',
  'after_sales.register',
  'after_sales.liability.confirm',
  'inventory.correction.request',
  'inventory.correction.approve',
  'inventory.correction.execute',
  'orders.read_all',
  'sales.read_all',
  'orders.operate_on_behalf',
];

function internalBase(pool: DbPool, config: AuthConfig): Router {
  const router = Router();
  router.use(
    requireAuth(pool, config),
    requireUserType('internal'),
    requireCsrfForUnsafeMethods(config.cookieSecure)
  );
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  return router;
}

// ===========================================================================
// /api/admin/fulfillment
// ===========================================================================

export function createAdminFulfillmentRouter(
  pool: DbPool,
  config: AuthConfig,
  options?: FulfillmentRouterOptions
): Router {
  const mediaRoot = resolveMediaRoot(options);
  const router = internalBase(pool, config);
  const readPerm = requireAnyPermission(FULFILLMENT_READ_PERMISSIONS);
  const dispatchPerm = requirePermission('fulfillment.dispatch');
  const packPerm = requirePermission('fulfillment.pack');
  const docWrite = requirePermission('fulfillment.document.write');
  const docRead = requireAnyPermission(['fulfillment.document.write', 'orders.read_all', ...FULFILLMENT_READ_PERMISSIONS]);
  const logisticsWrite = requirePermission('fulfillment.logistics.write');
  const templateManage = requirePermission('fulfillment.template.manage');
  const templateRead = requireAnyPermission(['fulfillment.template.manage', 'fulfillment.document.write', 'fulfillment.defaults.manage', 'orders.read_all']);
  const defaultsManage = requirePermission('fulfillment.defaults.manage');
  const defaultsRead = requireAnyPermission(['fulfillment.defaults.manage', 'fulfillment.template.manage', 'fulfillment.document.write', 'orders.read_all']);
  const attachmentUpload = requireAnyPermission([
    'fulfillment.dispatch',
    'fulfillment.pack',
    'fulfillment.document.write',
    'fulfillment.logistics.write',
    'inventory.correction.request',
    'inventory.correction.approve',
    'inventory.correction.execute',
  ]);
  const rawAttachment = express.raw({ type: RAW_ATTACHMENT_TYPES, limit: '10mb' });

  // P24/P29 dispatch anomalies and loss registration (auto correction +
  // finance anomaly + order/SKU freeze; approve/execute via the existing
  // inventory-corrections endpoints so separation of duties is preserved).
  const anomalyWrite = requireAnyPermission([
    'fulfillment.dispatch',
    'fulfillment.logistics.write',
    'inventory.correction.request',
  ]);
  router.post(
    '/orders/:orderId/dispatch-anomalies',
    anomalyWrite,
    asyncHandler(async (req, res) => {
      const input = body(req) as {
        anomalyType?: unknown;
        reason?: unknown;
        evidence?: unknown;
        estimatedLossCents?: unknown;
        lines?: unknown;
        idempotencyKey?: unknown;
      };
      res.status(201).json(await reportDispatchAnomaly(pool, req.auth!, req.params.orderId, input, req, mediaRoot));
    })
  );
  router.get(
    '/orders/:orderId/dispatch-anomalies',
    readPerm,
    asyncHandler(async (req, res) => {
      const kindRaw = queryString(req.query.kind);
      const kind = kindRaw === 'anomaly' || kindRaw === 'loss' ? kindRaw : 'all';
      res.status(200).json(await listDispatchAnomalies(pool, req.auth!, req.params.orderId, kind));
    })
  );
  router.post(
    '/orders/:orderId/losses',
    anomalyWrite,
    asyncHandler(async (req, res) => {
      const input = body(req) as {
        anomalyType?: unknown;
        reason?: unknown;
        evidence?: unknown;
        estimatedLossCents?: unknown;
        lines?: unknown;
        idempotencyKey?: unknown;
      };
      res.status(201).json(await registerDispatchLoss(pool, req.auth!, req.params.orderId, input, req, mediaRoot));
    })
  );
  router.get(
    '/orders/:orderId/losses',
    readPerm,
    asyncHandler(async (req, res) => {
      const result = await listDispatchAnomalies(pool, req.auth!, req.params.orderId, 'loss');
      res.status(200).json({ losses: result.losses, accountingBoundary: result.losses[0]?.accountingBoundary ?? null });
    })
  );

  // P24/P28 overdue reminder scan (idempotent; safe for cron/API).
  const scanPermission = requireAnyPermission([
    'orders.read_all',
    'sales.read_all',
    'orders.operate_on_behalf',
    'fulfillment.dispatch',
    'fulfillment.logistics.write',
  ]);
  router.post(
    '/overdue-scan',
    scanPermission,
    asyncHandler(async (req, res) => {
      const input = body(req) as { asOf?: unknown; graceHours?: unknown; receiptOverdueDays?: unknown; dryRun?: unknown };
      res.status(200).json(await runShipmentOverdueScan(pool, req.auth!, input, req));
    })
  );

  // --- Raw evidence upload (delivery evidence / correction evidence) --------
  router.post(
    '/attachments',
    attachmentUpload,
    rawAttachment,
    asyncHandler(async (req, res) => {
      const purpose = queryString(req.query.purpose);
      if (!Buffer.isBuffer(req.body)) {
        res.status(415).json({
          error: {
            code: 'unsupported_attachment_type',
            message: 'Send the file bytes with a PDF, JPEG, PNG or WebP content type.',
          },
        });
        return;
      }
      const stored = await storeFulfillmentAttachment(
        req.body,
        req.get('content-type'),
        mediaRoot,
        purpose
      );
      res.status(201).json(stored);
    })
  );

  // --- Dispatch queue / order fulfilment detail -----------------------------
  router.get(
    '/dispatch-queue',
    readPerm,
    asyncHandler(async (req, res) => {
      const rows = await getDispatchQueue(pool, req.auth!, {
        search: queryString(req.query.search),
        overdue: queryString(req.query.overdue) === 'true' || queryString(req.query.overdue) === '1',
        fulfillmentState: queryString(req.query.fulfillmentState),
        financialState: queryString(req.query.financialState),
        warehouseId: queryString(req.query.warehouseId),
      });
      res.status(200).json({ orders: rows, queue: rows, items: rows });
    })
  );
  router.get(
    '/orders',
    readPerm,
    asyncHandler(async (req, res) => {
      const rows = await getDispatchQueue(pool, req.auth!, {
        search: queryString(req.query.search),
        overdue: queryString(req.query.overdue) === 'true' || queryString(req.query.overdue) === '1',
        fulfillmentState: queryString(req.query.fulfillmentState),
        financialState: queryString(req.query.financialState),
        warehouseId: queryString(req.query.warehouseId),
      });
      res.status(200).json({ orders: rows, queue: rows, items: rows });
    })
  );
  router.get(
    '/orders/:orderId',
    readPerm,
    asyncHandler(async (req, res) => {
      res.status(200).json(await getOrderFulfillmentDetail(pool, req.auth!, req.params.orderId));
    })
  );
  router.get(
    '/orders/:orderId/dispatches',
    readPerm,
    asyncHandler(async (req, res) => {
      const detail = await getOrderFulfillmentDetail(pool, req.auth!, req.params.orderId);
      res.status(200).json({ dispatches: detail.dispatches, order: detail.order });
    })
  );
  router.get(
    '/orders/:orderId/packing',
    readPerm,
    asyncHandler(async (req, res) => {
      res.status(200).json(await getPacking(pool, req.auth!, req.params.orderId));
    })
  );
  router.get(
    '/orders/:orderId/documents',
    readPerm,
    asyncHandler(async (req, res) => {
      await getOrderFulfillmentDetail(pool, req.auth!, req.params.orderId);
      res.status(200).json({ documents: await listOrderDocuments(pool, req.params.orderId) });
    })
  );
  router.get(
    '/orders/:orderId/logistics',
    readPerm,
    asyncHandler(async (req, res) => {
      res.status(200).json(await getOrderLogisticsForAuth(pool, req.auth!, req.params.orderId));
    })
  );

  // --- Dispatch / packing / logistics / delivery (admin paths) --------------
  router.post(
    '/orders/:orderId/dispatches',
    dispatchPerm,
    asyncHandler(async (req, res) => {
      const result = await postDispatch(pool, req.auth!, config, req.params.orderId, body(req) as PostDispatchInput, req);
      res.status(201).json(result);
    })
  );
  router.put(
    '/orders/:orderId/packing',
    packPerm,
    asyncHandler(async (req, res) => {
      res.status(200).json(await savePacking(pool, req.auth!, req.params.orderId, body(req) as SavePackingInput, req));
    })
  );
  router.patch(
    '/orders/:orderId/logistics',
    logisticsWrite,
    asyncHandler(async (req, res) => {
      res.status(200).json(await patchLogistics(pool, req.auth!, req.params.orderId, body(req) as PatchLogisticsInput, req));
    })
  );
  router.post(
    '/orders/:orderId/delivery-confirmations',
    logisticsWrite,
    asyncHandler(async (req, res) => {
      const input = body(req) as DeliveryConfirmationInput;
      res.status(201).json(await confirmDeliveryInternal(pool, req.auth!, req.params.orderId, input, req, mediaRoot));
    })
  );

  // --- Documents (P26) ------------------------------------------------------
  // Global document index/queue (client primary + fallback alias).
  const documentIndex = asyncHandler(async (req, res) => {
    res.status(200).json(
      await listDocumentsIndex(pool, req.auth!, {
        search: queryString(req.query.search),
        docType: queryString(req.query.docType),
        status: queryString(req.query.status),
        orderId: queryString(req.query.orderId),
      })
    );
  });
  router.get('/documents', readPerm, documentIndex);
  router.get('/document-queue', readPerm, documentIndex);
  router.post(
    '/orders/:orderId/documents',
    docWrite,
    asyncHandler(async (req, res) => {
      const input = body(req) as { docType?: unknown; templateVersionId?: unknown; idempotencyKey?: unknown };
      res.status(201).json(await generateDocument(pool, req.auth!, req.params.orderId, input, req, mediaRoot));
    })
  );
  // Print-only customs declaration sheet from the current order/packing facts
  // (does not create an order_documents version); audited private download.
  router.get(
    '/orders/:orderId/customs-print',
    docRead,
    asyncHandler(async (req, res) => {
      sendPrivateFile(res, await downloadCustomsPrint(pool, req.auth!, req.params.orderId, metaOf(req)));
    })
  );
  router.patch(
    '/documents/:id',
    docWrite,
    asyncHandler(async (req, res) => {
      const input = body(req) as { snapshot?: unknown; note?: unknown; idempotencyKey?: unknown } & Record<string, unknown>;
      res.status(200).json(await patchDocument(pool, req.auth!, req.params.id, input, req, mediaRoot));
    })
  );
  router.post(
    '/documents/:id/issue',
    docWrite,
    asyncHandler(async (req, res) => {
      res.status(200).json(await issueDocument(pool, req.auth!, req.params.id, body(req), req, mediaRoot));
    })
  );
  router.post(
    '/documents/:id/publish',
    docWrite,
    asyncHandler(async (req, res) => {
      res.status(200).json(await publishDocument(pool, req.auth!, req.params.id, body(req), req, mediaRoot));
    })
  );
  router.post(
    '/documents/:id/supersede',
    docWrite,
    asyncHandler(async (req, res) => {
      const input = body(req) as { idempotencyKey?: unknown; note?: unknown };
      res.status(201).json(await supersedeDocument(pool, req.auth!, req.params.id, input, req, mediaRoot));
    })
  );
  router.get(
    '/documents/:id/download',
    docRead,
    asyncHandler(async (req, res) => {
      const format = parseDocumentDownloadFormat(req.query.format);
      sendPrivateFile(res, await downloadDocumentForInternal(pool, req.auth!, req.params.id, mediaRoot, metaOf(req), format));
    })
  );

  // --- Templates / rules / defaults -----------------------------------------
  router.get(
    '/document-templates',
    templateRead,
    asyncHandler(async (_req, res) => {
      res.status(200).json(await listDocumentTemplates(pool));
    })
  );
  router.post(
    '/document-templates',
    templateManage,
    asyncHandler(async (req, res) => {
      res.status(201).json(await createDocumentTemplate(pool, req.auth!, body(req), req));
    })
  );
  router.post(
    '/document-templates/:id/versions',
    templateManage,
    asyncHandler(async (req, res) => {
      const input = body(req) as { bodyFormat?: unknown; bodyTemplate?: unknown; changeNote?: unknown };
      res.status(201).json(await createDocumentTemplateVersion(pool, req.auth!, req.params.id, input, req));
    })
  );
  router.post(
    '/document-templates/versions/:vid/publish',
    templateManage,
    asyncHandler(async (req, res) => {
      res.status(200).json(await publishDocumentTemplateVersion(pool, req.auth!, req.params.vid, req));
    })
  );
  router.get(
    '/document-rules',
    templateRead,
    asyncHandler(async (_req, res) => {
      res.status(200).json(await getDocumentRules(pool));
    })
  );
  router.put(
    '/document-rules',
    templateManage,
    asyncHandler(async (req, res) => {
      res.status(200).json(await putDocumentRules(pool, req.auth!, body(req), req));
    })
  );
  router.get(
    '/business-defaults',
    defaultsRead,
    asyncHandler(async (_req, res) => {
      res.status(200).json(await getBusinessDefaults(pool));
    })
  );
  router.put(
    '/business-defaults',
    defaultsManage,
    asyncHandler(async (req, res) => {
      res.status(200).json(await putBusinessDefaults(pool, req.auth!, body(req), req));
    })
  );

  return router;
}

// ===========================================================================
// /api/admin/after-sales
// ===========================================================================

const AFTER_SALES_READ_PERMISSIONS = [
  'after_sales.register',
  'after_sales.liability.confirm',
  'orders.read_all',
  'sales.read_all',
  'analytics.read',
];

export function createAdminAfterSalesRouter(pool: DbPool, config: AuthConfig): Router {
  const router = internalBase(pool, config);
  const readPerm = requireAnyPermission(AFTER_SALES_READ_PERMISSIONS);
  const registerPerm = requirePermission('after_sales.register');
  const liabilityPerm = requirePermission('after_sales.liability.confirm');
  const statusPerm = requireAnyPermission(['after_sales.register', 'after_sales.liability.confirm']);

  router.get(
    '/',
    readPerm,
    asyncHandler(async (req, res) => {
      res.status(200).json(
        await listAfterSales(pool, req.auth!, {
          orderId: queryString(req.query.orderId),
          status: queryString(req.query.status),
          issueType: queryString(req.query.issueType),
        })
      );
    })
  );
  router.post(
    '/',
    registerPerm,
    asyncHandler(async (req, res) => {
      res.status(201).json(await registerAfterSales(pool, req.auth!, body(req) as RegisterAfterSalesInput, req));
    })
  );
  router.get(
    '/stats',
    readPerm,
    asyncHandler(async (req, res) => {
      res.status(200).json(
        await afterSalesStats(pool, req.auth!, {
          from: queryString(req.query.from),
          to: queryString(req.query.to),
        })
      );
    })
  );
  // P28 pending/overdue after-sales reminder scan (idempotent daily dedupe).
  router.post(
    '/overdue-scan',
    readPerm,
    asyncHandler(async (req, res) => {
      const input = body(req) as { asOf?: unknown; olderThanDays?: unknown; dryRun?: unknown };
      res.status(200).json(await runAfterSalesOverdueScan(pool, req.auth!, input, req));
    })
  );
  router.get(
    '/:id',
    readPerm,
    asyncHandler(async (req, res) => {
      res.status(200).json(await getAfterSales(pool, req.auth!, req.params.id));
    })
  );
  router.post(
    '/:id/liability',
    liabilityPerm,
    asyncHandler(async (req, res) => {
      res.status(200).json(await confirmLiability(pool, req.auth!, req.params.id, body(req) as LiabilityInput, req));
    })
  );
  router.post(
    '/:id/status',
    statusPerm,
    asyncHandler(async (req, res) => {
      res.status(200).json(await updateAfterSalesStatus(pool, req.auth!, req.params.id, body(req), req));
    })
  );
  return router;
}

// ===========================================================================
// /api/admin/inventory/corrections
// ===========================================================================

const CORRECTION_READ_PERMISSIONS = [
  'inventory.correction.request',
  'inventory.correction.approve',
  'inventory.correction.execute',
  'orders.read_all',
  'sales.read_all',
  'inventory.read',
];

export function createAdminCorrectionsRouter(
  pool: DbPool,
  config: AuthConfig,
  options?: FulfillmentRouterOptions
): Router {
  const mediaRoot = resolveMediaRoot(options);
  const router = internalBase(pool, config);
  const readPerm = requireAnyPermission(CORRECTION_READ_PERMISSIONS);
  const requestPerm = requirePermission('inventory.correction.request');
  const approvePerm = requirePermission('inventory.correction.approve');
  const executePerm = requirePermission('inventory.correction.execute');

  router.get(
    '/',
    readPerm,
    asyncHandler(async (req, res) => {
      res.status(200).json(
        await listCorrections(pool, req.auth!, {
          orderId: queryString(req.query.orderId),
          status: queryString(req.query.status),
          requestType: queryString(req.query.requestType),
          afterSalesCaseId: queryString(req.query.afterSalesCaseId),
        })
      );
    })
  );
  router.post(
    '/',
    requestPerm,
    asyncHandler(async (req, res) => {
      const input = body(req) as CreateCorrectionInput;
      res.status(201).json(await createCorrection(pool, req.auth!, input, req, mediaRoot));
    })
  );
  router.get(
    '/:id/evidence',
    readPerm,
    asyncHandler(async (req, res) => {
      sendPrivateFile(res, await downloadCorrectionEvidence(pool, req.auth!, req.params.id, mediaRoot, metaOf(req)));
    })
  );
  router.post(
    '/:id/decision',
    approvePerm,
    asyncHandler(async (req, res) => {
      const input = body(req) as CorrectionDecisionInput;
      res.status(200).json(await decideCorrection(pool, req.auth!, config, req.params.id, input, req));
    })
  );
  router.post(
    '/:id/execute',
    executePerm,
    asyncHandler(async (req, res) => {
      const input = body(req) as { idempotencyKey?: unknown; note?: unknown };
      res.status(200).json(await executeCorrection(pool, req.auth!, config, req.params.id, input, req));
    })
  );
  return router;
}

// ===========================================================================
// /api/sales — sales-scoped writes (mount BEFORE the generic /api/sales router)
// ===========================================================================

export function createSalesFulfillmentRouter(
  pool: DbPool,
  config: AuthConfig,
  options?: FulfillmentRouterOptions
): Router {
  const mediaRoot = resolveMediaRoot(options);
  const router = internalBase(pool, config);
  const dispatchPerm = requirePermission('fulfillment.dispatch');
  const packPerm = requirePermission('fulfillment.pack');
  const docWrite = requirePermission('fulfillment.document.write');
  const logisticsWrite = requirePermission('fulfillment.logistics.write');
  const afterSalesRegister = requirePermission('after_sales.register');

  router.post(
    '/orders/:orderId/dispatches',
    dispatchPerm,
    asyncHandler(async (req, res) => {
      res.status(201).json(await postDispatch(pool, req.auth!, config, req.params.orderId, body(req) as PostDispatchInput, req));
    })
  );
  router.put(
    '/orders/:orderId/packing',
    packPerm,
    asyncHandler(async (req, res) => {
      res.status(200).json(await savePacking(pool, req.auth!, req.params.orderId, body(req) as SavePackingInput, req));
    })
  );
  router.patch(
    '/orders/:orderId/logistics',
    logisticsWrite,
    asyncHandler(async (req, res) => {
      res.status(200).json(await patchLogistics(pool, req.auth!, req.params.orderId, body(req) as PatchLogisticsInput, req));
    })
  );
  router.post(
    '/orders/:orderId/delivery-confirmations',
    logisticsWrite,
    asyncHandler(async (req, res) => {
      res.status(201).json(await confirmDeliveryInternal(pool, req.auth!, req.params.orderId, body(req) as DeliveryConfirmationInput, req, mediaRoot));
    })
  );
  router.post(
    '/orders/:orderId/documents',
    docWrite,
    asyncHandler(async (req, res) => {
      const input = body(req) as { docType?: unknown; templateVersionId?: unknown; idempotencyKey?: unknown };
      res.status(201).json(await generateDocument(pool, req.auth!, req.params.orderId, input, req, mediaRoot));
    })
  );
  router.post(
    '/after-sales',
    afterSalesRegister,
    asyncHandler(async (req, res) => {
      res.status(201).json(await registerAfterSales(pool, req.auth!, body(req) as RegisterAfterSalesInput, req));
    })
  );
  return router;
}

// ===========================================================================
// /api/customer — company-scoped public fulfilment views and actions
// ===========================================================================

export function createCustomerFulfillmentRouter(
  pool: DbPool,
  config: AuthConfig,
  options?: FulfillmentRouterOptions
): Router {
  const mediaRoot = resolveMediaRoot(options);
  const router = Router();
  router.use(
    requireAuth(pool, config),
    requireUserType('customer'),
    requireCsrfForUnsafeMethods(config.cookieSecure)
  );
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  router.get(
    '/orders/:orderId/timeline',
    asyncHandler(async (req, res) => {
      res.status(200).json(await getCustomerTimeline(pool, req.auth!, req.params.orderId));
    })
  );
  router.get(
    '/orders/:orderId/documents',
    asyncHandler(async (req, res) => {
      res.status(200).json(await listCustomerDocuments(pool, req.auth!, req.params.orderId));
    })
  );
  router.get(
    '/orders/:orderId/logistics',
    asyncHandler(async (req, res) => {
      const order = await getOrderFulfillmentCustomerScope(pool, req.auth!, req.params.orderId);
      const data = await getLogistics(pool, order.id);
      res.status(200).json({
        logistics: data.logistics
          ? {
              transportMode: data.logistics.transportMode,
              carrier: data.logistics.carrier,
              forwarder: data.logistics.forwarder,
              trackingNo: data.logistics.trackingNo,
              trackingUrl: data.logistics.trackingUrl,
              etaDate: data.logistics.etaDate,
              status: data.logistics.status,
              promisedShipDate: data.logistics.promisedShipDate,
            }
          : null,
        history: data.history,
      });
    })
  );
  router.post(
    '/orders/:orderId/confirm-receipt',
    asyncHandler(async (req, res) => {
      res.status(200).json(await confirmReceiptCustomer(pool, req.auth!, req.params.orderId, body(req), req));
    })
  );
  router.post(
    '/orders/:orderId/after-sales',
    asyncHandler(async (req, res) => {
      const input = { ...body(req), orderId: req.params.orderId } as RegisterAfterSalesInput;
      res.status(201).json(await registerCustomerAfterSales(pool, req.auth!, input, req));
    })
  );
  router.get(
    '/orders/:orderId/after-sales',
    asyncHandler(async (req, res) => {
      res.status(200).json(await listCustomerAfterSales(pool, req.auth!, req.params.orderId));
    })
  );
  router.get(
    '/after-sales',
    asyncHandler(async (req, res) => {
      res.status(200).json(await listCustomerAfterSales(pool, req.auth!, queryString(req.query.orderId)));
    })
  );
  router.get(
    '/documents/:id/download',
    asyncHandler(async (req, res) => {
      const format = parseDocumentDownloadFormat(req.query.format);
      sendPrivateFile(res, await downloadCustomerDocument(pool, req.auth!, req.params.id, mediaRoot, metaOf(req), format));
    })
  );
  return router;
}

/** Customer-scoped order existence check for public logistics reads. */
async function getOrderFulfillmentCustomerScope(pool: DbPool, auth: Parameters<typeof listCustomerAfterSales>[1], orderId: string) {
  // Reuse the after-sales list's company scoping via a minimal existence check.
  if (auth.user.type !== 'customer' || !auth.user.companyId) {
    throw new Error('customer session required');
  }
  const result = await pool.query<{ id: string }>(
    'SELECT id FROM orders WHERE id = $1 AND company_id = $2',
    [orderId, auth.user.companyId]
  );
  if (!result.rows[0]) {
    const { HttpError } = await import('../http/errors.js');
    throw new HttpError(404, 'order_not_found', 'Order not found.');
  }
  return result.rows[0];
}
