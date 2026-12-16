import { Router } from 'express';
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
import {
  acknowledgeSalesWrite,
  createCustomerProfile,
  getCompanyForAuth,
  listAccountRequests,
  listCompaniesForAuth,
  submitAccountRequest,
  updateCustomerProfile,
} from '../companies/service.js';
import { listOrderDeleteRequests } from '../admin/orderDeleteService.js';

export function createSalesRouter(pool: DbPool, config: AuthConfig): Router {
  const router = Router();
  router.use(
    requireAuth(pool, config),
    requireUserType('internal'),
    // Sales writes require the double-submit CSRF check; GETs pass through.
    requireCsrfForUnsafeMethods(config.cookieSecure)
  );

  router.get(
    '/companies',
    asyncHandler(async (req, res) => {
      res.status(200).json({ companies: await listCompaniesForAuth(pool, req.auth!) });
    })
  );

  router.get(
    '/companies/:id',
    asyncHandler(async (req, res) => {
      res.status(200).json({ company: await getCompanyForAuth(pool, req.auth!, req.params.id) });
    })
  );

  router.post(
    '/companies/:id/acknowledge',
    requirePermission('sales.write'),
    asyncHandler(async (req, res) => {
      await acknowledgeSalesWrite(pool, req.auth!, req.params.id);
      res.status(200).json({ status: 'ok' });
    })
  );


  // -------------------------------------------------------------------------
  // P10 — customer profiles and account-opening requests (current-owner scope)
  // -------------------------------------------------------------------------
  router.get(
    '/customers',
    requireAnyPermission(['customers.profile.write', 'customers.read_all', 'sales.read_assigned']),
    asyncHandler(async (req, res) => {
      res.status(200).json({ companies: await listCompaniesForAuth(pool, req.auth!) });
    })
  );
  router.get(
    '/customers/:id',
    requireAnyPermission(['customers.profile.write', 'customers.read_all', 'sales.read_assigned']),
    asyncHandler(async (req, res) => {
      res.status(200).json({ company: await getCompanyForAuth(pool, req.auth!, req.params.id) });
    })
  );
  router.post(
    '/customers',
    requirePermission('customers.profile.write'),
    asyncHandler(async (req, res) => {
      const result = await createCustomerProfile(pool, req.auth!, {
        customerCode: String(req.body?.customerCode ?? ''),
        shortName: String(req.body?.shortName ?? ''),
        countryAlpha3: String(req.body?.countryAlpha3 ?? ''),
        internalNickname:
          typeof req.body?.internalNickname === 'string' ? req.body.internalNickname : undefined,
        assignedSalesUserId:
          typeof req.body?.assignedSalesUserId === 'string'
            ? req.body.assignedSalesUserId
            : undefined,
        brandIds: Array.isArray(req.body?.brandIds)
          ? (req.body.brandIds as string[])
          : undefined,
      });
      res.status(201).json(result);
    })
  );
  router.patch(
    '/customers/:id',
    requirePermission('customers.profile.write'),
    asyncHandler(async (req, res) => {
      const result = await updateCustomerProfile(pool, req.auth!, req.params.id, {
        shortName: typeof req.body?.shortName === 'string' ? req.body.shortName : undefined,
        countryAlpha3:
          typeof req.body?.countryAlpha3 === 'string' ? req.body.countryAlpha3 : undefined,
        internalNickname:
          req.body?.internalNickname === null
            ? null
            : typeof req.body?.internalNickname === 'string'
              ? req.body.internalNickname
              : undefined,
      });
      res.status(200).json(result);
    })
  );

  const submitAccountRequestHandler = asyncHandler(async (req, res) => {
    res.status(201).json(
      await submitAccountRequest(pool, req.auth!, {
        companyId: req.body?.companyId,
        accountLetter: req.body?.accountLetter,
        contactName: req.body?.contactName,
        contactEmail: req.body?.contactEmail,
        note: req.body?.note,
        resubmittedFromRequestId: req.body?.resubmittedFromRequestId,
      })
    );
  });
  router.post(
    '/customer-requests',
    requirePermission('customers.request'),
    submitAccountRequestHandler
  );
  router.post(
    '/customer-account-requests',
    requirePermission('customers.request'),
    submitAccountRequestHandler
  );
  const listOwnAccountRequestsHandler = asyncHandler(async (req, res) => {
    res.status(200).json({
      requests: await listAccountRequests(pool, {
        status: typeof req.query.status === 'string' ? req.query.status : undefined,
        requesterUserId: req.auth!.user.id,
        requesterPermissions: req.auth!.user.permissions,
      }),
    });
  });
  router.get(
    '/customer-requests',
    requireAnyPermission(['customers.request', 'customers.read_all']),
    listOwnAccountRequestsHandler
  );
  router.get(
    '/customer-account-requests',
    requireAnyPermission(['customers.request', 'customers.read_all']),
    listOwnAccountRequestsHandler
  );

  // P11 — salesperson's own delete/archive requests (current-owner scope).
  router.get(
    '/order-delete-requests',
    requireAnyPermission(['orders.delete.request', 'orders.read_all', 'orders.delete.approve']),
    asyncHandler(async (req, res) => {
      res.status(200).json({
        requests: await listOrderDeleteRequests(pool, req.auth!, {
          status: typeof req.query.status === 'string' ? req.query.status : undefined,
          scope: 'sales',
          actor: req.auth!,
        }),
      });
    })
  );

  return router;
}
