import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import type { DbPool } from './db/pool.js';
import type { AuthConfig } from './auth/types.js';
import type { ReadinessResult } from './db/readiness.js';
import { createAuthRouter } from './auth/routes.js';
import { createCompanyRouter } from './companies/routes.js';
import { createSalesRouter } from './sales/routes.js';
import { createAdminRouter } from './admin/routes.js';
import { createAdminCatalogRouter, createCustomerCatalogRouter } from './catalog/routes.js';
import { createMediaRouter } from './media/routes.js';
import { createAdminInventoryRouter, createSalesInventoryRouter } from './inventory/routes.js';
import { createCartRouter } from './cart/routes.js';
import {
  createAdminOrderRouter,
  createCustomerOrderRouter,
  createSalesOrderRouter,
} from './orders/routes.js';
import { createOrderApprovalRouter } from './orders/approvalRoutes.js';
import {
  createCustomerNotificationsRouter,
  createNotificationsRouter,
} from './notifications/routes.js';
import {
  createAlertAdminRouter,
  createNotificationAdminRouter,
} from './notifications/adminRoutes.js';
import {
  createAdminWorkbenchRouter,
  createSalesWorkbenchRouter,
} from './intelligence/workbenchRoutes.js';
import {
  createAdminFinanceRouter,
  createCustomerFinanceRouter,
  createSalesFinanceRouter,
} from './finance/routes.js';
import { createAdminPricingRouter } from './pricing/routes.js';
import {
  createAdminAfterSalesRouter,
  createAdminCorrectionsRouter,
  createAdminFulfillmentRouter,
  createCustomerFulfillmentRouter,
  createSalesFulfillmentRouter,
} from './fulfillment/routes.js';
import {
  createAdminAnalyticsRouter,
  createAdminSalesTargetsRouter,
  createAuditLogsRouter,
  createCrmRouter,
  createCustomerNotesRouter,
  createExportsRouter,
  createFollowupCompleteRouter,
  createSalesAnalyticsRouter,
  createSalesSalesTargetsRouter,
} from './analytics/routes.js';
import { createOpsAdminRouter } from './ops/routes.js';
import { maintenanceGuard } from './ops/maintenance.js';
import { createSecuritySummaryRouter } from './ops/securitySummary.js';
import { createCustomerTierRouter } from './pricing/customerTierRoutes.js';
import {
  createCustomerQuickOrderRouter,
  createSalesQuickOrderRouter,
} from './intelligence/quickOrderRoutes.js';
import { HttpError } from './http/errors.js';

export interface AuthDependencies {
  pool: DbPool;
  config: AuthConfig;
}

export interface AppDependencies {
  checkReadiness: () => Promise<ReadinessResult>;
  auth?: AuthDependencies;
  /** Directory where uploaded product images are stored. */
  mediaRoot?: string;
}

export function createApp({ checkReadiness, auth, mediaRoot }: AppDependencies) {
  const imageRoot = mediaRoot ?? path.resolve(process.cwd(), 'media');
  const app = express();
  app.disable('x-powered-by');
  if (auth) app.set('trust proxy', auth.config.trustProxy);
  app.use(express.json({ limit: '1mb' }));
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    next();
  });

  app.get('/api/health', (_req: Request, res: Response) => {
    res.status(200).json({
      status: 'ok',
      service: 'aoking-direct-api',
      uptimeSeconds: Math.floor(process.uptime()),
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/api/ready', async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await checkReadiness();
      const body = {
        status: result.ok ? 'ready' : 'not_ready',
        checks: result.checks,
        ...(result.error ? { error: result.error } : {}),
      };
      res.status(result.ok ? 200 : 503).json(body);
    } catch {
      next(new Error('readiness check failed'));
    }
  });

  if (auth) {
    // P35/P36: block business writes while a maintenance window is ACTIVE
    // (503 maintenance_mode; reads/auth/ops/security remain available). The
    // guard fails open on DB errors so operators can always end maintenance.
    app.use(maintenanceGuard(auth.pool));
    app.use('/api/auth', createAuthRouter(auth.pool, auth.config));
    app.use('/api/companies', createCompanyRouter(auth.pool, auth.config));
    app.use('/api/catalog', createCustomerCatalogRouter(auth.pool, auth.config));
    app.use('/api/media', createMediaRouter(auth.pool, auth.config, imageRoot));
    // More specific admin/sales routers are mounted before the Phase 4B-02
    // routers; unmatched paths pass through to the next router.
    app.use('/api/admin/catalog', createAdminCatalogRouter(auth.pool, auth.config, imageRoot));
    app.use('/api/admin/orders', createAdminOrderRouter(auth.pool, auth.config));
    app.use('/api/admin/order-approvals', createOrderApprovalRouter(auth.pool, auth.config));
    app.use('/api/admin', createAdminInventoryRouter(auth.pool, auth.config));
    app.use('/api/cart', createCartRouter(auth.pool, auth.config));
    app.use('/api/orders', createCustomerOrderRouter(auth.pool, auth.config));
    // P16: notifications, derived to-do workbench and customer notifications.
    app.use('/api/notifications', createNotificationsRouter(auth.pool, auth.config));
    app.use('/api/customer/notifications', createCustomerNotificationsRouter(auth.pool, auth.config));
    app.use('/api/customer', createCustomerFinanceRouter(auth.pool, auth.config));
    app.use('/api/sales', createSalesWorkbenchRouter(auth.pool, auth.config));
    app.use('/api/admin', createAdminWorkbenchRouter(auth.pool, auth.config));
    app.use('/api/admin/notifications', createNotificationAdminRouter(auth.pool, auth.config));
    app.use('/api/admin/alerts', createAlertAdminRouter(auth.pool, auth.config));
    // P18–P23 finance: specific prefixes before the generic /api/admin and
    // /api/sales routers so unmatched paths fall through unchanged.
    app.use('/api/admin/finance', createAdminFinanceRouter(auth.pool, auth.config, { mediaRoot: imageRoot }));
    app.use('/api/sales/finance', createSalesFinanceRouter(auth.pool, auth.config, { mediaRoot: imageRoot }));
    app.use('/api/admin/pricing', createAdminPricingRouter(auth.pool, auth.config));
    // P24–P29 fulfilment / after-sales / inventory corrections.
    app.use('/api/admin/fulfillment', createAdminFulfillmentRouter(auth.pool, auth.config, { mediaRoot: imageRoot }));
    app.use('/api/admin/after-sales', createAdminAfterSalesRouter(auth.pool, auth.config));
    app.use('/api/admin/inventory/corrections', createAdminCorrectionsRouter(auth.pool, auth.config, { mediaRoot: imageRoot }));
    app.use('/api/sales', createSalesFulfillmentRouter(auth.pool, auth.config, { mediaRoot: imageRoot }));
    app.use('/api/customer', createCustomerFulfillmentRouter(auth.pool, auth.config, { mediaRoot: imageRoot }));
    // P30/P31/P35/P36 analytics, CRM follow-ups/notes and ops metadata.
    app.use('/api/admin/analytics', createAdminAnalyticsRouter(auth.pool, auth.config));
    app.use('/api/sales/analytics', createSalesAnalyticsRouter(auth.pool, auth.config));
    // P30/P35: private analytics/audit export jobs, audit query superset and
    // security-centre summary; mounted before the generic admin router.
    app.use('/api/admin/exports', createExportsRouter(auth.pool, auth.config));
    app.use('/api/admin/audit-logs', createAuditLogsRouter(auth.pool, auth.config));
    app.use('/api/admin/security', createSecuritySummaryRouter(auth.pool, auth.config));
    // P32 quick order (customer and sales read/current-price previews).
    app.use('/api/customer/quick-order', createCustomerQuickOrderRouter(auth.pool, auth.config));
    app.use('/api/sales/quick-order', createSalesQuickOrderRouter(auth.pool, auth.config));
    // P13 customer tier progress (also mirrored at /api/catalog/tier).
    app.use('/api/customer', createCustomerTierRouter(auth.pool, auth.config));
    app.use('/api/admin/sales-targets', createAdminSalesTargetsRouter(auth.pool, auth.config));
    app.use('/api/sales/sales-targets', createSalesSalesTargetsRouter(auth.pool, auth.config));
    app.use('/api/admin/customers', createCrmRouter(auth.pool, auth.config, 'admin'));
    app.use('/api/sales/customers', createCrmRouter(auth.pool, auth.config, 'sales'));
    app.use('/api/admin/followups', createFollowupCompleteRouter(auth.pool, auth.config));
    app.use('/api/sales/followups', createFollowupCompleteRouter(auth.pool, auth.config));
    app.use('/api/customer/notes', createCustomerNotesRouter(auth.pool, auth.config));
    app.use('/api/admin/ops', createOpsAdminRouter(auth.pool, auth.config));
    app.use('/api/sales/orders', createSalesOrderRouter(auth.pool, auth.config));
    app.use('/api/sales', createSalesInventoryRouter(auth.pool, auth.config));
    app.use('/api/sales', createSalesRouter(auth.pool, auth.config));
    app.use('/api/admin', createAdminRouter(auth.pool, auth.config));
  }

  app.use((_req: Request, res: Response) => {
    res.status(404).json({
      error: { code: 'not_found', message: 'Route not found.' },
    });
  });

  app.use((error: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      next(error);
      return;
    }
    // RC hardening: oversized JSON / raw image bodies surface as a generic
    // 413 instead of an unhandled 500. body-parser marks these as
    // `entity.too.large` with status 413; never echo the body or parser detail.
    const errorStatus = (error as { status?: unknown } | null)?.status;
    const errorType = (error as { type?: unknown } | null)?.type;
    if (errorType === 'entity.too.large' || errorStatus === 413) {
      res.status(413).json({
        error: { code: 'payload_too_large', message: 'Request body is too large.' },
      });
      return;
    }
    if (
      error instanceof SyntaxError &&
      'status' in error &&
      (error as { status?: number }).status === 400
    ) {
      res.status(400).json({
        error: { code: 'invalid_json', message: 'Request body must be valid JSON.' },
      });
      return;
    }
    if (error instanceof HttpError) {
      if (error.retryAfterSeconds) {
        res.setHeader('Retry-After', String(error.retryAfterSeconds));
      }
      res.status(error.status).json({
        error: { code: error.code, message: error.message },
        ...(error.details ?? {}),
      });
      return;
    }

    // Never return internal messages, stack traces or connection strings.
    console.error('Unhandled API error:', error instanceof Error ? error.name : 'unknown');
    res.status(500).json({
      error: { code: 'internal_error', message: 'Unexpected server error.' },
    });
  });

  return app;
}
