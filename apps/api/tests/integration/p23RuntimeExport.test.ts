import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import pagePath from 'node:path';
import type { Express } from 'express';
import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { hashPassword } from '../../src/auth/password.js';
import type { AuthConfig } from '../../src/auth/types.js';
import { createPool } from '../../src/db/pool.js';
import { provisionRuntimeRole } from '../../src/db/provision-runtime-role.js';
import { checkReadiness } from '../../src/db/readiness.js';
import { runMigrations } from '../../src/db/migrate.js';
import { assertSafeTestDatabase } from '../support/testDatabaseSafety.js';
import {
  TEST_SECURITY_KEY,
  ensureInternalMfaEnrollment,
  prepareInternalSecondFactor,
} from '../support/internalMfa.js';

/**
 * P23 export runtime-role verification + finance runtime cross-checks (RC1).
 *
 * The QA browser run found the P23 export 500: under the least-privilege
 * runtime role the completion UPDATE touched `report_exports.params`, which the
 * runtime role is intentionally NOT allowed to UPDATE (see
 * `provision-runtime-role.ts` column grants). The fix derives the file name
 * deterministically from report_type/format/id and never mutates params.
 *
 * This suite proves the fix with the REAL provisioned runtime role — not the
 * owner account:
 *   - the whole HTTP app runs on a runtime pool created by
 *     `provisionRuntimeRole`; `report_exports` rows are only written through
 *     the API under that role;
 *   - CSV/XLSX create -> complete -> list -> detail -> download -> expiry ->
 *     cross-user/scope/ownership, deterministic fileName, legacy params.fileName
 *     compatibility and an explicit column-level UPDATE privilege matrix;
 *   - a runtime-role smoke of the P18–P23 finance write paths (receipts, fee,
 *     settlement, overpay refund, review/freeze, settlement reversal, receipt
 *     reversal, offline purchase) plus the DB release guards and the P11 proxy
 *     boundary so owner-only assumptions in `finance.test.ts` are surfaced.
 *
 * `ensureInternalMfaEnrollment` / `prepareInternalSecondFactor` use the owner
 * pool ONLY to seed fixtures and simulate the next TOTP step; every login,
 * step-up issuance/consumption and business write goes through the runtime app.
 */

const { Client, Pool } = pg;
const safeDatabase = process.env.TEST_DATABASE_URL
  ? assertSafeTestDatabase(process.env.TEST_DATABASE_URL)
  : null;
const describeDb = safeDatabase ? describe : describe.skip;
const databaseUrl = () => safeDatabase!.databaseUrl;

const PASSWORD = 'TestPass123!Strong';
const ADMIN_EMAIL = 'rt.admin@example.test';
const MANAGER_EMAIL = 'rt.manager@example.test';
const SALES1_EMAIL = 'rt.sales1@example.test';
const SALES2_EMAIL = 'rt.sales2@example.test';
const CUSTOMER_A_USERNAME = 'AK000301A';
const CUSTOMER_B_USERNAME = 'AK000302A';

const config: AuthConfig = {
  cookieSecure: false,
  customerSessionIdleHours: 24,
  customerSessionAbsoluteDays: 30,
  internalSessionIdleHours: 0.5,
  internalSessionAbsoluteHours: 12,
  loginMaxAttempts: 20,
  loginWindowMinutes: 15,
  loginLockMinutes: 15,
  trustProxy: false,
  orderNumberTimeZone: 'UTC',
  securityEncryptionKey: TEST_SECURITY_KEY,
};

type TestAgent = ReturnType<typeof request.agent>;

let ownerPool: pg.Pool;
let runtimePool: pg.Pool;
let app: Express;
let mediaRoot = '';
let runtimeRole = '';
const runtimePassword = `RtPass_${randomBytes(18).toString('base64url')}`;

let adminId = '';
let managerId = '';
let sales1Id = '';
let sales2Id = '';
let companyAId = '';
let companyBId = '';
let companyCId = '';
let customerAId = '';
let customerBId = '';
let customerCId = '';
let bank1Id = '';
let bank2Id = '';
let silverTierId = '';
let goldTierId = '';

let o1 = '';
let o1ReservationId = '';
let o2 = '';
let o3 = '';
let o4 = '';
let o5 = '';
let o6 = '';
let o7 = '';
let o7ReservationId = '';
let o8 = '';
let o8ReservationId = '';
let o9 = '';
let o9ReservationId = '';
let lockedFx: { orderId: string; reservationId: string; skuId: string; warehouseId: string } | null = null;

interface LoggedIn {
  agent: TestAgent;
  csrfToken: string;
  userId: string;
}
let admin: LoggedIn;
let manager: LoggedIn;
let sales1: LoggedIn;
let sales2: LoggedIn;
let customerA: LoggedIn;
let customerB: LoggedIn;

async function resetSchema(): Promise<void> {
  const client = new Client({ connectionString: databaseUrl() });
  await client.connect();
  await client.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await client.end();
}

async function createInternal(name: string, email: string, roles: string[]): Promise<string> {
  const id = randomUUID();
  await ownerPool.query(
    `INSERT INTO internal_users (id, name, email, password_hash, must_change_password, status)
     VALUES ($1, $2, $3, $4, false, 'active')`,
    [id, name, email.toLowerCase(), await hashPassword(PASSWORD)]
  );
  for (const role of roles) {
    await ownerPool.query(
      'INSERT INTO internal_user_roles (internal_user_id, role_id) VALUES ($1, $2)',
      [id, role]
    );
  }
  await ensureInternalMfaEnrollment(ownerPool, id, email);
  return id;
}

async function grant(userId: string, permissions: string[]): Promise<void> {
  for (const permission of permissions) {
    await ownerPool.query(
      `INSERT INTO internal_user_permissions (internal_user_id, permission_id)
       VALUES ($1, $2) ON CONFLICT DO NOTHING`,
      [userId, permission]
    );
  }
}

async function createCompany(options: {
  code: string;
  name: string;
  salesUserId: string;
  username: string;
}): Promise<{ companyId: string; userId: string }> {
  const companyId = randomUUID();
  const userId = randomUUID();
  await ownerPool.query(
    `INSERT INTO customer_companies (id, customer_code, short_name, country_alpha3, assigned_sales_user_id, status)
     VALUES ($1, $2, $3, 'USA', $4, 'active')`,
    [companyId, options.code, options.name, options.salesUserId]
  );
  await ownerPool.query(
    `INSERT INTO customer_users
      (id, company_id, username, account_letter, password_hash, must_change_password, status)
     VALUES ($1, $2, $3, 'A', $4, false, 'active')`,
    [userId, companyId, options.username, await hashPassword(PASSWORD)]
  );
  return { companyId, userId };
}

async function createConfirmedOrder(options: {
  orderNo: string;
  companyId: string;
  customerUserId: string;
  salesUserId: string;
  totalCents: number;
}): Promise<{ orderId: string; reservationId: string }> {
  const orderId = randomUUID();
  const reservationId = randomUUID();
  await ownerPool.query(
    `INSERT INTO orders
      (id, order_no, company_id, submitted_by_user_id, assigned_sales_user_id, status,
       revision, shipping_method, destination_country_alpha3, expected_ship_date,
       shipping_requirements, pricing_mode, pricing_version, is_reference_quote,
       reference_total_cents, submitted_at, created_at, updated_at, confirmed_at,
       first_confirmed_at, final_total_cents, inventory_state, fulfillment_state,
       financial_state, risk_state)
     VALUES ($1, $2, $3, $4, $5, 'CONFIRMED', 1, 'Sea', 'USA', '2026-12-30',
             '', 'v1_engine', 'v1-test', false, $6, now(), now(), now(), now(),
             now(), $6, 'RESERVED', 'NOT_STARTED', 'UNPAID', 'NORMAL')`,
    [orderId, options.orderNo, options.companyId, options.customerUserId, options.salesUserId, options.totalCents]
  );
  await ownerPool.query(
    `INSERT INTO order_reservations
      (id, order_id, company_id, status, reservation_version, confirmed_at, expires_at, hard_deadline_at, total_extension_hours)
     VALUES ($1, $2, $3, 'ACTIVE', 1, now(), now() + interval '72 hours', now() + interval '312 hours', 0)`,
    [reservationId, orderId, options.companyId]
  );
  return { orderId, reservationId };
}

// ---------------------------------------------------------------------------
// HTTP helpers (all requests go through the runtime-role app)
// ---------------------------------------------------------------------------

async function csrfFor(agent: TestAgent): Promise<string> {
  const response = await agent.get('/api/auth/csrf');
  expect(response.status, JSON.stringify(response.body)).toBe(200);
  return response.body.csrfToken as string;
}

async function loginInternal(email: string): Promise<LoggedIn> {
  const agent = request.agent(app);
  const csrfToken = await csrfFor(agent);
  const totpCode = await prepareInternalSecondFactor(ownerPool, email);
  const response = await agent
    .post('/api/auth/login')
    .set('X-CSRF-Token', csrfToken)
    .send({ username: email, password: PASSWORD, totpCode });
  expect(response.status, JSON.stringify(response.body)).toBe(200);
  const session = await agent.get('/api/auth/session');
  return { agent, csrfToken, userId: session.body?.user?.id ?? '' };
}

async function loginCustomer(username: string): Promise<LoggedIn> {
  const agent = request.agent(app);
  const csrfToken = await csrfFor(agent);
  const response = await agent
    .post('/api/auth/login')
    .set('X-CSRF-Token', csrfToken)
    .send({ username, password: PASSWORD });
  expect(response.status, JSON.stringify(response.body)).toBe(200);
  const session = await agent.get('/api/auth/session');
  return { agent, csrfToken, userId: session.body?.user?.id ?? '' };
}

function post(
  who: LoggedIn,
  path: string,
  body: Record<string, unknown>,
  headers: Record<string, string> = {}
): request.Test {
  let req = who.agent.post(path).set('X-CSRF-Token', who.csrfToken);
  for (const [key, value] of Object.entries(headers)) req = req.set(key, value);
  return req.send(body);
}

function get(who: LoggedIn, path: string): request.Test {
  return who.agent.get(path);
}

function download(who: LoggedIn, path: string): request.Test {
  return who.agent
    .get(path)
    .buffer(true)
    .parse((res, callback) => {
      const chunks: Buffer[] = [];
      (res as unknown as NodeJS.ReadableStream).on('data', (chunk: Buffer) => chunks.push(Buffer.from(chunk)));
      (res as unknown as NodeJS.ReadableStream).on('end', () => callback(null, Buffer.concat(chunks)));
      (res as unknown as NodeJS.ReadableStream).on('error', (error: Error) => callback(error, Buffer.concat(chunks)));
    });
}

async function uploadVoucher(who: LoggedIn): Promise<{
  storageKey: string;
  mimeType: string;
  byteSize: number;
  sha256: string;
}> {
  const pdf = Buffer.from(`%PDF-1.4\n% runtime voucher ${randomUUID()}\n%%EOF\n`, 'latin1');
  const response = await who.agent
    .post('/api/admin/finance/vouchers')
    .set('X-CSRF-Token', who.csrfToken)
    .set('Content-Type', 'application/pdf')
    .send(pdf);
  expect(response.status, JSON.stringify(response.body)).toBe(201);
  return response.body.voucher;
}

async function stepUp(
  who: LoggedIn,
  email: string,
  action: string,
  target: string,
  params: unknown
): Promise<string> {
  const totpCode = await prepareInternalSecondFactor(ownerPool, email);
  const response = await post(who, '/api/auth/step-up', {
    password: PASSWORD,
    action,
    target,
    params,
    totpCode,
  });
  expect(response.status, JSON.stringify(response.body)).toBe(200);
  return response.body.stepUpToken as string;
}

async function createReceipt(
  who: LoggedIn,
  input: {
    orderId: string;
    bankReference: string;
    amountCents: number;
    key: string;
    goodsAmountCents?: number;
    overpaymentCents?: number;
    bankAccountId?: string;
  }
): Promise<request.Response> {
  const voucher = await uploadVoucher(admin);
  const body: Record<string, unknown> = {
    orderId: input.orderId,
    bankAccountId: input.bankAccountId ?? bank1Id,
    bankReference: input.bankReference,
    payerName: 'Runtime Finance Customer',
    amountCents: input.amountCents,
    receivedAt: new Date().toISOString(),
    voucher,
    idempotencyKey: input.key,
  };
  if (input.goodsAmountCents !== undefined || input.overpaymentCents !== undefined) {
    body.allocation = {
      goodsAmountCents: input.goodsAmountCents ?? 0,
      overpaymentCents: input.overpaymentCents ?? 0,
    };
  }
  return post(who, '/api/admin/finance/receipts', body);
}

async function settle(who: LoggedIn, orderId: string, key: string): Promise<request.Response> {
  return post(who, `/api/admin/finance/orders/${orderId}/settle`, { idempotencyKey: key });
}

async function requestRefund(
  who: LoggedIn,
  input: { orderId: string; refundKind: 'GOODS' | 'OVERPAYMENT'; amountCents: number; reason: string; key: string }
): Promise<request.Response> {
  return post(who, '/api/admin/finance/refunds', {
    orderId: input.orderId,
    refundKind: input.refundKind,
    amountCents: input.amountCents,
    reason: input.reason,
    idempotencyKey: input.key,
  });
}

async function approveRefund(refundId: string, note?: string): Promise<request.Response> {
  const token = await stepUp(admin, ADMIN_EMAIL, 'REFUND_APPROVE', `refund:${refundId}`, { decision: 'approve' });
  return post(
    admin,
    `/api/admin/finance/refunds/${refundId}/decision`,
    { decision: 'APPROVE', note, idempotencyKey: `rt-approve-${refundId}` },
    { 'X-Step-Up-Token': token }
  );
}

async function executeRefund(
  refundId: string,
  input: { amountCents: number; bankReference: string; key: string }
): Promise<request.Response> {
  const voucher = await uploadVoucher(admin);
  const token = await stepUp(admin, ADMIN_EMAIL, 'REFUND_EXECUTE', `refund:${refundId}`, {
    amountCents: input.amountCents,
  });
  return post(
    admin,
    `/api/admin/finance/refunds/${refundId}/executions`,
    {
      bankAccountId: bank2Id,
      bankReference: input.bankReference,
      paidAt: new Date().toISOString(),
      voucher,
      amountCents: input.amountCents,
      idempotencyKey: input.key,
    },
    { 'X-Step-Up-Token': token }
  );
}

async function dbOne<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T> {
  const result = await ownerPool.query(sql, params);
  return result.rows[0] as T;
}

async function dbAll<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  const result = await ownerPool.query(sql, params);
  return result.rows as T[];
}

function deterministicFileName(reportType: string, format: string, id: string): string {
  return `finance-${reportType.toLowerCase().replace(/_/g, '-')}-${id.slice(0, 8)}.${format === 'CSV' ? 'csv' : 'xlsx'}`;
}

/** Approved+executed release-request row used only to reach the DB release guards. */
async function seedReleaseRequest(orderId: string, companyId: string): Promise<string> {
  const id = randomUUID();
  await ownerPool.query(
    `INSERT INTO order_release_requests
      (id, order_id, company_id, requested_by_user_id, requested_by_label, reason,
       payment_verification, shipment_verification, verification_note,
       verified_by_user_id, verified_at, expected_reservation_version, status,
       decided_by_user_id, decided_by_label, decided_at, executed_at)
     VALUES ($1, $2, $3, $4, 'runtime guard probe', 'runtime guard probe', 'unpaid',
             'not_shipped', 'runtime guard probe', $4, now(), 1, 'APPROVED', $4,
             'runtime guard probe', now(), now())`,
    [id, orderId, companyId, adminId]
  );
  return id;
}

async function callReleaseFn(
  reservationId: string,
  orderId: string,
  releaseRequestId: string
): Promise<{ ok: boolean; error: string }> {
  try {
    await runtimePool.query(
      `SELECT * FROM aoking_release_inventory($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [reservationId, orderId, releaseRequestId, randomUUID(), randomUUID(), 10, 1, 10, adminId]
    );
    return { ok: true, error: '' };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/** Seeds a settled/fulfilment-locked order with a real reservation line + stock. */
async function seedLockedFulfilmentOrder(): Promise<{ orderId: string; reservationId: string; skuId: string; warehouseId: string }> {
  const orderId = randomUUID();
  const reservationId = randomUUID();
  const productId = randomUUID();
  const skuId = randomUUID();
  const warehouseId = randomUUID();
  const orderItemId = randomUUID();
  const planId = randomUUID();
  const planLineId = randomUUID();
  const reservationLineId = randomUUID();
  const settlementId = randomUUID();
  await ownerPool.query(
    `INSERT INTO products (id, brand_id, product_code, title, title_en, category)
     VALUES ($1, 'brand-aoking', $2, 'Runtime Guard Product', 'Runtime Guard Product', 'test')`,
    [productId, `RT-P-${orderId.slice(0, 8)}`]
  );
  await ownerPool.query(
    `INSERT INTO product_skus (id, product_id, sku_code, color_name, color_name_en, color_hex, base_price_cents)
     VALUES ($1, $2, $3, 'Black', 'Black', '#111111', 10000)`,
    [skuId, productId, `RT-S-${orderId.slice(0, 8)}`]
  );
  await ownerPool.query(
    `INSERT INTO warehouses (id, code, name, name_en) VALUES ($1, $2, 'Runtime Guard WH', 'Runtime Guard WH')`,
    [warehouseId, `RT-WH-${orderId.slice(0, 8).toUpperCase()}`]
  );
  await ownerPool.query(
    `INSERT INTO inventory_balances (sku_id, warehouse_id, on_hand, reserved, unsellable, version)
     VALUES ($1, $2, 100, 20, 0, 1)`,
    [skuId, warehouseId]
  );
  // Unique order number per fixture call.
  const uniqueNo = `OD-261216-${String(5000 + Math.floor(Math.random() * 4000)).padStart(4, '0')}`;
  await ownerPool.query(
    `INSERT INTO orders
      (id, order_no, company_id, submitted_by_user_id, assigned_sales_user_id, status,
       revision, shipping_method, destination_country_alpha3, expected_ship_date,
       pricing_mode, pricing_version, is_reference_quote, reference_total_cents,
       final_total_cents, submitted_at, created_at, updated_at, confirmed_at,
       financial_state, risk_state, inventory_state, fulfillment_state, promised_ship_date)
     VALUES ($1, $2, $3, $4, $5, 'CONFIRMED', 1, 'Air', 'USA', current_date + 7,
             'base_reference', 'v1', true, 200000, 200000, now(), now(), now(), now(),
             'SETTLED', 'NORMAL', 'FULFILLMENT_LOCKED', 'READY', current_date + 5)`,
    [orderId, uniqueNo, companyCId, customerCId, sales1Id]
  );
  await ownerPool.query(
    `INSERT INTO order_items
      (id, order_id, line_number, sku_id, product_id, brand_id, product_code, product_title,
       product_title_en, sku_code, color_name, color_name_en, color_hex, quantity,
       base_unit_price_cents, reference_unit_price_cents, line_reference_cents,
       price_source, pricing_version)
     VALUES ($1, $2, 1, $3, $4, 'brand-aoking', $5, 'Runtime Guard Product', 'Runtime Guard Product',
             $6, 'Black', 'Black', '#111111', 20, 10000, 10000, 200000, 'base_price', 'v1')`,
    [orderItemId, orderId, skuId, productId, `RT-P-${orderId.slice(0, 8)}`, `RT-S-${orderId.slice(0, 8)}`]
  );
  await ownerPool.query(
    `INSERT INTO order_plans
      (id, order_id, plan_version, status, created_by_user_id, created_by_label,
       plan_digest, price_fingerprint, price_epoch, requires_price_approval, quantity_total, total_cents)
     VALUES ($1, $2, 1, 'CONFIRMED', $3, 'Runtime Admin', $4, $5, 0, false, 20, 200000)`,
    [planId, orderId, adminId, 'c'.repeat(64), 'd'.repeat(64)]
  );
  await ownerPool.query(
    `INSERT INTO order_plan_lines
      (id, plan_id, line_number, order_item_id, sku_id, product_id, brand_id, product_code,
       product_title, product_title_en, sku_code, color_name, color_name_en, color_hex,
       quantity, reference_unit_price_cents, unit_price_cents, line_total_cents, price_changed)
     VALUES ($1, $2, 1, $3, $4, $5, 'brand-aoking', $6, 'Runtime Guard Product', 'Runtime Guard Product',
             $7, 'Black', 'Black', '#111111', 20, 10000, 10000, 200000, false)`,
    [planLineId, planId, orderItemId, skuId, productId, `RT-P-${orderId.slice(0, 8)}`, `RT-S-${orderId.slice(0, 8)}`]
  );
  await ownerPool.query(
    `INSERT INTO order_final_lines
      (id, order_id, line_number, sku_id, product_id, brand_id, product_code, product_title,
       product_title_en, sku_code, color_name, color_name_en, color_hex, quantity,
       reference_unit_price_cents, unit_price_cents, line_total_cents, price_changed)
     VALUES ($1, $2, 1, $3, $4, 'brand-aoking', $5, 'Runtime Guard Product', 'Runtime Guard Product',
             $6, 'Black', 'Black', '#111111', 20, 10000, 10000, 200000, false)`,
    [randomUUID(), orderId, skuId, productId, `RT-P-${orderId.slice(0, 8)}`, `RT-S-${orderId.slice(0, 8)}`]
  );
  await ownerPool.query(
    `INSERT INTO order_settlements
      (id, order_id, company_id, settlement_seq, order_total_cents, goods_cash_cents,
       approved_fee_cents, total_covered_cents, overpayment_pending_cents, status,
       settled_by_user_id, settled_by_label)
     VALUES ($1, $2, $3, 1, 200000, 200000, 0, 200000, 0, 'ACTIVE', $4, 'Runtime Admin')`,
    [settlementId, orderId, companyCId, adminId]
  );
  await ownerPool.query(
    `INSERT INTO order_reservations
      (id, order_id, company_id, status, reservation_version, confirmed_at, expires_at,
       hard_deadline_at, fulfillment_locked_at, fulfillment_lock_settlement_id)
     VALUES ($1, $2, $3, 'ACTIVE', 1, now(), now() + interval '72 hours',
             now() + interval '312 hours', now(), $4)`,
    [reservationId, orderId, companyCId, settlementId]
  );
  await ownerPool.query(
    `INSERT INTO order_reservation_lines
      (id, reservation_id, order_id, plan_line_id, line_number, sku_id, product_code,
       sku_code, warehouse_id, warehouse_code, quantity, unit_price_cents, line_total_cents)
     VALUES ($1, $2, $3, $4, 1, $5, $6, $7, $8, $9, 20, 10000, 200000)`,
    [
      reservationLineId,
      reservationId,
      orderId,
      planLineId,
      skuId,
      `RT-P-${orderId.slice(0, 8)}`,
      `RT-S-${orderId.slice(0, 8)}`,
      warehouseId,
      `RT-WH-${orderId.slice(0, 8).toUpperCase()}`,
    ]
  );
  return { orderId, reservationId, skuId, warehouseId };
}

// ---------------------------------------------------------------------------
// Suite
// ---------------------------------------------------------------------------

describeDb('P23 runtime-role export verification + finance runtime cross-checks', () => {
  beforeAll(async () => {
    if (!safeDatabase) return;
    await resetSchema();
    await runMigrations(databaseUrl());
    ownerPool = createPool(databaseUrl());
    mediaRoot = await mkdtemp(pagePath.join(tmpdir(), 'aoking-p23-runtime-'));

    // Real least-privilege runtime role (same SQL path as production startup).
    runtimeRole = `fin_rt_${process.pid}_${Date.now().toString(36)}`.slice(0, 60);
    await provisionRuntimeRole({
      adminDatabaseUrl: databaseUrl(),
      runtimeUser: runtimeRole,
      runtimePassword,
    });
    const runtimeUrl = new URL(databaseUrl());
    runtimeUrl.username = runtimeRole;
    runtimeUrl.password = encodeURIComponent(runtimePassword);
    runtimePool = createPool(runtimeUrl.toString());
    app = createApp({
      checkReadiness: () => checkReadiness(runtimePool),
      auth: { pool: runtimePool, config },
      mediaRoot,
    });

    adminId = await createInternal('Runtime Finance Admin', ADMIN_EMAIL, ['admin']);
    managerId = await createInternal('Runtime Finance Manager', MANAGER_EMAIL, ['business_admin']);
    sales1Id = await createInternal('Runtime Finance Sales One', SALES1_EMAIL, ['sales']);
    sales2Id = await createInternal('Runtime Finance Sales Two', SALES2_EMAIL, ['sales']);
    // Independent grants for sales1 (R02-Q07): finance read/export/receipt/reconcile.
    await grant(sales1Id, [
      'finance.read',
      'finance.export',
      'finance.receipt.write',
      'finance.reconcile',
      'finance.refund.request',
    ]);

    const a = await createCompany({ code: 'C000301', name: 'Runtime Company A', salesUserId: sales1Id, username: CUSTOMER_A_USERNAME });
    companyAId = a.companyId;
    customerAId = a.userId;
    const b = await createCompany({ code: 'C000302', name: 'Runtime Company B', salesUserId: sales2Id, username: CUSTOMER_B_USERNAME });
    companyBId = b.companyId;
    customerBId = b.userId;
    const c = await createCompany({ code: 'C000303', name: 'Runtime Company C', salesUserId: sales1Id, username: 'AK000303A' });
    companyCId = c.companyId;
    customerCId = c.userId;

    await ownerPool.query(
      `INSERT INTO customer_tiers (id, code, name, name_en, discount_bp, min_purchase_cents, active, sort_order)
       VALUES ($1, 'rt-starter', 'Starter', 'Starter', 0, 0, true, 0),
              ($2, 'rt-silver', 'Silver', 'Silver', 500, 500000, true, 1),
              ($3, 'rt-gold', 'Gold', 'Gold', 1000, 2000000, true, 2)`,
      [randomUUID(), (silverTierId = randomUUID()), (goldTierId = randomUUID())]
    );

    admin = await loginInternal(ADMIN_EMAIL);
    manager = await loginInternal(MANAGER_EMAIL);
    sales1 = await loginInternal(SALES1_EMAIL);
    sales2 = await loginInternal(SALES2_EMAIL);
    customerA = await loginCustomer(CUSTOMER_A_USERNAME);
    customerB = await loginCustomer(CUSTOMER_B_USERNAME);

    // Bank accounts through the runtime API (also proves finance_bank_accounts grants).
    const bankOne = await post(admin, '/api/admin/finance/bank-accounts', {
      code: 'RT-BANK-US1',
      displayName: 'Runtime USD Receiving 1',
      bankName: 'Runtime Test Bank',
      accountLast4: '4321',
      idempotencyKey: 'rt-setup-bank-1',
    });
    expect(bankOne.status, JSON.stringify(bankOne.body)).toBe(201);
    bank1Id = bankOne.body.bankAccount.id;
    const bankTwo = await post(admin, '/api/admin/finance/bank-accounts', {
      code: 'RT-BANK-US2',
      displayName: 'Runtime USD Receiving 2',
      bankName: 'Runtime Test Bank',
      accountLast4: '9876',
      idempotencyKey: 'rt-setup-bank-2',
    });
    expect(bankTwo.status, JSON.stringify(bankTwo.body)).toBe(201);
    bank2Id = bankTwo.body.bankAccount.id;
    // Bank account update under runtime: only the granted column set is touched.
    const patched = await admin.agent
      .patch(`/api/admin/finance/bank-accounts/${bank2Id}`)
      .set('X-CSRF-Token', admin.csrfToken)
      .send({ displayName: 'Runtime USD Receiving 2 (updated)', idempotencyKey: 'rt-setup-bank-2-patch' });
    expect(patched.status, JSON.stringify(patched.body)).toBe(200);
    expect(patched.body.bankAccount.displayName).toBe('Runtime USD Receiving 2 (updated)');

    // Confirmed orders + reservations (fixtures seeded by the owner account).
    const a1 = await createConfirmedOrder({ orderNo: 'OD-261216-0001', companyId: companyAId, customerUserId: customerAId, salesUserId: sales1Id, totalCents: 1_000_000 });
    o1 = a1.orderId;
    o1ReservationId = a1.reservationId;
    o2 = (await createConfirmedOrder({ orderNo: 'OD-261216-0002', companyId: companyAId, customerUserId: customerAId, salesUserId: sales1Id, totalCents: 1_000_000 })).orderId;
    o3 = (await createConfirmedOrder({ orderNo: 'OD-261216-0003', companyId: companyAId, customerUserId: customerAId, salesUserId: sales1Id, totalCents: 1_000_000 })).orderId;
    o4 = (await createConfirmedOrder({ orderNo: 'OD-261216-0004', companyId: companyAId, customerUserId: customerAId, salesUserId: sales1Id, totalCents: 1_000_000 })).orderId;
    o5 = (await createConfirmedOrder({ orderNo: 'OD-261216-0005', companyId: companyAId, customerUserId: customerAId, salesUserId: sales1Id, totalCents: 1_000_000 })).orderId;
    o6 = (await createConfirmedOrder({ orderNo: 'OD-261216-0006', companyId: companyBId, customerUserId: customerBId, salesUserId: sales2Id, totalCents: 500_000 })).orderId;
    const a7 = await createConfirmedOrder({ orderNo: 'OD-261216-0007', companyId: companyAId, customerUserId: customerAId, salesUserId: sales1Id, totalCents: 1_000_000 });
    o7 = a7.orderId;
    o7ReservationId = a7.reservationId;
    const a8 = await createConfirmedOrder({ orderNo: 'OD-261216-0008', companyId: companyAId, customerUserId: customerAId, salesUserId: sales1Id, totalCents: 1_000_000 });
    o8 = a8.orderId;
    o8ReservationId = a8.reservationId;
    const a9 = await createConfirmedOrder({ orderNo: 'OD-261216-0009', companyId: companyAId, customerUserId: customerAId, salesUserId: sales1Id, totalCents: 1_000_000 });
    o9 = a9.orderId;
    o9ReservationId = a9.reservationId;
  }, 180_000);

  afterAll(async () => {
    if (!safeDatabase) return;
    await runtimePool?.end().catch(() => {});
    await ownerPool?.query(`DROP OWNED BY "${runtimeRole}"`).catch(() => {});
    await ownerPool?.query(`DROP ROLE "${runtimeRole}"`).catch(() => {});
    await ownerPool?.end().catch(() => {});
    if (mediaRoot) await rm(mediaRoot, { recursive: true, force: true }).catch(() => {});
    const client = new Client({ connectionString: databaseUrl() });
    await client.connect();
    await client.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await client.end();
  }, 60_000);

  // =========================================================================
  // 1. Runtime app + runtime role sanity and P18–P23 write-path smoke
  // =========================================================================
  it('runs the full P18–P23 finance write chain under the provisioned runtime role (not the owner)', async () => {
    const identity = await runtimePool.query<{ current_user: string; session_user: string; super: boolean }>(
      `SELECT current_user, session_user, rolsuper AS super FROM pg_roles WHERE rolname = current_user`
    );
    expect(identity.rows[0]).toMatchObject({ current_user: runtimeRole, session_user: runtimeRole, super: false });
    const ownerName = new URL(databaseUrl()).username;
    expect(runtimeRole).not.toBe(ownerName);
    // The role cannot do DDL or update report_exports.params (guard rails intact).
    await expect(runtimePool.query('CREATE TABLE rt_should_fail (id int)')).rejects.toThrow(/permission denied/i);

    // --- o1: 6000 + 3975 + approved fee 25 -> SETTLED (AT19 under runtime) ---
    const r1 = await createReceipt(admin, { orderId: o1, bankReference: 'RT-AT19-1', amountCents: 600_000, key: 'rt-at19-receipt-1' });
    expect(r1.status, JSON.stringify(r1.body)).toBe(201);
    const r2 = await createReceipt(admin, { orderId: o1, bankReference: 'RT-AT19-2', amountCents: 397_500, key: 'rt-at19-receipt-2' });
    expect(r2.status, JSON.stringify(r2.body)).toBe(201);
    const feeReq = await post(admin, '/api/admin/finance/fee-approvals', {
      orderId: o1,
      amountCents: 2_500,
      reason: 'Runtime bank fee difference',
      bankReference: 'RT-FEE-1',
      idempotencyKey: 'rt-at19-fee-request',
    });
    expect(feeReq.status, JSON.stringify(feeReq.body)).toBe(201);
    const feeDecision = await post(manager, `/api/admin/finance/fee-approvals/${feeReq.body.feeApproval.id}/decision`, {
      decision: 'APPROVE',
      idempotencyKey: 'rt-at19-fee-approve',
    });
    expect(feeDecision.status, JSON.stringify(feeDecision.body)).toBe(200);
    const settled1 = await settle(admin, o1, 'rt-at19-settle');
    expect(settled1.status, JSON.stringify(settled1.body)).toBe(200);
    expect(settled1.body).toMatchObject({
      financialState: 'SETTLED',
      settlement: { goodsCashCents: 997_500, approvedFeeCents: 2_500, totalCoveredCents: 1_000_000 },
      ledgers: {
        purchase: { entryKind: 'ORDER_PURCHASE', amountCents: 1_000_000, salesUserId: sales1Id },
        performance: { entryKind: 'ORDER_NET_RECEIPT', amountCents: 997_500, salesUserId: sales1Id },
      },
    });
    expect((await dbOne<{ financial_state: string; inventory_state: string; fulfillment_state: string }>(
      'SELECT financial_state, inventory_state, fulfillment_state FROM orders WHERE id = $1', [o1]
    ))).toMatchObject({ financial_state: 'SETTLED', inventory_state: 'FULFILLMENT_LOCKED', fulfillment_state: 'READY' });
    expect((await dbOne<{ fulfillment_locked_at: Date | null }>(
      'SELECT fulfillment_locked_at FROM order_reservations WHERE order_id = $1', [o1]
    )).fulfillment_locked_at).not.toBeNull();
    // Idempotent replay under runtime (v1_action_idempotency SELECT/INSERT).
    const replaySettle = await settle(admin, o1, 'rt-at19-settle');
    expect(replaySettle.status).toBe(200);
    expect(replaySettle.body.idempotentReplay).toBe(true);
    expect(replaySettle.body.settlement.id).toBe(settled1.body.settlement.id);
    // Receipt voucher download under runtime (private file + audit INSERT).
    const voucherDl = await download(admin, `/api/admin/finance/receipts/${r1.body.receipt.id}/voucher`);
    expect(voucherDl.status, JSON.stringify(voucherDl.body)).toBe(200);
    expect((voucherDl.body as Buffer).subarray(0, 5).toString('latin1')).toBe('%PDF-');
    expect(voucherDl.headers['content-disposition']).toContain('attachment');

    // --- o2: 10200 -> settle -> overpay refund request/approve/execute -------
    const overReceipt = await createReceipt(admin, { orderId: o2, bankReference: 'RT-AT20-1', amountCents: 1_020_000, key: 'rt-at20-receipt' });
    expect(overReceipt.status, JSON.stringify(overReceipt.body)).toBe(201);
    expect(overReceipt.body.receipt.allocation).toMatchObject({ goodsAmountCents: 1_000_000, overpaymentCents: 20_000 });
    const settled2 = await settle(admin, o2, 'rt-at20-settle');
    expect(settled2.status, JSON.stringify(settled2.body)).toBe(200);
    expect(settled2.body.financialState).toBe('OVERPAID_PENDING_REFUND');
    const refund2 = await requestRefund(admin, {
      orderId: o2,
      refundKind: 'OVERPAYMENT',
      amountCents: 20_000,
      reason: 'Runtime overpayment refund',
      key: 'rt-at20-refund-request',
    });
    expect(refund2.status, JSON.stringify(refund2.body)).toBe(201);
    const refund2Id = refund2.body.refund.id as string;
    const approve2 = await approveRefund(refund2Id, 'Approved under runtime');
    expect(approve2.status, JSON.stringify(approve2.body)).toBe(200);
    expect(approve2.body.financialState).toBe('REFUND_PENDING');
    // 015 trigger: the approval binding must reference a CONSUMED REFUND_APPROVE challenge.
    const bound2 = await dbOne<{ approval_step_up_challenge_id: string | null }>(
      'SELECT approval_step_up_challenge_id FROM refund_requests WHERE id = $1', [refund2Id]
    );
    expect(bound2.approval_step_up_challenge_id).toBeTruthy();
    const challenge2 = await dbOne<{ status: string; consumed_action: string | null; purpose: string }>(
      'SELECT status, consumed_action, purpose FROM step_up_challenges WHERE id = $1', [bound2.approval_step_up_challenge_id]
    );
    expect(challenge2).toMatchObject({ status: 'CONSUMED', consumed_action: 'REFUND_APPROVE', purpose: 'REFUND_APPROVE' });
    const exec2 = await executeRefund(refund2Id, { amountCents: 20_000, bankReference: 'RT-REF-AT20-1', key: 'rt-at20-exec' });
    expect(exec2.status, JSON.stringify(exec2.body)).toBe(201);
    expect(exec2.body.financialState).toBe('SETTLED');
    expect((await dbOne<{ n: number }>(
      "SELECT COUNT(*)::int AS n FROM purchase_ledger WHERE order_id = $1 AND entry_kind = 'ORDER_REFUND'", [o2]
    )).n).toBe(0);

    // --- o3: review exception -> anomaly + freeze -> resolve -> NORMAL ------
    const r3 = await createReceipt(admin, { orderId: o3, bankReference: 'RT-AT25-1', amountCents: 1_000_000, key: 'rt-at25-receipt' });
    expect(r3.status, JSON.stringify(r3.body)).toBe(201);
    const settled3 = await settle(admin, o3, 'rt-at25-settle');
    expect(settled3.status, JSON.stringify(settled3.body)).toBe(200);
    const review = await post(admin, '/api/admin/finance/reviews', {
      orderId: o3,
      outcome: 'EXCEPTION_FOUND',
      findings: 'Runtime spot-check exception',
      anomaly: { severity: 'HIGH', title: 'Runtime mismatch', description: 'Runtime review found an exception.' },
      idempotencyKey: 'rt-at25-review',
    });
    expect(review.status, JSON.stringify(review.body)).toBe(201);
    expect((await dbOne<{ risk_state: string }>('SELECT risk_state FROM orders WHERE id = $1', [o3])).risk_state).toBe('FROZEN');
    const resolved3 = await post(admin, `/api/admin/finance/anomalies/${review.body.anomalyId}/resolve`, {
      resolution: 'RESOLVED',
      note: 'Runtime verified and cleared',
      idempotencyKey: 'rt-at25-resolve',
    });
    expect(resolved3.status, JSON.stringify(resolved3.body)).toBe(200);
    expect(resolved3.body.order.riskState).toBe('NORMAL');

    // --- o4: settle then settlement reversal (015 trigger + append-only) ----
    const r4 = await createReceipt(admin, { orderId: o4, bankReference: 'RT-AT24-1', amountCents: 1_000_000, key: 'rt-at24-receipt' });
    expect(r4.status, JSON.stringify(r4.body)).toBe(201);
    const settled4 = await settle(admin, o4, 'rt-at24-settle');
    expect(settled4.status, JSON.stringify(settled4.body)).toBe(200);
    const settlement4 = settled4.body.settlement.id as string;
    const revCreate = await post(admin, '/api/admin/finance/reversals', {
      targetType: 'SETTLEMENT',
      targetId: settlement4,
      reason: 'Runtime reversal verification',
      idempotencyKey: 'rt-at24-reversal',
    });
    expect(revCreate.status, JSON.stringify(revCreate.body)).toBe(201);
    const reversalId = revCreate.body.reversal.id as string;
    const revApproveToken = await stepUp(admin, ADMIN_EMAIL, 'REVERSAL_APPROVE', `reversal:${reversalId}`, { decision: 'approve' });
    const revApprove = await post(
      admin,
      `/api/admin/finance/reversals/${reversalId}/decision`,
      { decision: 'APPROVE', idempotencyKey: 'rt-at24-reversal-approve' },
      { 'X-Step-Up-Token': revApproveToken }
    );
    expect(revApprove.status, JSON.stringify(revApprove.body)).toBe(200);
    const revExecToken = await stepUp(admin, ADMIN_EMAIL, 'REVERSAL_EXECUTE', `reversal:${reversalId}`, {
      targetType: 'SETTLEMENT',
      targetId: settlement4,
    });
    const revExec = await post(
      admin,
      `/api/admin/finance/reversals/${reversalId}/execute`,
      { note: 'Runtime reversal executed', idempotencyKey: 'rt-at24-reversal-exec' },
      { 'X-Step-Up-Token': revExecToken }
    );
    expect(revExec.status, JSON.stringify(revExec.body)).toBe(200);
    expect(revExec.body.financialState).toBe('REVERSED');
    const o4Row = await dbOne<{ financial_state: string; risk_state: string; inventory_state: string }>(
      'SELECT financial_state, risk_state, inventory_state FROM orders WHERE id = $1', [o4]
    );
    expect(o4Row).toMatchObject({ financial_state: 'REVERSED', risk_state: 'FROZEN', inventory_state: 'RESERVED' });
    const o4Ledgers = await dbAll<{ entry_kind: string; amount_cents: string }>(
      'SELECT entry_kind, amount_cents FROM purchase_ledger WHERE order_id = $1 ORDER BY created_at', [o4]
    );
    expect(o4Ledgers.map(row => [row.entry_kind, Number(row.amount_cents)])).toEqual([
      ['ORDER_PURCHASE', 1_000_000],
      ['ORDER_REVERSAL', -1_000_000],
    ]);
    expect((await dbOne<{ reversal_id: string | null; status: string }>(
      'SELECT reversal_id, status FROM order_settlements WHERE id = $1', [settlement4]
    ))).toMatchObject({ reversal_id: reversalId, status: 'REVERSED' });

    // --- o5: receipt reversal -------------------------------------------------
    const r5 = await createReceipt(admin, { orderId: o5, bankReference: 'RT-AT24-R1', amountCents: 1_000_000, key: 'rt-at24-receipt-rev' });
    expect(r5.status, JSON.stringify(r5.body)).toBe(201);
    const receipt5 = r5.body.receipt.id as string;
    const recRevCreate = await post(admin, '/api/admin/finance/reversals', {
      targetType: 'RECEIPT',
      targetId: receipt5,
      reason: 'Runtime receipt reversal verification',
      idempotencyKey: 'rt-at24-receipt-reversal',
    });
    expect(recRevCreate.status, JSON.stringify(recRevCreate.body)).toBe(201);
    const recRevId = recRevCreate.body.reversal.id as string;
    const recApproveToken = await stepUp(admin, ADMIN_EMAIL, 'REVERSAL_APPROVE', `reversal:${recRevId}`, { decision: 'approve' });
    const recApprove = await post(
      admin,
      `/api/admin/finance/reversals/${recRevId}/decision`,
      { decision: 'APPROVE', idempotencyKey: 'rt-at24-receipt-approve' },
      { 'X-Step-Up-Token': recApproveToken }
    );
    expect(recApprove.status, JSON.stringify(recApprove.body)).toBe(200);
    const recExecToken = await stepUp(admin, ADMIN_EMAIL, 'REVERSAL_EXECUTE', `reversal:${recRevId}`, {
      targetType: 'RECEIPT',
      targetId: receipt5,
    });
    const recExec = await post(
      admin,
      `/api/admin/finance/reversals/${recRevId}/execute`,
      { note: 'Runtime receipt reversal executed', idempotencyKey: 'rt-at24-receipt-exec' },
      { 'X-Step-Up-Token': recExecToken }
    );
    expect(recExec.status, JSON.stringify(recExec.body)).toBe(200);
    expect(recExec.body.financialState).toBe('UNPAID');
    expect((await dbOne<{ status: string; amount_cents: string }>(
      'SELECT status, amount_cents FROM receipts WHERE id = $1', [receipt5]
    ))).toMatchObject({ status: 'REVERSED' });

    // --- Offline purchase: admin requests, manager approves (different actor) -
    const offVoucher = await uploadVoucher(admin);
    const offlineReq = await post(admin, '/api/admin/finance/offline-purchases', {
      companyId: companyAId,
      purchaseDate: new Date().toISOString().slice(0, 10),
      amountCents: 50_000,
      invoiceNo: 'RT-OFFLINE-1',
      description: 'Runtime offline purchase',
      salesUserId: sales1Id,
      voucher: offVoucher,
      idempotencyKey: 'rt-offline-1',
    });
    expect(offlineReq.status, JSON.stringify(offlineReq.body)).toBe(201);
    const offlineApprove = await post(manager, `/api/admin/finance/offline-purchases/${offlineReq.body.offlinePurchase.id}/decision`, {
      decision: 'APPROVE',
      idempotencyKey: 'rt-offline-approve',
    });
    expect(offlineApprove.status, JSON.stringify(offlineApprove.body)).toBe(200);
    expect(offlineApprove.body.offlinePurchase.status).toBe('APPROVED');
    expect((await dbOne<{ n: number }>(
      "SELECT COUNT(*)::int AS n FROM purchase_ledger WHERE offline_purchase_id = $1 AND entry_kind = 'OFFLINE_PURCHASE'",
      [offlineReq.body.offlinePurchase.id]
    )).n).toBe(1);
    // Company A reached the highest tier through the runtime settlement/offline path.
    expect((await dbOne<{ tier_id: string | null }>('SELECT tier_id FROM customer_companies WHERE id = $1', [companyAId])).tier_id).toBe(goldTierId);

    // --- Read endpoints under runtime (finance.read) -------------------------
    const readEndpoints = [
      '/api/admin/finance/bank-accounts',
      '/api/admin/finance/receipts',
      '/api/admin/finance/receipts?orderId=' + o1,
      '/api/admin/finance/fee-approvals',
      '/api/admin/finance/settlements',
      `/api/admin/finance/orders/${o1}/ledger`,
      `/api/admin/finance/reconciliation?companyId=${companyAId}`,
      '/api/admin/finance/refunds',
      '/api/admin/finance/reversals',
      '/api/admin/finance/reviews',
      '/api/admin/finance/anomalies',
      '/api/admin/finance/risk-freezes',
      '/api/admin/finance/offline-purchases',
    ];
    for (const path of readEndpoints) {
      const response = await get(admin, path);
      expect(response.status, `${path}: ${JSON.stringify(response.body)}`).toBe(200);
    }

    // --- Customer DTO under runtime (de-identified) --------------------------
    const customerFinance = await get(customerA, `/api/customer/orders/${o1}/finance`);
    expect(customerFinance.status, JSON.stringify(customerFinance.body)).toBe(200);
    expect(customerFinance.body.finance).toMatchObject({
      orderId: o1,
      orderTotalCents: 1_000_000,
      paidCents: 997_500,
      outstandingCents: 0,
      paymentStatus: 'SETTLED',
    });
    expect(customerFinance.body.finance.payments).toHaveLength(2);
    expect(JSON.stringify(customerFinance.body)).not.toContain('RT-AT19');

    // Outbox rows written in the same runtime transactions are intact.
    const outboxTypes = (await dbAll<{ event_type: string }>(
      'SELECT event_type FROM domain_outbox WHERE order_id = $1', [o1]
    )).map(row => row.event_type);
    expect(outboxTypes).toEqual(expect.arrayContaining(['PAYMENT_RECORDED', 'FEE_APPROVAL_REQUESTED', 'FEE_APPROVED', 'ORDER_SETTLED']));
  }, 180_000);

  // =========================================================================
  // 2. P23 export lifecycle under the runtime role (CSV + XLSX + legacy name)
  // =========================================================================
  it('creates, completes, lists, downloads, expires and scopes P23 CSV/XLSX exports under the runtime role without updating params', async () => {
    // --- Admin CSV reconciliation export (company A) -------------------------
    const created = await post(admin, '/api/admin/finance/exports', {
      reportType: 'FINANCE_RECONCILIATION',
      format: 'CSV',
      filters: { companyId: companyAId },
      idempotencyKey: 'rt-export-recon-csv-1',
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const csvExport = created.body.export as Record<string, unknown>;
    const csvId = csvExport.id as string;
    expect(csvExport).toMatchObject({
      reportType: 'FINANCE_RECONCILIATION',
      format: 'CSV',
      scope: 'ALL',
      status: 'completed',
      downloadPath: `/api/admin/finance/exports/${csvId}/download`,
    });
    // Deterministic fileName derived from report_type/format/id (fix for runtime 500).
    const expectedCsvName = deterministicFileName('FINANCE_RECONCILIATION', 'CSV', csvId);
    expect(csvExport.fileName).toBe(expectedCsvName);
    expect(csvExport.fileName).toMatch(/^finance-finance-reconciliation-[0-9a-f]{8}\.csv$/);
    expect(Number(csvExport.rowCount)).toBeGreaterThanOrEqual(8);
    expect(Number(csvExport.fileByteSize)).toBeGreaterThan(100);

    // Completion happened WITHOUT updating report_exports.params (runtime has no
    // UPDATE privilege on params; the fixed UPDATE only touches allowed columns).
    const csvRow = await dbOne<{
      params: Record<string, unknown>;
      status: string;
      file_storage_key: string;
      file_mime_type: string;
      file_sha256: string;
      file_byte_size: number;
      row_count: number;
      completed_at: Date | null;
    }>(
      `SELECT params, status, file_storage_key, file_mime_type, file_sha256, file_byte_size, row_count, completed_at
         FROM report_exports WHERE id = $1`,
      [csvId]
    );
    expect(csvRow.status).toBe('completed');
    expect(csvRow.completed_at).not.toBeNull();
    expect(csvRow.params).not.toHaveProperty('fileName');
    expect(csvRow.params).toMatchObject({ columns: expect.any(Array), paramsDigest: expect.stringMatching(/^[a-f0-9]{64}$/) });
    expect(csvRow.file_storage_key).toMatch(/^private\/finance\/exports\/[0-9a-f-]{36}\.csv$/);
    expect(csvRow.file_mime_type).toBe('text/csv');
    expect(csvRow.file_sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(Number(csvRow.row_count)).toBe(Number(csvExport.rowCount));
    expect(Number(csvRow.file_byte_size)).toBe(Number(csvExport.fileByteSize));

    // Detail + list return the SAME deterministic fileName (same derivation as download).
    const detail = await get(admin, `/api/admin/finance/exports/${csvId}`);
    expect(detail.status, JSON.stringify(detail.body)).toBe(200);
    expect(detail.body.export.fileName).toBe(expectedCsvName);
    expect(detail.body.export).toMatchObject({ status: 'completed', scope: 'ALL', format: 'CSV' });
    const list = await get(admin, '/api/admin/finance/exports');
    expect(list.status).toBe(200);
    const listed = (list.body.exports as Array<Record<string, unknown>>).find(item => item.id === csvId);
    expect(listed).toBeTruthy();
    expect(listed!.fileName).toBe(expectedCsvName);

    // Download: private file streamed through the authenticated endpoint.
    const dl = await download(admin, `/api/admin/finance/exports/${csvId}/download`);
    expect(dl.status, JSON.stringify(dl.body)).toBe(200);
    expect(dl.headers['content-type']).toContain('text/csv');
    expect(dl.headers['content-disposition']).toBe(`attachment; filename="${expectedCsvName}"`);
    expect(dl.headers['x-content-type-options']).toBe('nosniff');
    expect(dl.headers['cache-control']).toContain('no-store');
    const csvBuffer = dl.body as Buffer;
    expect(csvBuffer.subarray(0, 3).toString('hex')).toBe('efbbbf'); // UTF-8 BOM
    expect(createHash('sha256').update(csvBuffer).digest('hex')).toBe(csvRow.file_sha256);
    expect(csvBuffer.length).toBe(Number(csvRow.file_byte_size));
    const csvText = csvBuffer.toString('utf8');
    expect(csvText).toContain('OD-261216-0001');
    expect(csvText).toContain('OD-261216-0002');
    expect(csvText).not.toContain('OD-261216-0010'); // company C (guard fixture) excluded
    expect(csvText).not.toContain('OD-261216-0006'); // company B order excluded
    const auditAfterCreate = await dbAll<{ action: string }>(
      `SELECT action FROM audit_logs WHERE target_id = $1 AND target_type = 'report_export' ORDER BY created_at`,
      [csvId]
    );
    expect(auditAfterCreate.map(row => row.action)).toEqual([
      'FINANCE_EXPORT_CREATED',
      'FINANCE_EXPORT_COMPLETED',
      'FINANCE_EXPORT_DOWNLOADED',
    ]);
    expect((await dbOne<{ n: number }>(
      "SELECT COUNT(*)::int AS n FROM audit_logs WHERE action = 'FINANCE_EXPORT_DOWNLOADED' AND target_id = $1", [csvId]
    )).n).toBe(1);

    // --- Idempotency: same key + params replays; different params conflicts ---
    const replay = await post(admin, '/api/admin/finance/exports', {
      reportType: 'FINANCE_RECONCILIATION',
      format: 'CSV',
      filters: { companyId: companyAId },
      idempotencyKey: 'rt-export-recon-csv-1',
    });
    expect(replay.status).toBe(200);
    expect(replay.body.idempotentReplay).toBe(true);
    expect(replay.body.export.id).toBe(csvId);
    expect(replay.body.export.fileName).toBe(expectedCsvName);
    const keyConflict = await post(admin, '/api/admin/finance/exports', {
      reportType: 'FINANCE_RECONCILIATION',
      format: 'CSV',
      filters: { companyId: companyBId },
      idempotencyKey: 'rt-export-recon-csv-1',
    });
    expect(keyConflict.status).toBe(409);
    expect(keyConflict.body.error.code).toBe('idempotency_conflict');

    // --- Column whitelist / format validation --------------------------------
    const badColumn = await post(admin, '/api/admin/finance/exports', {
      reportType: 'FINANCE_RECONCILIATION',
      format: 'CSV',
      columns: ['orderNo', 'passwordHash'],
      idempotencyKey: 'rt-export-bad-column',
    });
    expect(badColumn.status).toBe(400);
    expect(badColumn.body.error.code).toBe('invalid_export_column');
    const badFormat = await post(admin, '/api/admin/finance/exports', {
      reportType: 'FINANCE_RECONCILIATION',
      format: 'PDF',
      idempotencyKey: 'rt-export-bad-format',
    });
    expect(badFormat.status).toBe(400);
    expect(badFormat.body.error.code).toBe('invalid_export_format');

    // --- XLSX finance detail export under runtime ----------------------------
    const xlsxCreated = await post(admin, '/api/admin/finance/exports', {
      reportType: 'FINANCE_DETAIL',
      format: 'XLSX',
      filters: { companyId: companyAId },
      idempotencyKey: 'rt-export-detail-xlsx-1',
    });
    expect(xlsxCreated.status, JSON.stringify(xlsxCreated.body)).toBe(201);
    const xlsxExport = xlsxCreated.body.export as Record<string, unknown>;
    const xlsxId = xlsxExport.id as string;
    const expectedXlsxName = deterministicFileName('FINANCE_DETAIL', 'XLSX', xlsxId);
    expect(xlsxExport).toMatchObject({ format: 'XLSX', status: 'completed', scope: 'ALL', fileName: expectedXlsxName });
    expect(xlsxExport.fileName).toMatch(/^finance-finance-detail-[0-9a-f]{8}\.xlsx$/);
    expect((await dbOne<{ params: Record<string, unknown> }>('SELECT params FROM report_exports WHERE id = $1', [xlsxId])).params).not.toHaveProperty('fileName');
    const xlsxDl = await download(admin, `/api/admin/finance/exports/${xlsxId}/download`);
    expect(xlsxDl.status, JSON.stringify(xlsxDl.body)).toBe(200);
    expect(xlsxDl.headers['content-type']).toContain('spreadsheetml.sheet');
    expect(xlsxDl.headers['content-disposition']).toBe(`attachment; filename="${expectedXlsxName}"`);
    const xlsxBuffer = xlsxDl.body as Buffer;
    expect(xlsxBuffer.subarray(0, 4).toString('hex')).toBe('504b0304'); // real ZIP/OOXML
    expect(xlsxBuffer.length).toBe(Number(xlsxExport.fileByteSize));
    expect(createHash('sha256').update(xlsxBuffer).digest('hex')).toBe(xlsxExport.fileSha256);
    // Finance detail contains the runtime-written record types.
    const detailCsvCreated = await post(admin, '/api/admin/finance/exports', {
      reportType: 'FINANCE_DETAIL',
      format: 'CSV',
      filters: { companyId: companyAId },
      columns: ['recordType', 'recordId', 'orderNo', 'amountCents', 'status'],
      idempotencyKey: 'rt-export-detail-csv-1',
    });
    expect(detailCsvCreated.status, JSON.stringify(detailCsvCreated.body)).toBe(201);
    const detailDl = await download(admin, `/api/admin/finance/exports/${detailCsvCreated.body.export.id}/download`);
    expect(detailDl.status).toBe(200);
    const detailCsv = (detailDl.body as Buffer).toString('utf8').replace(/^\uFEFF/, '');
    expect(detailCsv.split('\r\n')[0]).toBe('recordType,recordId,orderNo,amountCents,status');
    for (const recordType of ['RECEIPT', 'FEE_APPROVAL', 'SETTLEMENT', 'REFUND_EXECUTION', 'REVERSAL', 'OFFLINE_PURCHASE']) {
      expect(detailCsv).toContain(recordType);
    }

    // --- Expiry: runtime's expiry UPDATE (status/updated_at) must be allowed --
    await ownerPool.query("UPDATE report_exports SET expires_at = now() - interval '1 hour' WHERE id = $1", [xlsxId]);
    const expired = await download(admin, `/api/admin/finance/exports/${xlsxId}/download`);
    expect(expired.status).toBe(410);
    expect(JSON.parse((expired.body as Buffer).toString('utf8')).error.code).toBe('export_expired');
    expect((await dbOne<{ status: string }>('SELECT status FROM report_exports WHERE id = $1', [xlsxId])).status).toBe('expired');
    // A second download of the expired row is rejected without a 500.
    const expiredAgain = await download(admin, `/api/admin/finance/exports/${xlsxId}/download`);
    expect(expiredAgain.status).toBe(410);
    expect(JSON.parse((expiredAgain.body as Buffer).toString('utf8')).error.code).toBe('export_expired');

    // --- Legacy row compatibility: params.fileName wins over derivation ------
    const legacyCreated = await post(admin, '/api/admin/finance/exports', {
      reportType: 'FINANCE_RECONCILIATION',
      format: 'CSV',
      filters: { companyId: companyBId },
      idempotencyKey: 'rt-export-legacy-1',
    });
    expect(legacyCreated.status, JSON.stringify(legacyCreated.body)).toBe(201);
    const legacyId = legacyCreated.body.export.id as string;
    await ownerPool.query(
      `UPDATE report_exports SET params = params || '{"fileName":"legacy-finance-export-2026.csv"}'::jsonb WHERE id = $1`,
      [legacyId]
    );
    const legacyDetail = await get(admin, `/api/admin/finance/exports/${legacyId}`);
    expect(legacyDetail.status).toBe(200);
    expect(legacyDetail.body.export.fileName).toBe('legacy-finance-export-2026.csv');
    const legacyDl = await download(admin, `/api/admin/finance/exports/${legacyId}/download`);
    expect(legacyDl.status).toBe(200);
    expect(legacyDl.headers['content-disposition']).toBe('attachment; filename="legacy-finance-export-2026.csv"');

    // --- Scope, ownership and permission boundaries --------------------------
    // sales1 (finance.export + finance.read, assigned company A): SELF export.
    const salesCreated = await post(sales1, '/api/admin/finance/exports', {
      reportType: 'FINANCE_RECONCILIATION',
      format: 'CSV',
      idempotencyKey: 'rt-export-sales-1',
    });
    expect(salesCreated.status, JSON.stringify(salesCreated.body)).toBe(201);
    expect(salesCreated.body.export.scope).toBe('SELF');
    const salesDl = await download(sales1, `/api/admin/finance/exports/${salesCreated.body.export.id}/download`);
    expect(salesDl.status).toBe(200);
    const salesCsv = (salesDl.body as Buffer).toString('utf8');
    expect(salesCsv).toContain('C000301'); // company A
    expect(salesCsv).not.toContain('C000302'); // company B out of scope
    expect(salesCsv).not.toContain('OD-261216-0006');
    // Explicit foreign company filter -> 404 (ownership not disclosed).
    const foreignFilter = await post(sales1, '/api/admin/finance/exports', {
      reportType: 'FINANCE_RECONCILIATION',
      format: 'CSV',
      filters: { companyId: companyBId },
      idempotencyKey: 'rt-export-sales-foreign',
    });
    expect(foreignFilter.status).toBe(404);
    // Admin cannot read/download another user's export; sales1 cannot read admin's.
    expect((await get(admin, `/api/admin/finance/exports/${salesCreated.body.export.id}`)).status).toBe(404);
    expect((await download(admin, `/api/admin/finance/exports/${salesCreated.body.export.id}/download`)).status).toBe(404);
    expect((await get(sales1, `/api/admin/finance/exports/${csvId}`)).status).toBe(404);
    expect((await download(sales1, `/api/admin/finance/exports/${csvId}/download`)).status).toBe(404);
    // Manager (no finance.export) and sales2 (no finance keys) -> 403; customer -> 403; anonymous -> 401.
    for (const actor of [manager, sales2]) {
      expect((await post(actor, '/api/admin/finance/exports', {
        reportType: 'FINANCE_RECONCILIATION', format: 'CSV', idempotencyKey: `rt-export-denied-${actor.userId}`,
      })).status, actor.userId).toBe(403);
      expect((await get(actor, '/api/admin/finance/exports')).status).toBe(403);
    }
    expect((await get(customerA, '/api/admin/finance/exports')).status).toBe(403);
    expect((await post(customerA, '/api/admin/finance/exports', {
      reportType: 'FINANCE_RECONCILIATION', format: 'CSV', idempotencyKey: 'rt-export-customer',
    })).status).toBe(403);
    expect((await get(sales2, `/api/admin/finance/exports/${csvId}`)).status).toBe(403);
    expect((await request(app).get('/api/admin/finance/exports')).status).toBe(401);
    // List returns only the caller's own exports.
    const salesList = await get(sales1, '/api/admin/finance/exports');
    expect(salesList.status).toBe(200);
    expect((salesList.body.exports as Array<{ id: string }>).every(item => item.id !== csvId)).toBe(true);
    expect((salesList.body.exports as Array<{ id: string }>).some(item => item.id === salesCreated.body.export.id)).toBe(true);
  }, 180_000);

  // =========================================================================
  // 3. report_exports column-level privilege matrix under the runtime role
  // =========================================================================
  it('enforces the report_exports UPDATE column matrix for the runtime role (completion/expiry allowed; params/identity denied)', async () => {
    // Explicit privilege matrix from PostgreSQL itself.
    const matrix = await runtimePool.query<Record<string, boolean>>(
      `SELECT
         has_column_privilege(current_user, 'report_exports', 'status', 'UPDATE') AS status,
         has_column_privilege(current_user, 'report_exports', 'file_storage_key', 'UPDATE') AS file_storage_key,
         has_column_privilege(current_user, 'report_exports', 'file_mime_type', 'UPDATE') AS file_mime_type,
         has_column_privilege(current_user, 'report_exports', 'file_sha256', 'UPDATE') AS file_sha256,
         has_column_privilege(current_user, 'report_exports', 'file_byte_size', 'UPDATE') AS file_byte_size,
         has_column_privilege(current_user, 'report_exports', 'row_count', 'UPDATE') AS row_count,
         has_column_privilege(current_user, 'report_exports', 'expires_at', 'UPDATE') AS expires_at,
         has_column_privilege(current_user, 'report_exports', 'completed_at', 'UPDATE') AS completed_at,
         has_column_privilege(current_user, 'report_exports', 'error_code', 'UPDATE') AS error_code,
         has_column_privilege(current_user, 'report_exports', 'updated_at', 'UPDATE') AS updated_at,
         has_column_privilege(current_user, 'report_exports', 'params', 'UPDATE') AS params,
         has_column_privilege(current_user, 'report_exports', 'params_digest', 'UPDATE') AS params_digest,
         has_column_privilege(current_user, 'report_exports', 'idempotency_key', 'UPDATE') AS idempotency_key,
         has_column_privilege(current_user, 'report_exports', 'requested_by_user_id', 'UPDATE') AS requested_by_user_id,
         has_column_privilege(current_user, 'report_exports', 'requested_by_label', 'UPDATE') AS requested_by_label,
         has_column_privilege(current_user, 'report_exports', 'report_type', 'UPDATE') AS report_type,
         has_column_privilege(current_user, 'report_exports', 'format', 'UPDATE') AS format,
         has_column_privilege(current_user, 'report_exports', 'scope', 'UPDATE') AS scope,
         has_column_privilege(current_user, 'report_exports', 'id', 'UPDATE') AS id,
         has_column_privilege(current_user, 'report_exports', 'created_at', 'UPDATE') AS created_at`
    );
    expect(matrix.rows[0]).toEqual({
      status: true,
      file_storage_key: true,
      file_mime_type: true,
      file_sha256: true,
      file_byte_size: true,
      row_count: true,
      expires_at: true,
      completed_at: true,
      error_code: true,
      updated_at: true,
      params: false,
      params_digest: false,
      idempotency_key: false,
      requested_by_user_id: false,
      requested_by_label: false,
      report_type: false,
      format: false,
      scope: false,
      id: false,
      created_at: false,
    });

    // A pending row inserted by the runtime role (INSERT is granted) can be
    // completed/failed/expired using only the allowed completion columns —
    // exactly the UPDATE the fixed exports.ts performs.
    const pendingId = randomUUID();
    const digests = createHash('sha256').update(pendingId).digest('hex');
    await runtimePool.query(
      `INSERT INTO report_exports
        (id, report_type, format, scope, requested_by_user_id, requested_by_label,
         idempotency_key, params, params_digest, status, expires_at)
       VALUES ($1, 'FINANCE_DETAIL', 'CSV', 'ALL', $2, 'runtime probe', $3,
               $4::jsonb, $5, 'pending', now() + interval '1 day')`,
      [pendingId, adminId, `rt-matrix-${pendingId.slice(0, 18)}`, '{"filters":{},"columns":[]}', digests]
    );
    const sha = createHash('sha256').update('probe').digest('hex');
    const completed = await runtimePool.query(
      `UPDATE report_exports
          SET status = 'completed', file_storage_key = 'private/finance/exports/probe.csv',
              file_mime_type = 'text/csv', file_sha256 = $2, file_byte_size = 5,
              row_count = 1, completed_at = now(), updated_at = now()
        WHERE id = $1`,
      [pendingId, sha]
    );
    expect(completed.rowCount).toBe(1);
    // Failure path (createExport catch): status/error_code/updated_at are allowed.
    const failed = await runtimePool.query(
      `UPDATE report_exports SET status = 'failed', error_code = 'export_generation_failed', updated_at = now() WHERE id = $1`,
      [pendingId]
    );
    expect(failed.rowCount).toBe(1);
    // Expiry path (downloadExport): status/updated_at are allowed.
    const expired = await runtimePool.query(
      `UPDATE report_exports SET status = 'expired', updated_at = now() WHERE id = $1`,
      [pendingId]
    );
    expect(expired.rowCount).toBe(1);

    // Every mutation of the immutable completion/identity columns is denied.
    const deniedUpdates = [
      `UPDATE report_exports SET params = '{}'::jsonb WHERE false`,
      `UPDATE report_exports SET params = params || '{"fileName":"tampered.csv"}'::jsonb WHERE false`,
      `UPDATE report_exports SET params_digest = '${'0'.repeat(64)}' WHERE false`,
      `UPDATE report_exports SET idempotency_key = 'tampered-key-123' WHERE false`,
      `UPDATE report_exports SET requested_by_user_id = '${adminId}' WHERE false`,
      `UPDATE report_exports SET requested_by_label = 'tampered' WHERE false`,
      `UPDATE report_exports SET report_type = 'AUDIT_LOGS' WHERE false`,
      `UPDATE report_exports SET format = 'XLSX' WHERE false`,
      `UPDATE report_exports SET scope = 'ALL' WHERE false`,
      `UPDATE report_exports SET id = '${randomUUID()}' WHERE false`,
      `UPDATE report_exports SET created_at = now() WHERE false`,
    ];
    for (const sql of deniedUpdates) {
      await expect(runtimePool.query(sql), sql).rejects.toThrow(/permission denied/i);
    }
    // Even the runtime role's own API-created export cannot have params rewritten.
    const ownExport = await dbOne<{ id: string }>(
      `SELECT id FROM report_exports WHERE requested_by_user_id = $1 ORDER BY created_at DESC LIMIT 1`, [adminId]
    );
    await expect(
      runtimePool.query(`UPDATE report_exports SET params = params || '{"fileName":"x.csv"}'::jsonb WHERE id = $1`, [ownExport.id])
    ).rejects.toThrow(/permission denied/i);

    // No DELETE / TRUNCATE on report_exports for the runtime role.
    await expect(runtimePool.query('DELETE FROM report_exports WHERE false')).rejects.toThrow(/permission denied/i);
    await expect(runtimePool.query('TRUNCATE report_exports')).rejects.toThrow(/permission denied/i);
    // The probe row is cleaned up by the owner (runtime has no DELETE grant).
    await ownerPool.query('DELETE FROM report_exports WHERE id = $1', [pendingId]);
  }, 120_000);

  // =========================================================================
  // 4. Finance DB release guards + P11 proxy/step-up boundary under runtime
  // =========================================================================
  it('proves the DB release guards and the P11 proxy boundary cannot bypass finance (runtime role)', async () => {
    // --- o7: partially paid (goods 3000) -> release guard funds_not_returned --
    const r7 = await createReceipt(admin, { orderId: o7, bankReference: 'RT-GUARD-1', amountCents: 300_000, key: 'rt-guard-1' });
    expect(r7.status, JSON.stringify(r7.body)).toBe(201);
    const release7 = await seedReleaseRequest(o7, companyAId);
    const guardFunds = await callReleaseFn(o7ReservationId, o7, release7);
    expect(guardFunds.ok, guardFunds.error).toBe(false);
    expect(guardFunds.error).toMatch(/funds_not_returned/);

    // --- o8: overpayment only (goods 0, overpay 20000) -> overpayment guard --
    const r8 = await createReceipt(admin, {
      orderId: o8,
      bankReference: 'RT-GUARD-2',
      amountCents: 2_000_000,
      goodsAmountCents: 0,
      overpaymentCents: 2_000_000,
      key: 'rt-guard-2',
    });
    expect(r8.status, JSON.stringify(r8.body)).toBe(201);
    expect(r8.body.receipt.allocation).toMatchObject({ goodsAmountCents: 0, overpaymentCents: 2_000_000 });
    const release8 = await seedReleaseRequest(o8, companyAId);
    const guardOverpay = await callReleaseFn(o8ReservationId, o8, release8);
    expect(guardOverpay.ok, guardOverpay.error).toBe(false);
    expect(guardOverpay.error).toMatch(/overpayment_not_refunded/);

    // --- o9: settled -> fulfilment lock guard, then active-settlement guard ----
    const r9 = await createReceipt(admin, { orderId: o9, bankReference: 'RT-GUARD-3', amountCents: 1_000_000, key: 'rt-guard-3' });
    expect(r9.status, JSON.stringify(r9.body)).toBe(201);
    const settled9 = await settle(admin, o9, 'rt-guard-3-settle');
    expect(settled9.status, JSON.stringify(settled9.body)).toBe(200);
    const release9 = await seedReleaseRequest(o9, companyAId);
    const guardLocked = await callReleaseFn(o9ReservationId, o9, release9);
    expect(guardLocked.ok, guardLocked.error).toBe(false);
    expect(guardLocked.error).toMatch(/reservation_fulfillment_locked/);
    // Simulate a lost fulfilment lock: the active-settlement guard must still hold.
    await ownerPool.query(
      'UPDATE order_reservations SET fulfillment_locked_at = NULL, fulfillment_lock_settlement_id = NULL WHERE order_id = $1',
      [o9]
    );
    const guardSettled = await callReleaseFn(o9ReservationId, o9, release9);
    expect(guardSettled.ok, guardSettled.error).toBe(false);
    expect(guardSettled.error).toMatch(/order_settled/);

    // --- AT22 chain: after an approved + executed GOODS refund the funds guard
    // is cleared and the release function advances past the finance checks. ---
    const refund7 = await requestRefund(admin, {
      orderId: o7,
      refundKind: 'GOODS',
      amountCents: 300_000,
      reason: 'Runtime full goods refund before release',
      key: 'rt-guard-7-refund',
    });
    expect(refund7.status, JSON.stringify(refund7.body)).toBe(201);
    const refund7Id = refund7.body.refund.id as string;
    expect((await approveRefund(refund7Id, 'Approved for runtime release guard')).status).toBe(200);
    const exec7 = await executeRefund(refund7Id, { amountCents: 300_000, bankReference: 'RT-GUARD-REF-7', key: 'rt-guard-7-exec' });
    expect(exec7.status, JSON.stringify(exec7.body)).toBe(201);
    expect(exec7.body.financialState).toBe('UNPAID');
    const afterRefund = await callReleaseFn(o7ReservationId, o7, release7);
    expect(afterRefund.ok, afterRefund.error).toBe(false);
    // Finance checks no longer fire; the probe stops at the (fixture-less)
    // reservation-line / inventory checks.
    expect(afterRefund.error).not.toMatch(/funds_not_returned|overpayment_not_refunded|order_settled|reservation_fulfillment_locked|refund_pending/);
    expect(afterRefund.error).toMatch(/reservation_line_mismatch|inventory_not_found/);

    // --- P11 proxy cannot bypass finance: a proxy release request on a fully
    // settled/fulfilment-locked order (real reservation line + stock) is
    // accepted as a request, but manager approval is rejected by the DB
    // fulfilment-lock guard and the whole transaction (including the request
    // status update and any inventory change) rolls back. ---------------------
    lockedFx = await seedLockedFulfilmentOrder();
    const releaseBody = {
      expectedRevision: 1,
      expectedReservationVersion: 1,
      reason: 'Proxy release probe on a settled order',
      paymentVerification: 'unpaid',
      shipmentVerification: 'not_shipped',
      verificationNote: 'Verified unpaid and unshipped (runtime probe)',
      idempotencyKey: 'rt-proxy-release-1',
    };
    const proxyToken = await stepUp(admin, ADMIN_EMAIL, 'ORDER_OPERATE_ON_BEHALF', `order:${lockedFx.orderId}`, releaseBody);
    const proxyRelease = await post(admin, `/api/admin/orders/${lockedFx.orderId}/release-requests`, releaseBody, {
      'X-Step-Up-Token': proxyToken,
    });
    expect(proxyRelease.status, JSON.stringify(proxyRelease.body)).toBe(201);
    const proxyRequestId = proxyRelease.body.request.id as string;
    expect(proxyRelease.body.proxy).toMatchObject({
      operatorUserId: adminId,
      onBehalfOfUserId: sales1Id,
      reason: releaseBody.reason,
      privileged: true,
    });
    // Approval by the manager must hit the DB finance guard (fulfilment lock).
    const releaseDecision = await post(manager, `/api/admin/order-approvals/release/${proxyRequestId}/decision`, {
      decision: 'APPROVED',
      note: 'attempt to release a settled order through the proxy path',
      expectedReservationVersion: 1,
      idempotencyKey: 'rt-proxy-release-decision-1',
    });
    expect(releaseDecision.status, JSON.stringify(releaseDecision.body)).toBe(409);
    expect(releaseDecision.body.error.code).toBe('reservation_release_conflict');
    // Rollback: request still PENDING, order still CONFIRMED/SETTLED/locked,
    // reserved stock unchanged and no release ledger row.
    expect((await dbOne<{ status: string }>('SELECT status FROM order_release_requests WHERE id = $1', [proxyRequestId])).status).toBe('PENDING');
    expect((await dbOne<{ status: string; financial_state: string; inventory_state: string }>(
      'SELECT status, financial_state, inventory_state FROM orders WHERE id = $1', [lockedFx.orderId]
    ))).toMatchObject({ status: 'CONFIRMED', financial_state: 'SETTLED', inventory_state: 'FULFILLMENT_LOCKED' });
    expect((await dbOne<{ fulfillment_locked_at: Date | null; status: string }>(
      'SELECT fulfillment_locked_at, status FROM order_reservations WHERE order_id = $1', [lockedFx.orderId]
    ))).toMatchObject({ status: 'ACTIVE' });
    expect((await dbOne<{ n: number }>(
      "SELECT COUNT(*)::int AS n FROM order_reservation_ledger WHERE order_id = $1 AND action = 'release'", [lockedFx.orderId]
    )).n).toBe(0);
    expect((await dbOne<{ reserved: number; version: string }>(
      'SELECT reserved, version FROM inventory_balances WHERE sku_id = $1 AND warehouse_id = $2', [lockedFx.skuId, lockedFx.warehouseId]
    ))).toMatchObject({ reserved: 20 });
    // Proxy audit row carries the privileged/on-behalf metadata + consumed step-up.
    const proxyAudit = await dbOne<{
      actor_id: string;
      privileged: boolean;
      on_behalf_of_user_id: string;
      reason: string;
      step_up_challenge_id: string | null;
    }>(
      `SELECT actor_id, privileged, on_behalf_of_user_id, reason, step_up_challenge_id
         FROM audit_logs WHERE action = 'REQUEST_ORDER_RELEASE' AND target_id = $1`,
      [lockedFx.orderId]
    );
    expect(proxyAudit).toMatchObject({
      actor_id: adminId,
      privileged: true,
      on_behalf_of_user_id: sales1Id,
      reason: releaseBody.reason,
    });
    expect(proxyAudit.step_up_challenge_id).toBeTruthy();

    // --- Step-up action isolation: a proxy (ORDER_OPERATE_ON_BEHALF) token
    // cannot approve a refund; finance actions require their own bound action. --
    const pendingRefund = await requestRefund(admin, {
      orderId: o3,
      refundKind: 'GOODS',
      amountCents: 100,
      reason: 'Runtime step-up action isolation probe',
      key: 'rt-stepup-isolation-refund',
    });
    expect(pendingRefund.status, JSON.stringify(pendingRefund.body)).toBe(201);
    const pendingRefundId = pendingRefund.body.refund.id as string;
    const proxyActionToken = await stepUp(admin, ADMIN_EMAIL, 'ORDER_OPERATE_ON_BEHALF', `refund:${pendingRefundId}`, {
      decision: 'approve',
    });
    const wrongAction = await post(
      admin,
      `/api/admin/finance/refunds/${pendingRefundId}/decision`,
      { decision: 'APPROVE', idempotencyKey: 'rt-stepup-wrong-action' },
      { 'X-Step-Up-Token': proxyActionToken }
    );
    expect(wrongAction.status).toBe(403);
    expect(wrongAction.body.error.code).toBe('step_up_required');
    expect((await dbOne<{ status: string; approval_step_up_challenge_id: string | null }>(
      'SELECT status, approval_step_up_challenge_id FROM refund_requests WHERE id = $1', [pendingRefundId]
    ))).toMatchObject({ status: 'PENDING', approval_step_up_challenge_id: null });
    // A refund token bound to a DIFFERENT refund is rejected (target binding).
    const wrongTargetToken = await stepUp(admin, ADMIN_EMAIL, 'REFUND_APPROVE', `refund:${randomUUID()}`, { decision: 'reject' });
    const wrongTarget = await post(
      admin,
      `/api/admin/finance/refunds/${pendingRefundId}/decision`,
      { decision: 'REJECT', note: 'wrong target probe', idempotencyKey: 'rt-stepup-wrong-target' },
      { 'X-Step-Up-Token': wrongTargetToken }
    );
    expect(wrongTarget.status).toBe(403);
    expect(wrongTarget.body.error.code).toBe('step_up_required');
    // Correct bound action + target + params rejects cleanly.
    const rejectToken = await stepUp(admin, ADMIN_EMAIL, 'REFUND_APPROVE', `refund:${pendingRefundId}`, { decision: 'reject' });
    const rejected = await post(
      admin,
      `/api/admin/finance/refunds/${pendingRefundId}/decision`,
      { decision: 'REJECT', note: 'Runtime isolation probe rejected', idempotencyKey: 'rt-stepup-correct-reject' },
      { 'X-Step-Up-Token': rejectToken }
    );
    expect(rejected.status, JSON.stringify(rejected.body)).toBe(200);
    expect(rejected.body.refund.status).toBe('REJECTED');
    // Finance-only sales1 cannot call the admin proxy route; a proxy call
    // without its step-up token is rejected.
    expect((await post(sales1, `/api/admin/orders/${o6}/plans`, {
      reason: 'sales1 should not proxy', expectedRevision: 1, expectedPlanVersion: 0, lines: [], idempotencyKey: 'rt-proxy-sales1',
    })).status).toBe(403);
    const noTokenProxy = await post(admin, `/api/admin/orders/${o6}/plans`, {
      reason: 'proxy without step-up',
      expectedRevision: 1,
      expectedPlanVersion: 0,
      lines: [{ skuId: randomUUID(), quantity: 10, unitPriceCents: 10_000 }],
      idempotencyKey: 'rt-proxy-no-token',
    });
    expect(noTokenProxy.status).toBe(403);
    expect(noTokenProxy.body.error.code).toBe('step_up_required');
  }, 180_000);

  // =========================================================================
  // 5. P13/P15 finance-impact runtime probes: tier deactivation migration,
  //    finance recalculation after migration, and pricing-history writes
  // =========================================================================
  it('runs P13 tier deactivation migration and P15 base-price writes under the runtime role, and finance keeps the migration consistent', async () => {
    // Company B is assigned to sales2 and holds the silver tier (set by owner
    // fixture so the deactivation migration has an affected company).
    const silverBefore = await dbOne<{ tier_id: string | null }>(
      'SELECT tier_id FROM customer_companies WHERE id = $1', [companyBId]
    );
    expect(silverBefore.tier_id).toBeNull();
    await ownerPool.query(
      'UPDATE customer_companies SET tier_id = $2, tier_assigned_at = now(), tier_achieved_at = now() WHERE id = $1',
      [companyBId, silverTierId]
    );

    // P13: deactivate + migrate silver -> gold under the runtime role
    // (customer_tiers UPDATE, tier_migration_batches/customer_tier_history/
    // pricing_policy_versions INSERT, customer_companies UPDATE, audit INSERT).
    const deactivated = await post(admin, `/api/admin/pricing/tiers/${silverTierId}/deactivate`, {
      replacementTierId: goldTierId,
      reason: 'Runtime P13 tier migration probe',
    });
    expect(deactivated.status, JSON.stringify(deactivated.body)).toBe(200);
    expect(deactivated.body.migration).toMatchObject({
      fromTierId: silverTierId,
      toTierId: goldTierId,
      affectedCompanyCount: expect.any(Number),
      reason: 'Runtime P13 tier migration probe',
    });
    expect(deactivated.body.migration.affectedCompanyCount).toBeGreaterThanOrEqual(1);
    expect(deactivated.body.tier).toMatchObject({ id: silverTierId, active: false, replacedByTierId: goldTierId });
    expect((await dbOne<{ tier_id: string | null }>(
      'SELECT tier_id FROM customer_companies WHERE id = $1', [companyBId]
    )).tier_id).toBe(goldTierId);
    const migrationHistory = await dbOne<{ change_reason: string; previous_tier_id: string; new_tier_id: string; migration_batch_id: string }>(
      `SELECT change_reason, previous_tier_id, new_tier_id, migration_batch_id
         FROM customer_tier_history WHERE company_id = $1 AND change_reason = 'TIER_DISABLED_MIGRATION'
         ORDER BY created_at DESC LIMIT 1`,
      [companyBId]
    );
    expect(migrationHistory).toMatchObject({
      change_reason: 'TIER_DISABLED_MIGRATION',
      previous_tier_id: silverTierId,
      new_tier_id: goldTierId,
    });
    expect(migrationHistory.migration_batch_id).toBe(deactivated.body.migration.batchId);

    // Finance recalculation after migration: a new offline purchase for company
    // B (10,000.00) must NOT downgrade the migrated tier (no-purchase clock is
    // not due) and is attributed to sales2 (current owner).
    const offVoucherB = await uploadVoucher(admin);
    const offlineB = await post(admin, '/api/admin/finance/offline-purchases', {
      companyId: companyBId,
      purchaseDate: new Date().toISOString().slice(0, 10),
      amountCents: 10_000,
      invoiceNo: 'RT-OFFLINE-B-1',
      description: 'Runtime offline purchase for migrated company',
      voucher: offVoucherB,
      idempotencyKey: 'rt-offline-b-1',
    });
    expect(offlineB.status, JSON.stringify(offlineB.body)).toBe(201);
    expect(offlineB.body.offlinePurchase.salesUserId).toBe(sales2Id);
    const approveB = await post(manager, `/api/admin/finance/offline-purchases/${offlineB.body.offlinePurchase.id}/decision`, {
      decision: 'APPROVE',
      idempotencyKey: 'rt-offline-b-approve',
    });
    expect(approveB.status, JSON.stringify(approveB.body)).toBe(200);
    expect(approveB.body.tier.changed).toBe(false);
    expect((await dbOne<{ tier_id: string | null }>(
      'SELECT tier_id FROM customer_companies WHERE id = $1', [companyBId]
    )).tier_id).toBe(goldTierId);
    expect((await dbOne<{ n: number }>(
      "SELECT COUNT(*)::int AS n FROM customer_tier_history WHERE company_id = $1 AND change_reason = 'NO_PURCHASE_DOWNGRADE'",
      [companyBId]
    )).n).toBe(0);
    // P13 customer projection reads the migrated tier under runtime.
    const tierProgress = await get(customerB, '/api/customer/tier');
    expect(tierProgress.status, JSON.stringify(tierProgress.body)).toBe(200);
    expect(tierProgress.body).toMatchObject({
      tier: { id: goldTierId, code: 'rt-gold' },
      rollingPurchaseCents: 10_000,
    });

    // P15: base-price edit under the runtime role (product_skus UPDATE,
    // sku_price_history INSERT, catalog_change_events INSERT, pricing history).
    expect(lockedFx).not.toBeNull();
    const basePrice = await admin.agent
      .put(`/api/admin/pricing/skus/${lockedFx!.skuId}/base-price`)
      .set('X-CSRF-Token', admin.csrfToken)
      .send({ basePriceCents: 12_000, reason: 'Runtime P15 base price probe', idempotencyKey: 'rt-p15-base-price-1' });
    expect(basePrice.status, JSON.stringify(basePrice.body)).toBe(200);
    expect(basePrice.body).toMatchObject({ skuId: lockedFx!.skuId, basePriceCents: 12_000 });
    expect((await dbOne<{ base_price_cents: number }>(
      'SELECT base_price_cents FROM product_skus WHERE id = $1', [lockedFx!.skuId]
    )).base_price_cents).toBe(12_000);
    const priceHistory = await dbOne<{ old_base_price_cents: number; new_base_price_cents: number; change_source: string }>(
      `SELECT old_base_price_cents, new_base_price_cents, change_source
         FROM sku_price_history WHERE sku_id = $1 ORDER BY created_at DESC LIMIT 1`,
      [lockedFx!.skuId]
    );
    expect(priceHistory).toMatchObject({
      old_base_price_cents: 10_000,
      new_base_price_cents: 12_000,
      change_source: 'MANUAL',
    });
    // Pricing history read endpoint under runtime.
    const pricingHistory = await get(admin, `/api/admin/pricing/skus/${lockedFx!.skuId}/floor-price/history`);
    expect(pricingHistory.status, JSON.stringify(pricingHistory.body)).toBe(200);
  }, 120_000);
});
