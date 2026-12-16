import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { DbPool } from '../db/pool.js';
import { writeAudit } from '../audit/audit.js';
import { withTransaction } from '../db/transaction.js';
import { HttpError } from '../http/errors.js';
import { generateInitialPassword, hashPassword } from '../auth/password.js';
import type { AuthConfig, AuthContext } from '../auth/types.js';
import { auditActor, writeSecurityAudit } from '../security/audit.js';
import { enqueueSecurityOutbox } from '../security/outbox.js';
import { STEP_UP_ACTIONS, buildStepUpTarget } from '../security/stepUp.js';
import { consumeStepUpInTransaction } from '../security/stepUpService.js';
import {
  enforcePendingOrderImpact,
  recordConfirmedReservationImpact,
  type DestructiveOrderImpactOptions,
} from '../orders/impact.js';
import { cancelStaleSalesNotifications } from '../orders/notifications.js';
import {
  revokeAuthorizationsForCompany,
  revokeAuthorizationsForCustomerUser,
} from '../orders/authorizationService.js';

export interface CompanyRow {
  id: string;
  customer_code: string;
  short_name: string;
  country_alpha3: string;
  internal_nickname: string | null;
  assigned_sales_user_id: string | null;
  status: 'active' | 'suspended';
  created_at: Date;
  updated_at: Date;
}

/** Internal management DTO. Never return this shape to a customer session. */
export interface CompanyDto {
  id: string;
  customerCode: string;
  shortName: string;
  countryAlpha3: string;
  internalNickname?: string;
  assignedSalesUserId?: string;
  status: 'active' | 'suspended';
  createdAt: string;
  updatedAt: string;
}

/**
 * Customer-safe projection. This is an explicit allowlist: internal nickname,
 * salesperson assignment, timestamps and any future internal field are absent.
 */
export interface CustomerCompanyDto {
  id: string;
  customerCode: string;
  shortName: string;
  countryAlpha3: string;
  status: 'active' | 'suspended';
}

export type CompanyViewDto = CompanyDto | CustomerCompanyDto;

const CUSTOMER_CODE = /^C[0-9]{6}$/;
const COUNTRY_CODE = /^[A-Z]{3}$/;
const ACCOUNT_LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

function companyDto(row: CompanyRow): CompanyDto {
  return {
    id: row.id,
    customerCode: row.customer_code,
    shortName: row.short_name,
    countryAlpha3: row.country_alpha3,
    internalNickname: row.internal_nickname ?? undefined,
    assignedSalesUserId: row.assigned_sales_user_id ?? undefined,
    status: row.status,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

function customerCompanyDto(row: CompanyRow): CustomerCompanyDto {
  return {
    id: row.id,
    customerCode: row.customer_code,
    shortName: row.short_name,
    countryAlpha3: row.country_alpha3,
    status: row.status,
  };
}

function actor(auth: AuthContext) {
  return {
    actorType: auth.user.type,
    actorId: auth.user.id,
    actorLabel: auth.user.username,
  };
}

export function deriveCustomerUsername(customerCode: string, letter: string): string {
  return `AK${customerCode.slice(1)}${letter}`;
}

async function validateAssignedSales(
  client: PoolClient,
  assignedSalesUserId: string | undefined
): Promise<void> {
  if (!assignedSalesUserId) return;
  const result = await client.query(
    `SELECT 1 FROM internal_users iu
     JOIN internal_user_roles ur ON ur.internal_user_id = iu.id
     WHERE iu.id = $1 AND iu.status = 'active' AND ur.role_id = 'sales'`,
    [assignedSalesUserId]
  );
  if (result.rowCount !== 1) {
    throw new HttpError(400, 'invalid_sales_user', 'Assigned sales user is not an active salesperson.');
  }
}

async function validateBrands(client: PoolClient, brandIds: string[]): Promise<string[]> {
  const unique = [...new Set(brandIds)];
  if (!unique.length) return [];
  const result = await client.query<{ id: string }>(
    'SELECT id FROM brands WHERE id = ANY($1::text[]) AND active = true',
    [unique]
  );
  if (result.rowCount !== unique.length) {
    throw new HttpError(400, 'invalid_brand', 'One or more brands are invalid or inactive.');
  }
  return unique;
}

async function defaultBrandIds(client: PoolClient): Promise<string[]> {
  const result = await client.query<{ id: string }>(
    'SELECT id FROM brands WHERE is_default_granted = true AND active = true'
  );
  return result.rows.map(row => row.id);
}

export interface CreateCompanyInput {
  customerCode: string;
  shortName: string;
  countryAlpha3: string;
  internalNickname?: string;
  assignedSalesUserId?: string;
  brandIds?: string[];
}

export interface CreateCompanyResult {
  company: CompanyDto;
  primaryUsername: string;
  temporaryPassword: string;
}

export async function createCompany(
  pool: DbPool,
  auth: AuthContext,
  input: CreateCompanyInput
): Promise<CreateCompanyResult> {
  const customerCode = input.customerCode.trim().toUpperCase();
  if (!CUSTOMER_CODE.test(customerCode)) {
    throw new HttpError(400, 'invalid_customer_code', 'Customer code must be C followed by 6 digits.');
  }
  const shortName = input.shortName.trim();
  if (!shortName) throw new HttpError(400, 'invalid_request', 'Company short name is required.');
  const country = input.countryAlpha3.trim().toUpperCase();
  if (!COUNTRY_CODE.test(country)) {
    throw new HttpError(400, 'invalid_country', 'Country must be a 3-letter uppercase ISO alpha-3 code.');
  }

  const temporaryPassword = generateInitialPassword();
  const passwordHash = await hashPassword(temporaryPassword);
  const companyId = randomUUID();
  const customerUserId = randomUUID();
  const username = deriveCustomerUsername(customerCode, 'A');

  return withTransaction(pool, async client => {
    const duplicate = await client.query('SELECT 1 FROM customer_companies WHERE customer_code = $1', [
      customerCode,
    ]);
    if (duplicate.rowCount !== 0) {
      throw new HttpError(409, 'duplicate_customer_code', `Customer code ${customerCode} already exists.`);
    }
    await validateAssignedSales(client, input.assignedSalesUserId);
    const brandIds = await validateBrands(
      client,
      input.brandIds?.length ? input.brandIds : await defaultBrandIds(client)
    );

    const companyResult = await client.query<CompanyRow>(
      `INSERT INTO customer_companies
        (id, customer_code, short_name, country_alpha3, internal_nickname,
         assigned_sales_user_id, status, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, 'active', now(), now())
       RETURNING *`,
      [
        companyId,
        customerCode,
        shortName,
        country,
        input.internalNickname?.trim() || null,
        input.assignedSalesUserId ?? null,
      ]
    );

    await client.query(
      `INSERT INTO customer_users
        (id, company_id, username, account_letter, password_hash, must_change_password,
         status, created_at, updated_at)
       VALUES ($1, $2, $3, 'A', $4, true, 'active', now(), now())`,
      [customerUserId, companyId, username, passwordHash]
    );

    for (const brandId of brandIds) {
      await client.query(
        'INSERT INTO brand_grants (company_id, brand_id, granted_at) VALUES ($1, $2, now())',
        [companyId, brandId]
      );
    }

    await writeAudit(client, {
      ...actor(auth),
      action: 'CREATE_COMPANY',
      targetType: 'customer_company',
      targetId: companyId,
      details: { customerCode, country, brandIds },
    });
    await writeAudit(client, {
      ...actor(auth),
      action: 'CREATE_CUSTOMER_USER',
      targetType: 'customer_user',
      targetId: customerUserId,
      details: { username, accountLetter: 'A', temporaryPasswordShownOnce: true },
    });

    return {
      company: companyDto(companyResult.rows[0]),
      primaryUsername: username,
      temporaryPassword,
    };
  });
}

export interface CreateSecondaryAccountResult {
  username: string;
  temporaryPassword: string;
}

export async function createSecondaryAccount(
  pool: DbPool,
  auth: AuthContext,
  companyId: string
): Promise<CreateSecondaryAccountResult> {
  const temporaryPassword = generateInitialPassword();
  const passwordHash = await hashPassword(temporaryPassword);

  return withTransaction(pool, async client => {
    const company = await client.query<CompanyRow>(
      'SELECT * FROM customer_companies WHERE id = $1 FOR UPDATE',
      [companyId]
    );
    if (!company.rows[0]) throw new HttpError(404, 'company_not_found', 'Company not found.');

    const used = await client.query<{ account_letter: string }>(
      'SELECT account_letter FROM customer_users WHERE company_id = $1',
      [companyId]
    );
    const usedLetters = new Set(used.rows.map(row => row.account_letter));
    const letter = [...ACCOUNT_LETTERS].find(candidate => !usedLetters.has(candidate));
    if (!letter) {
      throw new HttpError(409, 'account_limit', 'This company already has 26 accounts (A-Z).');
    }
    const username = deriveCustomerUsername(company.rows[0].customer_code, letter);
    const id = randomUUID();
    await client.query(
      `INSERT INTO customer_users
        (id, company_id, username, account_letter, password_hash, must_change_password,
         status, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, true, 'active', now(), now())`,
      [id, companyId, username, letter, passwordHash]
    );
    await writeAudit(client, {
      ...actor(auth),
      action: 'CREATE_CUSTOMER_USER',
      targetType: 'customer_user',
      targetId: id,
      details: { companyId, username, accountLetter: letter, temporaryPasswordShownOnce: true },
    });
    return { username, temporaryPassword };
  });
}

export async function listAllCompanies(pool: DbPool): Promise<CompanyDto[]> {
  const result = await pool.query<CompanyRow>(
    'SELECT * FROM customer_companies ORDER BY created_at DESC'
  );
  return result.rows.map(companyDto);
}

export interface CustomerAccountDto {
  id: string;
  username: string;
  accountLetter: string;
  status: 'active' | 'suspended';
  mustChangePassword: boolean;
  lastLoginAt?: string;
  createdAt: string;
  updatedAt: string;
}

/**
 * Admin-only read of a company's accounts. Password hashes and temporary
 * passwords are never selected or returned.
 */
export async function listCompanyAccounts(
  pool: DbPool,
  companyId: string
): Promise<CustomerAccountDto[]> {
  const company = await pool.query('SELECT 1 FROM customer_companies WHERE id = $1', [companyId]);
  if (!company.rowCount) throw new HttpError(404, 'company_not_found', 'Company not found.');
  const result = await pool.query<{
    id: string;
    username: string;
    account_letter: string;
    status: 'active' | 'suspended';
    must_change_password: boolean;
    last_login_at: Date | null;
    created_at: Date;
    updated_at: Date;
  }>(
    `SELECT id, username, account_letter, status, must_change_password,
            last_login_at, created_at, updated_at
     FROM customer_users
     WHERE company_id = $1
     ORDER BY account_letter`,
    [companyId]
  );
  return result.rows.map(row => ({
    id: row.id,
    username: row.username,
    accountLetter: row.account_letter,
    status: row.status,
    mustChangePassword: row.must_change_password,
    lastLoginAt: row.last_login_at ? new Date(row.last_login_at).toISOString() : undefined,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  }));
}

/** Admin-only read of the brand grants held by a company. */
export async function listCompanyBrandIds(
  pool: DbPool,
  companyId: string
): Promise<string[]> {
  const company = await pool.query('SELECT 1 FROM customer_companies WHERE id = $1', [companyId]);
  if (!company.rowCount) throw new HttpError(404, 'company_not_found', 'Company not found.');
  const result = await pool.query<{ brand_id: string }>(
    'SELECT brand_id FROM brand_grants WHERE company_id = $1 ORDER BY brand_id',
    [companyId]
  );
  return result.rows.map(row => row.brand_id);
}

export async function listCompaniesForAuth(
  pool: DbPool,
  auth: AuthContext
): Promise<CompanyViewDto[]> {
  if (auth.user.type === 'customer' && auth.user.companyId) {
    const result = await pool.query<CompanyRow>('SELECT * FROM customer_companies WHERE id = $1', [
      auth.user.companyId,
    ]);
    return result.rows.map(customerCompanyDto);
  }
  if (auth.user.permissions.includes('sales.read_all')) {
    return listAllCompanies(pool);
  }
  if (auth.user.permissions.includes('sales.read_assigned')) {
    const result = await pool.query<CompanyRow>(
      'SELECT * FROM customer_companies WHERE assigned_sales_user_id = $1 ORDER BY created_at DESC',
      [auth.user.id]
    );
    return result.rows.map(companyDto);
  }
  throw new HttpError(403, 'forbidden', 'You do not have access to customer companies.');
}

export async function getCompanyForAuth(
  pool: DbPool,
  auth: AuthContext,
  companyId: string
): Promise<CompanyViewDto> {
  const result = await pool.query<CompanyRow>('SELECT * FROM customer_companies WHERE id = $1', [
    companyId,
  ]);
  const company = result.rows[0];
  if (!company) throw new HttpError(404, 'company_not_found', 'Company not found.');

  if (auth.user.type === 'customer') {
    if (company.id !== auth.user.companyId) {
      throw new HttpError(404, 'company_not_found', 'Company not found.');
    }
    return customerCompanyDto(company);
  }

  if (auth.user.permissions.includes('sales.read_all')) return companyDto(company);
  if (
    auth.user.permissions.includes('sales.read_assigned') &&
    company.assigned_sales_user_id === auth.user.id
  ) {
    return companyDto(company);
  }
  throw new HttpError(403, 'forbidden', 'You do not have access to this company.');
}

export async function setCompanyStatus(
  pool: DbPool,
  auth: AuthContext,
  companyId: string,
  status: 'active' | 'suspended',
  impactOptions: DestructiveOrderImpactOptions = {},
  options: { reason?: string; meta?: ServiceAuditMeta } = {}
): Promise<CompanyDto> {
  return withTransaction(pool, async client => {
    const company = await client.query<CompanyRow>(
      'SELECT * FROM customer_companies WHERE id = $1 FOR UPDATE',
      [companyId]
    );
    if (!company.rows[0]) throw new HttpError(404, 'company_not_found', 'Company not found.');

    const affected =
      status === 'suspended'
        ? await enforcePendingOrderImpact(client, auth, {
            kind: 'company_suspend',
            targetId: companyId,
            reason: 'the customer company was suspended',
            confirmAffectedOrders: impactOptions.confirmAffectedOrders,
            impactToken: impactOptions.impactToken,
          })
        : [];

    let confirmedReservationOrders = 0;
    if (status === 'suspended') {
      confirmedReservationOrders = await recordConfirmedReservationImpact(
        client,
        auth,
        'company_suspend',
        companyId
      );
      await revokeAuthorizationsForCompany(
        client,
        companyId,
        'Buyer confirmation authority was revoked because the company was suspended.'
      );
    }

    const reason = (options.reason ?? '').trim().slice(0, 500) || null;
    const result = await client.query<CompanyRow>(
      `UPDATE customer_companies
          SET status = $2, updated_at = now(), status_changed_at = now(),
              status_changed_by_user_id = $3, status_reason = $4
        WHERE id = $1 RETURNING *`,
      [companyId, status, auth.user.id, reason]
    );
    if (status === 'suspended') {
      await client.query(
        'UPDATE auth_sessions SET revoked_at = now() WHERE company_id = $1 AND revoked_at IS NULL',
        [companyId]
      );
    }
    await writeSecurityAudit(client, {
      ...auditActor(auth),
      action: status === 'suspended' ? 'SUSPEND_COMPANY' : 'REACTIVATE_COMPANY',
      targetType: 'customer_company',
      targetId: companyId,
      reason,
      requestId: options.meta?.requestId ?? null,
      ipHash: options.meta?.ipHash ?? null,
      userAgentHash: options.meta?.userAgentHash ?? null,
      details: { status, cancelledPendingOrders: affected.length, confirmedReservationOrders },
      beforeData: { status: company.rows[0].status },
      afterData: { status },
    });
    return companyDto(result.rows[0]);
  });
}

export async function setCustomerStatus(
  pool: DbPool,
  auth: AuthContext,
  customerUserId: string,
  status: 'active' | 'suspended',
  options: { reason?: string; meta?: ServiceAuditMeta } = {}
): Promise<void> {
  await withTransaction(pool, async client => {
    const pointer = await client.query<{ company_id: string }>(
      'SELECT company_id FROM customer_users WHERE id = $1',
      [customerUserId]
    );
    if (!pointer.rows[0]) {
      throw new HttpError(404, 'customer_not_found', 'Customer account not found.');
    }
    // Company first: this serialises account suspension with confirmation and
    // authorization revocation without an order -> company reverse path.
    await client.query('SELECT id FROM customer_companies WHERE id = $1 FOR UPDATE', [
      pointer.rows[0].company_id,
    ]);
    const reason = (options.reason ?? '').trim().slice(0, 500) || null;
    const result = await client.query(
      `UPDATE customer_users
          SET status = $2, updated_at = now(), status_changed_at = now(),
              status_changed_by_user_id = $3, status_reason = $4
        WHERE id = $1 RETURNING company_id, username`,
      [customerUserId, status, auth.user.id, reason]
    );
    if (!result.rows[0]) throw new HttpError(404, 'customer_not_found', 'Customer account not found.');
    if (status === 'suspended') {
      await client.query(
        'UPDATE auth_sessions SET revoked_at = now() WHERE customer_user_id = $1 AND revoked_at IS NULL',
        [customerUserId]
      );
      await revokeAuthorizationsForCustomerUser(
        client,
        customerUserId,
        'Buyer confirmation authority was revoked because the account was suspended.'
      );
    }
    await writeSecurityAudit(client, {
      ...auditActor(auth),
      action: status === 'suspended' ? 'SUSPEND_CUSTOMER' : 'REACTIVATE_CUSTOMER',
      targetType: 'customer_user',
      targetId: customerUserId,
      reason,
      requestId: options.meta?.requestId ?? null,
      ipHash: options.meta?.ipHash ?? null,
      userAgentHash: options.meta?.userAgentHash ?? null,
      details: { status, companyId: result.rows[0].company_id, username: result.rows[0].username },
    });
  });
}

export async function setBrandGrant(
  pool: DbPool,
  auth: AuthContext,
  companyId: string,
  brandId: string,
  granted: boolean,
  impactOptions: DestructiveOrderImpactOptions = {}
): Promise<void> {
  await withTransaction(pool, async client => {
    const company = await client.query('SELECT 1 FROM customer_companies WHERE id = $1 FOR UPDATE', [
      companyId,
    ]);
    if (company.rowCount !== 1) throw new HttpError(404, 'company_not_found', 'Company not found.');
    const brand = await client.query('SELECT 1 FROM brands WHERE id = $1', [brandId]);
    if (brand.rowCount !== 1) throw new HttpError(404, 'brand_not_found', 'Brand not found.');

    let affectedPendingOrders = 0;
    let confirmedReservationOrders = 0;
    if (!granted) {
      confirmedReservationOrders = await recordConfirmedReservationImpact(
        client,
        auth,
        'brand_revoke',
        brandId,
        companyId
      );
      affectedPendingOrders = (
        await enforcePendingOrderImpact(client, auth, {
          kind: 'brand_revoke',
          targetId: brandId,
          companyId,
          reason: 'your company is no longer authorized for this brand',
          confirmAffectedOrders: impactOptions.confirmAffectedOrders,
          impactToken: impactOptions.impactToken,
        })
      ).length;
    }

    if (granted) {
      await client.query(
        `INSERT INTO brand_grants (company_id, brand_id, granted_at)
         VALUES ($1, $2, now()) ON CONFLICT (company_id, brand_id) DO NOTHING`,
        [companyId, brandId]
      );
    } else {
      await client.query('DELETE FROM brand_grants WHERE company_id = $1 AND brand_id = $2', [
        companyId,
        brandId,
      ]);
    }
    await writeAudit(client, {
      ...actor(auth),
      action: granted ? 'GRANT_BRAND' : 'REVOKE_BRAND',
      targetType: 'customer_company',
      targetId: companyId,
      details: { brandId, cancelledPendingOrders: affectedPendingOrders, confirmedReservationOrders },
    });
  });
}

export interface ServiceAuditMeta {
  ipHash: string | null;
  userAgentHash: string | null;
  requestId: string | null;
}

const EMPTY_META: ServiceAuditMeta = { ipHash: null, userAgentHash: null, requestId: null };

export async function setSalesAssignment(
  pool: DbPool,
  auth: AuthContext,
  companyId: string,
  salesUserId: string | null,
  options: { reason?: string; meta?: ServiceAuditMeta } = {}
): Promise<CompanyDto> {
  const reason = (options.reason ?? '').trim().slice(0, 1000);
  return withTransaction(pool, async client => {
    // Serialise against notification inserts: they hold FOR SHARE on this row
    // while resolving the current assignee.
    const existing = await client.query<CompanyRow>(
      'SELECT * FROM customer_companies WHERE id = $1 FOR UPDATE',
      [companyId]
    );
    if (!existing.rows[0]) throw new HttpError(404, 'company_not_found', 'Company not found.');
    if (salesUserId) await validateAssignedSales(client, salesUserId);

    const previousSalesUserId = existing.rows[0].assigned_sales_user_id;
    const result = await client.query<CompanyRow>(
      `UPDATE customer_companies SET assigned_sales_user_id = $2, updated_at = now()
       WHERE id = $1 RETURNING *`,
      [companyId, salesUserId]
    );
    const cancelledPendingNotifications = await cancelStaleSalesNotifications(
      client,
      companyId,
      salesUserId
    );
    const changed = previousSalesUserId !== salesUserId;
    let historyId: string | null = null;
    if (changed) {
      historyId = randomUUID();
      await client.query(
        `INSERT INTO sales_assignment_history
          (id, company_id, previous_sales_user_id, new_sales_user_id,
           changed_by_user_id, changed_by_label, reason, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, now())`,
        [
          historyId,
          companyId,
          previousSalesUserId,
          salesUserId,
          auth.user.id,
          auth.user.username,
          reason,
        ]
      );
    }
    await writeSecurityAudit(client, {
      ...auditActor(auth),
      action: 'ASSIGN_SALES',
      targetType: 'customer_company',
      targetId: companyId,
      reason: reason || null,
      requestId: options.meta?.requestId ?? null,
      ipHash: options.meta?.ipHash ?? null,
      userAgentHash: options.meta?.userAgentHash ?? null,
      details: {
        salesUserId,
        previousSalesUserId,
        cancelledPendingNotifications,
        historyId,
      },
      beforeData: { assignedSalesUserId: previousSalesUserId },
      afterData: { assignedSalesUserId: salesUserId },
    });
    if (changed) {
      const customerName = existing.rows[0].short_name;
      const outboxCompanyId = companyId;
      await enqueueSecurityOutbox(client, {
        eventType: 'CUSTOMER_TRANSFERRED_IN',
        aggregateType: 'customer_company',
        aggregateId: outboxCompanyId,
        companyId: outboxCompanyId,
        dedupeSeed: `transfer-in:${outboxCompanyId}:${historyId}`,
        data: { customerName },
        recipients: { currentSales: true },
      });
      if (previousSalesUserId) {
        await enqueueSecurityOutbox(client, {
          eventType: 'CUSTOMER_TRANSFERRED_OUT',
          aggregateType: 'customer_company',
          aggregateId: outboxCompanyId,
          companyId: outboxCompanyId,
          dedupeSeed: `transfer-out:${outboxCompanyId}:${historyId}`,
          data: { customerName },
          recipients: { internalUserIds: [previousSalesUserId] },
        });
      }
    }
    return companyDto(result.rows[0]);
  });
}

export async function acknowledgeSalesWrite(
  pool: DbPool,
  auth: AuthContext,
  companyId: string
): Promise<void> {
  const company = await pool.query<{ assigned_sales_user_id: string | null }>(
    'SELECT assigned_sales_user_id FROM customer_companies WHERE id = $1',
    [companyId]
  );
  if (!company.rows[0]) throw new HttpError(404, 'company_not_found', 'Company not found.');
  const canReadAll = auth.user.permissions.includes('sales.read_all');
  const isAssigned = company.rows[0].assigned_sales_user_id === auth.user.id;
  if (!canReadAll && !isAssigned) {
    throw new HttpError(403, 'forbidden', 'You are not assigned to this customer company.');
  }
  await writeAudit(pool, {
    ...actor(auth),
    action: 'SALES_WRITE_ACKNOWLEDGED',
    targetType: 'customer_company',
    targetId: companyId,
    details: { writePermission: 'sales.write' },
  });
}


// ===========================================================================
// P10 — customer profiles, account-opening requests and assignment history
// ===========================================================================

export interface AccountRequestDto {
  id: string;
  companyId: string;
  companyCode: string;
  companyName: string;
  accountLetter: string;
  contactName: string | null;
  contactEmail: string | null;
  note: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED';
  requestedByUserId: string;
  requestedByLabel: string;
  requestedAt: string;
  resubmittedFromRequestId: string | null;
  decidedByUserId: string | null;
  decidedByLabel: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
  resultingCustomerUserId: string | null;
  credentialIssuedAt: string | null;
}

interface AccountRequestRow {
  id: string;
  company_id: string;
  company_code: string;
  company_name: string;
  account_letter: string;
  contact_name: string | null;
  contact_email: string | null;
  note: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED';
  requested_by_user_id: string;
  requested_by_label: string;
  requested_at: Date;
  resubmitted_from_request_id: string | null;
  decided_by_user_id: string | null;
  decided_by_label: string | null;
  decided_at: Date | null;
  decision_note: string | null;
  resulting_customer_user_id: string | null;
  credential_issued_at: Date | null;
}

function accountRequestDto(row: AccountRequestRow): AccountRequestDto {
  return {
    id: row.id,
    companyId: row.company_id,
    companyCode: row.company_code,
    companyName: row.company_name,
    accountLetter: row.account_letter,
    contactName: row.contact_name,
    contactEmail: row.contact_email,
    note: row.note,
    status: row.status,
    requestedByUserId: row.requested_by_user_id,
    requestedByLabel: row.requested_by_label,
    requestedAt: new Date(row.requested_at).toISOString(),
    resubmittedFromRequestId: row.resubmitted_from_request_id,
    decidedByUserId: row.decided_by_user_id,
    decidedByLabel: row.decided_by_label,
    decidedAt: row.decided_at ? new Date(row.decided_at).toISOString() : null,
    decisionNote: row.decision_note,
    resultingCustomerUserId: row.resulting_customer_user_id,
    credentialIssuedAt: row.credential_issued_at
      ? new Date(row.credential_issued_at).toISOString()
      : null,
  };
}

const ACCOUNT_REQUEST_SELECT = `
  SELECT r.*, c.customer_code AS company_code, c.short_name AS company_name
    FROM customer_account_requests r
    JOIN customer_companies c ON c.id = r.company_id
`;

export interface CreateCustomerProfileInput {
  customerCode: string;
  shortName: string;
  countryAlpha3: string;
  internalNickname?: string;
  assignedSalesUserId?: string;
  brandIds?: string[];
}

/** Creates a customer profile only (no login account); ownership defaults to the acting salesperson. */
export async function createCustomerProfile(
  pool: DbPool,
  auth: AuthContext,
  input: CreateCustomerProfileInput
): Promise<{ company: CompanyDto }> {
  const customerCode = input.customerCode.trim().toUpperCase();
  if (!CUSTOMER_CODE.test(customerCode)) {
    throw new HttpError(400, 'invalid_customer_code', 'Customer code must be C followed by 6 digits.');
  }
  const shortName = input.shortName.trim();
  if (!shortName || shortName.length > 200) {
    throw new HttpError(400, 'invalid_request', 'Company short name is required.');
  }
  const country = input.countryAlpha3.trim().toUpperCase();
  if (!COUNTRY_CODE.test(country)) {
    throw new HttpError(400, 'invalid_country', 'Country must be a 3-letter uppercase ISO alpha-3 code.');
  }
  const canAssignOthers =
    auth.user.permissions.includes('customers.read_all') ||
    auth.user.permissions.includes('companies.manage');
  let assignedSalesUserId: string | null;
  if (canAssignOthers) {
    assignedSalesUserId = input.assignedSalesUserId?.trim() || null;
  } else {
    if (input.assignedSalesUserId && input.assignedSalesUserId.trim() !== auth.user.id) {
      throw new HttpError(
        403,
        'cannot_escalate',
        'Salesperson-created profiles must be assigned to the current salesperson.'
      );
    }
    assignedSalesUserId = auth.user.id;
  }
  return withTransaction(pool, async client => {
    const duplicate = await client.query('SELECT 1 FROM customer_companies WHERE customer_code = $1', [
      customerCode,
    ]);
    if (duplicate.rowCount !== 0) {
      throw new HttpError(409, 'duplicate_customer_code', `Customer code ${customerCode} already exists.`);
    }
    if (assignedSalesUserId) await validateAssignedSales(client, assignedSalesUserId);
    const brandIds = await validateBrands(
      client,
      input.brandIds?.length ? input.brandIds : await defaultBrandIds(client)
    );
    const companyId = randomUUID();
    const inserted = await client.query<CompanyRow>(
      `INSERT INTO customer_companies
        (id, customer_code, short_name, country_alpha3, internal_nickname,
         assigned_sales_user_id, status, created_by_user_id, updated_by_user_id, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, 'active', $7, $7, now(), now())
       RETURNING *`,
      [
        companyId,
        customerCode,
        shortName,
        country,
        input.internalNickname?.trim() || null,
        assignedSalesUserId,
        auth.user.id,
      ]
    );
    for (const brandId of brandIds) {
      await client.query(
        'INSERT INTO brand_grants (company_id, brand_id, granted_at) VALUES ($1, $2, now())',
        [companyId, brandId]
      );
    }
    if (assignedSalesUserId) {
      const historyId = randomUUID();
      await client.query(
        `INSERT INTO sales_assignment_history
          (id, company_id, previous_sales_user_id, new_sales_user_id,
           changed_by_user_id, changed_by_label, reason, created_at)
         VALUES ($1, $2, NULL, $3, $4, $5, 'initial assignment', now())`,
        [historyId, companyId, assignedSalesUserId, auth.user.id, auth.user.username]
      );
      await enqueueSecurityOutbox(client, {
        eventType: 'CUSTOMER_TRANSFERRED_IN',
        aggregateType: 'customer_company',
        aggregateId: companyId,
        companyId,
        dedupeSeed: `profile-created:${companyId}`,
        data: { customerName: shortName },
        recipients: { currentSales: true },
      });
    }
    await writeSecurityAudit(client, {
      ...auditActor(auth),
      action: 'CREATE_CUSTOMER_PROFILE',
      targetType: 'customer_company',
      targetId: companyId,
      details: { customerCode, country, brandIds, assignedSalesUserId },
    });
    return { company: companyDto(inserted.rows[0]) };
  });
}

export interface UpdateCustomerProfileInput {
  shortName?: string;
  countryAlpha3?: string;
  internalNickname?: string | null;
}

/** Updates a customer profile (never ownership/status; those have dedicated endpoints). */
export async function updateCustomerProfile(
  pool: DbPool,
  auth: AuthContext,
  companyId: string,
  input: UpdateCustomerProfileInput
): Promise<{ company: CompanyDto }> {
  return withTransaction(pool, async client => {
    const existing = await client.query<CompanyRow>(
      'SELECT * FROM customer_companies WHERE id = $1 FOR UPDATE',
      [companyId]
    );
    const company = existing.rows[0];
    if (!company) throw new HttpError(404, 'company_not_found', 'Company not found.');
    const canReadAll =
      auth.user.permissions.includes('customers.read_all') ||
      auth.user.permissions.includes('sales.read_all');
    if (!canReadAll && company.assigned_sales_user_id !== auth.user.id) {
      // Do not disclose foreign customers.
      throw new HttpError(404, 'company_not_found', 'Company not found.');
    }
    const shortName = input.shortName !== undefined ? input.shortName.trim() : company.short_name;
    if (!shortName || shortName.length > 200) {
      throw new HttpError(400, 'invalid_request', 'Company short name is required.');
    }
    const country =
      input.countryAlpha3 !== undefined
        ? input.countryAlpha3.trim().toUpperCase()
        : company.country_alpha3;
    if (!COUNTRY_CODE.test(country)) {
      throw new HttpError(400, 'invalid_country', 'Country must be a 3-letter uppercase ISO alpha-3 code.');
    }
    const nickname =
      input.internalNickname !== undefined
        ? input.internalNickname?.trim() || null
        : company.internal_nickname;
    const updated = await client.query<CompanyRow>(
      `UPDATE customer_companies
          SET short_name = $2, country_alpha3 = $3, internal_nickname = $4,
              updated_by_user_id = $5, updated_at = now()
        WHERE id = $1 RETURNING *`,
      [companyId, shortName, country, nickname, auth.user.id]
    );
    await writeSecurityAudit(client, {
      ...auditActor(auth),
      action: 'UPDATE_CUSTOMER_PROFILE',
      targetType: 'customer_company',
      targetId: companyId,
      beforeData: {
        shortName: company.short_name,
        countryAlpha3: company.country_alpha3,
        internalNickname: company.internal_nickname,
      },
      afterData: { shortName, countryAlpha3: country, internalNickname: nickname },
    });
    return { company: companyDto(updated.rows[0]) };
  });
}

export interface SubmitAccountRequestInput {
  companyId?: unknown;
  accountLetter?: unknown;
  contactName?: unknown;
  contactEmail?: unknown;
  note?: unknown;
  resubmittedFromRequestId?: unknown;
}

/** Submits a customer account-opening request (PENDING); rejected requests may be resubmitted. */
export async function submitAccountRequest(
  pool: DbPool,
  auth: AuthContext,
  input: SubmitAccountRequestInput
): Promise<{ request: AccountRequestDto }> {
  const companyId = typeof input.companyId === 'string' ? input.companyId.trim() : '';
  if (!/^[0-9a-f-]{36}$/i.test(companyId)) {
    throw new HttpError(400, 'invalid_request', 'companyId must be a UUID.');
  }
  const contactName =
    typeof input.contactName === 'string' && input.contactName.trim()
      ? input.contactName.trim().slice(0, 120)
      : null;
  const contactEmail =
    typeof input.contactEmail === 'string' && input.contactEmail.trim()
      ? input.contactEmail.trim().toLowerCase().slice(0, 320)
      : null;
  if (contactEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contactEmail)) {
    throw new HttpError(400, 'invalid_request', 'contactEmail must be a valid email address.');
  }
  const note = typeof input.note === 'string' ? input.note.trim().slice(0, 1000) : '';
  const requestedLetter =
    typeof input.accountLetter === 'string' ? input.accountLetter.trim().toUpperCase() : '';
  if (requestedLetter && !/^[A-Z]$/.test(requestedLetter)) {
    throw new HttpError(400, 'invalid_request', 'accountLetter must be a single letter A-Z.');
  }
  const resubmittedFrom =
    typeof input.resubmittedFromRequestId === 'string' && input.resubmittedFromRequestId.trim()
      ? input.resubmittedFromRequestId.trim()
      : null;
  if (resubmittedFrom && !/^[0-9a-f-]{36}$/i.test(resubmittedFrom)) {
    throw new HttpError(400, 'invalid_request', 'resubmittedFromRequestId must be a UUID.');
  }

  return withTransaction(pool, async client => {
    const company = await client.query<{ id: string; customer_code: string; short_name: string; assigned_sales_user_id: string | null }>(
      'SELECT id, customer_code, short_name, assigned_sales_user_id FROM customer_companies WHERE id = $1 FOR UPDATE',
      [companyId]
    );
    const companyRow = company.rows[0];
    if (!companyRow) throw new HttpError(404, 'company_not_found', 'Company not found.');
    const canReadAll =
      auth.user.permissions.includes('customers.read_all') ||
      auth.user.permissions.includes('sales.read_all');
    if (!canReadAll && companyRow.assigned_sales_user_id !== auth.user.id) {
      throw new HttpError(404, 'company_not_found', 'Company not found.');
    }

    let letter = requestedLetter;
    let resubmittedFromId = resubmittedFrom;
    if (resubmittedFromId) {
      const prior = await client.query<{ id: string; company_id: string; account_letter: string; status: string }>(
        'SELECT id, company_id, account_letter, status FROM customer_account_requests WHERE id = $1 FOR UPDATE',
        [resubmittedFromId]
      );
      const priorRow = prior.rows[0];
      if (!priorRow || priorRow.company_id !== companyId || priorRow.status !== 'REJECTED') {
        throw new HttpError(400, 'invalid_resubmission', 'Only a rejected request for this company can be resubmitted.');
      }
      if (letter && letter !== priorRow.account_letter) {
        throw new HttpError(400, 'invalid_resubmission', 'Resubmission must keep the same account letter.');
      }
      letter = priorRow.account_letter;
    }

    if (!letter) {
      const used = await client.query<{ account_letter: string }>(
        'SELECT account_letter FROM customer_users WHERE company_id = $1',
        [companyId]
      );
      const usedLetters = new Set(used.rows.map(row => row.account_letter));
      const pending = await client.query<{ account_letter: string }>(
        "SELECT account_letter FROM customer_account_requests WHERE company_id = $1 AND status = 'PENDING'",
        [companyId]
      );
      for (const row of pending.rows) usedLetters.add(row.account_letter);
      letter = [...ACCOUNT_LETTERS].find(candidate => !usedLetters.has(candidate)) ?? '';
      if (!letter) {
        throw new HttpError(409, 'account_limit', 'This company already has 26 accounts (A-Z).');
      }
    } else {
      const taken = await client.query(
        'SELECT 1 FROM customer_users WHERE company_id = $1 AND account_letter = $2',
        [companyId, letter]
      );
      if (taken.rowCount) {
        throw new HttpError(409, 'account_letter_taken', 'That account letter is already in use.');
      }
      const pending = await client.query(
        "SELECT 1 FROM customer_account_requests WHERE company_id = $1 AND account_letter = $2 AND status = 'PENDING'",
        [companyId, letter]
      );
      if (pending.rowCount) {
        throw new HttpError(409, 'request_already_pending', 'An account request for that letter is already pending.');
      }
    }

    if (!resubmittedFromId) {
      const rejected = await client.query<{ id: string }>(
        `SELECT id FROM customer_account_requests
          WHERE company_id = $1 AND account_letter = $2 AND status = 'REJECTED'
          ORDER BY requested_at DESC LIMIT 1`,
        [companyId, letter]
      );
      resubmittedFromId = rejected.rows[0]?.id ?? null;
    }

    const id = randomUUID();
    const inserted = await client.query<AccountRequestRow>(
      `INSERT INTO customer_account_requests
        (id, company_id, account_letter, contact_name, contact_email, note, status,
         requested_by_user_id, requested_by_label, resubmitted_from_request_id, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, 'PENDING', $7, $8, $9, now(), now())
       RETURNING *, $10::text AS company_code, $11::text AS company_name`,
      [
        id,
        companyId,
        letter,
        contactName,
        contactEmail,
        note,
        auth.user.id,
        auth.user.username,
        resubmittedFromId,
        companyRow.customer_code,
        companyRow.short_name,
      ]
    );
    await writeSecurityAudit(client, {
      ...auditActor(auth),
      action: 'CUSTOMER_ACCOUNT_REQUESTED',
      targetType: 'customer_account_request',
      targetId: id,
      details: { companyId, accountLetter: letter, resubmittedFromRequestId: resubmittedFromId },
    });
    await enqueueSecurityOutbox(client, {
      eventType: 'CUSTOMER_ACCOUNT_REQUESTED',
      aggregateType: 'customer_account_request',
      aggregateId: id,
      companyId,
      dedupeSeed: `account-requested:${id}`,
      data: { customerName: companyRow.short_name },
      recipients: { permissionKeys: ['customers.approve'], admins: true },
    });
    return { request: accountRequestDto(inserted.rows[0]) };
  });
}

export interface ListAccountRequestsOptions {
  status?: string;
  requesterUserId?: string;
  requesterPermissions?: string[];
  assignedSalesUserId?: string;
}

/** Lists account requests; sales only see their own/current-assigned requests, managers/admins all. */
export async function listAccountRequests(
  pool: DbPool,
  options: ListAccountRequestsOptions = {}
): Promise<AccountRequestDto[]> {
  const statusRaw = (options.status ?? '').trim().toUpperCase();
  const allowed = ['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED'];
  const conditions: string[] = [];
  const params: unknown[] = [];
  if (statusRaw && statusRaw !== 'ALL') {
    if (!allowed.includes(statusRaw)) {
      throw new HttpError(400, 'invalid_request', 'Invalid request status filter.');
    }
    params.push(statusRaw);
    conditions.push(`r.status = $${params.length}`);
  }
  const permissions = options.requesterPermissions ?? [];
  const seesAll =
    permissions.includes('customers.read_all') ||
    permissions.includes('customers.approve') ||
    permissions.includes('companies.manage');
  if (!seesAll && options.requesterUserId) {
    params.push(options.requesterUserId);
    const requesterParam = params.length;
    conditions.push(
      `(r.requested_by_user_id = $${requesterParam} OR c.assigned_sales_user_id = $${requesterParam})`
    );
  }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const result = await pool.query<AccountRequestRow>(
    `${ACCOUNT_REQUEST_SELECT} ${where} ORDER BY r.requested_at DESC, r.id LIMIT 200`,
    params
  );
  return result.rows.map(accountRequestDto);
}

export interface DecideAccountRequestInput {
  decision?: unknown;
  note?: unknown;
  stepUpToken?: unknown;
}

/**
 * Approves or rejects a customer account-opening request.
 * Approve consumes a `CUSTOMER_APPROVE` step-up inside the transaction, creates
 * the customer user with a one-time temporary password (never persisted in
 * plaintext), links the request and enqueues notifications. Reject requires a
 * decision note and can be resubmitted later.
 */
export async function decideAccountRequest(
  pool: DbPool,
  auth: AuthContext,
  config: AuthConfig,
  requestId: string,
  input: DecideAccountRequestInput,
  options: { meta?: ServiceAuditMeta } = {}
): Promise<
  | {
      request: AccountRequestDto;
      account: { id: string; username: string; accountLetter: string };
      temporaryPassword: string;
    }
  | { request: AccountRequestDto }
> {
  if (input.decision !== 'approve' && input.decision !== 'reject') {
    throw new HttpError(400, 'invalid_request', 'decision must be approve or reject.');
  }
  const decision = input.decision;
  const note = typeof input.note === 'string' ? input.note.trim().slice(0, 1000) : '';
  if (decision === 'reject' && !note) {
    throw new HttpError(400, 'invalid_request', 'A decision note is required when rejecting a request.');
  }
  if (decision === 'approve') {
    // Hash outside the transaction; scrypt is intentionally slow.
  }
  const temporaryPassword = decision === 'approve' ? generateInitialPassword() : '';
  const passwordHash = decision === 'approve' ? await hashPassword(temporaryPassword) : '';

  return withTransaction(pool, async client => {
    let challengeId: string | null = null;
    if (decision === 'approve') {
      const challenge = await consumeStepUpInTransaction(
        client,
        auth,
        config.securityEncryptionKey,
        {
          action: STEP_UP_ACTIONS.CUSTOMER_APPROVE,
          target: buildStepUpTarget('customer_account_request', requestId),
          params: { decision: 'approve' },
          token:
            typeof input.stepUpToken === 'string' && input.stepUpToken.trim()
              ? input.stepUpToken
              : undefined,
        }
      );
      challengeId = challenge.challengeId;
    }
    const requestResult = await client.query<AccountRequestRow & { account_letter: string; company_id: string; requested_by_user_id: string; status: string }>(
      `SELECT r.*, c.customer_code AS company_code, c.short_name AS company_name
         FROM customer_account_requests r
         JOIN customer_companies c ON c.id = r.company_id
        WHERE r.id = $1
        FOR UPDATE OF r`,
      [requestId]
    );
    const request = requestResult.rows[0];
    if (!request) throw new HttpError(404, 'request_not_found', 'Account request not found.');
    if (request.status !== 'PENDING') {
      throw new HttpError(409, 'request_not_pending', 'Only a pending request can be decided.');
    }
    if (decision === 'reject') {
      await client.query(
        `UPDATE customer_account_requests
            SET status = 'REJECTED', decided_by_user_id = $2, decided_by_label = $3,
                decided_at = now(), decision_note = $4, updated_at = now()
          WHERE id = $1`,
        [requestId, auth.user.id, auth.user.username, note]
      );
      await writeSecurityAudit(client, {
        ...auditActor(auth),
        action: 'CUSTOMER_ACCOUNT_REJECTED',
        targetType: 'customer_account_request',
        targetId: requestId,
        reason: note,
        requestId: options.meta?.requestId ?? null,
        ipHash: options.meta?.ipHash ?? null,
        userAgentHash: options.meta?.userAgentHash ?? null,
        details: { companyId: request.company_id, accountLetter: request.account_letter },
      });
      await enqueueSecurityOutbox(client, {
        eventType: 'CUSTOMER_ACCOUNT_REJECTED',
        aggregateType: 'customer_account_request',
        aggregateId: requestId,
        companyId: request.company_id,
        dedupeSeed: `account-rejected:${requestId}`,
        data: { customerName: request.company_name },
        recipients: {
          internalUserIds: [request.requested_by_user_id],
          currentSales: true,
        },
      });
      const updated = await client.query<AccountRequestRow>(
        `SELECT r.*, c.customer_code AS company_code, c.short_name AS company_name
           FROM customer_account_requests r JOIN customer_companies c ON c.id = r.company_id
          WHERE r.id = $1`,
        [requestId]
      );
      return { request: accountRequestDto(updated.rows[0]) };
    }

    // Approve: create the login account atomically.
    const company = await client.query<{ id: string; customer_code: string; short_name: string; status: string }>(
      'SELECT id, customer_code, short_name, status FROM customer_companies WHERE id = $1 FOR UPDATE',
      [request.company_id]
    );
    const companyRow = company.rows[0];
    if (!companyRow) throw new HttpError(404, 'company_not_found', 'Company not found.');
    if (companyRow.status !== 'active') {
      throw new HttpError(409, 'company_inactive', 'The customer company is not active.');
    }
    const letter = request.account_letter;
    const taken = await client.query(
      'SELECT 1 FROM customer_users WHERE company_id = $1 AND account_letter = $2',
      [companyRow.id, letter]
    );
    if (taken.rowCount) {
      throw new HttpError(409, 'account_letter_taken', 'That account letter is already in use.');
    }
    const existingAccounts = await client.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM customer_users WHERE company_id = $1',
      [companyRow.id]
    );
    const isPrimary = Number(existingAccounts.rows[0]?.n ?? 0) === 0;
    const username = deriveCustomerUsername(companyRow.customer_code, letter);
    const customerUserId = randomUUID();
    await client.query(
      `INSERT INTO customer_users
        (id, company_id, username, account_letter, password_hash, must_change_password,
         status, account_request_id, is_primary_contact, created_by_user_id, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, true, 'active', $6, $7, $8, now(), now())`,
      [customerUserId, companyRow.id, username, letter, passwordHash, requestId, isPrimary, auth.user.id]
    );
    await client.query(
      `UPDATE customer_account_requests
          SET status = 'APPROVED', decided_by_user_id = $2, decided_by_label = $3,
              decided_at = now(), decision_note = $4, resulting_customer_user_id = $5,
              credential_issued_at = now(), updated_at = now()
        WHERE id = $1`,
      [requestId, auth.user.id, auth.user.username, note || null, customerUserId]
    );
    await writeSecurityAudit(client, {
      ...auditActor(auth),
      action: 'CUSTOMER_ACCOUNT_APPROVED',
      targetType: 'customer_account_request',
      targetId: requestId,
      reason: note || null,
      stepUpChallengeId: challengeId,
      requestId: options.meta?.requestId ?? null,
      ipHash: options.meta?.ipHash ?? null,
      userAgentHash: options.meta?.userAgentHash ?? null,
      details: {
        companyId: companyRow.id,
        accountLetter: letter,
        username,
        customerUserId,
        temporaryPasswordShownOnce: true,
      },
    });
    await enqueueSecurityOutbox(client, {
      eventType: 'CUSTOMER_ACCOUNT_APPROVED',
      aggregateType: 'customer_account_request',
      aggregateId: requestId,
      companyId: companyRow.id,
      dedupeSeed: `account-approved:${requestId}`,
      data: { customerName: companyRow.short_name },
      recipients: {
        internalUserIds: [request.requested_by_user_id],
        currentSales: true,
      },
    });
    const updated = await client.query<AccountRequestRow>(
      `SELECT r.*, c.customer_code AS company_code, c.short_name AS company_name
         FROM customer_account_requests r JOIN customer_companies c ON c.id = r.company_id
        WHERE r.id = $1`,
      [requestId]
    );
    return {
      request: accountRequestDto(updated.rows[0]),
      account: { id: customerUserId, username, accountLetter: letter },
      temporaryPassword,
    };
  });
}

export interface SalesAssignmentHistoryDto {
  id: string;
  previousSalesUserId: string | null;
  previousSalesName: string | null;
  newSalesUserId: string | null;
  newSalesName: string | null;
  changedByUserId: string;
  changedByLabel: string;
  reason: string;
  createdAt: string;
}

export async function listSalesAssignmentHistory(
  pool: DbPool,
  companyId: string
): Promise<SalesAssignmentHistoryDto[]> {
  const company = await pool.query('SELECT 1 FROM customer_companies WHERE id = $1', [companyId]);
  if (!company.rowCount) throw new HttpError(404, 'company_not_found', 'Company not found.');
  const result = await pool.query<{
    id: string;
    previous_sales_user_id: string | null;
    previous_sales_name: string | null;
    new_sales_user_id: string | null;
    new_sales_name: string | null;
    changed_by_user_id: string;
    changed_by_label: string;
    reason: string;
    created_at: Date;
  }>(
    `SELECT h.id, h.previous_sales_user_id, prev.name AS previous_sales_name,
            h.new_sales_user_id, next.name AS new_sales_name,
            h.changed_by_user_id, h.changed_by_label, h.reason, h.created_at
       FROM sales_assignment_history h
       LEFT JOIN internal_users prev ON prev.id = h.previous_sales_user_id
       LEFT JOIN internal_users next ON next.id = h.new_sales_user_id
      WHERE h.company_id = $1
      ORDER BY h.created_at DESC, h.id
      LIMIT 200`,
    [companyId]
  );
  return result.rows.map(row => ({
    id: row.id,
    previousSalesUserId: row.previous_sales_user_id,
    previousSalesName: row.previous_sales_name,
    newSalesUserId: row.new_sales_user_id,
    newSalesName: row.new_sales_name,
    changedByUserId: row.changed_by_user_id,
    changedByLabel: row.changed_by_label,
    reason: row.reason,
    createdAt: new Date(row.created_at).toISOString(),
  }));
}
