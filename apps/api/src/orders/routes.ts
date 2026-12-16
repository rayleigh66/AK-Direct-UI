import { Router, type NextFunction, type Request, type Response } from 'express';
import type { DbPool } from '../db/pool.js';
import { asyncHandler, HttpError } from '../http/errors.js';
import { requireCsrfForUnsafeMethods } from '../http/csrf.js';
import {
  requireAnyPermission,
  requireAuth,
  requirePermission,
  requireUserType,
} from '../auth/session.js';
import type { AuthConfig } from '../auth/types.js';
import { auditRequestMeta } from '../security/audit.js';
import { STEP_UP_ACTIONS, buildStepUpTarget } from '../security/stepUp.js';
import { runHighRiskWithStepUpAudit } from '../security/stepUpService.js';
import {
  decideOrderDeleteRequest,
  executeDirectOrderDeletion,
  requestOrderDeletion,
} from '../admin/orderDeleteService.js';
import {
  cancelCustomerOrder,
  getAdminOrder,
  getCustomerOrder,
  getSalesOrder,
  listAdminOrders,
  listCustomerOrders,
  listSalesOrders,
  modifyOrderLines,
  submitOrder,
} from './service.js';
import { IMPACT_KINDS, findPendingOrderImpact, type ImpactKind } from './impact.js';
import { decidePlanAcceptance, saveSalesPlan } from './planService.js';
import { confirmOrder } from './confirmationService.js';
import { isUuid } from './validation.js';
import {
  requestOrderRelease,
  requestReservationExtension,
} from './reservationService.js';
import {
  CUSTOMER_ONLY_ACTION_ERROR,
  parseProxyReason,
  proxyBindingParams,
  proxyResponseMeta,
  proxyTokenFromRequest,
} from './proxyService.js';
import { writeAudit } from '../audit/audit.js';

const uuidParam = (_req: Request, _res: Response, next: NextFunction, value: string) => {
  if (!isUuid(value)) {
    next(new HttpError(400, 'invalid_request', 'id must be a UUID.'));
    return;
  }
  next();
};

function queryString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function queryBool(value: unknown): boolean {
  return value === true || value === 'true' || value === '1';
}

function stepUpHeader(req: Request): string | undefined {
  const value = req.get('X-Step-Up-Token');
  return typeof value === 'string' && value.trim() ? value : undefined;
}

/**
 * P11 proxy context: reason is mandatory, the step-up token comes from the
 * `X-Step-Up-Token` header (or body fallback), and the binding params are the
 * exact request body without `stepUpToken`.
 */
function proxyOperation(req: Request, config: AuthConfig) {
  return {
    config,
    reason: parseProxyReason(req.body?.reason),
    params: proxyBindingParams(req.body),
    stepUpToken: proxyTokenFromRequest(req.get('X-Step-Up-Token'), req.body),
  };
}

function impactKind(value: unknown): ImpactKind {
  if (typeof value !== 'string' || !IMPACT_KINDS.includes(value as ImpactKind)) {
    throw new HttpError(400, 'invalid_impact_kind', 'Unknown order-impact action.');
  }
  return value as ImpactKind;
}

export function createCustomerOrderRouter(pool: DbPool, config: AuthConfig): Router {
  const router = Router();
  router.param('id', uuidParam);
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
    '/',
    asyncHandler(async (req, res) => {
      res.status(200).json({ orders: await listCustomerOrders(pool, req.auth!) });
    })
  );

  router.get(
    '/:id',
    asyncHandler(async (req, res) => {
      res.status(200).json({ order: await getCustomerOrder(pool, req.auth!, req.params.id) });
    })
  );

  router.post(
    '/',
    asyncHandler(async (req, res) => {
      const result = await submitOrder(pool, config, req.auth!, {
        idempotencyKey: req.body?.idempotencyKey,
        expectedCartRevision: req.body?.expectedCartRevision,
        shippingMethod: req.body?.shippingMethod,
        destinationCountryAlpha3: req.body?.destinationCountryAlpha3,
        expectedShipDate: req.body?.expectedShipDate,
        shippingRequirements: req.body?.shippingRequirements,
      });
      res.status(result.alreadySubmitted ? 200 : 201).json(result);
    })
  );

  router.patch(
    '/:id/lines',
    asyncHandler(async (req, res) => {
      const lines = Array.isArray(req.body?.lines)
        ? req.body.lines.map((line: { skuId?: unknown; quantity?: unknown }) => ({
            skuId: String(line?.skuId ?? ''),
            quantity: line?.quantity,
          }))
        : [];
      res.status(200).json({
        order: await modifyOrderLines(pool, req.auth!, req.params.id, {
          expectedRevision: req.body?.expectedRevision,
          lines,
        }),
      });
    })
  );

  router.post(
    '/:id/cancel',
    asyncHandler(async (req, res) => {
      res.status(200).json({
        order: await cancelCustomerOrder(pool, req.auth!, req.params.id, {
          expectedRevision: req.body?.expectedRevision,
          reason: req.body?.reason,
        }),
      });
    })
  );

  router.post(
    '/:id/plan-decision',
    asyncHandler(async (req, res) => {
      res.status(200).json({
        order: await decidePlanAcceptance(pool, req.auth!, req.params.id, {
          expectedRevision: req.body?.expectedRevision,
          expectedPlanVersion: req.body?.expectedPlanVersion,
          planDigest: req.body?.planDigest,
          outcome: req.body?.outcome,
          reason: req.body?.reason,
          idempotencyKey: req.body?.idempotencyKey,
        }),
      });
    })
  );

  return router;
}

export function createSalesOrderRouter(pool: DbPool, config: AuthConfig): Router {
  const router = Router();
  router.param('id', uuidParam);
  router.use(
    requireAuth(pool, config),
    requireUserType('internal'),
    requireCsrfForUnsafeMethods(config.cookieSecure)
  );
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  router.get(
    '/',
    asyncHandler(async (req, res) => {
      res.status(200).json({
        orders: await listSalesOrders(pool, req.auth!, {
          includeDeleted: queryBool(req.query.includeDeleted),
          includeArchived: queryBool(req.query.includeArchived),
        }),
      });
    })
  );

  router.get(
    '/:id',
    asyncHandler(async (req, res) => {
      res.status(200).json({ order: await getSalesOrder(pool, req.auth!, req.params.id) });
    })
  );

  // P11: salesperson requests logical delete/archive of an order (manager/admin approves).
  router.post(
    '/:id/delete-requests',
    requirePermission('orders.delete.request'),
    asyncHandler(async (req, res) => {
      res.status(201).json(
        await requestOrderDeletion(pool, req.auth!, req.params.id, {
          kind: req.body?.kind,
          requestKind: req.body?.requestKind,
          reason: req.body?.reason,
        }, req)
      );
    })
  );

  router.post(
    '/:id/plans',
    requirePermission('sales.write'),
    asyncHandler(async (req, res) => {
      const result = await saveSalesPlan(pool, req.auth!, req.params.id, {
        expectedRevision: req.body?.expectedRevision,
        expectedPlanVersion: req.body?.expectedPlanVersion,
        lines: req.body?.lines,
        idempotencyKey: req.body?.idempotencyKey,
      });
      res.status(200).json(result);
    })
  );

  router.post(
    '/:id/confirm',
    requirePermission('sales.write'),
    asyncHandler(async (req, res) => {
      res.status(200).json({
        order: await confirmOrder(pool, req.auth!, req.params.id, {
          expectedRevision: req.body?.expectedRevision,
          expectedPlanVersion: req.body?.expectedPlanVersion,
          planDigest: req.body?.planDigest,
          acceptanceId: req.body?.acceptanceId,
          allocations: req.body?.allocations,
          idempotencyKey: req.body?.idempotencyKey,
        }),
      });
    })
  );

  router.post(
    '/:id/extension-requests',
    requirePermission('sales.write'),
    asyncHandler(async (req, res) => {
      res.status(201).json(
        await requestReservationExtension(pool, req.auth!, req.params.id, {
          expectedRevision: req.body?.expectedRevision,
          expectedReservationVersion: req.body?.expectedReservationVersion,
          additionalHours: req.body?.additionalHours,
          reason: req.body?.reason,
          idempotencyKey: req.body?.idempotencyKey,
        })
      );
    })
  );

  router.post(
    '/:id/release-requests',
    requirePermission('sales.write'),
    asyncHandler(async (req, res) => {
      res.status(201).json(
        await requestOrderRelease(pool, req.auth!, req.params.id, {
          expectedRevision: req.body?.expectedRevision,
          expectedReservationVersion: req.body?.expectedReservationVersion,
          reason: req.body?.reason,
          paymentVerification: req.body?.paymentVerification,
          shipmentVerification: req.body?.shipmentVerification,
          verificationNote: req.body?.verificationNote,
          idempotencyKey: req.body?.idempotencyKey,
        })
      );
    })
  );

  return router;
}

export function createAdminOrderRouter(pool: DbPool, config: AuthConfig): Router {
  const router = Router();
  router.param('id', uuidParam);
  router.use(
    requireAuth(pool, config),
    requireCsrfForUnsafeMethods(config.cookieSecure),
    requireAnyPermission(['sales.read_all', 'orders.read_all'])
  );
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  // Must be declared before /:id.
  router.get(
    '/impact',
    asyncHandler(async (req, res) => {
      const kind = impactKind(req.query.kind);
      const targetId = queryString(req.query.targetId);
      if (!targetId) {
        throw new HttpError(400, 'invalid_request', 'targetId is required.');
      }
      const companyId = queryString(req.query.companyId) ?? null;
      if (kind === 'brand_revoke' && !companyId) {
        throw new HttpError(400, 'invalid_request', 'companyId is required for a brand revoke.');
      }
      res.status(200).json({ impact: await findPendingOrderImpact(pool, kind, targetId, companyId) });
    })
  );

  router.get(
    '/',
    asyncHandler(async (req, res) => {
      res.status(200).json({
        orders: await listAdminOrders(pool, req.auth!, {
          includeDeleted: queryBool(req.query.includeDeleted),
          includeArchived: queryBool(req.query.includeArchived),
        }),
      });
    })
  );

  // P11: admin/manager may also submit a delete/archive request through the admin surface.
  router.post(
    '/:id/delete-requests',
    requirePermission('orders.delete.request'),
    asyncHandler(async (req, res) => {
      res.status(201).json(
        await requestOrderDeletion(pool, req.auth!, req.params.id, {
          kind: req.body?.kind,
          requestKind: req.body?.requestKind,
          reason: req.body?.reason,
        }, req)
      );
    })
  );

  // P11: highest-admin direct logical delete/archive (still requires ORDER_DELETE step-up + reason).
  router.post(
    '/:id/delete',
    requirePermission('orders.delete.approve'),
    asyncHandler(async (req, res) => {
      const wouldBeTarget = buildStepUpTarget('order', req.params.id);
      const result = await runHighRiskWithStepUpAudit(
        pool,
        req.auth!,
        req,
        { action: STEP_UP_ACTIONS.ORDER_DELETE, target: wouldBeTarget },
        () =>
          executeDirectOrderDeletion(
            pool,
            req.auth!,
            config,
            req.params.id,
            {
              kind: req.body?.kind,
              requestKind: req.body?.requestKind,
              reason: req.body?.reason,
              stepUpToken: stepUpHeader(req),
            },
            req
          )
      );
      res.status(200).json(result);
    })
  );

  // --- P11 privileged administrator proxy (orders.operate_on_behalf) --------
  // Same business validation as the salesperson routes; the real actor is the
  // administrator, on_behalf_of is the order's CURRENT assigned salesperson,
  // every write needs a reason + one-time ORDER_OPERATE_ON_BEHALF step-up, and
  // buyer plan acceptance is explicitly forbidden.

  router.post(
    '/:id/plans',
    requirePermission('orders.operate_on_behalf'),
    asyncHandler(async (req, res) => {
      const proxy = proxyOperation(req, config);
      const result = await saveSalesPlan(
        pool,
        req.auth!,
        req.params.id,
        {
          expectedRevision: req.body?.expectedRevision,
          expectedPlanVersion: req.body?.expectedPlanVersion,
          lines: req.body?.lines,
          idempotencyKey: req.body?.idempotencyKey,
        },
        proxy
      );
      res.status(200).json({
        ...result,
        proxy: await proxyResponseMeta(
          pool,
          req.auth!,
          result.order.currentAssignedSalesUserId ?? null,
          proxy.reason
        ),
      });
    })
  );

  router.post(
    '/:id/confirm',
    requirePermission('orders.operate_on_behalf'),
    asyncHandler(async (req, res) => {
      const proxy = proxyOperation(req, config);
      const order = await confirmOrder(
        pool,
        req.auth!,
        req.params.id,
        {
          expectedRevision: req.body?.expectedRevision,
          expectedPlanVersion: req.body?.expectedPlanVersion,
          planDigest: req.body?.planDigest,
          acceptanceId: req.body?.acceptanceId,
          allocations: req.body?.allocations,
          idempotencyKey: req.body?.idempotencyKey,
        },
        proxy
      );
      res.status(200).json({
        order,
        proxy: await proxyResponseMeta(
          pool,
          req.auth!,
          order.currentAssignedSalesUserId ?? null,
          proxy.reason
        ),
      });
    })
  );

  router.post(
    '/:id/extension-requests',
    requirePermission('orders.operate_on_behalf'),
    asyncHandler(async (req, res) => {
      const proxy = proxyOperation(req, config);
      const result = await requestReservationExtension(
        pool,
        req.auth!,
        req.params.id,
        {
          expectedRevision: req.body?.expectedRevision,
          expectedReservationVersion: req.body?.expectedReservationVersion,
          additionalHours: req.body?.additionalHours,
          reason: req.body?.reason,
          idempotencyKey: req.body?.idempotencyKey,
        },
        proxy
      );
      res.status(201).json({
        ...result,
        proxy: await proxyResponseMeta(
          pool,
          req.auth!,
          result.order.currentAssignedSalesUserId ?? null,
          proxy.reason
        ),
      });
    })
  );

  router.post(
    '/:id/release-requests',
    requirePermission('orders.operate_on_behalf'),
    asyncHandler(async (req, res) => {
      const proxy = proxyOperation(req, config);
      const result = await requestOrderRelease(
        pool,
        req.auth!,
        req.params.id,
        {
          expectedRevision: req.body?.expectedRevision,
          expectedReservationVersion: req.body?.expectedReservationVersion,
          reason: req.body?.reason,
          paymentVerification: req.body?.paymentVerification,
          shipmentVerification: req.body?.shipmentVerification,
          verificationNote: req.body?.verificationNote,
          idempotencyKey: req.body?.idempotencyKey,
        },
        proxy
      );
      res.status(201).json({
        ...result,
        proxy: await proxyResponseMeta(
          pool,
          req.auth!,
          result.order.currentAssignedSalesUserId ?? null,
          proxy.reason
        ),
      });
    })
  );

  // Buyer acceptance/rejection can never be delegated to a privileged proxy,
  // regardless of role or step-up. Rejection/resubmission stays customer-only.
  for (const path of ['/:id/plan-decision', '/:id/accept']) {
    router.post(
      path,
      requirePermission('orders.operate_on_behalf'),
      asyncHandler(async (req, res) => {
        await writeAudit(pool, {
          actorType: req.auth!.user.type,
          actorId: req.auth!.user.id,
          actorLabel: req.auth!.user.username,
          action: 'PROXY_CUSTOMER_ACCEPTANCE_DENIED',
          targetType: 'order',
          targetId: req.params.id,
          details: {
            attempted: path,
            reason:
              typeof req.body?.reason === 'string' ? String(req.body.reason).slice(0, 500) : '',
          },
        }).catch(() => {});
        throw new HttpError(
          CUSTOMER_ONLY_ACTION_ERROR.status,
          CUSTOMER_ONLY_ACTION_ERROR.code,
          CUSTOMER_ONLY_ACTION_ERROR.message
        );
      })
    );
  }

  router.get(
    '/:id',
    asyncHandler(async (req, res) => {
      res.status(200).json({ order: await getAdminOrder(pool, req.auth!, req.params.id) });
    })
  );

  return router;
}
