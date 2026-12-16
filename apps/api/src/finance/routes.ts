/**
 * Finance routers (P18–P23).
 *
 * Mount points (see V1_ARCHITECTURE §4.7):
 *   app.use('/api/admin/finance', createAdminFinanceRouter(pool, config, { mediaRoot }));
 *   app.use('/api/sales/finance', createSalesFinanceRouter(pool, config, { mediaRoot }));
 *   app.use('/api/customer', createCustomerFinanceRouter(pool, config));
 *
 * The admin and sales routers expose the same handlers: every endpoint
 * requires the specific `finance.*` permission from 012 and the service layer
 * derives the data scope (admin/manager: all orders; sales: currently assigned
 * companies only; out-of-scope objects → 404). Customer access is limited to
 * the public, de-identified payment DTO for the session's own company.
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
import { STEP_UP_ACTIONS, buildStepUpTarget } from '../security/stepUp.js';
import { runHighRiskWithStepUpAudit } from '../security/stepUpService.js';
import { auditFinance, requireUuid } from './shared.js';
import {
  createBankAccount,
  createFeeApproval,
  createReceipt,
  decideFeeApproval,
  downloadFeeEvidence,
  downloadReceiptVoucher,
  getBankAccount,
  getFeeApproval,
  getReceipt,
  listBankAccounts,
  listFeeApprovals,
  listReceipts,
  updateBankAccount,
} from './payments.js';
import {
  getSettlement,
  listSettlements,
  settleOrder,
} from './settlements.js';
import { getOrderLedger, listReconciliation } from './queries.js';
import {
  createRefund,
  decideRefund,
  downloadRefundVoucher,
  executeRefund,
  getRefund,
  listRefunds,
} from './refunds.js';
import {
  createReversal,
  decideReversal,
  executeReversal,
  getReversal,
  listReversals,
} from './reversals.js';
import {
  closeReview,
  createAnomaly,
  createReview,
  listAnomalies,
  listReviews,
  listRiskFreezes,
  releaseRiskFreeze,
  resolveAnomaly,
} from './reviews.js';
import {
  createOfflinePurchase,
  decideOfflinePurchase,
  downloadOfflineVoucher,
  getOfflinePurchase,
  listOfflinePurchases,
} from './offline.js';
import {
  createExport,
  downloadExport,
  getExport,
  listExports,
} from './exports.js';
import { getCustomerOrderFinance } from './customer.js';
import {
  attachmentDisposition,
  storeVoucher,
  type StoredVoucher,
} from './vouchers.js';

export interface FinanceRouterOptions {
  /** Root for private finance files; defaults to `MEDIA_ROOT` or `./media`. */
  mediaRoot?: string;
}

function resolveMediaRoot(options?: FinanceRouterOptions): string {
  const configured = options?.mediaRoot ?? process.env.MEDIA_ROOT ?? './media';
  return path.resolve(configured);
}

function queryString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function sendPrivateFile(
  res: Response,
  file: { buffer: Buffer; mimeType: string; fileName: string }
): void {
  res.setHeader('Content-Type', file.mimeType);
  res.setHeader('Content-Length', String(file.buffer.length));
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Content-Disposition', attachmentDisposition(file.fileName));
  res.status(200).end(file.buffer);
}

function body(req: Request): Record<string, unknown> {
  return req.body && typeof req.body === 'object' && !Array.isArray(req.body)
    ? (req.body as Record<string, unknown>)
    : {};
}

function buildInternalFinanceRouter(
  pool: DbPool,
  config: AuthConfig,
  mediaRoot: string
): Router {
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

  const read = requirePermission('finance.read');
  const readOrReview = requireAnyPermission(['finance.read', 'finance.review']);
  const readOrFeeApprove = requireAnyPermission(['finance.read', 'finance.fee.approve']);
  const readOrOfflineApprove = requireAnyPermission([
    'finance.read',
    'offline_purchase.approve',
  ]);
  const bankRead = requireAnyPermission(['finance.read', 'finance.bank_accounts.manage']);
  const manageBank = requirePermission('finance.bank_accounts.manage');
  const receiptWrite = requirePermission('finance.receipt.write');
  const feeCreate = requireAnyPermission([
    'finance.fee.approve',
    'finance.receipt.write',
    'finance.reconcile',
  ]);
  const feeApprove = requirePermission('finance.fee.approve');
  const reconcile = requirePermission('finance.reconcile');
  const refundRequest = requirePermission('finance.refund.request');
  const refundApprove = requirePermission('finance.refund.approve');
  const refundExecute = requirePermission('finance.refund.execute');
  const review = requirePermission('finance.review');
  const offlineRequest = requirePermission('offline_purchase.request');
  const offlineApprove = requirePermission('offline_purchase.approve');
  const exportPermission = requirePermission('finance.export');
  const voucherUpload = requireAnyPermission([
    'finance.receipt.write',
    'finance.reconcile',
    'finance.refund.request',
    'finance.refund.execute',
    'finance.fee.approve',
    'offline_purchase.request',
  ]);

  const rawVoucher = express.raw({
    type: [
      'application/pdf',
      'image/jpeg',
      'image/png',
      'image/webp',
      'application/octet-stream',
    ],
    limit: '10mb',
  });

  // --- Bank accounts (masked only) -----------------------------------------
  router.get(
    '/bank-accounts',
    bankRead,
    asyncHandler(async (_req, res) => {
      res.status(200).json({ bankAccounts: await listBankAccounts(pool) });
    })
  );
  router.get(
    '/bank-accounts/:id',
    bankRead,
    asyncHandler(async (req, res) => {
      res.status(200).json({ bankAccount: await getBankAccount(pool, req.params.id) });
    })
  );
  router.post(
    '/bank-accounts',
    manageBank,
    asyncHandler(async (req, res) => {
      const payload = body(req);
      const result = await createBankAccount(pool, config, req, {
        code: payload.code,
        displayName: payload.displayName,
        bankName: payload.bankName,
        accountLast4: payload.accountLast4,
        active: payload.active,
        idempotencyKey: payload.idempotencyKey,
      });
      res.status(result.idempotentReplay ? 200 : 201).json(result);
    })
  );
  router.patch(
    '/bank-accounts/:id',
    manageBank,
    asyncHandler(async (req, res) => {
      const result = await updateBankAccount(pool, config, req, req.params.id, body(req));
      res.status(200).json(result);
    })
  );

  // --- Private voucher upload + authenticated downloads --------------------
  router.post(
    '/vouchers',
    voucherUpload,
    rawVoucher,
    asyncHandler(async (req, res) => {
      if (!Buffer.isBuffer(req.body)) {
        res.status(415).json({
          error: {
            code: 'unsupported_voucher_type',
            message: 'Send the voucher bytes with a PDF or image content type.',
          },
        });
        return;
      }
      const stored: StoredVoucher = await storeVoucher(
        req.body,
        req.get('content-type'),
        mediaRoot
      );
      await auditFinance(pool, req, {
        action: 'FINANCE_VOUCHER_UPLOADED',
        targetType: 'finance_voucher',
        targetId: stored.sha256,
        details: {
          storageKey: stored.storageKey,
          mimeType: stored.mimeType,
          byteSize: stored.byteSize,
          sha256: stored.sha256,
        },
      });
      res.status(201).json({ voucher: stored });
    })
  );
  router.get(
    '/receipts/:id/voucher',
    read,
    asyncHandler(async (req, res) => {
      sendPrivateFile(res, await downloadReceiptVoucher(pool, req, req.params.id, mediaRoot));
    })
  );
  router.get(
    '/refund-executions/:id/voucher',
    read,
    asyncHandler(async (req, res) => {
      sendPrivateFile(res, await downloadRefundVoucher(pool, req, req.params.id, mediaRoot));
    })
  );
  router.get(
    '/offline-purchases/:id/voucher',
    readOrOfflineApprove,
    asyncHandler(async (req, res) => {
      sendPrivateFile(res, await downloadOfflineVoucher(pool, req, req.params.id, mediaRoot));
    })
  );
  router.get(
    '/fee-approvals/:id/evidence',
    readOrFeeApprove,
    asyncHandler(async (req, res) => {
      sendPrivateFile(res, await downloadFeeEvidence(pool, req, req.params.id, mediaRoot));
    })
  );

  // --- Receipts -------------------------------------------------------------
  router.get(
    '/receipts',
    read,
    asyncHandler(async (req, res) => {
      res.status(200).json(
        await listReceipts(pool, req.auth!, {
          orderId: queryString(req.query.orderId),
          companyId: queryString(req.query.companyId),
          status: queryString(req.query.status),
          from: queryString(req.query.from),
          to: queryString(req.query.to),
          limit: queryString(req.query.limit),
          offset: queryString(req.query.offset),
        })
      );
    })
  );
  router.post(
    '/receipts',
    receiptWrite,
    asyncHandler(async (req, res) => {
      const result = await createReceipt(pool, config, req, body(req), mediaRoot);
      res.status(result.idempotentReplay ? 200 : 201).json(result);
    })
  );
  router.get(
    '/receipts/:id',
    read,
    asyncHandler(async (req, res) => {
      res.status(200).json({ receipt: await getReceipt(pool, req.auth!, req.params.id) });
    })
  );

  // --- Fee approvals --------------------------------------------------------
  router.get(
    '/fee-approvals',
    readOrFeeApprove,
    asyncHandler(async (req, res) => {
      res.status(200).json(
        await listFeeApprovals(pool, req.auth!, {
          orderId: queryString(req.query.orderId),
          companyId: queryString(req.query.companyId),
          status: queryString(req.query.status),
          limit: queryString(req.query.limit),
          offset: queryString(req.query.offset),
        })
      );
    })
  );
  router.post(
    '/fee-approvals',
    feeCreate,
    asyncHandler(async (req, res) => {
      const result = await createFeeApproval(pool, config, req, body(req), mediaRoot);
      res.status(result.idempotentReplay ? 200 : 201).json(result);
    })
  );
  router.get(
    '/fee-approvals/:id',
    readOrFeeApprove,
    asyncHandler(async (req, res) => {
      res.status(200).json({ feeApproval: await getFeeApproval(pool, req.auth!, req.params.id) });
    })
  );
  router.post(
    '/fee-approvals/:id/decision',
    feeApprove,
    asyncHandler(async (req, res) => {
      const result = await decideFeeApproval(pool, config, req, req.params.id, body(req));
      res.status(200).json(result);
    })
  );

  // --- Settlement / reconciliation / ledger ---------------------------------
  router.post(
    '/orders/:orderId/settle',
    reconcile,
    asyncHandler(async (req, res) => {
      const result = await settleOrder(pool, config, req, req.params.orderId, body(req));
      res.status(200).json(result);
    })
  );
  router.get(
    '/settlements',
    read,
    asyncHandler(async (req, res) => {
      res.status(200).json(
        await listSettlements(pool, req.auth!, {
          orderId: queryString(req.query.orderId),
          companyId: queryString(req.query.companyId),
          status: queryString(req.query.status),
          from: queryString(req.query.from),
          to: queryString(req.query.to),
          limit: queryString(req.query.limit),
          offset: queryString(req.query.offset),
        })
      );
    })
  );
  router.get(
    '/settlements/:id',
    read,
    asyncHandler(async (req, res) => {
      res.status(200).json({ settlement: await getSettlement(pool, req.auth!, req.params.id) });
    })
  );
  router.get(
    '/reconciliation',
    read,
    asyncHandler(async (req, res) => {
      res.status(200).json(
        await listReconciliation(pool, req.auth!, {
          orderId: queryString(req.query.orderId),
          companyId: queryString(req.query.companyId),
          financialState: queryString(req.query.financialState),
          from: queryString(req.query.from),
          to: queryString(req.query.to),
          limit: queryString(req.query.limit),
          offset: queryString(req.query.offset),
        })
      );
    })
  );
  router.get(
    '/orders/:orderId/ledger',
    read,
    asyncHandler(async (req, res) => {
      res.status(200).json(await getOrderLedger(pool, req.auth!, req.params.orderId));
    })
  );

  // --- Refunds --------------------------------------------------------------
  router.get(
    '/refunds',
    read,
    asyncHandler(async (req, res) => {
      res.status(200).json(
        await listRefunds(pool, req.auth!, {
          orderId: queryString(req.query.orderId),
          companyId: queryString(req.query.companyId),
          status: queryString(req.query.status),
          refundKind: queryString(req.query.refundKind),
          limit: queryString(req.query.limit),
          offset: queryString(req.query.offset),
        })
      );
    })
  );
  router.post(
    '/refunds',
    refundRequest,
    asyncHandler(async (req, res) => {
      const result = await createRefund(pool, config, req, body(req));
      res.status(result.idempotentReplay ? 200 : 201).json(result);
    })
  );
  router.get(
    '/refunds/:id',
    read,
    asyncHandler(async (req, res) => {
      res.status(200).json({ refund: await getRefund(pool, req.auth!, req.params.id) });
    })
  );
  router.post(
    '/refunds/:id/decision',
    refundApprove,
    asyncHandler(async (req, res) => {
      const refundId = requireUuid(req.params.id, 'refundId');
      const result = await runHighRiskWithStepUpAudit(
        pool,
        req.auth!,
        req,
        { action: STEP_UP_ACTIONS.REFUND_APPROVE, target: buildStepUpTarget('refund', refundId) },
        () => decideRefund(pool, config, req, refundId, body(req))
      );
      res.status(200).json(result);
    })
  );
  router.post(
    '/refunds/:id/executions',
    refundExecute,
    asyncHandler(async (req, res) => {
      const refundId = requireUuid(req.params.id, 'refundId');
      const result = await runHighRiskWithStepUpAudit(
        pool,
        req.auth!,
        req,
        { action: STEP_UP_ACTIONS.REFUND_EXECUTE, target: buildStepUpTarget('refund', refundId) },
        () => executeRefund(pool, config, req, refundId, body(req), mediaRoot)
      );
      res.status(result.idempotentReplay ? 200 : 201).json(result);
    })
  );

  // --- Reversals ------------------------------------------------------------
  router.get(
    '/reversals',
    read,
    asyncHandler(async (req, res) => {
      res.status(200).json(
        await listReversals(pool, req.auth!, {
          orderId: queryString(req.query.orderId),
          companyId: queryString(req.query.companyId),
          status: queryString(req.query.status),
          targetType: queryString(req.query.targetType),
          limit: queryString(req.query.limit),
          offset: queryString(req.query.offset),
        })
      );
    })
  );
  router.post(
    '/reversals',
    requireAnyPermission(['finance.reconcile', 'finance.reversal.approve']),
    asyncHandler(async (req, res) => {
      const result = await createReversal(pool, config, req, body(req));
      res.status(result.idempotentReplay ? 200 : 201).json(result);
    })
  );
  router.get(
    '/reversals/:id',
    read,
    asyncHandler(async (req, res) => {
      res.status(200).json({ reversal: await getReversal(pool, req.auth!, req.params.id) });
    })
  );
  router.post(
    '/reversals/:id/decision',
    requirePermission('finance.reversal.approve'),
    asyncHandler(async (req, res) => {
      const reversalId = requireUuid(req.params.id, 'reversalId');
      const result = await runHighRiskWithStepUpAudit(
        pool,
        req.auth!,
        req,
        { action: STEP_UP_ACTIONS.REVERSAL_APPROVE, target: buildStepUpTarget('reversal', reversalId) },
        () => decideReversal(pool, config, req, reversalId, body(req))
      );
      res.status(200).json(result);
    })
  );
  router.post(
    '/reversals/:id/execute',
    reconcile,
    asyncHandler(async (req, res) => {
      const reversalId = requireUuid(req.params.id, 'reversalId');
      const result = await runHighRiskWithStepUpAudit(
        pool,
        req.auth!,
        req,
        { action: STEP_UP_ACTIONS.REVERSAL_EXECUTE, target: buildStepUpTarget('reversal', reversalId) },
        () => executeReversal(pool, config, req, reversalId, body(req))
      );
      res.status(200).json(result);
    })
  );

  // --- Spot checks / anomalies / risk freezes -------------------------------
  router.get(
    '/reviews',
    readOrReview,
    asyncHandler(async (req, res) => {
      res.status(200).json(
        await listReviews(pool, req.auth!, {
          orderId: queryString(req.query.orderId),
          companyId: queryString(req.query.companyId),
          status: queryString(req.query.status),
          limit: queryString(req.query.limit),
          offset: queryString(req.query.offset),
        })
      );
    })
  );
  router.post(
    '/reviews',
    review,
    asyncHandler(async (req, res) => {
      const result = await createReview(pool, config, req, body(req));
      res.status(result.idempotentReplay ? 200 : 201).json(result);
    })
  );
  router.post(
    '/reviews/:id/close',
    review,
    asyncHandler(async (req, res) => {
      const result = await closeReview(pool, config, req, req.params.id, body(req));
      res.status(200).json(result);
    })
  );
  router.get(
    '/anomalies',
    readOrReview,
    asyncHandler(async (req, res) => {
      res.status(200).json(
        await listAnomalies(pool, req.auth!, {
          orderId: queryString(req.query.orderId),
          companyId: queryString(req.query.companyId),
          status: queryString(req.query.status),
          severity: queryString(req.query.severity),
          limit: queryString(req.query.limit),
          offset: queryString(req.query.offset),
        })
      );
    })
  );
  router.post(
    '/anomalies',
    review,
    asyncHandler(async (req, res) => {
      const result = await createAnomaly(pool, config, req, body(req));
      res.status(result.idempotentReplay ? 200 : 201).json(result);
    })
  );
  router.post(
    '/anomalies/:id/resolve',
    review,
    asyncHandler(async (req, res) => {
      const result = await resolveAnomaly(pool, config, req, req.params.id, body(req));
      res.status(200).json(result);
    })
  );
  router.get(
    '/risk-freezes',
    readOrReview,
    asyncHandler(async (req, res) => {
      res.status(200).json(
        await listRiskFreezes(pool, req.auth!, {
          orderId: queryString(req.query.orderId),
          companyId: queryString(req.query.companyId),
          status: queryString(req.query.status),
          freezeType: queryString(req.query.freezeType),
          limit: queryString(req.query.limit),
          offset: queryString(req.query.offset),
        })
      );
    })
  );
  router.post(
    '/risk-freezes/:id/release',
    review,
    asyncHandler(async (req, res) => {
      const result = await releaseRiskFreeze(pool, config, req, req.params.id, body(req));
      res.status(200).json(result);
    })
  );

  // --- Offline purchases ----------------------------------------------------
  router.get(
    '/offline-purchases',
    readOrOfflineApprove,
    asyncHandler(async (req, res) => {
      res.status(200).json(
        await listOfflinePurchases(pool, req.auth!, {
          companyId: queryString(req.query.companyId),
          status: queryString(req.query.status),
          from: queryString(req.query.from),
          to: queryString(req.query.to),
          limit: queryString(req.query.limit),
          offset: queryString(req.query.offset),
        })
      );
    })
  );
  router.post(
    '/offline-purchases',
    offlineRequest,
    asyncHandler(async (req, res) => {
      const result = await createOfflinePurchase(pool, config, req, body(req), mediaRoot);
      res.status(result.idempotentReplay ? 200 : 201).json(result);
    })
  );
  router.get(
    '/offline-purchases/:id',
    readOrOfflineApprove,
    asyncHandler(async (req, res) => {
      res.status(200).json({
        offlinePurchase: await getOfflinePurchase(pool, req.auth!, req.params.id),
      });
    })
  );
  router.post(
    '/offline-purchases/:id/decision',
    offlineApprove,
    asyncHandler(async (req, res) => {
      const result = await decideOfflinePurchase(pool, config, req, req.params.id, body(req));
      res.status(200).json(result);
    })
  );

  // --- Exports --------------------------------------------------------------
  router.post(
    '/exports',
    exportPermission,
    asyncHandler(async (req, res) => {
      const result = await createExport(pool, config, req, body(req), mediaRoot);
      res.status(result.idempotentReplay ? 200 : 201).json(result);
    })
  );
  router.get(
    '/exports',
    exportPermission,
    asyncHandler(async (req, res) => {
      res.status(200).json(await listExports(pool, req.auth!));
    })
  );
  router.get(
    '/exports/:id',
    exportPermission,
    asyncHandler(async (req, res) => {
      res.status(200).json(await getExport(pool, req.auth!, req.params.id));
    })
  );
  router.get(
    '/exports/:id/download',
    exportPermission,
    asyncHandler(async (req, res) => {
      sendPrivateFile(res, await downloadExport(pool, req, req.params.id, mediaRoot));
    })
  );

  return router;
}

/** Mount at `/api/admin/finance` (before the generic `/api/admin` router). */
export function createAdminFinanceRouter(
  pool: DbPool,
  config: AuthConfig,
  options?: FinanceRouterOptions
): Router {
  return buildInternalFinanceRouter(pool, config, resolveMediaRoot(options));
}

/** Mount at `/api/sales/finance` (before the generic `/api/sales` router). */
export function createSalesFinanceRouter(
  pool: DbPool,
  config: AuthConfig,
  options?: FinanceRouterOptions
): Router {
  return buildInternalFinanceRouter(pool, config, resolveMediaRoot(options));
}

/**
 * Mount at `/api/customer`; serves `GET /orders/:orderId/finance` (public,
 * de-identified payment DTO for the session's own company only).
 */
export function createCustomerFinanceRouter(pool: DbPool, config: AuthConfig): Router {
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
    '/orders/:orderId/finance',
    asyncHandler(async (req, res) => {
      res.status(200).json(await getCustomerOrderFinance(pool, req.auth!, req.params.orderId));
    })
  );
  return router;
}
