import { Router } from 'express';
import type { DbPool } from '../db/pool.js';
import { listAuditLogs } from '../audit/audit.js';
import { asyncHandler, HttpError } from '../http/errors.js';
import { requireCsrfForUnsafeMethods } from '../http/csrf.js';
import {
  requireAnyPermission,
  requireAuth,
  requirePermission,
} from '../auth/session.js';
import { createSecurityAdminHandlers } from '../auth/routes.js';
import type { AuthConfig } from '../auth/types.js';
import { auditRequestMeta } from '../security/audit.js';
import { STEP_UP_ACTIONS, buildStepUpTarget } from '../security/stepUp.js';
import { runHighRiskWithStepUpAudit } from '../security/stepUpService.js';
import {
  changeRolePermission,
  changeUserPermission,
  changeUserRole,
  listAccessCatalog,
  listAccessHistory,
  setUserPermissions,
  setUserRoles,
} from './accessService.js';
import {
  createEmployee,
  getEmployee,
  listEmployees,
  resetEmployeePassword,
  setEmployeeStatus,
  updateEmployee,
} from './employeeService.js';
import {
  decideOrderDeleteRequest,
  listOrderDeleteRequests,
} from './orderDeleteService.js';
import {
  createCompany,
  createSecondaryAccount,
  decideAccountRequest,
  getCompanyForAuth,
  listAccountRequests,
  listAllCompanies,
  listCompanyAccounts,
  listCompanyBrandIds,
  listSalesAssignmentHistory,
  setBrandGrant,
  setCompanyStatus,
  setCustomerStatus,
  setSalesAssignment,
} from '../companies/service.js';
import {
  grantBuyerAuthorization,
  listBuyerAuthorizations,
  listConfirmerAccountCompanies,
  revokeBuyerAuthorization,
} from '../orders/authorizationService.js';

function stringValue(value: unknown, field: string, max = 320): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new HttpError(400, 'invalid_request', `${field} is required.`);
  }
  if (value.length > max) throw new HttpError(400, 'invalid_request', `${field} is too long.`);
  return value.trim();
}

function optionalString(value: unknown, max = 320): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw new HttpError(400, 'invalid_request', 'Invalid text value.');
  const trimmed = value.trim();
  if (trimmed.length > max) throw new HttpError(400, 'invalid_request', 'Text value is too long.');
  return trimmed || undefined;
}

function statusValue(value: unknown): 'active' | 'suspended' {
  if (value !== 'active' && value !== 'suspended') {
    throw new HttpError(400, 'invalid_status', 'Status must be active or suspended.');
  }
  return value;
}

function booleanValue(value: unknown, field: string): boolean {
  if (typeof value !== 'boolean') {
    throw new HttpError(400, 'invalid_request', `${field} must be a boolean.`);
  }
  return value;
}

function stringArray(value: unknown): string[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) {
    throw new HttpError(400, 'invalid_request', 'brandIds must be an array of strings.');
  }
  return value as string[];
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function uuidParam(value: string, name = 'id'): string {
  if (!UUID_RE.test(value)) throw new HttpError(400, 'invalid_request', `${name} must be a UUID.`);
  return value;
}
function reasonValue(value: unknown, max = 1000): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw new HttpError(400, 'invalid_request', 'reason must be a string.');
  const trimmed = value.trim();
  if (trimmed.length > max) throw new HttpError(400, 'invalid_request', 'reason is too long.');
  return trimmed;
}
function stepUpHeader(req: { get(name: string): string | undefined }): string | undefined {
  const value = req.get('X-Step-Up-Token');
  return typeof value === 'string' && value.trim() ? value : undefined;
}
function meta(req: Parameters<typeof auditRequestMeta>[0]) {
  return auditRequestMeta(req);
}

export function createAdminRouter(pool: DbPool, config: AuthConfig): Router {
  const router = Router();
  // Every POST/PUT/PATCH/DELETE under /api/admin must pass the double-submit
  // CSRF check before authentication state or data access is evaluated.
  router.use(
    requireAuth(pool, config),
    requireCsrfForUnsafeMethods(config.cookieSecure)
  );
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  const security = createSecurityAdminHandlers(pool, config);

  router.get(
    '/companies',
    requireAnyPermission(['companies.manage', 'customers.read_all']),
    asyncHandler(async (_req, res) => {
      res.status(200).json({ companies: await listAllCompanies(pool) });
    })
  );

  router.get(
    '/companies/:id',
    requireAnyPermission(['companies.manage', 'customers.read_all']),
    asyncHandler(async (req, res) => {
      res.status(200).json({ company: await getCompanyForAuth(pool, req.auth!, req.params.id) });
    })
  );

  router.get(
    '/companies/:id/accounts',
    requireAnyPermission(['accounts.manage', 'customers.read_all']),
    asyncHandler(async (req, res) => {
      res.status(200).json({ accounts: await listCompanyAccounts(pool, req.params.id) });
    })
  );

  router.get(
    '/companies/:id/brands',
    requirePermission('brands.manage'),
    asyncHandler(async (req, res) => {
      res.status(200).json({ brandIds: await listCompanyBrandIds(pool, req.params.id) });
    })
  );

  router.post(
    '/companies',
    requirePermission('companies.manage'),
    asyncHandler(async (req, res) => {
      const assignedSalesUserId = optionalString(req.body?.assignedSalesUserId, 64);
      const result = await createCompany(pool, req.auth!, {
        customerCode: stringValue(req.body?.customerCode, 'customerCode', 16),
        shortName: stringValue(req.body?.shortName, 'shortName', 200),
        countryAlpha3: stringValue(req.body?.countryAlpha3, 'countryAlpha3', 3),
        internalNickname: optionalString(req.body?.internalNickname, 200),
        assignedSalesUserId,
        brandIds: stringArray(req.body?.brandIds),
      });
      res.status(201).json(result);
    })
  );

  router.post(
    '/companies/:id/accounts',
    requirePermission('accounts.manage'),
    asyncHandler(async (req, res) => {
      res.status(201).json(await createSecondaryAccount(pool, req.auth!, req.params.id));
    })
  );

  router.patch(
    '/companies/:id/status',
    requireAnyPermission(['companies.manage', 'customers.suspend']),
    asyncHandler(async (req, res) => {
      res.status(200).json({
        company: await setCompanyStatus(
          pool,
          req.auth!,
          req.params.id,
          statusValue(req.body?.status),
          {
            confirmAffectedOrders: req.body?.confirmAffectedOrders === true,
            impactToken:
              typeof req.body?.impactToken === 'string' ? req.body.impactToken : undefined,
          },
          { reason: reasonValue(req.body?.reason, 500), meta: meta(req) }
        ),
      });
    })
  );

  router.patch(
    '/customers/:id/status',
    requireAnyPermission(['accounts.manage', 'customers.suspend']),
    asyncHandler(async (req, res) => {
      await setCustomerStatus(pool, req.auth!, req.params.id, statusValue(req.body?.status), {
        reason: reasonValue(req.body?.reason, 500),
        meta: meta(req),
      });
      res.status(200).json({ status: 'ok' });
    })
  );

  router.put(
    '/companies/:id/brands/:brandId',
    requirePermission('brands.manage'),
    asyncHandler(async (req, res) => {
      await setBrandGrant(
        pool,
        req.auth!,
        req.params.id,
        req.params.brandId,
        booleanValue(req.body?.granted, 'granted'),
        {
          confirmAffectedOrders: req.body?.confirmAffectedOrders === true,
          impactToken:
            typeof req.body?.impactToken === 'string' ? req.body.impactToken : undefined,
        }
      );
      res.status(200).json({ status: 'ok' });
    })
  );

  router.patch(
    '/companies/:id/sales-assignment',
    requireAnyPermission(['companies.manage', 'customers.assign']),
    asyncHandler(async (req, res) => {
      const raw = req.body?.salesUserId;
      if (raw !== null && typeof raw !== 'string') {
        throw new HttpError(400, 'invalid_request', 'salesUserId must be a string or null.');
      }
      res.status(200).json({
        company: await setSalesAssignment(
          pool,
          req.auth!,
          req.params.id,
          raw === null ? null : raw.trim(),
          { reason: reasonValue(req.body?.reason), meta: meta(req) }
        ),
      });
    })
  );

  router.get(
    '/sales-users',
    requireAnyPermission(['companies.manage', 'accounts.manage_sales', 'orders.read_all']),
    asyncHandler(async (_req, res) => {
      const result = await pool.query<{ id: string; name: string; email: string }>(
        `SELECT DISTINCT iu.id, iu.name, iu.email
         FROM internal_users iu
         JOIN internal_user_roles ur ON ur.internal_user_id = iu.id
         WHERE iu.status = 'active' AND ur.role_id = 'sales'
         ORDER BY iu.name`
      );
      res.status(200).json({ users: result.rows });
    })
  );

  // --- P09 security administration: MFA reset / forced session revoke ----
  router.get(
    '/security/users/:id',
    requirePermission('security.manage'),
    security.securityView
  );
  router.post(
    '/security/users/:id/mfa-reset',
    requirePermission('security.manage'),
    security.resetMfa
  );
  router.post(
    '/security/users/:id/sessions/revoke',
    requirePermission('security.manage'),
    security.revokeSessions
  );
  // Compatibility aliases used by the P09 frontend contract.
  router.post(
    '/users/:id/mfa-reset',
    requirePermission('security.manage'),
    security.resetMfa
  );
  router.post(
    '/users/:id/sessions/revoke',
    requirePermission('security.manage'),
    security.revokeSessions
  );

  router.get(
    '/audit-logs',
    requirePermission('audit.read'),
    asyncHandler(async (req, res) => {
      const limit = Math.min(100, Math.max(1, Number(req.query.limit ?? 50) || 50));
      const offset = Math.max(0, Number(req.query.offset ?? 0) || 0);
      const logs = await listAuditLogs(pool, limit, offset);
      res.status(200).json({ logs, limit, offset });
    })
  );

  // Phase 4B-05 buyer-confirmation authority. System administrators and
  // business administrators may manage the instances; the permission alone
  // never grants price, extension or release approval.
  router.get(
    '/buyer-confirmation-accounts',
    requirePermission('orders.manage_confirmers'),
    asyncHandler(async (req, res) => {
      res.status(200).json({
        companies: await listConfirmerAccountCompanies(pool, req.auth!),
      });
    })
  );

  router.get(
    '/companies/:id/buyer-authorizations',
    requirePermission('orders.manage_confirmers'),
    asyncHandler(async (req, res) => {
      res.status(200).json({
        authorizations: await listBuyerAuthorizations(pool, req.auth!, req.params.id),
      });
    })
  );

  router.post(
    '/companies/:id/buyer-authorizations',
    requirePermission('orders.manage_confirmers'),
    asyncHandler(async (req, res) => {
      res.status(201).json({
        authorization: await grantBuyerAuthorization(pool, req.auth!, req.params.id, {
          customerUserId: req.body?.customerUserId,
          idempotencyKey: req.body?.idempotencyKey,
        }),
      });
    })
  );

  router.post(
    '/buyer-authorizations/:id/revoke',
    requirePermission('orders.manage_confirmers'),
    asyncHandler(async (req, res) => {
      res.status(200).json(
        await revokeBuyerAuthorization(pool, req.auth!, req.params.id, {
          reason: req.body?.reason,
          idempotencyKey: req.body?.idempotencyKey,
        })
      );
    })
  );


  // -------------------------------------------------------------------------
  // P10 — customers, account requests, assignment history and aliases
  // -------------------------------------------------------------------------
  router.get(
    '/companies/:id/sales-assignment-history',
    requireAnyPermission(['companies.manage', 'customers.assign', 'customers.read_all']),
    asyncHandler(async (req, res) => {
      res.status(200).json({
        history: await listSalesAssignmentHistory(pool, uuidParam(req.params.id, 'id')),
      });
    })
  );
  router.get(
    '/customer-companies/:id/assignment-history',
    requireAnyPermission(['companies.manage', 'customers.assign', 'customers.read_all']),
    asyncHandler(async (req, res) => {
      res.status(200).json({
        history: await listSalesAssignmentHistory(pool, uuidParam(req.params.id, 'id')),
      });
    })
  );
  const assignmentAliasHandler = asyncHandler(async (req, res) => {
    const raw = req.body?.salesUserId;
    if (raw !== null && typeof raw !== 'string') {
      throw new HttpError(400, 'invalid_request', 'salesUserId must be a string or null.');
    }
    res.status(200).json({
      company: await setSalesAssignment(
        pool,
        req.auth!,
        uuidParam(req.params.id, 'id'),
        raw === null ? null : raw.trim(),
        { reason: reasonValue(req.body?.reason), meta: meta(req) }
      ),
    });
  });
  router.patch(
    '/customer-companies/:id/assignment',
    requireAnyPermission(['companies.manage', 'customers.assign']),
    assignmentAliasHandler
  );
  router.post(
    '/customer-companies/:id/assignment',
    requireAnyPermission(['companies.manage', 'customers.assign']),
    assignmentAliasHandler
  );
  const companyStatusAliasHandler = asyncHandler(async (req, res) => {
    res.status(200).json({
      company: await setCompanyStatus(
        pool,
        req.auth!,
        uuidParam(req.params.id, 'id'),
        statusValue(req.body?.status),
        {
          confirmAffectedOrders: req.body?.confirmAffectedOrders === true,
          impactToken: typeof req.body?.impactToken === 'string' ? req.body.impactToken : undefined,
        },
        { reason: reasonValue(req.body?.reason, 500), meta: meta(req) }
      ),
    });
  });
  router.post(
    '/customer-companies/:id/status',
    requireAnyPermission(['companies.manage', 'customers.suspend']),
    companyStatusAliasHandler
  );
  const customerStatusAliasHandler = asyncHandler(async (req, res) => {
    await setCustomerStatus(
      pool,
      req.auth!,
      uuidParam(req.params.id, 'id'),
      statusValue(req.body?.status),
      { reason: reasonValue(req.body?.reason, 500), meta: meta(req) }
    );
    res.status(200).json({ status: 'ok' });
  });
  router.post(
    '/customer-accounts/:id/status',
    requireAnyPermission(['accounts.manage', 'customers.suspend']),
    customerStatusAliasHandler
  );

  router.get(
    '/customer-requests',
    requireAnyPermission(['customers.approve', 'customers.read_all']),
    asyncHandler(async (req, res) => {
      res.status(200).json({
        requests: await listAccountRequests(pool, {
          status: typeof req.query.status === 'string' ? req.query.status : undefined,
          requesterPermissions: req.auth!.user.permissions,
        }),
      });
    })
  );
  router.get(
    '/account-requests',
    requireAnyPermission(['customers.approve', 'customers.read_all']),
    asyncHandler(async (req, res) => {
      res.status(200).json({
        requests: await listAccountRequests(pool, {
          status: typeof req.query.status === 'string' ? req.query.status : undefined,
          requesterPermissions: req.auth!.user.permissions,
        }),
      });
    })
  );
  const decideAccountRequestHandler = asyncHandler(async (req, res) => {
    const requestId = uuidParam(req.params.id, 'id');
    const decision = req.body?.decision;
    const result = await runHighRiskWithStepUpAudit(
      pool,
      req.auth!,
      req,
      { action: STEP_UP_ACTIONS.CUSTOMER_APPROVE, target: buildStepUpTarget('customer_account_request', requestId) },
      () =>
        decideAccountRequest(
          pool,
          req.auth!,
          config,
          requestId,
          {
            decision,
            note: req.body?.note,
            stepUpToken: stepUpHeader(req),
          },
          { meta: meta(req) }
        )
    );
    res.status(200).json(result);
  });
  router.post(
    '/customer-requests/:id/decision',
    requirePermission('customers.approve'),
    decideAccountRequestHandler
  );
  router.post(
    '/account-requests/:id/decision',
    requirePermission('customers.approve'),
    decideAccountRequestHandler
  );

  // -------------------------------------------------------------------------
  // P10 — employee accounts (/users + /sales-users aliases)
  // -------------------------------------------------------------------------
  router.get(
    '/users',
    requirePermission('accounts.manage_sales'),
    asyncHandler(async (req, res) => {
      res.status(200).json({ users: await listEmployees(pool, req.auth!) });
    })
  );
  router.post(
    '/users',
    requirePermission('accounts.manage_sales'),
    asyncHandler(async (req, res) => {
      const result = await runHighRiskWithStepUpAudit(
        pool,
        req.auth!,
        req,
        { action: STEP_UP_ACTIONS.EMPLOYEE_MANAGE, target: 'employee:new' },
        () =>
          createEmployee(
            pool,
            req.auth!,
            config,
            {
              name: req.body?.name,
              email: req.body?.email,
              role: req.body?.role,
              reason: req.body?.reason,
              stepUpToken: stepUpHeader(req),
            },
            req
          )
      );
      res.status(201).json(result);
    })
  );
  router.get(
    '/users/:id',
    requirePermission('accounts.manage_sales'),
    asyncHandler(async (req, res) => {
      res.status(200).json({ user: await getEmployee(pool, req.auth!, uuidParam(req.params.id, 'id')) });
    })
  );
  router.patch(
    '/users/:id',
    requirePermission('accounts.manage_sales'),
    asyncHandler(async (req, res) => {
      const userId = uuidParam(req.params.id, 'id');
      const result = await runHighRiskWithStepUpAudit(
        pool,
        req.auth!,
        req,
        { action: STEP_UP_ACTIONS.EMPLOYEE_MANAGE, target: buildStepUpTarget('internal_user', userId) },
        () =>
          updateEmployee(
            pool,
            req.auth!,
            config,
            userId,
            {
              name: req.body?.name,
              email: req.body?.email,
              reason: req.body?.reason,
              stepUpToken: stepUpHeader(req),
            },
            req
          )
      );
      res.status(200).json(result);
    })
  );
  router.post(
    '/users/:id/status',
    requirePermission('accounts.manage_sales'),
    asyncHandler(async (req, res) => {
      const userId = uuidParam(req.params.id, 'id');
      const result = await runHighRiskWithStepUpAudit(
        pool,
        req.auth!,
        req,
        { action: STEP_UP_ACTIONS.EMPLOYEE_MANAGE, target: buildStepUpTarget('internal_user', userId) },
        () =>
          setEmployeeStatus(
            pool,
            req.auth!,
            config,
            userId,
            {
              status: req.body?.status,
              reason: req.body?.reason,
              stepUpToken: stepUpHeader(req),
            },
            req
          )
      );
      res.status(200).json(result);
    })
  );
  router.post(
    '/users/:id/reset-password',
    requirePermission('accounts.manage_sales'),
    asyncHandler(async (req, res) => {
      const userId = uuidParam(req.params.id, 'id');
      const result = await runHighRiskWithStepUpAudit(
        pool,
        req.auth!,
        req,
        { action: STEP_UP_ACTIONS.EMPLOYEE_MANAGE, target: buildStepUpTarget('internal_user', userId) },
        () =>
          resetEmployeePassword(
            pool,
            req.auth!,
            config,
            userId,
            { reason: req.body?.reason, stepUpToken: stepUpHeader(req) },
            req
          )
      );
      res.status(200).json(result);
    })
  );

  // Architectural /sales-users admin path (salesperson accounts only).
  router.post(
    '/sales-users',
    requirePermission('accounts.manage_sales'),
    asyncHandler(async (req, res) => {
      const result = await runHighRiskWithStepUpAudit(
        pool,
        req.auth!,
        req,
        { action: STEP_UP_ACTIONS.EMPLOYEE_MANAGE, target: 'employee:new' },
        () =>
          createEmployee(
            pool,
            req.auth!,
            config,
            {
              name: req.body?.name,
              email: req.body?.email,
              role: 'sales',
              reason: req.body?.reason,
              stepUpToken: stepUpHeader(req),
            },
            req
          )
      );
      res.status(201).json(result);
    })
  );
  router.patch(
    '/sales-users/:id',
    requirePermission('accounts.manage_sales'),
    asyncHandler(async (req, res) => {
      const userId = uuidParam(req.params.id, 'id');
      const target = await getEmployee(pool, req.auth!, userId);
      if (!(target.roles.length === 1 && target.roles[0] === 'sales')) {
        throw new HttpError(403, 'cannot_escalate', 'Only salesperson accounts can be managed here.');
      }
      const result = await runHighRiskWithStepUpAudit(
        pool,
        req.auth!,
        req,
        { action: STEP_UP_ACTIONS.EMPLOYEE_MANAGE, target: buildStepUpTarget('internal_user', userId) },
        () =>
          updateEmployee(
            pool,
            req.auth!,
            config,
            userId,
            { name: req.body?.name, email: req.body?.email, reason: req.body?.reason, stepUpToken: stepUpHeader(req) },
            req
          )
      );
      res.status(200).json(result);
    })
  );
  router.post(
    '/sales-users/:id/status',
    requirePermission('accounts.manage_sales'),
    asyncHandler(async (req, res) => {
      const userId = uuidParam(req.params.id, 'id');
      const target = await getEmployee(pool, req.auth!, userId);
      if (!(target.roles.length === 1 && target.roles[0] === 'sales')) {
        throw new HttpError(403, 'cannot_escalate', 'Only salesperson accounts can be managed here.');
      }
      const result = await runHighRiskWithStepUpAudit(
        pool,
        req.auth!,
        req,
        { action: STEP_UP_ACTIONS.EMPLOYEE_MANAGE, target: buildStepUpTarget('internal_user', userId) },
        () =>
          setEmployeeStatus(
            pool,
            req.auth!,
            config,
            userId,
            { status: req.body?.status, reason: req.body?.reason, stepUpToken: stepUpHeader(req) },
            req
          )
      );
      res.status(200).json(result);
    })
  );
  router.post(
    '/sales-users/:id/reset-password',
    requirePermission('accounts.manage_sales'),
    asyncHandler(async (req, res) => {
      const userId = uuidParam(req.params.id, 'id');
      const target = await getEmployee(pool, req.auth!, userId);
      if (!(target.roles.length === 1 && target.roles[0] === 'sales')) {
        throw new HttpError(403, 'cannot_escalate', 'Only salesperson accounts can be managed here.');
      }
      const result = await runHighRiskWithStepUpAudit(
        pool,
        req.auth!,
        req,
        { action: STEP_UP_ACTIONS.EMPLOYEE_MANAGE, target: buildStepUpTarget('internal_user', userId) },
        () =>
          resetEmployeePassword(
            pool,
            req.auth!,
            config,
            userId,
            { reason: req.body?.reason, stepUpToken: stepUpHeader(req) },
            req
          )
      );
      res.status(200).json(result);
    })
  );

  // -------------------------------------------------------------------------
  // P10 — RBAC (canonical /access/* plus compatibility /rbac/* + /users/:id/*)
  // -------------------------------------------------------------------------
  router.get(
    '/rbac/catalog',
    requirePermission('rbac.manage'),
    asyncHandler(async (_req, res) => {
      res.status(200).json(await listAccessCatalog(pool));
    })
  );
  router.get(
    '/access/roles',
    requirePermission('rbac.manage'),
    asyncHandler(async (_req, res) => {
      const catalog = await listAccessCatalog(pool);
      res.status(200).json({ roles: catalog.roles, permissions: catalog.permissions });
    })
  );
  router.get(
    '/access/permissions',
    requirePermission('rbac.manage'),
    asyncHandler(async (_req, res) => {
      const catalog = await listAccessCatalog(pool);
      res.status(200).json({ permissions: catalog.permissions });
    })
  );
  router.get(
    '/access/history',
    requirePermission('rbac.manage'),
    asyncHandler(async (req, res) => {
      const history = await listAccessHistory(pool, {
        limit: Number(req.query.limit ?? 100),
        offset: Number(req.query.offset ?? 0),
        subjectType: typeof req.query.subjectType === 'string' ? req.query.subjectType : undefined,
        subjectId: typeof req.query.subjectId === 'string' ? req.query.subjectId : undefined,
      });
      res.status(200).json({ history });
    })
  );
  const userRoleHandler = asyncHandler(async (req, res) => {
    const userId = uuidParam(req.params.id, 'id');
    const result = await runHighRiskWithStepUpAudit(
      pool,
      req.auth!,
      req,
      { action: STEP_UP_ACTIONS.ACCESS_CHANGE, target: buildStepUpTarget('internal_user', userId) },
      () =>
        changeUserRole(
          pool,
          req.auth!,
          config,
          userId,
          {
            roleId: req.body?.roleId,
            action: req.body?.action,
            reason: req.body?.reason,
            stepUpToken: stepUpHeader(req),
          },
          req
        )
    );
    res.status(200).json(result);
  });
  router.post('/users/:id/roles', requirePermission('rbac.manage'), userRoleHandler);
  router.put(
    '/access/users/:id/roles',
    requirePermission('rbac.manage'),
    asyncHandler(async (req, res) => {
      const userId = uuidParam(req.params.id, 'id');
      if (Array.isArray(req.body?.roles)) {
        const result = await runHighRiskWithStepUpAudit(
          pool,
          req.auth!,
          req,
          { action: STEP_UP_ACTIONS.ACCESS_CHANGE, target: buildStepUpTarget('internal_user', userId) },
          () =>
            setUserRoles(
              pool,
              req.auth!,
              config,
              userId,
              { roles: req.body?.roles, reason: req.body?.reason, stepUpToken: stepUpHeader(req) },
              req
            )
        );
        res.status(200).json(result);
        return;
      }
      await userRoleHandler(req, res, () => {});
    })
  );
  const userPermissionHandler = asyncHandler(async (req, res) => {
    const userId = uuidParam(req.params.id, 'id');
    const result = await runHighRiskWithStepUpAudit(
      pool,
      req.auth!,
      req,
      { action: STEP_UP_ACTIONS.ACCESS_CHANGE, target: buildStepUpTarget('internal_user', userId) },
      () =>
        changeUserPermission(
          pool,
          req.auth!,
          config,
          userId,
          {
            permissionId: req.body?.permissionId,
            action: req.body?.action,
            reason: req.body?.reason,
            stepUpToken: stepUpHeader(req),
          },
          req
        )
    );
    res.status(200).json(result);
  });
  router.post('/users/:id/permissions', requirePermission('rbac.manage'), userPermissionHandler);
  router.put(
    '/access/users/:id/permissions',
    requirePermission('rbac.manage'),
    asyncHandler(async (req, res) => {
      const userId = uuidParam(req.params.id, 'id');
      if (Array.isArray(req.body?.permissions)) {
        const result = await runHighRiskWithStepUpAudit(
          pool,
          req.auth!,
          req,
          { action: STEP_UP_ACTIONS.ACCESS_CHANGE, target: buildStepUpTarget('internal_user', userId) },
          () =>
            setUserPermissions(
              pool,
              req.auth!,
              config,
              userId,
              { permissions: req.body?.permissions, reason: req.body?.reason, stepUpToken: stepUpHeader(req) },
              req
            )
        );
        res.status(200).json(result);
        return;
      }
      await userPermissionHandler(req, res, () => {});
    })
  );
  router.post(
    '/roles/:roleId/permissions',
    requirePermission('rbac.manage'),
    asyncHandler(async (req, res) => {
      const roleId = req.params.roleId;
      const result = await runHighRiskWithStepUpAudit(
        pool,
        req.auth!,
        req,
        { action: STEP_UP_ACTIONS.ACCESS_CHANGE, target: buildStepUpTarget('role', roleId) },
        () =>
          changeRolePermission(
            pool,
            req.auth!,
            config,
            roleId,
            {
              permissionId: req.body?.permissionId,
              action: req.body?.action,
              reason: req.body?.reason,
              stepUpToken: stepUpHeader(req),
            },
            req
          )
      );
      res.status(200).json(result);
    })
  );


  // -------------------------------------------------------------------------
  // P11 — order delete/archive request queue and decisions
  // -------------------------------------------------------------------------
  router.get(
    '/order-delete-requests',
    requireAnyPermission(['orders.read_all', 'orders.delete.approve']),
    asyncHandler(async (req, res) => {
      res.status(200).json({
        requests: await listOrderDeleteRequests(pool, req.auth!, {
          status: typeof req.query.status === 'string' ? req.query.status : undefined,
          scope: 'admin',
          actor: req.auth!,
        }),
      });
    })
  );
  router.post(
    '/order-delete-requests/:id/decision',
    requirePermission('orders.delete.approve'),
    asyncHandler(async (req, res) => {
      const requestId = uuidParam(req.params.id, 'id');
      const result = await runHighRiskWithStepUpAudit(
        pool,
        req.auth!,
        req,
        { action: STEP_UP_ACTIONS.ORDER_DELETE, target: buildStepUpTarget('order_delete_request', requestId) },
        () =>
          decideOrderDeleteRequest(
            pool,
            req.auth!,
            config,
            requestId,
            {
              decision: req.body?.decision,
              note: req.body?.note,
              stepUpToken: stepUpHeader(req),
            },
            req
          )
      );
      res.status(200).json(result);
    })
  );

  return router;
}
