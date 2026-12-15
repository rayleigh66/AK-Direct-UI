import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Express } from 'express';
import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { hashPassword } from '../../src/auth/password.js';
import type { AuthConfig } from '../../src/auth/types.js';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { checkReadiness } from '../../src/db/readiness.js';
import { runNotificationWorkerOnce } from '../../src/notifications/worker.js';
import { assertSafeTestDatabase } from '../support/testDatabaseSafety.js';
import {
  TEST_SECURITY_KEY,
  ensureInternalMfaEnrollment,
  prepareInternalSecondFactor,
} from '../support/internalMfa.js';

const { Client, Pool } = pg;
const safeDatabase = process.env.TEST_DATABASE_URL
  ? assertSafeTestDatabase(process.env.TEST_DATABASE_URL)
  : null;
const describeDb = safeDatabase ? describe : describe.skip;
const databaseUrl = () => safeDatabase!.databaseUrl;

const PASSWORD = 'TestPass123!Strong';
const ADMIN_EMAIL = 'finance.admin@example.test';
const MANAGER_EMAIL = 'finance.manager@example.test';
const SALES1_EMAIL = 'finance.sales1@example.test';
const SALES2_EMAIL = 'finance.sales2@example.test';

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

let pool: pg.Pool;
let app: Express;
let mediaRoot = '';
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
let customerAUsername = '';
let customerBUsername = '';
let bank1Id = '';
let bank2Id = '';
let bronzeTierId = '';
let silverTierId = '';
let goldTierId = '';

let orderA = '';
let orderB = '';
let orderC = '';
let orderD = '';
let orderE = '';
let orderF = '';
let orderG = '';
let orderH = '';
let orderBCompanyId = '';
let companyBOrderId = '';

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
  await pool.query(
    `INSERT INTO internal_users (id, name, email, password_hash, must_change_password, status)
     VALUES ($1, $2, $3, $4, false, 'active')`,
    [id, name, email.toLowerCase(), await hashPassword(PASSWORD)]
  );
  for (const role of roles) {
    await pool.query(
      'INSERT INTO internal_user_roles (internal_user_id, role_id) VALUES ($1, $2)',
      [id, role]
    );
  }
  await ensureInternalMfaEnrollment(pool, id, email);
  return id;
}

async function grant(userId: string, permissions: string[]): Promise<void> {
  for (const permission of permissions) {
    await pool.query(
      `INSERT INTO internal_user_permissions (internal_user_id, permission_id)
       VALUES ($1, $2) ON CONFLICT DO NOTHING`,
      [userId, permission]
    );
  }
}

async function createCompany(options: {
  code: string;
  name: string;
  salesUserId: string | null;
  username: string;
}): Promise<{ companyId: string; userId: string }> {
  const companyId = randomUUID();
  const userId = randomUUID();
  await pool.query(
    `INSERT INTO customer_companies (id, customer_code, short_name, country_alpha3, assigned_sales_user_id, status)
     VALUES ($1, $2, $3, 'USA', $4, 'active')`,
    [companyId, options.code, options.name, options.salesUserId]
  );
  await pool.query(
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
  salesUserId: string | null;
  totalCents: number;
}): Promise<{ orderId: string; reservationId: string }> {
  const orderId = randomUUID();
  const reservationId = randomUUID();
  await pool.query(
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
  await pool.query(
    `INSERT INTO order_reservations
      (id, order_id, company_id, status, reservation_version, confirmed_at, expires_at, hard_deadline_at, total_extension_hours)
     VALUES ($1, $2, $3, 'ACTIVE', 1, now(), now() + interval '72 hours', now() + interval '312 hours', 0)`,
    [reservationId, orderId, options.companyId]
  );
  return { orderId, reservationId };
}

// ---------------------------------------------------------------------------
// HTTP helpers
// ---------------------------------------------------------------------------

async function csrfFor(agent: TestAgent): Promise<string> {
  const response = await agent.get('/api/auth/csrf');
  expect(response.status).toBe(200);
  return response.body.csrfToken as string;
}

async function loginInternal(email: string): Promise<LoggedIn> {
  const agent = request.agent(app);
  const csrfToken = await csrfFor(agent);
  const totpCode = await prepareInternalSecondFactor(pool, email);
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

async function uploadVoucher(who: LoggedIn, bytes?: Buffer): Promise<{
  storageKey: string;
  mimeType: string;
  byteSize: number;
  sha256: string;
}> {
  const pdf = bytes ?? Buffer.from(`%PDF-1.4\n% finance voucher ${randomUUID()}\n%%EOF\n`, 'latin1');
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
  const totpCode = await prepareInternalSecondFactor(pool, email);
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
    note?: string;
    voucher?: unknown;
    currency?: string;
    bankAccountId?: string;
    receivedAt?: string;
  }
): Promise<request.Response> {
  const voucher = input.voucher ?? (await uploadVoucher(admin));
  const body: Record<string, unknown> = {
    orderId: input.orderId,
    bankAccountId: input.bankAccountId ?? bank1Id,
    bankReference: input.bankReference,
    payerName: 'Customer Company',
    amountCents: input.amountCents,
    receivedAt: input.receivedAt ?? new Date().toISOString(),
    voucher,
    idempotencyKey: input.key,
  };
  if (input.note !== undefined) body.note = input.note;
  if (input.currency !== undefined) body.currency = input.currency;
  if (input.goodsAmountCents !== undefined || input.overpaymentCents !== undefined) {
    body.allocation = {
      goodsAmountCents: input.goodsAmountCents ?? 0,
      overpaymentCents: input.overpaymentCents ?? 0,
    };
  }
  return post(who, '/api/admin/finance/receipts', body);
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
  const token = await stepUp(admin, ADMIN_EMAIL, 'REFUND_APPROVE', `refund:${refundId}`, {
    decision: 'approve',
  });
  return post(
    admin,
    `/api/admin/finance/refunds/${refundId}/decision`,
    { decision: 'APPROVE', note, idempotencyKey: `approve-${refundId}` },
    { 'X-Step-Up-Token': token }
  );
}

async function executeRefundRequest(
  refundId: string,
  input: { amountCents: number; bankReference: string; paidAt?: string; key?: string; bankAccountId?: string }
): Promise<request.Response> {
  const voucher = await uploadVoucher(admin);
  const token = await stepUp(admin, ADMIN_EMAIL, 'REFUND_EXECUTE', `refund:${refundId}`, {
    amountCents: input.amountCents,
  });
  return post(
    admin,
    `/api/admin/finance/refunds/${refundId}/executions`,
    {
      bankAccountId: input.bankAccountId ?? bank2Id,
      bankReference: input.bankReference,
      paidAt: input.paidAt ?? new Date().toISOString(),
      voucher,
      amountCents: input.amountCents,
      idempotencyKey: input.key ?? `execute-${refundId}`,
    },
    { 'X-Step-Up-Token': token }
  );
}

async function settleOrder(who: LoggedIn, orderId: string, key: string): Promise<request.Response> {
  return post(who, `/api/sales/finance/orders/${orderId}/settle`, { idempotencyKey: key });
}

async function dbOne<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T> {
  const result = await pool.query(sql, params);
  return result.rows[0] as T;
}

async function dbAll<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  const result = await pool.query(sql, params);
  return result.rows as T[];
}

// ---------------------------------------------------------------------------
// Suite
// ---------------------------------------------------------------------------

describeDb('P18–P23 finance domain (receipts, fees, settlement, refunds, reversals, reviews, offline purchases, exports)', () => {
  beforeAll(async () => {
    if (!safeDatabase) return;
    await resetSchema();
    await runMigrations(databaseUrl());
    pool = createPool(databaseUrl());
    mediaRoot = await mkdtemp(join(tmpdir(), 'aoking-finance-'));

    // Real application wiring: the finance routers are mounted in
    // apps/api/src/app.ts at /api/admin/finance, /api/sales/finance and
    // /api/customer (GET /orders/:orderId/finance).
    app = createApp({
      checkReadiness: () => checkReadiness(pool),
      auth: { pool, config },
      mediaRoot,
    });

    adminId = await createInternal('Finance Admin', ADMIN_EMAIL, ['admin']);
    managerId = await createInternal('Finance Manager', MANAGER_EMAIL, ['business_admin']);
    sales1Id = await createInternal('Finance Sales One', SALES1_EMAIL, ['sales']);
    sales2Id = await createInternal('Finance Sales Two', SALES2_EMAIL, ['sales']);
    // Independently granted finance keys for sales1 (R02-Q07: not defaults).
    await grant(sales1Id, [
      'finance.read',
      'finance.receipt.write',
      'finance.reconcile',
      'finance.export',
      'finance.refund.request',
      'finance.refund.execute',
    ]);

    const a = await createCompany({
      code: 'C000201',
      name: 'Finance Company A',
      salesUserId: sales1Id,
      username: 'AK000201A',
    });
    companyAId = a.companyId;
    customerAId = a.userId;
    customerAUsername = 'AK000201A';
    const b = await createCompany({
      code: 'C000202',
      name: 'Finance Company B',
      salesUserId: sales2Id,
      username: 'AK000202A',
    });
    companyBId = b.companyId;
    customerBId = b.userId;
    customerBUsername = 'AK000202A';
    const c = await createCompany({
      code: 'C000203',
      name: 'Finance Company C',
      salesUserId: sales1Id,
      username: 'AK000203A',
    });
    companyCId = c.companyId;
    customerCId = c.userId;

    // Customer tiers: bronze 0, silver 5000.00, gold 20000.00.
    bronzeTierId = randomUUID();
    silverTierId = randomUUID();
    goldTierId = randomUUID();
    await pool.query(
      `INSERT INTO customer_tiers (id, code, name, name_en, discount_bp, min_purchase_cents, active, sort_order)
       VALUES ($1, 'bronze', 'Bronze', 'Bronze', 0, 0, true, 0),
              ($2, 'silver', 'Silver', 'Silver', 500, 500000, true, 1),
              ($3, 'gold', 'Gold', 'Gold', 1000, 2000000, true, 2)`,
      [bronzeTierId, silverTierId, goldTierId]
    );

    admin = await loginInternal(ADMIN_EMAIL);
    manager = await loginInternal(MANAGER_EMAIL);
    sales1 = await loginInternal(SALES1_EMAIL);
    sales2 = await loginInternal(SALES2_EMAIL);
    customerA = await loginCustomer(customerAUsername);
    customerB = await loginCustomer(customerBUsername);

    // Bank accounts (masked only, through the real API).
    const bankOne = await post(admin, '/api/admin/finance/bank-accounts', {
      code: 'BANK-US1',
      displayName: 'USD Receiving 1',
      bankName: 'First Test Bank',
      accountLast4: '4321',
      idempotencyKey: 'setup-bank-1',
    });
    expect(bankOne.status).toBe(201);
    bank1Id = bankOne.body.bankAccount.id;
    const bankTwo = await post(admin, '/api/admin/finance/bank-accounts', {
      code: 'BANK-US2',
      displayName: 'USD Receiving 2',
      bankName: 'Second Test Bank',
      accountLast4: '9876',
      idempotencyKey: 'setup-bank-2',
    });
    expect(bankTwo.status).toBe(201);
    bank2Id = bankTwo.body.bankAccount.id;

    // Orders A–G for company A (D is created in its own test), H for company C.
    orderA = (await createConfirmedOrder({ orderNo: 'OD-261215-0001', companyId: companyAId, customerUserId: customerAId, salesUserId: sales1Id, totalCents: 1_000_000 })).orderId;
    orderB = (await createConfirmedOrder({ orderNo: 'OD-261215-0002', companyId: companyAId, customerUserId: customerAId, salesUserId: sales1Id, totalCents: 1_000_000 })).orderId;
    orderC = (await createConfirmedOrder({ orderNo: 'OD-261215-0003', companyId: companyAId, customerUserId: customerAId, salesUserId: sales1Id, totalCents: 1_000_000 })).orderId;
    orderE = (await createConfirmedOrder({ orderNo: 'OD-261215-0005', companyId: companyAId, customerUserId: customerAId, salesUserId: sales1Id, totalCents: 1_000_000 })).orderId;
    orderF = (await createConfirmedOrder({ orderNo: 'OD-261215-0006', companyId: companyAId, customerUserId: customerAId, salesUserId: sales1Id, totalCents: 1_000_000 })).orderId;
    orderG = (await createConfirmedOrder({ orderNo: 'OD-261215-0007', companyId: companyAId, customerUserId: customerAId, salesUserId: sales1Id, totalCents: 1_000_000 })).orderId;
    // Order for company B (cross-scope isolation).
    const companyBOrder = await createConfirmedOrder({ orderNo: 'OD-261215-0009', companyId: companyBId, customerUserId: customerBId, salesUserId: sales2Id, totalCents: 500_000 });
    orderBCompanyId = companyBId;
    companyBOrderId = companyBOrder.orderId;
    // Order H for company C (tier / cross-month refund).
    orderH = (await createConfirmedOrder({ orderNo: 'OD-261215-0008', companyId: companyCId, customerUserId: customerCId, salesUserId: sales1Id, totalCents: 1_000_000 })).orderId;
  }, 120_000);

  afterAll(async () => {
    if (!safeDatabase) return;
    if (pool) await pool.end().catch(() => {});
    if (mediaRoot) await rm(mediaRoot, { recursive: true, force: true }).catch(() => {});
    const client = new Client({ connectionString: databaseUrl() });
    await client.connect();
    await client.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await client.end();
  }, 60_000);

  // =========================================================================
  // P18 · Auth, scope, bank accounts, receipts, vouchers
  // =========================================================================
  it('AT18: only finance-authorised staff record receipts; customers/unauthorised staff are rejected and scope is enforced', async () => {
    // Unauthorised salesperson (no finance keys) and manager (no finance.receipt.write) are rejected.
    const voucher = await uploadVoucher(admin);
    const base = {
      orderId: orderA,
      bankAccountId: bank1Id,
      bankReference: 'TX-AT18-1',
      payerName: 'Nope',
      amountCents: 100_000,
      receivedAt: new Date().toISOString(),
      voucher,
      idempotencyKey: 'at18-unauth-1',
    };
    const bySales2 = await post(sales2, '/api/admin/finance/receipts', base);
    expect(bySales2.status).toBe(403);
    const byManager = await post(manager, '/api/admin/finance/receipts', base);
    expect(byManager.status).toBe(403);
    expect((await get(manager, '/api/admin/finance/receipts')).status).toBe(403);
    expect((await get(sales2, '/api/sales/finance/receipts')).status).toBe(403);
    // Customer session cannot call internal finance endpoints.
    expect((await get(customerA, '/api/admin/finance/receipts')).status).toBe(403);
    expect((await post(customerA, '/api/admin/finance/receipts', { ...base, idempotencyKey: 'at18-customer-1' })).status).toBe(403);
    // Anonymous is 401.
    expect((await request(app).get('/api/admin/finance/receipts')).status).toBe(401);

    // Sales1 (currently assigned company A) records a receipt; a salesperson
    // with no finance permission cannot read.
    const bySales1 = await createReceipt(sales1, { orderId: orderA, bankReference: 'TX-AT18-OK', amountCents: 100_000, key: 'at18-ok-1' });
    expect(bySales1.status, JSON.stringify(bySales1.body)).toBe(201);
    // Foreign order (company B) is 404, not disclosed.
    expect((await get(sales1, `/api/sales/finance/receipts?orderId=${companyBOrderId}`)).status).toBe(404);
    expect((await get(sales1, `/api/sales/finance/orders/${companyBOrderId}/ledger`)).status).toBe(404);
    expect((await get(sales1, `/api/sales/finance/receipts?companyId=${companyBId}`)).status).toBe(404);
    // Admin sees all.
    const all = await get(admin, '/api/admin/finance/receipts');
    expect(all.status).toBe(200);
    expect(all.body.receipts.some((r: { orderId: string }) => r.orderId === orderA)).toBe(true);
    // Bank account is masked only.
    const accounts = await get(admin, '/api/admin/finance/bank-accounts');
    expect(accounts.status).toBe(200);
    for (const account of accounts.body.bankAccounts as Record<string, unknown>[]) {
      expect(account.accountLast4).toMatch(/^[0-9]{4}$/);
      expect(account.accountMasked).toContain('••••');
      expect(Object.keys(account)).not.toContain('accountNumber');
    }
    // Bank account write requires finance.bank_accounts.manage (admin-only key).
    expect(
      (await post(sales1, '/api/admin/finance/bank-accounts', {
        code: 'BANK-NO', displayName: 'x', bankName: 'y', accountLast4: '1111', idempotencyKey: 'at18-bank-denied',
      })).status
    ).toBe(403);
    expect(bySales1.body.receipt.allocation.goodsAmountCents).toBe(100_000);
    // Sales1 recorded the 1000.00 receipt on orderA; it is now PARTIALLY_PAID.
    expect(bySales1.body.financialState).toBe('PARTIALLY_PAID');
    // A receipt for a foreign order (company B) with a new key is 404 too.
    const foreignReceipt = await createReceipt(sales1, {
      orderId: companyBOrderId,
      bankReference: 'TX-AT18-FOREIGN',
      amountCents: 1_000,
      key: 'at18-foreign-order',
    });
    expect(foreignReceipt.status).toBe(404);
  });

  // =========================================================================
  // P19 · AT19 multi-receipt settlement + fee approval + ledgers + lock + outbox
  // =========================================================================
  // =========================================================================
  // P19 · AT19 multi-receipt settlement + fee approval + ledgers + lock + outbox
  // =========================================================================
  it('AT19: 6000 + 3975 receipts + approved 25 fee settle a 10000 order; fee is excluded from performance; without the fee the order cannot settle', async () => {
    const clean = await createConfirmedOrder({
      orderNo: 'OD-261215-0004',
      companyId: companyAId,
      customerUserId: customerAId,
      salesUserId: sales1Id,
      totalCents: 1_000_000,
    });
    orderD = clean.orderId;

    const r1 = await createReceipt(sales1, {
      orderId: orderD,
      bankReference: 'TX-AT19-1',
      amountCents: 600_000,
      key: 'at19-receipt-1',
    });
    expect(r1.status, JSON.stringify(r1.body)).toBe(201);
    expect(r1.body.receipt.allocation).toMatchObject({ goodsAmountCents: 600_000, overpaymentCents: 0 });
    expect(r1.body.financialState).toBe('PARTIALLY_PAID');

    const r2 = await createReceipt(sales1, {
      orderId: orderD,
      bankReference: 'TX-AT19-2',
      amountCents: 397_500,
      key: 'at19-receipt-2',
    });
    expect(r2.status, JSON.stringify(r2.body)).toBe(201);
    expect(r2.body.receipt.allocation).toMatchObject({ goodsAmountCents: 397_500, overpaymentCents: 0 });
    // 9975.00 of 10000.00 is still partial coverage; the approved 25.00 fee completes it.
    expect(r2.body.financialState).toBe('PARTIALLY_PAID');

    // Without an approved fee the order cannot be settled (coverage 9975 < 10000).
    const beforeFee = await settleOrder(sales1, orderD, 'at19-settle-too-early');
    expect(beforeFee.status).toBe(409);
    expect(beforeFee.body.error.code).toBe('not_fully_covered');
    expect(beforeFee.body.outstandingCents).toBe(2_500);

    // Fee request 25.00 by the finance-authorised salesperson.
    const feeReq = await post(sales1, '/api/admin/finance/fee-approvals', {
      orderId: orderD,
      amountCents: 2_500,
      reason: 'Bank fee difference on incoming wire',
      bankReference: 'FEE-AT19-1',
      idempotencyKey: 'at19-fee-request',
    });
    expect(feeReq.status, JSON.stringify(feeReq.body)).toBe(201);
    expect(feeReq.body.feeApproval.status).toBe('PENDING');
    const feeId = feeReq.body.feeApproval.id as string;
    // A pending fee does not cover the order.
    expect((await settleOrder(sales1, orderD, 'at19-settle-pending-fee')).body.error.code).toBe('not_fully_covered');

    // Manager approves (finance.fee.approve default for business_admin); approval alone never settles.
    const feeDecision = await post(manager, `/api/admin/finance/fee-approvals/${feeId}/decision`, {
      decision: 'APPROVE',
      idempotencyKey: 'at19-fee-approve',
    });
    expect(feeDecision.status, JSON.stringify(feeDecision.body)).toBe(200);
    expect(feeDecision.body.feeApproval.status).toBe('APPROVED');
    expect(feeDecision.body.order.financialState).toBe('PAID_PENDING_RECONCILE');
    expect((await dbOne<{ financial_state: string }>('SELECT financial_state FROM orders WHERE id = $1', [orderD])).financial_state).toBe('PAID_PENDING_RECONCILE');
    // The same bank reference cannot be re-requested; a second fee exceeding the outstanding is rejected.
    const feeDup = await post(sales1, '/api/admin/finance/fee-approvals', {
      orderId: orderD,
      amountCents: 100,
      reason: 'duplicate reference',
      bankReference: 'FEE-AT19-1',
      idempotencyKey: 'at19-fee-dup-ref',
    });
    expect(feeDup.status).toBe(409);
    expect(feeDup.body.error.code).toBe('duplicate_fee_reference');
    const feeOver = await post(sales1, '/api/admin/finance/fee-approvals', {
      orderId: orderD,
      amountCents: 100,
      reason: 'already fully covered by approved fee',
      idempotencyKey: 'at19-fee-over',
    });
    expect(feeOver.status).toBe(409);
    expect(feeOver.body.error.code).toBe('fee_exceeds_outstanding');

    // Settlement by a finance.reconcile holder.
    const settled = await settleOrder(sales1, orderD, 'at19-settle');
    expect(settled.status, JSON.stringify(settled.body)).toBe(200);
    expect(settled.body.settlement).toMatchObject({
      settlementSeq: 1,
      orderTotalCents: 1_000_000,
      goodsCashCents: 997_500,
      approvedFeeCents: 2_500,
      totalCoveredCents: 1_000_000,
      overpaymentPendingCents: 0,
      status: 'ACTIVE',
    });
    expect(settled.body.financialState).toBe('SETTLED');
    expect(settled.body.order.financialState).toBe('SETTLED');
    // Purchase ledger = order total (includes approved fee); performance = goods cash only.
    expect(settled.body.ledgers.purchase).toMatchObject({ entryKind: 'ORDER_PURCHASE', amountCents: 1_000_000, salesUserId: sales1Id });
    expect(settled.body.ledgers.performance).toMatchObject({ entryKind: 'ORDER_NET_RECEIPT', amountCents: 997_500, salesUserId: sales1Id });
    // Tier promotion happens in the same transaction (10000.00 >= silver 5000.00).
    expect(settled.body.tier.changed).toBe(true);
    expect(settled.body.tier.newTierId).toBe(silverTierId);
    expect(settled.body.tier.changeReason).toBe('PURCHASE_PROMOTION');

    // Fulfilment lock and order dimensions.
    const orderRow = await dbOne<{ financial_state: string; inventory_state: string; fulfillment_state: string; risk_state: string; financial_state_updated_at: Date }>(
      'SELECT financial_state, inventory_state, fulfillment_state, risk_state, financial_state_updated_at FROM orders WHERE id = $1',
      [orderD]
    );
    expect(orderRow).toMatchObject({
      financial_state: 'SETTLED',
      inventory_state: 'FULFILLMENT_LOCKED',
      fulfillment_state: 'READY',
      risk_state: 'NORMAL',
    });
    const reservationRow = await dbOne<{ fulfillment_locked_at: Date | null; fulfillment_lock_settlement_id: string | null }>(
      'SELECT fulfillment_locked_at, fulfillment_lock_settlement_id FROM order_reservations WHERE order_id = $1',
      [orderD]
    );
    expect(reservationRow.fulfillment_locked_at).not.toBeNull();
    expect(reservationRow.fulfillment_lock_settlement_id).toBe(settled.body.settlement.id);
    // Applied fields set on allocations/fees.
    const feeRow = await dbOne<{ applied_settlement_id: string | null; applied_at: Date | null }>(
      'SELECT applied_settlement_id, applied_at FROM fee_approvals WHERE id = $1',
      [feeId]
    );
    expect(feeRow.applied_settlement_id).toBe(settled.body.settlement.id);
    expect(feeRow.applied_at).not.toBeNull();
    expect(
      (await dbOne<{ n: number }>('SELECT COUNT(*)::int AS n FROM receipt_allocations WHERE order_id = $1 AND applied_settlement_id = $2', [orderD, settled.body.settlement.id])).n
    ).toBe(2);

    // Mandatory admin settlement notification is in the same transaction.
    const outbox = await dbAll<{ event_type: string; mandatory: boolean; order_id: string; status: string; payload: Record<string, unknown> }>(
      `SELECT event_type, mandatory, order_id, status, payload FROM domain_outbox WHERE order_id = $1 ORDER BY created_at`,
      [orderD]
    );
    expect(outbox.some(event => event.event_type === 'ORDER_SETTLED' && event.mandatory === true)).toBe(true);
    const settledEvent = outbox.find(event => event.event_type === 'ORDER_SETTLED')!;
    expect(settledEvent.payload.data).toMatchObject({ orderNo: 'OD-261215-0004', amountUsd: '$10,000.00' });
    // Customer in-app recipient hint is present on settlement.
    expect((settledEvent.payload.recipients as { customerCompany: boolean }).customerCompany).toBe(true);
    // Audit + events.
    expect(
      (await dbOne<{ n: number }>("SELECT COUNT(*)::int AS n FROM audit_logs WHERE action = 'FINANCE_SETTLEMENT_EXECUTED' AND target_id = $1 AND step_up_challenge_id IS NULL", [settled.body.settlement.id])).n
    ).toBe(1);
    // The async worker consumes the outbox rows after commit: the mandatory
    // settlement notification and the receipt/fee notifications render cleanly
    // (no dead-letter) and the settlement event is delivered (R02-S01 / AT23).
    const workerRun = await runNotificationWorkerOnce(pool);
    expect(workerRun.outbox.deadLettered).toBe(0);
    expect(
      (await dbOne<{ status: string }>("SELECT status FROM domain_outbox WHERE order_id = $1 AND event_type = 'ORDER_SETTLED'", [orderD])).status
    ).toBe('delivered');
    const settlementNotifications = await dbAll<{ recipient_type: string; recipient_id: string; category_id: string }>(
      "SELECT recipient_type, recipient_id, category_id FROM notifications WHERE order_id = $1 AND event_type = 'ORDER_SETTLED'",
      [orderD]
    );
    expect(settlementNotifications.every(row => row.category_id === 'finance')).toBe(true);
    expect(settlementNotifications.length).toBeGreaterThan(0);
    expect(settlementNotifications.some(row => row.recipient_type === 'internal' && row.recipient_id === adminId)).toBe(true);
    expect(settlementNotifications.some(row => row.recipient_type === 'customer')).toBe(true);
    const events = await dbAll<{ event_type: string }>('SELECT event_type FROM order_finance_events WHERE order_id = $1', [orderD]);
    expect(events.map(event => event.event_type)).toEqual(expect.arrayContaining(['RECEIPT_RECORDED', 'ALLOCATION_RECORDED', 'FEE_REQUESTED', 'FEE_APPROVED', 'SETTLEMENT_EXECUTED']));

    // Idempotent replay returns the stored result without duplicating rows.
    const replay = await settleOrder(sales1, orderD, 'at19-settle');
    expect(replay.status).toBe(200);
    expect(replay.body.idempotentReplay).toBe(true);
    expect(replay.body.settlement.id).toBe(settled.body.settlement.id);
    expect((await dbOne<{ n: number }>('SELECT COUNT(*)::int AS n FROM order_settlements WHERE order_id = $1', [orderD])).n).toBe(1);
    expect((await dbOne<{ n: number }>('SELECT COUNT(*)::int AS n FROM purchase_ledger WHERE order_id = $1', [orderD])).n).toBe(1);
    expect((await dbOne<{ n: number }>('SELECT COUNT(*)::int AS n FROM sales_performance_ledger WHERE order_id = $1', [orderD])).n).toBe(1);
    // A second distinct settle is rejected (unique ACTIVE settlement).
    const second = await settleOrder(sales1, orderD, 'at19-settle-second');
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('settlement_already_active');
  });

  // =========================================================================
  // P19 · AT23 failure injection: any write failure rolls the whole settlement back
  // =========================================================================
  it('AT23: a failure while writing the purchase ledger rolls back the settlement, ledgers, reservation lock, audit and outbox atomically', async () => {
    // orderA already has a 1000.00 receipt (AT18); add the remaining 9000.00.
    const topUp = await createReceipt(sales1, {
      orderId: orderA,
      bankReference: 'TX-AT23-1',
      amountCents: 900_000,
      key: 'at23-receipt-1',
    });
    expect(topUp.status, JSON.stringify(topUp.body)).toBe(201);
    expect(topUp.body.financialState).toBe('PAID_PENDING_RECONCILE');
    const before = await dbOne<{ financial_state: string; inventory_state: string; fulfillment_state: string }>(
      'SELECT financial_state, inventory_state, fulfillment_state FROM orders WHERE id = $1',
      [orderA]
    );
    const tierHistoryBefore = (await dbOne<{ n: number }>('SELECT COUNT(*)::int AS n FROM customer_tier_history WHERE company_id = $1', [companyAId])).n;
    // Inject a database failure at the purchase-ledger insert (AT23). The settle
    // transaction must roll back every row it wrote (settlement, applications,
    // ledgers, tier history, reservation lock, audit, outbox, idempotency).
    await pool.query(
      `CREATE OR REPLACE FUNCTION test_fail_purchase_ledger() RETURNS trigger AS $$
       BEGIN RAISE EXCEPTION 'injected_failure'; END; $$ LANGUAGE plpgsql`
    );
    await pool.query(
      `CREATE TRIGGER test_fail_purchase_ledger_trg BEFORE INSERT ON purchase_ledger
       FOR EACH ROW EXECUTE FUNCTION test_fail_purchase_ledger()`
    );
    try {
      const failed = await settleOrder(sales1, orderA, 'at23-settle-injected');
      expect(failed.status).toBe(500);
      expect(failed.body.error.code).toBe('internal_error');
    } finally {
      await pool.query('DROP TRIGGER IF EXISTS test_fail_purchase_ledger_trg ON purchase_ledger');
      await pool.query('DROP FUNCTION IF EXISTS test_fail_purchase_ledger()');
    }
    // Nothing from the failed transaction survived.
    expect((await dbOne<{ n: number }>('SELECT COUNT(*)::int AS n FROM order_settlements WHERE order_id = $1', [orderA])).n).toBe(0);
    expect((await dbOne<{ n: number }>('SELECT COUNT(*)::int AS n FROM settlement_allocations sa JOIN order_settlements s ON s.id = sa.settlement_id WHERE s.order_id = $1', [orderA])).n).toBe(0);
    expect((await dbOne<{ n: number }>('SELECT COUNT(*)::int AS n FROM purchase_ledger WHERE order_id = $1', [orderA])).n).toBe(0);
    expect((await dbOne<{ n: number }>('SELECT COUNT(*)::int AS n FROM sales_performance_ledger WHERE order_id = $1', [orderA])).n).toBe(0);
    expect((await dbOne<{ n: number }>('SELECT COUNT(*)::int AS n FROM customer_tier_history WHERE company_id = $1', [companyAId])).n).toBe(tierHistoryBefore);
    expect((await dbOne<{ n: number }>("SELECT COUNT(*)::int AS n FROM audit_logs WHERE action = $1 AND details->>'orderId' = $2", ['FINANCE_SETTLEMENT_EXECUTED', orderA])).n).toBe(0);
    expect((await dbOne<{ n: number }>('SELECT COUNT(*)::int AS n FROM domain_outbox WHERE order_id = $1 AND event_type = $2', [orderA, 'ORDER_SETTLED'])).n).toBe(0);
    expect((await dbOne<{ n: number }>('SELECT COUNT(*)::int AS n FROM v1_action_idempotency WHERE scope = $1 AND actor_id = $2 AND idempotency_key = $3', ['finance.settle', sales1Id, 'at23-settle-injected'])).n).toBe(0);
    expect((await dbOne<{ n: number }>('SELECT COUNT(*)::int AS n FROM receipt_allocations WHERE order_id = $1 AND applied_settlement_id IS NOT NULL', [orderA])).n).toBe(0);
    const afterFailure = await dbOne<{ financial_state: string; inventory_state: string; fulfillment_state: string }>(
      'SELECT financial_state, inventory_state, fulfillment_state FROM orders WHERE id = $1',
      [orderA]
    );
    expect(afterFailure).toEqual(before);
    const reservation = await dbOne<{ fulfillment_locked_at: Date | null; fulfillment_lock_settlement_id: string | null }>(
      'SELECT fulfillment_locked_at, fulfillment_lock_settlement_id FROM order_reservations WHERE order_id = $1',
      [orderA]
    );
    expect(reservation.fulfillment_locked_at).toBeNull();
    expect(reservation.fulfillment_lock_settlement_id).toBeNull();

    // With the fault removed, the very same operation succeeds cleanly.
    const retried = await settleOrder(sales1, orderA, 'at23-settle-injected');
    expect(retried.status, JSON.stringify(retried.body)).toBe(200);
    expect(retried.body.financialState).toBe('SETTLED');
    expect((await dbOne<{ n: number }>('SELECT COUNT(*)::int AS n FROM order_settlements WHERE order_id = $1', [orderA])).n).toBe(1);
    expect((await dbOne<{ n: number }>('SELECT COUNT(*)::int AS n FROM domain_outbox WHERE order_id = $1 AND event_type = $2', [orderA, 'ORDER_SETTLED'])).n).toBe(1);
  });

  // =========================================================================
  // P20 · AT20 overpayment -> settle -> admin step-up refund -> execute
  // =========================================================================
  it('AT20: 10200 receipt on 10000 order -> overpayment 200 pending, settlement settles with OVERPAID_PENDING_REFUND, step-up approval+execution returns SETTLED without touching ledgers', async () => {
    const receipt = await createReceipt(sales1, {
      orderId: orderB,
      bankReference: 'TX-AT20-1',
      amountCents: 1_020_000,
      key: 'at20-receipt-1',
    });
    expect(receipt.status, JSON.stringify(receipt.body)).toBe(201);
    // Auto allocation: goods 10000.00 + overpayment 200.00.
    expect(receipt.body.receipt.allocation).toMatchObject({ goodsAmountCents: 1_000_000, overpaymentCents: 20_000 });
    expect(receipt.body.financialState).toBe('PAID_PENDING_RECONCILE');
    expect(
      (await dbAll<{ event_type: string }>("SELECT event_type FROM domain_outbox WHERE order_id = $1 AND event_type = 'OVERPAYMENT_RECORDED'", [orderB])).length
    ).toBe(1);

    const settled = await settleOrder(sales1, orderB, 'at20-settle');
    expect(settled.status, JSON.stringify(settled.body)).toBe(200);
    expect(settled.body.settlement).toMatchObject({
      goodsCashCents: 1_000_000,
      approvedFeeCents: 0,
      overpaymentPendingCents: 20_000,
      orderTotalCents: 1_000_000,
    });
    expect(settled.body.financialState).toBe('OVERPAID_PENDING_REFUND');
    // Overpayment is excluded from performance and purchase.
    expect(settled.body.ledgers.purchase.amountCents).toBe(1_000_000);
    expect(settled.body.ledgers.performance.amountCents).toBe(1_000_000);

    // A 1-cent probe request reserves part of the refundable overpayment: a 200.00
    // request is then over-committed and rejected.
    const overRequest1 = await requestRefund(sales1, {
      orderId: orderB,
      refundKind: 'OVERPAYMENT',
      amountCents: 1,
      reason: 'probe',
      key: 'at20-probe-1',
    });
    expect(overRequest1.status).toBe(201);
    const overCommitProbe = await requestRefund(sales1, {
      orderId: orderB,
      refundKind: 'OVERPAYMENT',
      amountCents: 20_000,
      reason: 'too much while probe pending',
      key: 'at20-probe-overcommit',
    });
    expect(overCommitProbe.status).toBe(409);
    expect(overCommitProbe.body.error.code).toBe('refund_exceeds_refundable');
    // Rejecting without a note -> 400; rejecting without step-up -> 403; rejection also consumes a bound step-up.
    const probeId = overRequest1.body.refund.id as string;
    const rejectNoNote = await post(admin, `/api/admin/finance/refunds/${probeId}/decision`, {
      decision: 'REJECT',
      idempotencyKey: 'at20-probe-reject-nonote',
    });
    expect(rejectNoNote.status).toBe(400);
    expect(rejectNoNote.body.error.code).toBe('decision_note_required');
    const rejectNoStepUp = await post(admin, `/api/admin/finance/refunds/${probeId}/decision`, {
      decision: 'REJECT',
      note: 'probe rejected',
      idempotencyKey: 'at20-probe-reject-nostep',
    });
    expect(rejectNoStepUp.status).toBe(403);
    expect(rejectNoStepUp.body.error.code).toBe('step_up_required');
    const rejectToken = await stepUp(admin, ADMIN_EMAIL, 'REFUND_APPROVE', `refund:${probeId}`, { decision: 'reject' });
    const rejectedProbe = await post(
      admin,
      `/api/admin/finance/refunds/${probeId}/decision`,
      { decision: 'REJECT', note: 'probe rejected', idempotencyKey: 'at20-probe-reject' },
      { 'X-Step-Up-Token': rejectToken }
    );
    expect(rejectedProbe.status, JSON.stringify(rejectedProbe.body)).toBe(200);
    expect(rejectedProbe.body.refund.status).toBe('REJECTED');
    expect(rejectedProbe.body.financialState).toBe('OVERPAID_PENDING_REFUND');
    expect((await dbOne<{ n: number }>('SELECT COUNT(*)::int AS n FROM refund_executions WHERE order_id = $1', [orderB])).n).toBe(0);

    const refundReq = await requestRefund(sales1, {
      orderId: orderB,
      refundKind: 'OVERPAYMENT',
      amountCents: 20_000,
      reason: 'Overpayment on wire transfer',
      key: 'at20-refund-request',
    });
    expect(refundReq.status, JSON.stringify(refundReq.body)).toBe(201);
    expect(refundReq.body.refund.status).toBe('PENDING');
    const refundId = refundReq.body.refund.id as string;
    // Over-commit: pending overpayment 200.00 - already committed 200.00 = 0.
    const overCommit = await requestRefund(sales1, {
      orderId: orderB,
      refundKind: 'OVERPAYMENT',
      amountCents: 1,
      reason: 'too much',
      key: 'at20-refund-overcommit',
    });
    expect(overCommit.status).toBe(409);
    expect(overCommit.body.error.code).toBe('refund_exceeds_refundable');

    // Decision without step-up -> 403, nothing changes.
    const noStepUp = await post(admin, `/api/admin/finance/refunds/${refundId}/decision`, {
      decision: 'APPROVE',
      idempotencyKey: 'at20-approve-no-stepup',
    });
    expect(noStepUp.status).toBe(403);
    expect(noStepUp.body.error.code).toBe('step_up_required');
    expect((await dbOne<{ status: string }>('SELECT status FROM refund_requests WHERE id = $1', [refundId])).status).toBe('PENDING');
    expect((await dbOne<{ financial_state: string }>('SELECT financial_state FROM orders WHERE id = $1', [orderB])).financial_state).toBe('OVERPAID_PENDING_REFUND');

    // Wrong step-up params (bound to reject) cannot approve.
    const wrongParams = await stepUp(admin, ADMIN_EMAIL, 'REFUND_APPROVE', `refund:${refundId}`, { decision: 'reject' });
    const mismatched = await post(
      admin,
      `/api/admin/finance/refunds/${refundId}/decision`,
      { decision: 'APPROVE', idempotencyKey: 'at20-approve-wrong-params' },
      { 'X-Step-Up-Token': wrongParams }
    );
    expect(mismatched.status).toBe(403);
    expect(mismatched.body.error.code).toBe('step_up_required');

    // Correct approval: step-up consumed, order enters REFUND_PENDING (dispatch blocked).
    const approved = await approveRefund(refundId);
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    expect(approved.body.refund.status).toBe('APPROVED');
    expect(approved.body.financialState).toBe('REFUND_PENDING');
    const approvedRow = await dbOne<{ approval_step_up_challenge_id: string | null; decided_by_user_id: string | null }>(
      'SELECT approval_step_up_challenge_id, decided_by_user_id FROM refund_requests WHERE id = $1',
      [refundId]
    );
    expect(approvedRow.approval_step_up_challenge_id).not.toBeNull();
    expect(approvedRow.decided_by_user_id).toBe(adminId);
    // Approval alone does not write any ledger row.
    expect((await dbOne<{ n: number }>('SELECT COUNT(*)::int AS n FROM purchase_ledger WHERE order_id = $1', [orderB])).n).toBe(1);
    expect((await dbOne<{ n: number }>('SELECT COUNT(*)::int AS n FROM refund_executions WHERE order_id = $1', [orderB])).n).toBe(0);

    // Execution without step-up -> 403.
    const voucher = await uploadVoucher(admin);
    const execNoStepUp = await post(admin, `/api/admin/finance/refunds/${refundId}/executions`, {
      bankAccountId: bank2Id,
      bankReference: 'REF-AT20-NOSTEP',
      paidAt: new Date().toISOString(),
      voucher,
      amountCents: 20_000,
      idempotencyKey: 'at20-exec-no-stepup',
    });
    expect(execNoStepUp.status).toBe(403);
    expect((await dbOne<{ n: number }>('SELECT COUNT(*)::int AS n FROM refund_executions WHERE order_id = $1', [orderB])).n).toBe(0);

    // Wrong amount binding: token for 199.99, body 200.00 -> 403 step_up_required.
    const wrongAmountToken = await stepUp(admin, ADMIN_EMAIL, 'REFUND_EXECUTE', `refund:${refundId}`, { amountCents: 19_999 });
    const wrongAmount = await post(
      admin,
      `/api/admin/finance/refunds/${refundId}/executions`,
      {
        bankAccountId: bank2Id,
        bankReference: 'REF-AT20-WRONG',
        paidAt: new Date().toISOString(),
        voucher,
        amountCents: 20_000,
        idempotencyKey: 'at20-exec-wrong-amount',
      },
      { 'X-Step-Up-Token': wrongAmountToken }
    );
    expect(wrongAmount.status).toBe(403);
    expect(wrongAmount.body.error.code).toBe('step_up_required');

    // Execute with the real refund voucher.
    const execution = await executeRefundRequest(refundId, {
      amountCents: 20_000,
      bankReference: 'REF-AT20-1',
      key: 'at20-exec-1',
    });
    expect(execution.status, JSON.stringify(execution.body)).toBe(201);
    expect(execution.body.execution).toMatchObject({ amountCents: 20_000, refundKind: 'OVERPAYMENT', bankReference: 'REF-AT20-1' });
    expect(execution.body.refund.status).toBe('EXECUTED');
    expect(execution.body.financialState).toBe('SETTLED');
    expect(execution.body.anomalyId).toBeNull();
    expect(execution.body.riskFreezeId).toBeNull();
    // Real refund voucher is stored privately and downloadable only with finance.read + scope.
    const executionId = execution.body.execution.id as string;
    const refundVoucher = await download(admin, `/api/admin/finance/refund-executions/${executionId}/voucher`);
    expect(refundVoucher.status).toBe(200);
    expect((refundVoucher.body as Buffer).subarray(0, 5).toString('latin1')).toBe('%PDF-');
    expect(refundVoucher.headers['content-disposition']).toContain('attachment');
    expect((await download(sales1, `/api/admin/finance/refund-executions/${executionId}/voucher`)).status).toBe(200);
    expect((await download(sales2, `/api/admin/finance/refund-executions/${executionId}/voucher`)).status).toBe(403);
    // Overpayment refund NEVER writes purchase/performance negatives and creates no balance.
    expect((await dbOne<{ n: number }>('SELECT COUNT(*)::int AS n FROM purchase_ledger WHERE order_id = $1', [orderB])).n).toBe(1);
    expect((await dbOne<{ n: number }>('SELECT COUNT(*)::int AS n FROM sales_performance_ledger WHERE order_id = $1', [orderB])).n).toBe(1);
    expect(
      (await dbAll<{ amount_cents: string }>("SELECT amount_cents FROM purchase_ledger WHERE order_id = $1 AND entry_kind = 'ORDER_REFUND'", [orderB])).length
    ).toBe(0);
    // No freeze for an overpayment refund; risk stays NORMAL; order is dispatchable again.
    const afterExec = await dbOne<{ financial_state: string; risk_state: string }>('SELECT financial_state, risk_state FROM orders WHERE id = $1', [orderB]);
    expect(afterExec).toMatchObject({ financial_state: 'SETTLED', risk_state: 'NORMAL' });
    expect((await dbOne<{ n: number }>('SELECT COUNT(*)::int AS n FROM order_risk_freezes WHERE order_id = $1', [orderB])).n).toBe(0);
    // Customer-visible overpayment is cleared on the reconciliation view.
    const recon = await get(admin, `/api/admin/finance/reconciliation?orderId=${orderB}`);
    expect(recon.status).toBe(200);
    expect(recon.body.rows[0]).toMatchObject({
      financialState: 'SETTLED',
      pendingOverpaymentCents: 0,
      refundedOverpaymentCents: 20_000,
      effectiveGoodsCashCents: 1_000_000,
      outstandingCents: 0,
    });

    // Replay of the same execution key returns the stored execution; a new key is 409.
    const replayExec = await executeRefundRequest(refundId, {
      amountCents: 20_000,
      bankReference: 'REF-AT20-REPLAY',
      key: 'at20-exec-1',
    });
    // Same idempotency key with different payload is a 409 conflict (different bankReference/paidAt), not a second execution.
    expect(replayExec.status).toBe(409);
    expect(replayExec.body.error.code).toBe('idempotency_conflict');
    expect((await dbOne<{ n: number }>('SELECT COUNT(*)::int AS n FROM refund_executions WHERE refund_request_id = $1', [refundId])).n).toBe(1);
    // Executing the already-executed refund under a new key -> 409.
    const token2 = await stepUp(admin, ADMIN_EMAIL, 'REFUND_EXECUTE', `refund:${refundId}`, { amountCents: 20_000 });
    const again = await post(
      admin,
      `/api/admin/finance/refunds/${refundId}/executions`,
      {
        bankAccountId: bank2Id,
        bankReference: 'REF-AT20-2',
        paidAt: new Date().toISOString(),
        voucher: await uploadVoucher(admin),
        amountCents: 20_000,
        idempotencyKey: 'at20-exec-second',
      },
      { 'X-Step-Up-Token': token2 }
    );
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('refund_already_executed');
    // Audit carries the consumed step-up challenges.
    const auditRows = await dbAll<{ action: string; step_up_challenge_id: string | null }>(
      "SELECT action, step_up_challenge_id FROM audit_logs WHERE target_id = $1 AND action IN ('FINANCE_REFUND_APPROVED','FINANCE_REFUND_EXECUTED')",
      [refundId]
    );
    expect(auditRows.map(row => row.action).sort()).toEqual(['FINANCE_REFUND_APPROVED', 'FINANCE_REFUND_EXECUTED']);
    for (const row of auditRows) expect(row.step_up_challenge_id).not.toBeNull();
  });

  // =========================================================================
  // P20/P22 · AT22 partial payment protection + GOODS refund
  // =========================================================================
  it('AT22/AT24: partial payment cannot be settled or released normally; only an admin-approved + executed GOODS refund restores UNPAID', async () => {
    const receipt = await createReceipt(sales1, {
      orderId: orderC,
      bankReference: 'TX-AT22-1',
      amountCents: 300_000,
      key: 'at22-receipt-1',
    });
    expect(receipt.status, JSON.stringify(receipt.body)).toBe(201);
    expect(receipt.body.financialState).toBe('PARTIALLY_PAID');
    // Partial coverage blocks settlement (outstanding 7000.00).
    const settleAttempt = await settleOrder(sales1, orderC, 'at22-settle');
    expect(settleAttempt.status).toBe(409);
    expect(settleAttempt.body.error.code).toBe('not_fully_covered');
    expect(settleAttempt.body.outstandingCents).toBe(700_000);
    // Overpayment refund is impossible (nothing overpaid).
    const overRefund = await requestRefund(sales1, {
      orderId: orderC,
      refundKind: 'OVERPAYMENT',
      amountCents: 1,
      reason: 'none',
      key: 'at22-over-refund',
    });
    expect(overRefund.status).toBe(409);
    expect(overRefund.body.error.code).toBe('refund_exceeds_refundable');
    // GOODS refund above effective goods cash rejected.
    const overGoods = await requestRefund(sales1, {
      orderId: orderC,
      refundKind: 'GOODS',
      amountCents: 300_001,
      reason: 'too much',
      key: 'at22-goods-over',
    });
    expect(overGoods.status).toBe(409);
    expect(overGoods.body.error.code).toBe('refund_exceeds_refundable');
    // Request 3000.00 GOODS refund, admin approve, finance execute.
    const refundReq = await requestRefund(sales1, {
      orderId: orderC,
      refundKind: 'GOODS',
      amountCents: 300_000,
      reason: 'Customer cancelled before settlement',
      key: 'at22-goods-refund',
    });
    expect(refundReq.status, JSON.stringify(refundReq.body)).toBe(201);
    const refundId = refundReq.body.refund.id as string;
    const approved = await approveRefund(refundId, 'Approved for cancellation');
    expect(approved.status).toBe(200);
    expect(approved.body.financialState).toBe('REFUND_PENDING');
    const execution = await executeRefundRequest(refundId, { amountCents: 300_000, bankReference: 'REF-AT22-1', key: 'at22-exec-1' });
    expect(execution.status, JSON.stringify(execution.body)).toBe(201);
    // No active settlement: no negative ledgers exist (nothing was ever posted).
    expect(execution.body.financialState).toBe('UNPAID');
    expect((await dbOne<{ n: number }>('SELECT COUNT(*)::int AS n FROM purchase_ledger WHERE order_id = $1', [orderC])).n).toBe(0);
    expect((await dbOne<{ n: number }>('SELECT COUNT(*)::int AS n FROM sales_performance_ledger WHERE order_id = $1', [orderC])).n).toBe(0);
    expect((await dbOne<{ n: number }>('SELECT COUNT(*)::int AS n FROM order_risk_freezes WHERE order_id = $1', [orderC])).n).toBe(0);
    // After the real refund, effective goods cash is 0; a further GOODS refund is rejected.
    const more = await requestRefund(sales1, {
      orderId: orderC,
      refundKind: 'GOODS',
      amountCents: 1,
      reason: 'nothing left',
      key: 'at22-goods-none-left',
    });
    expect(more.status).toBe(409);
    // Reversal is not allowed for the pre-settlement receipt? It is not applied, so it *is* reversible;
    // the 013 release guard (funds_not_returned) is covered by backend-ops' release tests — here we prove
    // the money is fully returned before any release could pass.
    const recon = await get(admin, `/api/admin/finance/reconciliation?orderId=${orderC}`);
    expect(recon.body.rows[0]).toMatchObject({
      financialState: 'UNPAID',
      effectiveGoodsCashCents: 0,
      outstandingCents: 1_000_000,
      refundedGoodsCents: 300_000,
    });
  });

  // =========================================================================
  // P18 · AT21 idempotency, duplicate bank reference, validation
  // =========================================================================
  it('AT21: duplicate bank reference, over-allocation, non-USD, missing voucher, negative amount and idempotency digest conflicts are rejected', async () => {
    const order = await createConfirmedOrder({
      orderNo: 'OD-261215-0010',
      companyId: companyAId,
      customerUserId: customerAId,
      salesUserId: sales1Id,
      totalCents: 1_000_000,
    });
    orderG = order.orderId;
    const voucher = await uploadVoucher(admin);
    const receivedAt = new Date().toISOString();
    const good = await createReceipt(sales1, {
      orderId: orderG,
      bankReference: 'TX-AT21-1',
      amountCents: 1_000_000,
      key: 'at21-receipt-1',
      voucher,
      note: '=SUM(A1:A2)',
      receivedAt,
    });
    expect(good.status, JSON.stringify(good.body)).toBe(201);
    const receiptId = good.body.receipt.id as string;
    // Same key + same payload -> stored result, no second row.
    const replay = await createReceipt(sales1, {
      orderId: orderG,
      bankReference: 'TX-AT21-1',
      amountCents: 1_000_000,
      key: 'at21-receipt-1',
      voucher,
      note: '=SUM(A1:A2)',
      receivedAt,
    });
    expect(replay.status).toBe(200);
    expect(replay.body.idempotentReplay).toBe(true);
    expect(replay.body.receipt.id).toBe(receiptId);
    expect((await dbOne<{ n: number }>('SELECT COUNT(*)::int AS n FROM receipts WHERE order_id = $1', [orderG])).n).toBe(1);
    // Same key + different amount -> 409 idempotency_conflict.
    const conflict = await createReceipt(sales1, {
      orderId: orderG,
      bankReference: 'TX-AT21-1',
      amountCents: 999_999,
      key: 'at21-receipt-1',
      voucher,
      note: '=SUM(A1:A2)',
    });
    expect(conflict.status).toBe(409);
    expect(conflict.body.error.code).toBe('idempotency_conflict');
    // Same bank reference on a new key -> 409 duplicate_bank_reference.
    const duplicateRef = await createReceipt(sales1, {
      orderId: orderG,
      bankReference: 'TX-AT21-1',
      amountCents: 1_000,
      key: 'at21-receipt-dup',
      voucher,
    });
    expect(duplicateRef.status).toBe(409);
    expect(duplicateRef.body.error.code).toBe('duplicate_bank_reference');
    // Over-allocation: explicit goods > outstanding (already fully covered).
    const overAlloc = await createReceipt(sales1, {
      orderId: orderG,
      bankReference: 'TX-AT21-OVER',
      amountCents: 1_000_000,
      goodsAmountCents: 1_000_000,
      overpaymentCents: 0,
      key: 'at21-receipt-overalloc',
      voucher,
    });
    expect(overAlloc.status).toBe(409);
    expect(overAlloc.body.error.code).toBe('allocation_exceeds_outstanding');
    // goods + overpay != amount -> 400.
    const badSplit = await createReceipt(sales1, {
      orderId: orderG,
      bankReference: 'TX-AT21-SPLIT',
      amountCents: 1_000,
      goodsAmountCents: 900,
      overpaymentCents: 0,
      key: 'at21-receipt-badsplit',
      voucher,
    });
    expect(badSplit.status).toBe(400);
    // Non-USD currency.
    const eur = await createReceipt(sales1, {
      orderId: orderG,
      bankReference: 'TX-AT21-EUR',
      amountCents: 1_000,
      currency: 'EUR',
      key: 'at21-receipt-eur',
      voucher,
    });
    expect(eur.status).toBe(400);
    expect(eur.body.error.code).toBe('currency_not_supported');
    // Missing voucher.
    const noVoucher = await post(sales1, '/api/admin/finance/receipts', {
      orderId: orderG,
      bankAccountId: bank1Id,
      bankReference: 'TX-AT21-NOVOUCHER',
      payerName: 'X',
      amountCents: 1_000,
      receivedAt: new Date().toISOString(),
      idempotencyKey: 'at21-receipt-novoucher',
    });
    expect(noVoucher.status).toBe(400);
    expect(noVoucher.body.error.code).toBe('invalid_voucher');
    // Negative / zero amount.
    const negative = await createReceipt(sales1, {
      orderId: orderG,
      bankReference: 'TX-AT21-NEG',
      amountCents: -5,
      key: 'at21-receipt-neg',
      voucher,
    });
    expect(negative.status).toBe(400);
    expect(negative.body.error.code).toBe('invalid_amount');
    // Voucher checksum mismatch is rejected.
    const tampered = await post(sales1, '/api/admin/finance/receipts', {
      orderId: orderG,
      bankAccountId: bank1Id,
      bankReference: 'TX-AT21-TAMPER',
      payerName: 'X',
      amountCents: 1_000,
      receivedAt: new Date().toISOString(),
      voucher: { ...voucher, sha256: '0'.repeat(64) },
      idempotencyKey: 'at21-receipt-tamper',
    });
    expect(tampered.status).toBe(400);
    expect(tampered.body.error.code).toBe('voucher_sha_mismatch');
    // Receipt voucher download requires finance.read + scope; audit row written.
    const voucherDownload = await download(sales1, `/api/admin/finance/receipts/${receiptId}/voucher`);
    expect(voucherDownload.status).toBe(200);
    expect((voucherDownload.body as Buffer).subarray(0, 5).toString('latin1')).toBe('%PDF-');
    expect(voucherDownload.headers['content-disposition']).toContain('attachment');
    expect(voucherDownload.headers['x-content-type-options']).toBe('nosniff');
    expect(
      (await dbOne<{ n: number }>("SELECT COUNT(*)::int AS n FROM audit_logs WHERE action = 'FINANCE_VOUCHER_DOWNLOADED' AND target_id = $1", [receiptId])).n
    ).toBe(1);
    // Sales2 (no finance.read) cannot download; sales1's foreign-company receipt is 404.
    expect((await download(sales2, `/api/admin/finance/receipts/${receiptId}/voucher`)).status).toBe(403);
    // Missing idempotency key rejected.
    const noKey = await post(sales1, '/api/admin/finance/receipts', {
      orderId: orderG,
      bankAccountId: bank1Id,
      bankReference: 'TX-AT21-NOKEY',
      payerName: 'X',
      amountCents: 1_000,
      receivedAt: new Date().toISOString(),
      voucher,
    });
    expect(noKey.status).toBe(400);
    expect(noKey.body.error.code).toBe('invalid_idempotency_key');
  });

  // =========================================================================
  // P21 · AT24 receipt reversal (step-up) and applied-receipt guard
  // =========================================================================
  it('AT24: receipt reversal is admin-approved + step-up executed, appends a reversal marker without editing the original receipt, and re-applies no ledger rows', async () => {
    // orderG currently has one receipt of 10000.00 (from AT21), PAID_PENDING_RECONCILE.
    const receiptRow = await dbOne<{ id: string; amount_cents: string; status: string }>(
      "SELECT id, amount_cents, status FROM receipts WHERE order_id = $1",
      [orderG]
    );
    expect(receiptRow.status).toBe('ACTIVE');
    // Create reversal request (finance.reconcile or finance.reversal.approve).
    const created = await post(admin, '/api/admin/finance/reversals', {
      targetType: 'RECEIPT',
      targetId: receiptRow.id,
      reason: 'Mis-recorded receipt reference',
      idempotencyKey: 'at24-receipt-reversal-1',
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body.reversal.status).toBe('PENDING');
    const reversalId = created.body.reversal.id as string;
    // A second open reversal for the same target is rejected.
    const dupOpen = await post(admin, '/api/admin/finance/reversals', {
      targetType: 'RECEIPT',
      targetId: receiptRow.id,
      reason: 'duplicate',
      idempotencyKey: 'at24-receipt-reversal-dup',
    });
    expect(dupOpen.status).toBe(409);
    expect(dupOpen.body.error.code).toBe('reversal_already_open');
    // Execution before approval -> 409 (and no step-up token wasted).
    const earlyExec = await post(admin, `/api/admin/finance/reversals/${reversalId}/execute`, {
      idempotencyKey: 'at24-early-exec',
    });
    expect(earlyExec.status).toBe(409);
    expect(earlyExec.body.error.code).toBe('reversal_not_approved');
    // Decision without step-up -> 403.
    const noStep = await post(admin, `/api/admin/finance/reversals/${reversalId}/decision`, {
      decision: 'APPROVE',
      idempotencyKey: 'at24-decide-nostep',
    });
    expect(noStep.status).toBe(403);
    expect(noStep.body.error.code).toBe('step_up_required');
    // Approve with step-up.
    const approveToken = await stepUp(admin, ADMIN_EMAIL, 'REVERSAL_APPROVE', `reversal:${reversalId}`, { decision: 'approve' });
    const approved = await post(
      admin,
      `/api/admin/finance/reversals/${reversalId}/decision`,
      { decision: 'APPROVE', idempotencyKey: 'at24-decide-approve' },
      { 'X-Step-Up-Token': approveToken }
    );
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    expect(approved.body.reversal.status).toBe('APPROVED');
    // Execute without step-up -> 403.
    const execNoStep = await post(admin, `/api/admin/finance/reversals/${reversalId}/execute`, {
      idempotencyKey: 'at24-exec-nostep',
    });
    expect(execNoStep.status).toBe(403);
    expect(execNoStep.body.error.code).toBe('step_up_required');
    // Execute with step-up bound to {targetType,targetId}.
    const execToken = await stepUp(admin, ADMIN_EMAIL, 'REVERSAL_EXECUTE', `reversal:${reversalId}`, {
      targetType: 'RECEIPT',
      targetId: receiptRow.id,
    });
    const executed = await post(
      admin,
      `/api/admin/finance/reversals/${reversalId}/execute`,
      { note: 'Corrected after bank statement review', idempotencyKey: 'at24-exec-receipt' },
      { 'X-Step-Up-Token': execToken }
    );
    expect(executed.status, JSON.stringify(executed.body)).toBe(200);
    expect(executed.body.reversal.status).toBe('EXECUTED');
    expect(executed.body.financialState).toBe('UNPAID');
    // Original receipt row is retained (never deleted or edited in amount).
    const after = await dbOne<{ amount_cents: string; status: string; reversed_at: Date | null }>(
      'SELECT amount_cents, status, reversed_at FROM receipts WHERE id = $1',
      [receiptRow.id]
    );
    expect(Number(after.amount_cents)).toBe(1_000_000);
    expect(after.status).toBe('REVERSED');
    expect(after.reversed_at).not.toBeNull();
    const alloc = await dbOne<{ reversed_at: Date | null; reversal_id: string | null; applied_settlement_id: string | null }>(
      'SELECT reversed_at, reversal_id, applied_settlement_id FROM receipt_allocations WHERE receipt_id = $1',
      [receiptRow.id]
    );
    expect(alloc.reversed_at).not.toBeNull();
    expect(alloc.reversal_id).toBe(reversalId);
    expect(alloc.applied_settlement_id).toBeNull();
    // No ledger rows were created for a pre-settlement receipt reversal.
    expect((await dbOne<{ n: number }>('SELECT COUNT(*)::int AS n FROM purchase_ledger WHERE order_id = $1', [orderG])).n).toBe(0);
    expect((await dbOne<{ n: number }>('SELECT COUNT(*)::int AS n FROM sales_performance_ledger WHERE order_id = $1', [orderG])).n).toBe(0);
    // Audit + mandatory outbox posted.
    expect(
      (await dbOne<{ n: number }>("SELECT COUNT(*)::int AS n FROM audit_logs WHERE action = 'FINANCE_REVERSAL_EXECUTED' AND target_id = $1 AND step_up_challenge_id IS NOT NULL", [reversalId])).n
    ).toBe(1);
    expect(
      (await dbAll<{ event_type: string; mandatory: boolean }>("SELECT event_type, mandatory FROM domain_outbox WHERE order_id = $1 AND event_type = 'REVERSAL_POSTED'", [orderG])).length
    ).toBe(1);
    const events = await dbAll<{ event_type: string }>('SELECT event_type FROM order_finance_events WHERE order_id = $1', [orderG]);
    expect(events.map(event => event.event_type)).toContain('RECEIPT_REVERSED');

    // Receipts applied to an ACTIVE settlement cannot be reversed directly.
    const appliedAlloc = await dbOne<{ receipt_id: string }>(
      "SELECT receipt_id FROM receipt_allocations WHERE order_id = $1 AND applied_settlement_id IS NOT NULL LIMIT 1",
      [orderD]
    );
    const appliedTarget = await dbOne<{ id: string }>('SELECT id FROM receipts WHERE id = $1', [appliedAlloc.receipt_id]);
    const appliedReversal = await post(admin, '/api/admin/finance/reversals', {
      targetType: 'RECEIPT',
      targetId: appliedTarget.id,
      reason: 'try to reverse applied receipt',
      idempotencyKey: 'at24-applied-receipt-reversal',
    });
    expect(appliedReversal.status).toBe(409);
    expect(appliedReversal.body.error.code).toBe('receipt_applied_to_settlement');
  });

  // =========================================================================
  // P21 · Settlement reversal + append-only ledgers + freeze + re-settle
  // =========================================================================
  it('AT24: settlement reversal only appends negative ledger rows, keeps original settlement/receipt amounts, freezes remaining dispatch and allows re-settlement with a new seq', async () => {
    // orderF: receipt 10000 -> settle.
    const receiptRes = await createReceipt(sales1, {
      orderId: orderF,
      bankReference: 'TX-AT24-F1',
      amountCents: 1_000_000,
      key: 'at24f-receipt-1',
    });
    expect(receiptRes.status, JSON.stringify(receiptRes.body)).toBe(201);
    const settleRes = await settleOrder(sales1, orderF, 'at24f-settle-1');
    expect(settleRes.status, JSON.stringify(settleRes.body)).toBe(200);
    const settlementId = settleRes.body.settlement.id as string;
    const originalPurchase = await dbOne<{ id: string; amount_cents: string }>(
      "SELECT id, amount_cents FROM purchase_ledger WHERE order_id = $1 AND entry_kind = 'ORDER_PURCHASE' AND source_id = $2",
      [orderF, settlementId]
    );
    const originalPerformance = await dbOne<{ id: string; amount_cents: string }>(
      "SELECT id, amount_cents FROM sales_performance_ledger WHERE order_id = $1 AND entry_kind = 'ORDER_NET_RECEIPT' AND source_id = $2",
      [orderF, settlementId]
    );
    // Request reversal of the settlement.
    const created = await post(admin, '/api/admin/finance/reversals', {
      targetType: 'SETTLEMENT',
      targetId: settlementId,
      reason: 'Duplicate settlement keyed in error',
      idempotencyKey: 'at24f-reversal-1',
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const reversalId = created.body.reversal.id as string;
    // Approve + execute with step-up.
    const approveToken = await stepUp(admin, ADMIN_EMAIL, 'REVERSAL_APPROVE', `reversal:${reversalId}`, { decision: 'approve' });
    const approved = await post(
      admin,
      `/api/admin/finance/reversals/${reversalId}/decision`,
      { decision: 'APPROVE', idempotencyKey: 'at24f-decide' },
      { 'X-Step-Up-Token': approveToken }
    );
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    const execToken = await stepUp(admin, ADMIN_EMAIL, 'REVERSAL_EXECUTE', `reversal:${reversalId}`, {
      targetType: 'SETTLEMENT',
      targetId: settlementId,
    });
    const executed = await post(
      admin,
      `/api/admin/finance/reversals/${reversalId}/execute`,
      { note: 'Wrong order settled; re-settle after correction', idempotencyKey: 'at24f-exec' },
      { 'X-Step-Up-Token': execToken }
    );
    expect(executed.status, JSON.stringify(executed.body)).toBe(200);
    expect(executed.body.financialState).toBe('REVERSED');
    expect(executed.body.anomalyId).not.toBeNull();
    expect(executed.body.riskFreezeId).not.toBeNull();
    expect(executed.body.order.riskState).toBe('FROZEN');

    // Original settlement/receipt rows are never edited or deleted.
    const settlementRow = await dbOne<{ status: string; order_total_cents: string; goods_cash_cents: string; reversal_id: string | null; reversed_at: Date | null }>(
      'SELECT status, order_total_cents, goods_cash_cents, reversal_id, reversed_at FROM order_settlements WHERE id = $1',
      [settlementId]
    );
    expect(settlementRow).toMatchObject({ status: 'REVERSED', reversal_id: reversalId });
    expect(Number(settlementRow.order_total_cents)).toBe(1_000_000);
    expect(Number(settlementRow.goods_cash_cents)).toBe(1_000_000);
    expect(settlementRow.reversed_at).not.toBeNull();
    const receiptRow = await dbOne<{ amount_cents: string; status: string }>('SELECT amount_cents, status FROM receipts WHERE order_id = $1', [orderF]);
    expect(Number(receiptRow.amount_cents)).toBe(1_000_000);
    expect(receiptRow.status).toBe('ACTIVE');
    // Allocations/fees un-applied, original allocation retained.
    const allocRows = await dbAll<{ applied_settlement_id: string | null; reversed_at: Date | null }>(
      'SELECT applied_settlement_id, reversed_at FROM receipt_allocations WHERE order_id = $1',
      [orderF]
    );
    expect(allocRows).toHaveLength(1);
    expect(allocRows[0].applied_settlement_id).toBeNull();
    expect(allocRows[0].reversed_at).toBeNull();

    // Append-only negative purchase/performance rows, linked to the originals.
    const purchaseRows = await dbAll<{ id: string; entry_kind: string; amount_cents: string; original_entry_id: string | null; source_id: string; sales_user_id: string }>(
      "SELECT id, entry_kind, amount_cents, original_entry_id, source_id, sales_user_id FROM purchase_ledger WHERE order_id = $1 ORDER BY created_at",
      [orderF]
    );
    expect(purchaseRows).toHaveLength(2);
    const purchaseReversal = purchaseRows.find(row => row.entry_kind === 'ORDER_REVERSAL')!;
    expect(Number(purchaseReversal.amount_cents)).toBe(-1_000_000);
    expect(purchaseReversal.original_entry_id).toBe(originalPurchase.id);
    expect(purchaseReversal.source_id).toBe(reversalId);
    // The original purchase row is untouched.
    const purchaseAfter = await dbOne<{ amount_cents: string; entry_kind: string }>('SELECT amount_cents, entry_kind FROM purchase_ledger WHERE id = $1', [originalPurchase.id]);
    expect(purchaseAfter).toMatchObject({ entry_kind: 'ORDER_PURCHASE' });
    expect(Number(purchaseAfter.amount_cents)).toBe(1_000_000);

    const perfRows = await dbAll<{ entry_kind: string; amount_cents: string; original_entry_id: string | null; sales_user_id: string; effective_at: Date }>(
      'SELECT entry_kind, amount_cents, original_entry_id, sales_user_id, effective_at FROM sales_performance_ledger WHERE order_id = $1 ORDER BY created_at',
      [orderF]
    );
    expect(perfRows).toHaveLength(2);
    const perfReversal = perfRows.find(row => row.entry_kind === 'ORDER_REVERSAL')!;
    expect(Number(perfReversal.amount_cents)).toBe(-1_000_000);
    expect(perfReversal.original_entry_id).toBe(originalPerformance.id);
    expect(perfReversal.sales_user_id).toBe(sales1Id);
    expect(Number((await dbOne<{ amount_cents: string }>('SELECT amount_cents FROM sales_performance_ledger WHERE id = $1', [originalPerformance.id])).amount_cents)).toBe(1_000_000);

    // Fulfilment lock cleared, inventory back to RESERVED, risk FROZEN + anomaly + freeze.
    const orderState = await dbOne<{ financial_state: string; risk_state: string; inventory_state: string; fulfillment_state: string }>(
      'SELECT financial_state, risk_state, inventory_state, fulfillment_state FROM orders WHERE id = $1',
      [orderF]
    );
    expect(orderState).toMatchObject({
      financial_state: 'REVERSED',
      risk_state: 'FROZEN',
      inventory_state: 'RESERVED',
      fulfillment_state: 'NOT_STARTED',
    });
    const reservation = await dbOne<{ fulfillment_locked_at: Date | null; fulfillment_lock_settlement_id: string | null }>(
      'SELECT fulfillment_locked_at, fulfillment_lock_settlement_id FROM order_reservations WHERE order_id = $1',
      [orderF]
    );
    expect(reservation.fulfillment_locked_at).toBeNull();
    expect(reservation.fulfillment_lock_settlement_id).toBeNull();
    const anomaly = await dbOne<{ id: string; source_type: string; status: string; severity: string }>(
      'SELECT id, source_type, status, severity FROM finance_anomalies WHERE order_id = $1',
      [orderF]
    );
    expect(anomaly).toMatchObject({ source_type: 'REVERSAL', status: 'OPEN', severity: 'HIGH' });
    const freeze = await dbOne<{ id: string; freeze_type: string; status: string; anomaly_id: string | null }>(
      'SELECT id, freeze_type, status, anomaly_id FROM order_risk_freezes WHERE order_id = $1',
      [orderF]
    );
    expect(freeze).toMatchObject({ freeze_type: 'FINANCE_ANOMALY', status: 'ACTIVE', anomaly_id: anomaly.id });
    const events = (await dbAll<{ event_type: string }>('SELECT event_type FROM order_finance_events WHERE order_id = $1', [orderF])).map(event => event.event_type);
    expect(events).toEqual(expect.arrayContaining(['SETTLEMENT_REVERSED', 'ANOMALY_OPENED', 'RISK_FROZEN']));

    // Re-settlement gets the next sequence number; the freeze remains until reviewed.
    const resettle = await settleOrder(sales1, orderF, 'at24f-settle-2');
    expect(resettle.status, JSON.stringify(resettle.body)).toBe(200);
    expect(resettle.body.settlement.settlementSeq).toBe(2);
    expect(resettle.body.financialState).toBe('SETTLED');
    expect((await dbOne<{ risk_state: string; inventory_state: string }>('SELECT risk_state, inventory_state FROM orders WHERE id = $1', [orderF])).risk_state).toBe('FROZEN');
    expect((await dbOne<{ inventory_state: string }>('SELECT inventory_state FROM orders WHERE id = $1', [orderF])).inventory_state).toBe('FULFILLMENT_LOCKED');
    // Exactly one ACTIVE settlement, original settlement history kept.
    expect((await dbAll<{ status: string }>('SELECT status FROM order_settlements WHERE order_id = $1 ORDER BY settlement_seq', [orderF])).map(row => row.status)).toEqual(['REVERSED', 'ACTIVE']);
  });

  // =========================================================================
  // P21 · AT25 spot checks / anomalies / freezes (independent of dispatch)
  // =========================================================================
  it('AT25: unreviewed normal orders stay NORMAL; a PASSED review does not block; EXCEPTION_FOUND freezes the order until the anomaly is resolved', async () => {
    // Order D was settled in AT19 and never reviewed: it remains SETTLED/NORMAL with no freeze.
    const normal = await dbOne<{ risk_state: string; financial_state: string }>('SELECT risk_state, financial_state FROM orders WHERE id = $1', [orderD]);
    expect(normal).toMatchObject({ risk_state: 'NORMAL', financial_state: 'SETTLED' });
    expect((await dbOne<{ n: number }>('SELECT COUNT(*)::int AS n FROM order_risk_freezes WHERE order_id = $1 AND status = $2', [orderD, 'ACTIVE'])).n).toBe(0);
    expect((await dbOne<{ n: number }>('SELECT COUNT(*)::int AS n FROM finance_reviews WHERE order_id = $1', [orderD])).n).toBe(0);

    // Order E: receipt + settle first.
    const receipt = await createReceipt(sales1, { orderId: orderE, bankReference: 'TX-AT25-1', amountCents: 1_000_000, key: 'at25-receipt-1' });
    expect(receipt.status, JSON.stringify(receipt.body)).toBe(201);
    const settled = await settleOrder(sales1, orderE, 'at25-settle-1');
    expect(settled.status, JSON.stringify(settled.body)).toBe(200);
    expect((await dbOne<{ risk_state: string }>('SELECT risk_state FROM orders WHERE id = $1', [orderE])).risk_state).toBe('NORMAL');

    // A PASSED spot check does not block fulfilment.
    const passed = await post(admin, '/api/admin/finance/reviews', {
      orderId: orderE,
      outcome: 'PASSED',
      findings: 'Receipt, fee and settlement match the bank statement.',
      idempotencyKey: 'at25-review-passed',
    });
    expect(passed.status, JSON.stringify(passed.body)).toBe(201);
    expect(passed.body.review.status).toBe('PASSED');
    expect(passed.body.anomalyId).toBeNull();
    expect((await dbOne<{ risk_state: string }>('SELECT risk_state FROM orders WHERE id = $1', [orderE])).risk_state).toBe('NORMAL');
    expect((await dbOne<{ n: number }>('SELECT COUNT(*)::int AS n FROM order_risk_freezes WHERE order_id = $1', [orderE])).n).toBe(0);
    const passedEvents = (await dbAll<{ event_type: string }>('SELECT event_type FROM order_finance_events WHERE order_id = $1', [orderE])).map(event => event.event_type);
    expect(passedEvents).toEqual(expect.arrayContaining(['REVIEW_OPENED', 'REVIEW_CLOSED']));

    // EXCEPTION_FOUND creates an anomaly + ACTIVE freeze and blocks remaining dispatch.
    const exception = await post(admin, '/api/admin/finance/reviews', {
      orderId: orderE,
      outcome: 'EXCEPTION_FOUND',
      findings: 'Bank reference on the receipt does not match the statement.',
      anomaly: {
        severity: 'HIGH',
        title: 'Receipt bank reference mismatch',
        description: 'Receipt TX-AT25-1 could not be matched to the bank statement.',
      },
      idempotencyKey: 'at25-review-exception',
    });
    expect(exception.status, JSON.stringify(exception.body)).toBe(201);
    expect(exception.body.review.status).toBe('EXCEPTION_FOUND');
    const anomalyId = exception.body.anomalyId as string;
    const freezeId = exception.body.riskFreezeId as string;
    expect(anomalyId).toBeTruthy();
    expect(freezeId).toBeTruthy();
    const frozen = await dbOne<{ risk_state: string; financial_state: string }>('SELECT risk_state, financial_state FROM orders WHERE id = $1', [orderE]);
    expect(frozen).toMatchObject({ risk_state: 'FROZEN', financial_state: 'SETTLED' });
    const anomalyRow = await dbOne<{ status: string; source_type: string; source_id: string; severity: string }>(
      'SELECT status, source_type, source_id, severity FROM finance_anomalies WHERE id = $1',
      [anomalyId]
    );
    expect(anomalyRow).toMatchObject({ status: 'OPEN', source_type: 'REVIEW', severity: 'HIGH' });
    expect(anomalyRow.source_id).toBe(exception.body.review.id);
    const freezeRow = await dbOne<{ status: string; freeze_type: string; anomaly_id: string | null }>(
      'SELECT status, freeze_type, anomaly_id FROM order_risk_freezes WHERE id = $1',
      [freezeId]
    );
    expect(freezeRow).toMatchObject({ status: 'ACTIVE', freeze_type: 'FINANCE_ANOMALY', anomaly_id: anomalyId });
    // Outbox: mandatory anomaly notification + risk frozen.
    const outboxTypes = (await dbAll<{ event_type: string; mandatory: boolean }>('SELECT event_type, mandatory FROM domain_outbox WHERE order_id = $1', [orderE]));
    expect(outboxTypes.some(e => e.event_type === 'FINANCE_ANOMALY_OPENED' && e.mandatory === true)).toBe(true);
    expect(outboxTypes.some(e => e.event_type === 'FINANCE_RISK_FROZEN')).toBe(true);

    // One open anomaly per order.
    const manualConflict = await post(admin, '/api/admin/finance/anomalies', {
      orderId: orderE,
      severity: 'LOW',
      title: 'Duplicate',
      description: 'Should be rejected',
      idempotencyKey: 'at25-manual-conflict',
    });
    expect(manualConflict.status).toBe(409);
    expect(manualConflict.body.error.code).toBe('anomaly_already_open');
    // A freeze whose anomaly is still open cannot be released manually.
    const releaseBlocked = await post(admin, `/api/admin/finance/risk-freezes/${freezeId}/release`, {
      reason: 'try to release early',
      idempotencyKey: 'at25-release-blocked',
    });
    expect(releaseBlocked.status).toBe(409);
    expect(releaseBlocked.body.error.code).toBe('anomaly_not_resolved');

    // Resolving the anomaly releases the freeze and restores NORMAL risk.
    const resolved = await post(admin, `/api/admin/finance/anomalies/${anomalyId}/resolve`, {
      resolution: 'RESOLVED',
      note: 'Bank confirmed the reference; no adjustment needed.',
      idempotencyKey: 'at25-resolve-1',
    });
    expect(resolved.status, JSON.stringify(resolved.body)).toBe(200);
    expect(resolved.body.anomaly.status).toBe('RESOLVED');
    expect(resolved.body.releasedRiskFreezeIds).toEqual([freezeId]);
    expect(resolved.body.order.riskState).toBe('NORMAL');
    const afterResolve = await dbOne<{ risk_state: string }>('SELECT risk_state FROM orders WHERE id = $1', [orderE]);
    expect(afterResolve.risk_state).toBe('NORMAL');
    const releasedFreeze = await dbOne<{ status: string; released_at: Date | null; release_note: string | null }>(
      'SELECT status, released_at, release_note FROM order_risk_freezes WHERE id = $1',
      [freezeId]
    );
    expect(releasedFreeze.status).toBe('RELEASED');
    expect(releasedFreeze.released_at).not.toBeNull();
    expect(releasedFreeze.release_note).toContain('Anomaly resolved');
    const resolvedEvents = (await dbAll<{ event_type: string }>('SELECT event_type FROM order_finance_events WHERE order_id = $1', [orderE])).map(event => event.event_type);
    expect(resolvedEvents).toEqual(expect.arrayContaining(['ANOMALY_OPENED', 'RISK_FROZEN', 'RISK_RELEASED', 'ANOMALY_RESOLVED']));
    // Releasing the same freeze again is rejected.
    const releaseAgain = await post(admin, `/api/admin/finance/risk-freezes/${freezeId}/release`, {
      reason: 'again',
      idempotencyKey: 'at25-release-again',
    });
    expect(releaseAgain.status).toBe(409);
    expect(releaseAgain.body.error.code).toBe('freeze_not_active');

    // Manual anomaly + manual release after resolution works too.
    const manual = await post(admin, '/api/admin/finance/anomalies', {
      orderId: orderE,
      severity: 'MEDIUM',
      title: 'Manual hold for reconciliation',
      description: 'Waiting for bank confirmation on an unrelated transfer.',
      idempotencyKey: 'at25-manual-1',
    });
    expect(manual.status, JSON.stringify(manual.body)).toBe(201);
    expect(manual.body.riskFreezeId).toBeTruthy();
    expect((await dbOne<{ risk_state: string }>('SELECT risk_state FROM orders WHERE id = $1', [orderE])).risk_state).toBe('FROZEN');
    const resolved2 = await post(admin, `/api/admin/finance/anomalies/${manual.body.anomaly.id}/resolve`, {
      resolution: 'DISMISSED',
      note: 'False alarm; bank confirmed.',
      idempotencyKey: 'at25-resolve-2',
    });
    expect(resolved2.status).toBe(200);
    expect(resolved2.body.order.riskState).toBe('NORMAL');
    // Listing endpoints reflect the state.
    const anomalyList = await get(admin, `/api/admin/finance/anomalies?orderId=${orderE}&status=RESOLVED`);
    expect(anomalyList.status).toBe(200);
    expect(anomalyList.body.total).toBe(1);
    const dismissedList = await get(admin, `/api/admin/finance/anomalies?orderId=${orderE}&status=DISMISSED`);
    expect(dismissedList.body.total).toBe(1);
    const freezeList = await get(admin, `/api/admin/finance/risk-freezes?orderId=${orderE}&status=RELEASED`);
    expect(freezeList.status).toBe(200);
    expect(freezeList.body.total).toBe(2);
    // Customers can never see reviews/anomalies/freezes through the customer DTO.
    const customerFinance = await get(customerA, `/api/customer/orders/${orderE}/finance`);
    expect(customerFinance.status).toBe(200);
    const raw = JSON.stringify(customerFinance.body);
    expect(raw).not.toContain('anomaly');
    expect(raw).not.toContain('riskFreeze');
    expect(raw).not.toContain('Bank reference');
  });

  // =========================================================================
  // P20/P22 · Goods refund after settlement: freeze, tier retention and cross-month attribution
  // =========================================================================
  it('AT34/AT35: GOODS refund after settlement creates REFUND_AFTER_SETTLEMENT freeze, keeps the achieved tier, and deducts in the refund period from the ORIGINAL salesperson', async () => {
    // Company C: order H (10000.00) settle -> tier silver (10000.00 >= 5000.00).
    const receipt = await createReceipt(sales1, { orderId: orderH, bankReference: 'TX-AT34-1', amountCents: 1_000_000, key: 'at34-receipt-1' });
    expect(receipt.status, JSON.stringify(receipt.body)).toBe(201);
    const settled = await settleOrder(sales1, orderH, 'at34-settle-1');
    expect(settled.status, JSON.stringify(settled.body)).toBe(200);
    expect(settled.body.tier.newTierId).toBe(silverTierId);
    expect((await dbOne<{ tier_id: string | null }>('SELECT tier_id FROM customer_companies WHERE id = $1', [companyCId])).tier_id).toBe(silverTierId);

    // Sales1 creates a SELF export for company C BEFORE the reassignment (scope-revocation test later).
    const salesExport = await post(sales1, '/api/admin/finance/exports', {
      reportType: 'FINANCE_RECONCILIATION',
      format: 'CSV',
      filters: { companyId: companyCId },
      idempotencyKey: 'at34-sales-export-1',
    });
    expect(salesExport.status, JSON.stringify(salesExport.body)).toBe(201);
    const salesExportId = salesExport.body.export.id as string;

    // Reassign company C to sales2; historical performance must stay with sales1.
    await pool.query('UPDATE customer_companies SET assigned_sales_user_id = $2, updated_at = now() WHERE id = $1', [companyCId, sales2Id]);
    // Sales1 can no longer read company C finance.
    expect((await get(sales1, `/api/sales/finance/reconciliation?companyId=${companyCId}`)).status).toBe(404);

    // Admin requests a 6000.00 GOODS refund on order H; paidAt is in the previous month.
    const paidAt = new Date(Date.now() - 35 * 24 * 3600 * 1000);
    const refundReq = await requestRefund(admin, {
      orderId: orderH,
      refundKind: 'GOODS',
      amountCents: 600_000,
      reason: 'Partial goods return after settlement (cross-month)',
      key: 'at34-refund-request',
    });
    expect(refundReq.status, JSON.stringify(refundReq.body)).toBe(201);
    const refundId = refundReq.body.refund.id as string;
    const approved = await approveRefund(refundId, 'Goods return approved');
    expect(approved.status).toBe(200);
    const execution = await executeRefundRequest(refundId, {
      amountCents: 600_000,
      bankReference: 'REF-AT34-1',
      paidAt: paidAt.toISOString(),
      key: 'at34-exec-1',
    });
    expect(execution.status, JSON.stringify(execution.body)).toBe(201);
    expect(execution.body.financialState).toBe('PARTIALLY_REFUNDED');
    expect(execution.body.anomalyId).toBeNull();
    expect(execution.body.riskFreezeId).toBeTruthy();

    // REFUND_AFTER_SETTLEMENT freeze + risk FROZEN (no dispatch happened, so no anomaly queue entry).
    const orderState = await dbOne<{ financial_state: string; risk_state: string }>('SELECT financial_state, risk_state FROM orders WHERE id = $1', [orderH]);
    expect(orderState).toMatchObject({ financial_state: 'PARTIALLY_REFUNDED', risk_state: 'FROZEN' });
    const freeze = await dbOne<{ freeze_type: string; status: string; anomaly_id: string | null }>(
      'SELECT freeze_type, status, anomaly_id FROM order_risk_freezes WHERE id = $1',
      [execution.body.riskFreezeId]
    );
    expect(freeze).toMatchObject({ freeze_type: 'REFUND_AFTER_SETTLEMENT', status: 'ACTIVE', anomaly_id: null });
    expect((await dbOne<{ n: number }>('SELECT COUNT(*)::int AS n FROM finance_anomalies WHERE order_id = $1', [orderH])).n).toBe(0);

    // Purchase/performance negative rows: linked to originals, attributed to ORIGINAL salesperson,
    // effective at the actual refund paidAt (previous month), not the settlement time.
    const purchasePurchase = await dbOne<{ id: string; sales_user_id: string }>(
      "SELECT id, sales_user_id FROM purchase_ledger WHERE order_id = $1 AND entry_kind = 'ORDER_PURCHASE'",
      [orderH]
    );
    const refundPurchase = await dbOne<{ amount_cents: string; original_entry_id: string; sales_user_id: string; effective_at: Date; source_type: string; source_id: string }>(
      "SELECT amount_cents, original_entry_id, sales_user_id, effective_at, source_type, source_id FROM purchase_ledger WHERE order_id = $1 AND entry_kind = 'ORDER_REFUND'",
      [orderH]
    );
    expect(Number(refundPurchase.amount_cents)).toBe(-600_000);
    expect(refundPurchase.original_entry_id).toBe(purchasePurchase.id);
    expect(refundPurchase.sales_user_id).toBe(sales1Id);
    expect(refundPurchase.source_type).toBe('REFUND_EXECUTION');
    expect(refundPurchase.source_id).toBe(execution.body.execution.id);
    expect(new Date(refundPurchase.effective_at).toISOString()).toBe(paidAt.toISOString());
    // Month of effective_at differs from the settlement month (cross-month).
    expect(new Date(refundPurchase.effective_at).getUTCMonth()).not.toBe(new Date().getUTCMonth());

    const perfOriginal = await dbOne<{ id: string; sales_user_id: string }>(
      "SELECT id, sales_user_id FROM sales_performance_ledger WHERE order_id = $1 AND entry_kind = 'ORDER_NET_RECEIPT'",
      [orderH]
    );
    const perfRefund = await dbOne<{ amount_cents: string; original_entry_id: string; sales_user_id: string; effective_at: Date }>(
      "SELECT amount_cents, original_entry_id, sales_user_id, effective_at FROM sales_performance_ledger WHERE order_id = $1 AND entry_kind = 'ORDER_REFUND'",
      [orderH]
    );
    expect(Number(perfRefund.amount_cents)).toBe(-600_000);
    expect(perfRefund.original_entry_id).toBe(perfOriginal.id);
    // Original salesperson (sales1), NOT the new owner (sales2), even though the company was reassigned.
    expect(perfRefund.sales_user_id).toBe(sales1Id);
    expect(perfRefund.sales_user_id).not.toBe(sales2Id);
    expect(new Date(perfRefund.effective_at).toISOString()).toBe(paidAt.toISOString());
    // Original positive rows unchanged.
    expect((await dbOne<{ sales_user_id: string }>('SELECT sales_user_id FROM sales_performance_ledger WHERE id = $1', [perfOriginal.id])).sales_user_id).toBe(sales1Id);

    // Effective purchase = 10000 - 6000 = 4000 < silver threshold 5000, yet the achieved tier is KEPT
    // (R04-Q03: only the no-purchase downgrade rule may lower a tier).
    expect((await dbOne<{ tier_id: string | null }>('SELECT tier_id FROM customer_companies WHERE id = $1', [companyCId])).tier_id).toBe(silverTierId);
    const tierHistory = await dbAll<{ change_reason: string }>('SELECT change_reason FROM customer_tier_history WHERE company_id = $1 ORDER BY created_at', [companyCId]);
    expect(tierHistory.map(row => row.change_reason)).toEqual(['PURCHASE_PROMOTION']);
    expect(tierHistory.some(row => row.change_reason === 'NO_PURCHASE_DOWNGRADE')).toBe(false);

    // Export scope revocation: sales1 created the export before reassignment; download now fails,
    // and succeeds again once the company is reassigned back.
    const revokedDownload = await download(sales1, `/api/admin/finance/exports/${salesExportId}/download`);
    expect(revokedDownload.status).toBe(403);
    expect(revokedDownload.body.error?.code ?? JSON.parse((revokedDownload.body as Buffer).toString('utf8')).error.code).toBe('export_scope_changed');
    await pool.query('UPDATE customer_companies SET assigned_sales_user_id = $2, updated_at = now() WHERE id = $1', [companyCId, sales1Id]);
    const restoredDownload = await download(sales1, `/api/admin/finance/exports/${salesExportId}/download`);
    expect(restoredDownload.status).toBe(200);
  });

  // =========================================================================
  // P22 · Offline purchases, dedupe, self-approval guard, tier promotion
  // =========================================================================
  it('AT34: offline purchase request/approval writes both ledgers and recalculates the tier; invoice/voucher duplicates and self-approval are rejected', async () => {
    const today = new Date().toISOString().slice(0, 10);
    const voucherOff1 = await uploadVoucher(admin);
    // sales1 requests an offline purchase for company C (currently assigned to sales1).
    const created = await post(sales1, '/api/admin/finance/offline-purchases', {
      companyId: companyCId,
      purchaseDate: today,
      amountCents: 1_600_000,
      invoiceNo: 'INV-AT34-1',
      description: 'Offline order paid by bank transfer',
      voucher: voucherOff1,
      idempotencyKey: 'at34-offline-1',
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body.offlinePurchase).toMatchObject({
      status: 'PENDING',
      salesUserId: sales1Id,
      amountCents: 1_600_000,
      invoiceNo: 'INV-AT34-1',
    });
    const offlineId = created.body.offlinePurchase.id as string;
    expect((await dbOne<{ n: number }>('SELECT COUNT(*)::int AS n FROM purchase_ledger WHERE offline_purchase_id = $1', [offlineId])).n).toBe(0);

    // Duplicate invoice for the same company.
    const dupInvoice = await post(sales1, '/api/admin/finance/offline-purchases', {
      companyId: companyCId,
      purchaseDate: today,
      amountCents: 100,
      invoiceNo: 'INV-AT34-1',
      voucher: await uploadVoucher(admin),
      idempotencyKey: 'at34-offline-dup-invoice',
    });
    expect(dupInvoice.status).toBe(409);
    expect(dupInvoice.body.error.code).toBe('duplicate_offline_purchase_invoice');
    // Duplicate voucher SHA.
    const dupVoucher = await post(sales1, '/api/admin/finance/offline-purchases', {
      companyId: companyCId,
      purchaseDate: today,
      amountCents: 100,
      invoiceNo: 'INV-AT34-OTHER',
      voucher: voucherOff1,
      idempotencyKey: 'at34-offline-dup-voucher',
    });
    expect(dupVoucher.status).toBe(409);
    expect(dupVoucher.body.error.code).toBe('duplicate_voucher');
    // sales1 cannot request for company B (not assigned).
    const foreign = await post(sales1, '/api/admin/finance/offline-purchases', {
      companyId: companyBId,
      purchaseDate: today,
      amountCents: 100,
      invoiceNo: 'INV-AT34-FOREIGN',
      voucher: await uploadVoucher(admin),
      idempotencyKey: 'at34-offline-foreign',
    });
    expect(foreign.status).toBe(404);

    // Manager approves sales1's request (different person -> allowed).
    const approved = await post(manager, `/api/admin/finance/offline-purchases/${offlineId}/decision`, {
      decision: 'APPROVE',
      idempotencyKey: 'at34-offline-approve-1',
    });
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    expect(approved.body.offlinePurchase.status).toBe('APPROVED');
    // Both ledgers written in the approval transaction.
    const offlinePurchase = await dbOne<{ amount_cents: string; sales_user_id: string; source_id: string; entry_kind: string; effective_at: Date }>(
      'SELECT amount_cents, sales_user_id, source_id, entry_kind, effective_at FROM purchase_ledger WHERE offline_purchase_id = $1',
      [offlineId]
    );
    expect(offlinePurchase).toMatchObject({ entry_kind: 'OFFLINE_PURCHASE', sales_user_id: sales1Id, source_id: offlineId });
    expect(Number(offlinePurchase.amount_cents)).toBe(1_600_000);
    const offlinePerf = await dbOne<{ amount_cents: string; sales_user_id: string; source_id: string; entry_kind: string }>(
      'SELECT amount_cents, sales_user_id, source_id, entry_kind FROM sales_performance_ledger WHERE offline_purchase_id = $1',
      [offlineId]
    );
    expect(offlinePerf).toMatchObject({ entry_kind: 'OFFLINE_PURCHASE', sales_user_id: sales1Id, source_id: offlineId });
    expect(Number(offlinePerf.amount_cents)).toBe(1_600_000);
    expect((await dbAll<{ event_type: string }>("SELECT event_type FROM domain_outbox WHERE company_id = $1 AND event_type IN ('OFFLINE_PURCHASE_REQUESTED','OFFLINE_PURCHASE_APPROVED')", [companyCId])).length).toBe(2);
    // Effective purchase: 4000 + 16000 = 20000 -> gold promotion (threshold 20000.00).
    expect(approved.body.tier.changed).toBe(true);
    expect((await dbOne<{ tier_id: string | null }>('SELECT tier_id FROM customer_companies WHERE id = $1', [companyCId])).tier_id).toBe(goldTierId);
    // Repeated decision -> 409.
    const again = await post(manager, `/api/admin/finance/offline-purchases/${offlineId}/decision`, {
      decision: 'APPROVE',
      idempotencyKey: 'at34-offline-approve-again',
    });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('offline_purchase_already_decided');
    // Offline purchase never creates an order/receipt/settlement.
    expect((await dbOne<{ n: number }>('SELECT COUNT(*)::int AS n FROM orders WHERE company_id = $1', [companyCId])).n).toBe(1);
    expect((await dbOne<{ n: number }>('SELECT COUNT(*)::int AS n FROM receipts WHERE company_id = $1', [companyCId])).n).toBe(1);
    expect((await dbOne<{ n: number }>('SELECT COUNT(*)::int AS n FROM order_settlements WHERE company_id = $1', [companyCId])).n).toBe(1);

    // Self-approval: a manager submits a request and cannot approve it themselves; admin may.
    const managerReq = await post(manager, '/api/admin/finance/offline-purchases', {
      companyId: companyCId,
      purchaseDate: today,
      amountCents: 1_000,
      invoiceNo: 'INV-AT34-MGR',
      description: 'Manager-submitted offline purchase',
      salesUserId: sales1Id,
      voucher: await uploadVoucher(admin),
      idempotencyKey: 'at34-offline-mgr-1',
    });
    expect(managerReq.status, JSON.stringify(managerReq.body)).toBe(201);
    expect(managerReq.body.offlinePurchase.salesUserId).toBe(sales1Id);
    const managerId2 = managerReq.body.offlinePurchase.id as string;
    const selfApprove = await post(manager, `/api/admin/finance/offline-purchases/${managerId2}/decision`, {
      decision: 'APPROVE',
      idempotencyKey: 'at34-offline-mgr-self',
    });
    expect(selfApprove.status).toBe(409);
    expect(selfApprove.body.error.code).toBe('self_approval_forbidden');
    const adminApprove = await post(admin, `/api/admin/finance/offline-purchases/${managerId2}/decision`, {
      decision: 'APPROVE',
      idempotencyKey: 'at34-offline-mgr-admin',
    });
    expect(adminApprove.status, JSON.stringify(adminApprove.body)).toBe(200);
    expect(adminApprove.body.offlinePurchase.status).toBe('APPROVED');
    // Rejection requires a note (use a fresh request).
    const rejectReq = await post(sales1, '/api/admin/finance/offline-purchases', {
      companyId: companyCId,
      purchaseDate: today,
      amountCents: 5_000,
      invoiceNo: 'INV-AT34-REJECT',
      voucher: await uploadVoucher(admin),
      idempotencyKey: 'at34-offline-reject-1',
    });
    expect(rejectReq.status).toBe(201);
    const rejectId = rejectReq.body.offlinePurchase.id as string;
    const rejectNoNote = await post(manager, `/api/admin/finance/offline-purchases/${rejectId}/decision`, {
      decision: 'REJECT',
      idempotencyKey: 'at34-offline-reject-nonote',
    });
    expect(rejectNoNote.status).toBe(400);
    const rejected = await post(manager, `/api/admin/finance/offline-purchases/${rejectId}/decision`, {
      decision: 'REJECT',
      note: 'Invoice does not match the bank statement',
      idempotencyKey: 'at34-offline-reject',
    });
    expect(rejected.status).toBe(200);
    expect(rejected.body.offlinePurchase.status).toBe('REJECTED');
    expect((await dbOne<{ n: number }>('SELECT COUNT(*)::int AS n FROM purchase_ledger WHERE offline_purchase_id = $1', [rejectId])).n).toBe(0);

    // Voucher download is permission + scope protected.
    const managerVoucher = await download(manager, `/api/admin/finance/offline-purchases/${offlineId}/voucher`);
    expect(managerVoucher.status).toBe(200);
    expect((managerVoucher.body as Buffer).subarray(0, 5).toString('latin1')).toBe('%PDF-');
    expect((await download(sales2, `/api/admin/finance/offline-purchases/${offlineId}/voucher`)).status).toBe(403);
    expect((await get(sales2, '/api/admin/finance/offline-purchases')).status).toBe(403);
    expect((await get(manager, '/api/admin/finance/offline-purchases')).status).toBe(200);

    // Tier history now contains the promotions to gold.
    const history = await dbAll<{ change_reason: string; new_tier_id: string }>(
      'SELECT change_reason, new_tier_id FROM customer_tier_history WHERE company_id = $1 ORDER BY created_at',
      [companyCId]
    );
    expect(history.some(row => row.change_reason === 'PURCHASE_PROMOTION' && row.new_tier_id === goldTierId)).toBe(true);
    // Ledger totals for company C: 4000 + 16000 + 10 = 20010.00 effective purchase.
    const purchaseSum = await dbOne<{ total: string }>('SELECT COALESCE(SUM(amount_cents),0) AS total FROM purchase_ledger WHERE company_id = $1', [companyCId]);
    expect(Number(purchaseSum.total)).toBe(2_001_000);
    const perfSum = await dbOne<{ total: string }>('SELECT COALESCE(SUM(amount_cents),0) AS total FROM sales_performance_ledger WHERE company_id = $1', [companyCId]);
    expect(Number(perfSum.total)).toBe(2_001_000);
    // Offline purchase review: purchase/performance rows are attributed to sales1 only (no sales2 rows).
    const sales2Perf = await dbOne<{ n: number }>('SELECT COUNT(*)::int AS n FROM sales_performance_ledger WHERE company_id = $1 AND sales_user_id = $2', [companyCId, sales2Id]);
    expect(sales2Perf.n).toBe(0);
  });

  // =========================================================================
  // P23 · Customer DTO, reconciliation, ledger, exports
  // =========================================================================
  it('AT18/P23: customer DTO is de-identified and tenant-isolated; reconciliation and order ledger expose traceable internal data only to finance.read', async () => {
    // --- Customer A: order D (settled 9975 goods + 25 fee). -----------------
    const financeA = await get(customerA, `/api/customer/orders/${orderD}/finance`);
    expect(financeA.status, JSON.stringify(financeA.body)).toBe(200);
    expect(financeA.body.finance).toMatchObject({
      orderId: orderD,
      orderTotalCents: 1_000_000,
      paidCents: 997_500,
      outstandingCents: 0,
      overpaymentCents: 0,
      paymentStatus: 'SETTLED',
    });
    expect(financeA.body.finance.payments).toHaveLength(2);
    for (const payment of financeA.body.finance.payments as Record<string, unknown>[]) {
      expect(Object.keys(payment).sort()).toEqual([
        'amountCents',
        'goodsAmountCents',
        'id',
        'overpaymentCents',
        'receivedAt',
        'reversedAt',
        'status',
      ]);
    }
    const rawA = JSON.stringify(financeA.body);
    for (const forbidden of ['bankReference', 'TX-AT19', 'voucher', 'storageKey', 'bankAccount', 'recordedBy', 'riskState', 'anomaly', 'freeze', 'note', 'stepUp', 'approval']) {
      expect(rawA.toLowerCase()).not.toContain(forbidden.toLowerCase());
    }
    // Customer A cannot read another company's order (404) or internal endpoints.
    expect((await get(customerA, `/api/customer/orders/${orderH}/finance`)).status).toBe(404);
    expect((await get(customerB, `/api/customer/orders/${orderD}/finance`)).status).toBe(404);
    expect((await get(customerA, `/api/customer/orders/not-a-uuid/finance`)).status).toBe(400);

    // Customer A: order B (10200 receipt, 200 overpayment refunded -> SETTLED, refunds listed).
    const financeB = await get(customerA, `/api/customer/orders/${orderB}/finance`);
    expect(financeB.status, JSON.stringify(financeB.body)).toBe(200);
    expect(financeB.body.finance).toMatchObject({
      orderTotalCents: 1_000_000,
      paidCents: 1_000_000,
      outstandingCents: 0,
      overpaymentCents: 0,
      refundedOverpaymentCents: 20_000,
      refundedGoodsCents: 0,
      paymentStatus: 'SETTLED',
    });
    expect(financeB.body.finance.refunds).toHaveLength(1);
    expect(financeB.body.finance.refunds[0]).toMatchObject({ refundKind: 'OVERPAYMENT', amountCents: 20_000 });
    expect(Object.keys(financeB.body.finance.refunds[0]).sort()).toEqual(['amountCents', 'id', 'paidAt', 'refundKind']);
    const rawB = JSON.stringify(financeB.body);
    expect(rawB).not.toContain('REF-AT20');
    expect(rawB).not.toContain('bankReference');
    // Customer B (company B) sees its own order (unpaid, no payments) but not company A orders.
    const financeOther = await get(customerB, `/api/customer/orders/${companyBOrderId}/finance`);
    expect(financeOther.status).toBe(200);
    expect(financeOther.body.finance).toMatchObject({
      orderTotalCents: 500_000,
      paidCents: 0,
      outstandingCents: 500_000,
      paymentStatus: 'UNPAID',
    });
    expect(financeOther.body.finance.payments).toEqual([]);
    expect(financeOther.body.finance.refunds).toEqual([]);
    expect((await get(customerB, `/api/customer/orders/${orderA}/finance`)).status).toBe(404);

    // --- Reconciliation (finance.read) --------------------------------------
    const recon = await get(admin, `/api/admin/finance/reconciliation?companyId=${companyAId}`);
    expect(recon.status).toBe(200);
    const rowD = (recon.body.rows as Array<Record<string, unknown>>).find(row => row.orderId === orderD)!;
    expect(rowD).toMatchObject({
      orderNo: 'OD-261215-0004',
      financialState: 'SETTLED',
      riskState: 'NORMAL',
      orderTotalCents: 1_000_000,
      effectiveGoodsCashCents: 997_500,
      approvedUnappliedFeesCents: 0,
      coverageCents: 997_500,
      outstandingCents: 0,
      pendingOverpaymentCents: 0,
      refundedGoodsCents: 0,
      receiptsCount: 2,
    });
    const rowG = (recon.body.rows as Array<Record<string, unknown>>).find(row => row.orderId === orderG)!;
    expect(rowG).toMatchObject({ financialState: 'UNPAID', effectiveGoodsCashCents: 0, outstandingCents: 1_000_000 });
    expect(recon.body.totals.orderCount).toBe(recon.body.rows.length);
    // Out-of-scope explicit filter -> 404; no filter -> scoped rows only.
    expect((await get(sales1, `/api/sales/finance/reconciliation?companyId=${companyBId}`)).status).toBe(404);
    const salesRecon = await get(sales1, '/api/sales/finance/reconciliation');
    expect(salesRecon.status).toBe(200);
    expect((salesRecon.body.rows as Array<{ companyId: string }>).every(row => row.companyId !== companyBId)).toBe(true);

    // --- Order ledger trace (finance.read) ----------------------------------
    const ledger = await get(admin, `/api/admin/finance/orders/${orderF}/ledger`);
    expect(ledger.status).toBe(200);
    expect(ledger.body.order.id).toBe(orderF);
    expect(
      (ledger.body.settlements as Array<{ settlementSeq: number; status: string }>).map(s => [s.settlementSeq, s.status])
    ).toEqual([[2, 'ACTIVE'], [1, 'REVERSED']]);
    expect((ledger.body.purchaseLedger as Array<{ entryKind: string }>).map(e => e.entryKind)).toEqual(['ORDER_PURCHASE', 'ORDER_REVERSAL', 'ORDER_PURCHASE']);
    expect((ledger.body.performanceLedger as Array<{ entryKind: string }>).map(e => e.entryKind)).toEqual(['ORDER_NET_RECEIPT', 'ORDER_REVERSAL', 'ORDER_NET_RECEIPT']);
    expect((ledger.body.reversals as Array<{ status: string }>).length).toBe(1);
    expect((ledger.body.events as Array<{ eventType: string }>).some(event => event.eventType === 'SETTLEMENT_REVERSED')).toBe(true);
    // Sales1 has finance.read but order F is out of scope? No — order F belongs to company A (assigned sales1), so readable.
    expect((await get(sales1, `/api/admin/finance/orders/${orderF}/ledger`)).status).toBe(200);
  });

  it('P23: finance exports are permission/scope/column/whitelist controlled, CSV formula-injection safe, XLSX real, idempotent and privately downloaded', async () => {
    // --- Permission gates ---------------------------------------------------
    expect((await post(sales2, '/api/admin/finance/exports', {
      reportType: 'FINANCE_RECONCILIATION', format: 'CSV', idempotencyKey: 'p23-denied-sales2',
    })).status).toBe(403);
    expect((await post(manager, '/api/admin/finance/exports', {
      reportType: 'FINANCE_RECONCILIATION', format: 'CSV', idempotencyKey: 'p23-denied-manager',
    })).status).toBe(403);
    expect((await get(customerA, '/api/admin/finance/exports')).status).toBe(403);

    // --- Admin reconciliation CSV, filtered to company A --------------------
    const adminCsv = await post(admin, '/api/admin/finance/exports', {
      reportType: 'FINANCE_RECONCILIATION',
      format: 'CSV',
      filters: { companyId: companyAId },
      idempotencyKey: 'p23-admin-recon-csv-1',
    });
    expect(adminCsv.status, JSON.stringify(adminCsv.body)).toBe(201);
    expect(adminCsv.body.export).toMatchObject({
      reportType: 'FINANCE_RECONCILIATION',
      format: 'CSV',
      scope: 'ALL',
      status: 'completed',
      fileName: expect.stringMatching(/\.csv$/),
    });
    const exportId = adminCsv.body.export.id as string;
    expect(adminCsv.body.export.rowCount).toBeGreaterThan(0);
    // Same key + same params -> replay (same job id).
    const replay = await post(admin, '/api/admin/finance/exports', {
      reportType: 'FINANCE_RECONCILIATION',
      format: 'CSV',
      filters: { companyId: companyAId },
      idempotencyKey: 'p23-admin-recon-csv-1',
    });
    expect(replay.status).toBe(200);
    expect(replay.body.idempotentReplay).toBe(true);
    expect(replay.body.export.id).toBe(exportId);
    // Same key + different params -> 409.
    const keyConflict = await post(admin, '/api/admin/finance/exports', {
      reportType: 'FINANCE_RECONCILIATION',
      format: 'CSV',
      filters: { companyId: companyBId },
      idempotencyKey: 'p23-admin-recon-csv-1',
    });
    expect(keyConflict.status).toBe(409);
    expect(keyConflict.body.error.code).toBe('idempotency_conflict');
    // Unknown column + bad format -> 400.
    const badColumn = await post(admin, '/api/admin/finance/exports', {
      reportType: 'FINANCE_RECONCILIATION', format: 'CSV', columns: ['customerName', 'passwordHash'], idempotencyKey: 'p23-bad-column',
    });
    expect(badColumn.status).toBe(400);
    expect(badColumn.body.error.code).toBe('invalid_export_column');
    const badFormat = await post(admin, '/api/admin/finance/exports', {
      reportType: 'FINANCE_RECONCILIATION', format: 'PDF', idempotencyKey: 'p23-bad-format',
    });
    expect(badFormat.status).toBe(400);
    expect(badFormat.body.error.code).toBe('invalid_export_format');
    // Column whitelist subset works: only requested columns in the CSV header.
    const subset = await post(admin, '/api/admin/finance/exports', {
      reportType: 'FINANCE_RECONCILIATION',
      format: 'CSV',
      filters: { companyId: companyAId },
      columns: ['orderNo', 'financialState', 'outstandingCents'],
      idempotencyKey: 'p23-admin-subset',
    });
    expect(subset.status).toBe(201);
    const subsetDownload = await download(admin, `/api/admin/finance/exports/${subset.body.export.id}/download`);
    expect(subsetDownload.status).toBe(200);
    const subsetCsv = (subsetDownload.body as Buffer).toString('utf8');
    expect(subsetCsv.replace(/^\uFEFF/, '').split('\r\n')[0]).toBe('orderNo,financialState,outstandingCents');
    expect(subsetCsv).toContain('OD-261215-0004');
    expect(subsetCsv).not.toContain('effectiveGoodsCashCents');

    // Download the full reconciliation CSV: attachment headers, sha matches DB, content correct.
    const downloaded = await download(admin, `/api/admin/finance/exports/${exportId}/download`);
    expect(downloaded.status).toBe(200);
    expect(downloaded.headers['content-type']).toContain('text/csv');
    expect(downloaded.headers['content-disposition']).toContain('attachment');
    expect(downloaded.headers['x-content-type-options']).toBe('nosniff');
    expect(downloaded.headers['cache-control']).toContain('no-store');
    const csvBuffer = downloaded.body as Buffer;
    const csvText = csvBuffer.toString('utf8');
    expect(csvBuffer.subarray(0, 3).toString('hex')).toBe('efbbbf');
    expect(csvText.replace(/^\uFEFF/, '').split('\r\n')[0]).toBe(
      'orderId,orderNo,customerCode,customerName,orderStatus,financialState,riskState,orderTotalCents,effectiveGoodsCashCents,approvedUnappliedFeesCents,coverageCents,outstandingCents,pendingOverpaymentCents,refundedGoodsCents,refundedOverpaymentCents,activeSettlementId,settledAt,receiptsCount,lastReceiptAt'
    );
    expect(csvText).toContain('OD-261215-0004');
    expect(csvText).not.toContain('OD-261215-0009'); // company B order excluded
    const exportRow = await dbOne<{ file_sha256: string; file_byte_size: number; file_storage_key: string }>(
      'SELECT file_sha256, file_byte_size, file_storage_key FROM report_exports WHERE id = $1',
      [exportId]
    );
    expect(exportRow.file_sha256).toBe(createHash('sha256').update(csvBuffer).digest('hex'));
    expect(Number(exportRow.file_byte_size)).toBe(csvBuffer.length);
    expect(exportRow.file_storage_key).toMatch(/^private\/finance\/exports\/[0-9a-f-]+\.csv$/);
    expect(
      (await dbOne<{ n: number }>("SELECT COUNT(*)::int AS n FROM audit_logs WHERE action = 'FINANCE_EXPORT_DOWNLOADED' AND target_id = $1", [exportId])).n
    ).toBe(1);

    // --- Sales SELF scope: only currently assigned companies; foreign filter 404 ---
    const salesExport = await post(sales1, '/api/admin/finance/exports', {
      reportType: 'FINANCE_RECONCILIATION',
      format: 'CSV',
      idempotencyKey: 'p23-sales-export-1',
    });
    expect(salesExport.status, JSON.stringify(salesExport.body)).toBe(201);
    expect(salesExport.body.export.scope).toBe('SELF');
    const salesDownload = await download(sales1, `/api/admin/finance/exports/${salesExport.body.export.id}/download`);
    expect(salesDownload.status).toBe(200);
    const salesCsv = (salesDownload.body as Buffer).toString('utf8');
    expect(salesCsv).toContain('C000201'); // company A
    expect(salesCsv).toContain('C000203'); // company C
    expect(salesCsv).not.toContain('C000202'); // company B is out of scope
    expect(salesCsv).not.toContain('OD-261215-0009');
    const foreignFilter = await post(sales1, '/api/admin/finance/exports', {
      reportType: 'FINANCE_RECONCILIATION',
      format: 'CSV',
      filters: { companyId: companyBId },
      idempotencyKey: 'p23-sales-foreign',
    });
    expect(foreignFilter.status).toBe(404);
    // Sales1 cannot read/download the admin's export (ownership).
    expect((await get(sales1, `/api/admin/finance/exports/${exportId}`)).status).toBe(404);
    expect((await download(sales1, `/api/admin/finance/exports/${exportId}/download`)).status).toBe(404);

    // --- CSV formula-injection guard ---------------------------------------
    // Customer name beginning with "=" must be prefixed with an apostrophe in CSV cells.
    await pool.query("UPDATE customer_companies SET short_name = '=HYPERLINK(\"http://evil.example\")' WHERE id = $1", [companyCId]);
    try {
      const formulaExport = await post(admin, '/api/admin/finance/exports', {
        reportType: 'FINANCE_RECONCILIATION',
        format: 'CSV',
        filters: { companyId: companyCId },
        idempotencyKey: 'p23-formula-csv',
      });
      expect(formulaExport.status, JSON.stringify(formulaExport.body)).toBe(201);
      const formulaDownload = await download(admin, `/api/admin/finance/exports/${formulaExport.body.export.id}/download`);
      const formulaCsv = (formulaDownload.body as Buffer).toString('utf8');
      expect(formulaCsv).toContain(`"'=HYPERLINK(""http://evil.example"")"`);
      expect(formulaCsv).not.toMatch(/,=HYPERLINK/);
      // The raw DB value is untouched (only serialization is neutralised).
      expect((await dbOne<{ short_name: string }>('SELECT short_name FROM customer_companies WHERE id = $1', [companyCId])).short_name).toBe('=HYPERLINK("http://evil.example")');
    } finally {
      await pool.query("UPDATE customer_companies SET short_name = 'Finance Company C' WHERE id = $1", [companyCId]);
    }

    // --- XLSX export is a real private file --------------------------------
    const xlsxExport = await post(admin, '/api/admin/finance/exports', {
      reportType: 'FINANCE_DETAIL',
      format: 'XLSX',
      filters: { companyId: companyCId },
      idempotencyKey: 'p23-xlsx-1',
    });
    expect(xlsxExport.status, JSON.stringify(xlsxExport.body)).toBe(201);
    expect(xlsxExport.body.export).toMatchObject({ format: 'XLSX', status: 'completed', scope: 'ALL' });
    expect(xlsxExport.body.export.fileName).toMatch(/\.xlsx$/);
    const xlsxDownload = await download(admin, `/api/admin/finance/exports/${xlsxExport.body.export.id}/download`);
    expect(xlsxDownload.status).toBe(200);
    expect(xlsxDownload.headers['content-type']).toContain('spreadsheetml.sheet');
    const xlsxBuffer = xlsxDownload.body as Buffer;
    expect(xlsxBuffer.subarray(0, 4).toString('hex')).toBe('504b0304');
    expect(xlsxBuffer.length).toBeGreaterThan(500);
    expect(xlsxBuffer.length).toBe(xlsxExport.body.export.fileByteSize);
    expect(createHash('sha256').update(xlsxBuffer).digest('hex')).toBe(xlsxExport.body.export.fileSha256);
    // Finance detail rows include offline purchase, refund execution and settlement records.
    const detailExport = await post(admin, '/api/admin/finance/exports', {
      reportType: 'FINANCE_DETAIL',
      format: 'CSV',
      filters: { companyId: companyCId },
      idempotencyKey: 'p23-detail-csv',
    });
    expect(detailExport.status, JSON.stringify(detailExport.body)).toBe(201);
    const detailDownload = await download(admin, `/api/admin/finance/exports/${detailExport.body.export.id}/download`);
    const detailCsv = (detailDownload.body as Buffer).toString('utf8');
    for (const recordType of ['RECEIPT', 'SETTLEMENT', 'REFUND_EXECUTION', 'OFFLINE_PURCHASE']) {
      expect(detailCsv).toContain(recordType);
    }
    expect(detailCsv).toContain('INV-AT34-1');
    // Fixture note "=SUM(A1:A2)" was stored on a receipt; formula guard applies to text cells too.
    // (Order G receipt belongs to company A, so export company A detail.)
    const detailA = await post(admin, '/api/admin/finance/exports', {
      reportType: 'FINANCE_DETAIL',
      format: 'CSV',
      filters: { companyId: companyAId },
      idempotencyKey: 'p23-detail-a',
    });
    expect(detailA.status).toBe(201);
    const detailADownload = await download(admin, `/api/admin/finance/exports/${detailA.body.export.id}/download`);
    expect((detailADownload.body as Buffer).toString('utf8')).toContain("'=SUM(A1:A2)");

    // --- Expiry: expired files are not served and are marked expired --------
    await pool.query("UPDATE report_exports SET expires_at = now() - interval '1 hour' WHERE id = $1", [xlsxExport.body.export.id]);
    const expired = await download(admin, `/api/admin/finance/exports/${xlsxExport.body.export.id}/download`);
    expect(expired.status).toBe(410);
    const expiredBody = JSON.parse((expired.body as Buffer).toString('utf8'));
    expect(expiredBody.error.code).toBe('export_expired');
    expect((await dbOne<{ status: string }>('SELECT status FROM report_exports WHERE id = $1', [xlsxExport.body.export.id])).status).toBe('expired');
    // Listing shows own exports only.
    const adminExports = await get(admin, '/api/admin/finance/exports');
    expect(adminExports.status).toBe(200);
    expect((adminExports.body.exports as Array<{ id: string }>).some(item => item.id === exportId)).toBe(true);
    const salesExports = await get(sales1, '/api/admin/finance/exports');
    expect(salesExports.status).toBe(200);
    expect((salesExports.body.exports as Array<{ id: string }>).every(item => item.id !== exportId)).toBe(true);
  });
});
