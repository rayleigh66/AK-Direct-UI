/**
 * P30/P31/P32/P33/P34/P35 integration coverage (isolated PostgreSQL, TEST_DATABASE_URL).
 *
 * Covers:
 *  - P30 drill-down reports (orders/customers/skus/inventory/after-sales) with
 *    scope-before-aggregation, filters, pagination, N/A/null and definitions;
 *  - P30/P35 private exports (CSV + XLSX), idempotency, ownership, expiry (410),
 *    audit export with masked details, audit query filters;
 *  - P35 maintenance state machine with step-up (approve/start), 503
 *    maintenance_mode for business writes, read/auth/ops exemptions, incident +
 *    notifications, completion and recovery;
 *  - P35 threshold step-up (business vs admin categories) + security summary;
 *  - P31 follow-up reminders via worker (current owner; handover; dedupe);
 *  - P34 alert producers (outbox lag / backup age → incident + notifications,
 *    keep-open without duplicates, auto-resolve);
 *  - P32 quick order (reorder history, current-price revalidation, MOQ/stock,
 *    list import, blocked batch add-to-cart, revision conflict, sales scope);
 *  - P33 external worker (group fan-out, stub delivery, missing mapping →
 *    dead_letter + admin config notice, channel test step-up, no real send).
 */

import { randomUUID } from 'node:crypto';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assertSafeTestDatabase, type SafeTestDatabase } from '../support/testDatabaseSafety.js';
import { TEST_SECURITY_KEY as KEY, ensureInternalMfaEnrollment, prepareInternalSecondFactor } from '../support/internalMfa.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createPool } from '../../src/db/pool.js';
import { withTransaction } from '../../src/db/transaction.js';
import { createAuthRouter } from '../../src/auth/routes.js';
import { hashPassword } from '../../src/auth/password.js';
import type { AuthConfig } from '../../src/auth/types.js';
import { HttpError } from '../../src/http/errors.js';
import { generateTotp } from '../../src/security/totp.js';
import {
  createAdminAnalyticsRouter,
  createAdminSalesTargetsRouter,
  createAuditLogsRouter,
  createExportsRouter,
  createSalesAnalyticsRouter,
  createSalesSalesTargetsRouter,
} from '../../src/analytics/routes.js';
import { createOpsAdminRouter } from '../../src/ops/routes.js';
import { createSecuritySummaryRouter } from '../../src/ops/securitySummary.js';
import { maintenanceGuard } from '../../src/ops/maintenance.js';
import {
  createCustomerQuickOrderRouter,
  createSalesQuickOrderRouter,
} from '../../src/intelligence/quickOrderRoutes.js';
import { createCartRouter } from '../../src/cart/routes.js';
import { createCrmRouter } from '../../src/analytics/routes.js';
import {
  createAlertAdminRouter,
  createNotificationAdminRouter,
} from '../../src/notifications/adminRoutes.js';
import { enqueueOutbox } from '../../src/notifications/outbox.js';
import { runNotificationWorkerOnce } from '../../src/notifications/worker.js';
import { evaluateAlertProducers } from '../../src/notifications/alertProducers.js';
import { runExternalWorkerOnce } from '../../src/notifications/externalWorker.js';

const { Client } = pg;
const safeDatabase: SafeTestDatabase | null = process.env.TEST_DATABASE_URL
  ? assertSafeTestDatabase(process.env.TEST_DATABASE_URL)
  : null;
const describeDb = safeDatabase ? describe : describe.skip;
const databaseUrl = () => safeDatabase!.databaseUrl;
const PASSWORD = 'TestPass123!Strong';

const config: AuthConfig = {
  cookieSecure: false,
  customerSessionIdleHours: 24,
  customerSessionAbsoluteDays: 30,
  internalSessionIdleHours: 2,
  internalSessionAbsoluteHours: 12,
  loginMaxAttempts: 20,
  loginWindowMinutes: 15,
  loginLockMinutes: 15,
  trustProxy: false,
  orderNumberTimeZone: 'UTC',
  securityEncryptionKey: KEY,
};

type TestAgent = ReturnType<typeof request.agent>;
let pool: pg.Pool;
let app: Express;

const ADMIN_ID = 'aaaaaaaa-0000-4000-8000-000000000001';
const MANAGER_ID = 'aaaaaaaa-0000-4000-8000-000000000002';
const SALES1_ID = 'aaaaaaaa-0000-4000-8000-000000000003';
const SALES2_ID = 'aaaaaaaa-0000-4000-8000-000000000004';
const COMPANY_ID = 'cccccccc-0000-4000-8000-000000000001';
const CUSTOMER_ID = 'bbbbbbbb-0000-4000-8000-000000000001';
const ORDER_CONFIRMED = 'dddddddd-0000-4000-8000-000000000001';
const ORDER_PENDING = 'dddddddd-0000-4000-8000-000000000002';
const ORDER_CANCELLED = 'dddddddd-0000-4000-8000-000000000003';
const PRODUCT_ID = 'eeeeeeee-0000-4000-8000-000000000001';
const SKU_ID = 'ffffffff-0000-4000-8000-000000000001';
const WAREHOUSE_ID = 'eeeeeeee-0000-4000-8000-000000000002';
const FOLLOWUP_ID = 'ffffffff-0000-4000-8000-000000000002';
const BACKUP_ID = 'eeeeeeee-0000-4000-8000-000000000003';
const CASE_COMPLETED = 'ffffffff-0000-4000-8000-000000000003';
const CASE_OPEN = 'ffffffff-0000-4000-8000-000000000004';
const HEX64 = 'a'.repeat(64);

interface Actor {
  id: string;
  email: string;
  secret?: string;
  agent: TestAgent;
  csrf: string;
}

async function csrfOf(agent: TestAgent): Promise<string> {
  const response = await agent.get('/api/auth/csrf');
  expect(response.status).toBe(200);
  return response.body.csrfToken as string;
}

function post(agent: TestAgent, path: string, body: unknown, token: string, headers: Record<string, string> = {}) {
  let call = agent.post(path).set('X-CSRF-Token', token);
  for (const [key, value] of Object.entries(headers)) call = call.set(key, value);
  return call.send(body as object);
}

async function createInternal(id: string, email: string, roles: string[]): Promise<{ id: string; email: string; secret: string }> {
  await pool.query(
    `INSERT INTO internal_users (id, name, email, password_hash, must_change_password, status, created_at, updated_at)
     VALUES ($1, $2, $3, $4, false, 'active', now(), now())`,
    [id, `User ${email.split('@')[0]}`, email, await hashPassword(PASSWORD)]
  );
  for (const role of roles) {
    await pool.query('INSERT INTO internal_user_roles (internal_user_id, role_id, granted_by_user_id) VALUES ($1, $2, $1)', [id, role]);
  }
  const secret = await ensureInternalMfaEnrollment(pool, id, email);
  return { id, email, secret };
}

async function signInInternal(user: { id: string; email: string; secret: string }): Promise<Actor> {
  const agent = request.agent(app);
  const csrf = await csrfOf(agent);
  const totpCode = await prepareInternalSecondFactor(pool, user.email);
  const login = await post(agent, '/api/auth/login', { username: user.email, password: PASSWORD, totpCode }, csrf);
  expect(login.status, JSON.stringify(login.body)).toBe(200);
  return { id: user.id, email: user.email, secret: user.secret, agent, csrf };
}

async function signInCustomer(): Promise<Actor> {
  const agent = request.agent(app);
  const csrf = await csrfOf(agent);
  const login = await post(agent, '/api/auth/login', { username: 'AK000001A', password: PASSWORD }, csrf);
  expect(login.status, JSON.stringify(login.body)).toBe(200);
  return { id: CUSTOMER_ID, email: 'AK000001A', agent, csrf };
}

async function stepUpToken(who: Actor, action: string, target: string, params: unknown): Promise<string> {
  const totpCode = await prepareInternalSecondFactor(pool, who.email);
  const response = await post(who.agent, '/api/auth/step-up', {
    password: PASSWORD,
    action,
    target,
    params,
    totpCode,
  }, who.csrf);
  expect(response.status, JSON.stringify(response.body)).toBe(200);
  return response.body.stepUpToken as string;
}

let admin: Actor;
let manager: Actor;
let sales1: Actor;
let sales2: Actor;
let customer: Actor;

async function resetSchema(): Promise<void> {
  const client = new Client({ connectionString: databaseUrl() });
  await client.connect();
  await client.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await client.end();
}

function buildApp(): Express {
  const testApp = express();
  testApp.use(express.json({ limit: '1mb' }));
  testApp.get('/api/health', (_req, res) => res.status(200).json({ status: 'ok' }));
  testApp.get('/api/ready', (_req, res) => res.status(200).json({ status: 'ready' }));
  testApp.use(maintenanceGuard(pool));
  // Probe routes for maintenance-mode behaviour (business write / read).
  testApp.post('/api/test/business-write', (_req, res) => res.status(200).json({ written: true }));
  testApp.get('/api/test/read', (_req, res) => res.status(200).json({ read: true }));
  testApp.use('/api/auth', createAuthRouter(pool, config));
  testApp.use('/api/admin/analytics', createAdminAnalyticsRouter(pool, config));
  testApp.use('/api/sales/analytics', createSalesAnalyticsRouter(pool, config));
  testApp.use('/api/admin/exports', createExportsRouter(pool, config));
  testApp.use('/api/admin/audit-logs', createAuditLogsRouter(pool, config));
  testApp.use('/api/admin/security', createSecuritySummaryRouter(pool, config));
  testApp.use('/api/admin/sales-targets', createAdminSalesTargetsRouter(pool, config));
  testApp.use('/api/sales/sales-targets', createSalesSalesTargetsRouter(pool, config));
  testApp.use('/api/cart', createCartRouter(pool, config));
  testApp.use('/api/admin/customers', createCrmRouter(pool, config, 'admin'));
  testApp.use('/api/sales/customers', createCrmRouter(pool, config, 'sales'));
  testApp.use('/api/customer/quick-order', createCustomerQuickOrderRouter(pool, config));
  testApp.use('/api/sales/quick-order', createSalesQuickOrderRouter(pool, config));
  testApp.use('/api/admin/notifications', createNotificationAdminRouter(pool, config));
  testApp.use('/api/admin/alerts', createAlertAdminRouter(pool, config));
  testApp.use('/api/admin/ops', createOpsAdminRouter(pool, config));
  testApp.use((_req: Request, res: Response) => res.status(404).json({ error: { code: 'not_found' } }));
  testApp.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (error instanceof HttpError) {
      res.status(error.status).json({ error: { code: error.code, message: error.message, details: error.details } });
      return;
    }
    res.status(500).json({ error: { code: 'internal_error', message: error instanceof Error ? error.message : String(error) } });
  });
  return testApp;
}

async function seedData(): Promise<void> {
  const passwordHash = await hashPassword(PASSWORD);
  const adminRow = await createInternal(ADMIN_ID, 'admin@example.test', ['admin', 'business_admin']);
  const managerRow = await createInternal(MANAGER_ID, 'manager@example.test', ['business_admin']);
  const sales1Row = await createInternal(SALES1_ID, 'sales1@example.test', ['sales']);
  const sales2Row = await createInternal(SALES2_ID, 'sales2@example.test', ['sales']);

  await pool.query(
    `INSERT INTO customer_companies (id, customer_code, short_name, country_alpha3, assigned_sales_user_id, status)
     VALUES ($1, 'C000001', 'Acme Trading', 'USA', $2, 'active')`,
    [COMPANY_ID, SALES1_ID]
  );
  await pool.query(
    `INSERT INTO customer_users (id, company_id, username, account_letter, password_hash, must_change_password, status, preferred_locale)
     VALUES ($1, $2, 'AK000001A', 'A', $3, false, 'active', 'en')`,
    [CUSTOMER_ID, COMPANY_ID, passwordHash]
  );
  await pool.query(`INSERT INTO brand_grants (company_id, brand_id) VALUES ($1, 'brand-aoking')`, [COMPANY_ID]);
  await pool.query(
    `INSERT INTO products (id, brand_id, product_code, title, title_en, category, published)
     VALUES ($1, 'brand-aoking', 'AK-P30-1', 'Test Lamp', 'Test Lamp', 'test', true)`,
    [PRODUCT_ID]
  );
  await pool.query(
    `INSERT INTO product_skus (id, product_id, sku_code, color_name, color_name_en, color_hex, base_price_cents)
     VALUES ($1, $2, 'SKU-AK-1001', 'Black', 'Black', '#111111', 10000)`,
    [SKU_ID, PRODUCT_ID]
  );
  await pool.query(`INSERT INTO warehouses (id, code, name, name_en) VALUES ($1, 'WH-1', 'Warehouse 1', 'Warehouse 1')`, [WAREHOUSE_ID]);
  await pool.query(
    `INSERT INTO inventory_balances (sku_id, warehouse_id, on_hand, reserved, unsellable, version)
     VALUES ($1, $2, 100, 10, 0, 1)`,
    [SKU_ID, WAREHOUSE_ID]
  );

  const orderSql = `INSERT INTO orders
    (id, order_no, company_id, submitted_by_user_id, assigned_sales_user_id, status, revision,
     shipping_method, destination_country_alpha3, expected_ship_date, pricing_mode, pricing_version,
     is_reference_quote, reference_total_cents, final_total_cents, customer_visible_note,
     submitted_at, confirmed_at, cancelled_at,
     financial_state, risk_state, inventory_state, fulfillment_state, promised_ship_date)
    VALUES ($1, $2, $3, $4, $5, $6, 1, 'Express', 'USA', current_date + 7, 'base_reference', 'v1', true, $7, $8, '',
            $9, $10, $11, $12, 'NORMAL', $13, $14, current_date + 5)`;
  await pool.query(orderSql, [
    ORDER_CONFIRMED, 'OD2026121501', COMPANY_ID, CUSTOMER_ID, SALES1_ID, 'CONFIRMED', 200000, 200000,
    new Date(Date.now() - 3 * 86_400_000), new Date(Date.now() - 2 * 86_400_000), null,
    'SETTLED', 'RESERVED', 'READY',
  ]);
  await pool.query(orderSql, [
    ORDER_PENDING, 'OD2026121502', COMPANY_ID, CUSTOMER_ID, SALES1_ID, 'PENDING_CONFIRMATION', 50000, null,
    new Date(Date.now() - 86_400_000), null, null,
    'UNPAID', 'NONE', 'NOT_STARTED',
  ]);
  await pool.query(orderSql, [
    ORDER_CANCELLED, 'OD2026121503', COMPANY_ID, CUSTOMER_ID, SALES1_ID, 'CANCELLED', 30000, null,
    new Date(Date.now() - 4 * 86_400_000), null, new Date(Date.now() - 86_400_000),
    'UNPAID', 'NONE', 'NOT_STARTED',
  ]);
  await pool.query(
    `INSERT INTO order_final_lines
      (id, order_id, line_number, sku_id, product_id, brand_id, product_code, product_title,
       product_title_en, sku_code, color_name, color_name_en, color_hex, quantity,
       reference_unit_price_cents, unit_price_cents, line_total_cents, price_changed)
     VALUES ($1, $2, 1, $3, $4, 'brand-aoking', 'AK-P30-1', 'Test Lamp', 'Test Lamp',
             'SKU-AK-1001', 'Black', 'Black', '#111111', 20, 10000, 10000, 200000, false)`,
    [randomUUID(), ORDER_CONFIRMED, SKU_ID, PRODUCT_ID]
  );
  await pool.query(
    `INSERT INTO sales_performance_ledger
      (id, sales_user_id, company_id, order_id, entry_kind, amount_cents, effective_at, source_type, source_id)
     VALUES ($1, $2, $3, $4, 'ORDER_NET_RECEIPT', 200000, now() - interval '2 days', 'test_receipt', $5)`,
    [randomUUID(), SALES1_ID, COMPANY_ID, ORDER_CONFIRMED, randomUUID()]
  );
  // After-sales: one COMPLETED (3-day handling) and one OPEN case.
  await pool.query(
    `INSERT INTO after_sales_cases
      (id, company_id, order_id, sales_user_id, reported_by_type, reported_by_label, status, summary,
       liability_status, liability_owner_type, liability_confirmed_by_user_id, liability_confirmed_by_label,
       liability_confirmed_at, opened_at, closed_at)
     VALUES ($1, $2, $3, $4, 'internal', 'Admin', 'COMPLETED', 'Damaged carton', 'CONFIRMED', 'COMPANY',
             $5, 'Admin', now() - interval '2 days', now() - interval '3 days', now() - interval '1 day')`,
    [CASE_COMPLETED, COMPANY_ID, ORDER_CONFIRMED, SALES1_ID, ADMIN_ID]
  );
  await pool.query(
    `INSERT INTO after_sales_cases
      (id, company_id, order_id, sales_user_id, reported_by_type, reported_by_label, status, summary, opened_at)
     VALUES ($1, $2, $3, $4, 'internal', 'Admin', 'OPEN', 'Missing accessory', now() - interval '12 hours')`,
    [CASE_OPEN, COMPANY_ID, ORDER_CONFIRMED, SALES1_ID]
  );
  await pool.query(
    `INSERT INTO after_sales_case_lines
      (id, case_id, order_id, sku_id, product_code, sku_code, issue_type, issue_quantity, unit_price_cents)
     VALUES ($1, $2, $3, $4, 'AK-P30-1', 'SKU-AK-1001', 'DAMAGED', 2, 10000),
            ($5, $6, $3, $4, 'AK-P30-1', 'SKU-AK-1001', 'SHORT_SHIPMENT_RESHIP', 3, 10000)`,
    [randomUUID(), CASE_COMPLETED, ORDER_CONFIRMED, SKU_ID, randomUUID(), CASE_OPEN]
  );
  await pool.query(
    `INSERT INTO customer_followups
      (id, company_id, sales_user_id, followup_type, content, next_contact_at, status, created_by_user_id, created_by_label)
     VALUES ($1, $2, $3, 'CALL', 'Call about renewal', now() - interval '1 hour', 'OPEN', $3, 'Sales One')`,
    [FOLLOWUP_ID, COMPANY_ID, SALES1_ID]
  );
  await pool.query(
    `INSERT INTO backup_runs
      (id, backup_type, status, started_at, completed_at, size_bytes, checksum_sha256,
       storage_location_ref, rpo_minutes, notes)
     VALUES ($1, 'daily_full', 'completed', now() - interval '31 hours', now() - interval '30 hours', 1000, $2,
             's3://offsite-test/daily/2026-12-16.dump.enc', 15, 'seed backup')`,
    [BACKUP_ID, HEX64]
  );
  await pool.query(
    `INSERT INTO audit_logs (id, actor_type, actor_label, action, target_type, target_id, details, created_at)
     VALUES ($1, 'system', 'seed', 'OLD_EVENT', 'test', 'old', '{}'::jsonb, now() - interval '400 days'),
            ($2, 'internal', 'admin@example.test', 'MASK_TEST_ACTION', 'finance_account', 'acct-1',
             '{"bankAccount":"1234567890123456","note":"safe"}'::jsonb, now() - interval '2 hours')`,
    [randomUUID(), randomUUID()]
  );

  admin = await signInInternal(adminRow);
  manager = await signInInternal(managerRow);
  sales1 = await signInInternal(sales1Row);
  sales2 = await signInInternal(sales2Row);
  customer = await signInCustomer();
}

describeDb('P30/P31/P32/P33/P34/P35 analytics, quick order, maintenance and external adapters (PostgreSQL)', () => {
  beforeAll(async () => {
    await resetSchema();
    await runMigrations(databaseUrl());
    pool = createPool(databaseUrl());
    app = buildApp();
    await seedData();
  }, 120_000);

  afterAll(async () => {
    await pool?.end().catch(() => {});
  });

  it('P30: serves scoped drill-down reports with filters, pagination, definitions and N/A', async () => {
    const from = '2026-12-01';
    const to = '2027-01-01';
    const overview = await admin.agent.get(`/api/admin/analytics/overview?from=${from}&to=${to}`);
    expect(overview.status).toBe(200);
    expect(overview.body).toMatchObject({
      scope: 'all',
      orders: {
        total: 3,
        pendingConfirmation: 1,
        confirmed: 1,
        cancelled: 1,
        confirmedOrderAmountCents: 200000,
        confirmedTotalCents: 200000,
      },
      finance: { netPerformanceCents: 200000 },
    });
    expect(overview.body.notes.join(' ')).toContain('not accounting revenue');

    const orders = await admin.agent.get(`/api/admin/analytics/orders?from=${from}&to=${to}`);
    expect(orders.status).toBe(200);
    expect(orders.body.total).toBe(3);
    expect(orders.body.hasMore).toBe(false);
    expect(orders.body.rows.map((r: { orderNo: string }) => r.orderNo)).toEqual(['OD2026121502', 'OD2026121501', 'OD2026121503']);
    expect(orders.body.rows[1]).toMatchObject({
      orderId: ORDER_CONFIRMED,
      customerCode: 'C000001',
      customerName: 'Acme Trading',
      status: 'CONFIRMED',
      goodsAmountCents: 200000,
      netReceiptCents: 200000,
    });
    expect(orders.body.rows[1].confirmedAt).toEqual(expect.any(String));
    const filtered = await admin.agent.get(`/api/admin/analytics/orders?from=${from}&to=${to}&status=CONFIRMED`);
    expect(filtered.body.total).toBe(1);
    const page2 = await admin.agent.get(`/api/admin/analytics/orders?from=${from}&to=${to}&page=2&pageSize=2`);
    expect(page2.body.total).toBe(3);
    expect(page2.body.rows).toHaveLength(1);
    expect(page2.body.hasMore).toBe(false);
    const badPage = await admin.agent.get('/api/admin/analytics/orders?pageSize=500');
    expect(badPage.status).toBe(400);
    expect(badPage.body.error.code).toBe('invalid_pagination');

    const customers = await admin.agent.get(`/api/admin/analytics/customers?from=${from}&to=${to}`);
    expect(customers.status).toBe(200);
    expect(customers.body.total).toBe(1);
    expect(customers.body.thresholds).toEqual({ activeDays: 30, dormantDays: 90 });
    expect(customers.body.activityCounts).toEqual({ NEW: 0, ACTIVE: 1, AT_RISK: 0, DORMANT: 0 });
    expect(customers.body.rows[0]).toMatchObject({
      customerCode: 'C000001',
      customerName: 'Acme Trading',
      activityStatus: 'ACTIVE',
      ordersInPeriod: 3,
      confirmedAmountInPeriodCents: 200000,
      purchase12mCents: 200000,
      netPerformanceInPeriodCents: 200000,
      daysSinceLastPurchase: 2,
    });
    const dormant = await admin.agent.get(`/api/admin/analytics/customers?from=${from}&to=${to}&activity=DORMANT`);
    expect(dormant.body.total).toBe(0);

    const skus = await admin.agent.get(`/api/admin/analytics/skus?from=${from}&to=${to}`);
    expect(skus.status).toBe(200);
    expect(skus.body.total).toBe(1);
    expect(skus.body.rows[0]).toMatchObject({
      skuCode: 'SKU-AK-1001',
      brandName: 'AOKING (奥王)',
      quantity: 20,
      amountCents: 200000,
      ordersCount: 1,
    });

    const inventory = await admin.agent.get('/api/admin/analytics/inventory');
    expect(inventory.status).toBe(200);
    expect(inventory.body.total).toBe(1);
    expect(inventory.body.rows[0]).toMatchObject({
      skuCode: 'SKU-AK-1001',
      warehouseCode: 'WH-1',
      onHand: 100,
      reserved: 10,
      available: 90,
      frozen: false,
      reservedValueEstimateCents: 100000,
      estimatePriceSource: 'last_confirmed_unit_price',
    });
    expect(inventory.body.totals).toMatchObject({ onHand: 100, reserved: 10, available: 90, frozenRows: 0 });
    const frozenNone = await admin.agent.get('/api/admin/analytics/inventory?frozen=true');
    expect(frozenNone.body.total).toBe(0);

    const afterSales = await admin.agent.get(`/api/admin/analytics/after-sales?from=${from}&to=${to}`);
    expect(afterSales.status).toBe(200);
    expect(afterSales.body.total).toBe(2);
    expect(afterSales.body.summary).toMatchObject({
      total: 2,
      open: 1,
      completed: 1,
      rejectedOrCancelled: 0,
      liabilityConfirmed: 1,
    });
    expect(afterSales.body.summary.avgHandlingDays).toBeCloseTo(2, 1);
    expect(afterSales.body.rows.map((r: { caseId: string }) => r.caseId)).toEqual([CASE_OPEN, CASE_COMPLETED]);
    const damaged = await admin.agent.get(`/api/admin/analytics/after-sales?from=${from}&to=${to}&issueType=DAMAGED`);
    expect(damaged.body.total).toBe(1);
    expect(damaged.body.rows[0]).toMatchObject({ caseId: CASE_COMPLETED, issueTypes: ['DAMAGED'], issueQuantity: 2 });
    const openOnly = await admin.agent.get(`/api/admin/analytics/after-sales?from=${from}&to=${to}&status=OPEN`);
    expect(openOnly.body.total).toBe(1);

    // Scope: sales1 owns the company; sales2 sees nothing customer/order specific.
    const s1Orders = await sales1.agent.get(`/api/sales/analytics/orders?from=${from}&to=${to}`);
    expect(s1Orders.body.scope).toBe('self');
    expect(s1Orders.body.total).toBe(3);
    const s2Orders = await sales2.agent.get(`/api/sales/analytics/orders?from=${from}&to=${to}`);
    expect(s2Orders.body.total).toBe(0);
    const s2Customers = await sales2.agent.get(`/api/sales/analytics/customers?from=${from}&to=${to}`);
    expect(s2Customers.body.total).toBe(0);
    const s2Inventory = await sales2.agent.get('/api/sales/analytics/inventory');
    expect(s2Inventory.body.total).toBe(0);
    const s2AfterSales = await sales2.agent.get(`/api/sales/analytics/after-sales?from=${from}&to=${to}`);
    expect(s2AfterSales.body.total).toBe(0);
    const s2Performance = await sales2.agent.get(`/api/sales/analytics/performance?from=${from}&to=${to}`);
    expect(s2Performance.body.scope).toBe('self');
    expect(s2Performance.body.rows).toEqual([]);
    expect(s2Performance.body.teamRanking).toEqual([
      { rank: 1, salesName: 'User sales1', netPerformanceCents: 200000, isSelf: false },
    ]);
    const adminPerformance = await admin.agent.get(`/api/admin/analytics/performance?from=${from}&to=${to}`);
    expect(adminPerformance.body.rows[0]).toMatchObject({ salesUserId: SALES1_ID, netPerformanceCents: 200000, rank: 1 });
    // Sales cannot use the admin analytics surface (read-all required).
    const forbidden = await sales1.agent.get('/api/admin/analytics/overview');
    expect(forbidden.status).toBe(403);
  });

  it('P30/P35: creates idempotent private exports, enforces ownership/expiry, masks audit details and supports audit filters', async () => {
    const from = '2026-12-01';
    const to = '2027-01-01';
    const payload = {
      reportType: 'ANALYTICS_ORDERS',
      format: 'CSV',
      idempotencyKey: 'orders-export-run-1',
      params: { from, to },
    };
    const created = await post(admin.agent, '/api/admin/analytics/exports', payload, admin.csrf);
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body.idempotentReplay).toBe(false);
    expect(created.body.export).toMatchObject({
      reportType: 'ANALYTICS_ORDERS',
      format: 'CSV',
      scope: 'ALL',
      status: 'completed',
      rowCount: 3,
    });
    expect(created.body.export.downloadPath).toBe(`/api/admin/exports/${created.body.export.id}/download`);
    const replay = await post(admin.agent, '/api/admin/analytics/exports', payload, admin.csrf);
    expect(replay.status).toBe(200);
    expect(replay.body.idempotentReplay).toBe(true);
    expect(replay.body.export.id).toBe(created.body.export.id);
    const conflict = await post(admin.agent, '/api/admin/analytics/exports', { ...payload, params: { from, to, status: 'CONFIRMED' } }, admin.csrf);
    expect(conflict.status).toBe(409);
    expect(conflict.body.error.code).toBe('idempotency_conflict');

    const download = await admin.agent.get(`/api/admin/exports/${created.body.export.id}/download`);
    expect(download.status).toBe(200);
    expect(download.headers['content-type']).toContain('text/csv');
    expect(download.headers['content-disposition']).toContain('attachment; filename="aoking-analytics-orders-');
    const csv = download.text ?? download.body.toString('utf8');
    expect(csv).toContain('order_no,customer_code,customer_name');
    expect(csv).toContain('OD2026121501');
    expect(csv).toContain('Acme Trading');
    // Formula-injection guard: a customer name starting with "=" would be prefixed.
    await pool.query(`UPDATE customer_companies SET short_name = '=HYPERLINK("http://evil")' WHERE id = $1`, [COMPANY_ID]);
    const malicious = await post(admin.agent, '/api/admin/analytics/exports', {
      reportType: 'ANALYTICS_CUSTOMERS',
      format: 'CSV',
      idempotencyKey: 'customers-export-formula-1',
      params: { from, to },
    }, admin.csrf);
    // Restore the display name immediately after the export snapshot was taken
    // (the exported row already captured the malicious value).
    await pool.query(`UPDATE customer_companies SET short_name = 'Acme Trading' WHERE id = $1`, [COMPANY_ID]);
    expect(malicious.status, JSON.stringify(malicious.body)).toBe(201);
    const maliciousCsv = (await admin.agent.get(`/api/admin/exports/${malicious.body.export.id}/download`)).text ?? '';
    expect(maliciousCsv).toContain(`"'=HYPERLINK(""http://evil"")"`);

    // XLSX: zip signature + download headers.
    const xlsx = await post(sales1.agent, '/api/sales/analytics/exports', {
      reportType: 'ANALYTICS_INVENTORY',
      format: 'XLSX',
      idempotencyKey: 'sales1-inventory-xlsx-1',
      params: {},
    }, sales1.csrf);
    expect(xlsx.status, JSON.stringify(xlsx.body)).toBe(201);
    expect(xlsx.body.export.scope).toBe('SELF');
    const xlsxDownload = await sales1.agent
      .get(`/api/admin/exports/${xlsx.body.export.id}/download`)
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    expect(xlsxDownload.status).toBe(200);
    expect(xlsxDownload.headers['content-type']).toContain('spreadsheetml');
    expect((xlsxDownload.body as Buffer).subarray(0, 2).toString('utf8')).toBe('PK');
    // Ownership: another user cannot read or download the export.
    const otherRead = await sales2.agent.get(`/api/admin/exports/${xlsx.body.export.id}`);
    expect(otherRead.status).toBe(404);
    const otherDownload = await sales2.agent.get(`/api/admin/exports/${xlsx.body.export.id}/download`);
    expect(otherDownload.status).toBe(404);
    // Expiry → 410 and status becomes expired.
    await pool.query(`UPDATE report_exports SET expires_at = now() - interval '1 minute' WHERE id = $1`, [xlsx.body.export.id]);
    const expired = await sales1.agent.get(`/api/admin/exports/${xlsx.body.export.id}/download`);
    expect(expired.status).toBe(410);
    expect(expired.body.error.code).toBe('export_expired');

    // Audit export: admin only; details masked; CSRF required; download via /api/admin/exports.
    const managerAuditExport = await post(manager.agent, '/api/admin/ops/audit-exports', {
      reportType: 'AUDIT_LOGS', format: 'CSV', idempotencyKey: 'audit-export-manager-1', params: {},
    }, manager.csrf);
    expect(managerAuditExport.status).toBe(403);
    const auditExport = await post(admin.agent, '/api/admin/ops/audit-exports', {
      format: 'CSV',
      idempotencyKey: 'audit-export-mask-1',
      params: { action: 'MASK_TEST_ACTION' },
    }, admin.csrf);
    expect(auditExport.status, JSON.stringify(auditExport.body)).toBe(201);
    expect(auditExport.body.export).toMatchObject({ reportType: 'AUDIT_LOGS', scope: 'ALL', rowCount: 1, status: 'completed' });
    const auditDownload = await admin.agent.get(`/api/admin/exports/${auditExport.body.export.id}/download`);
    expect(auditDownload.status).toBe(200);
    const auditCsv = auditDownload.text ?? '';
    expect(auditCsv).toContain('MASK_TEST_ACTION');
    expect(auditCsv).toContain('****3456');
    expect(auditCsv).not.toContain('1234567890123456');
    expect(auditCsv).toContain('details_masked');
    expect(auditCsv).not.toContain('session_id');
    const auditList = await admin.agent.get('/api/admin/ops/audit-exports');
    expect(auditList.status).toBe(200);
    expect(auditList.body.exports.every((item: { reportType: string }) => item.reportType === 'AUDIT_LOGS')).toBe(true);

    // Audit query: permission, filters, pagination fields, archived filter.
    const managerAudit = await manager.agent.get('/api/admin/audit-logs');
    expect(managerAudit.status).toBe(403);
    const maskLogs = await admin.agent.get('/api/admin/audit-logs?action=MASK_TEST_ACTION');
    expect(maskLogs.status).toBe(200);
    expect(maskLogs.body.logs).toHaveLength(1);
    expect(maskLogs.body.logs[0]).toMatchObject({ action: 'MASK_TEST_ACTION', target_type: 'finance_account', target_id: 'acct-1' });
    expect(maskLogs.body.total).toBe(1);
    expect(maskLogs.body.hasMore).toBe(false);
    expect(maskLogs.body.filters.action).toBe('MASK_TEST_ACTION');
    const unarchived = await admin.agent.get('/api/admin/audit-logs?archived=false&limit=5&offset=0');
    expect(unarchived.body.total).toBeGreaterThan(1);
    expect(unarchived.body.logs.length).toBeLessThanOrEqual(5);
    const oldEvent = await admin.agent.get('/api/admin/audit-logs?q=OLD_EVENT');
    expect(oldEvent.body.logs.map((row: { action: string }) => row.action)).toEqual(['OLD_EVENT']);
    const badArchived = await admin.agent.get('/api/admin/audit-logs?archived=maybe');
    expect(badArchived.status).toBe(400);
  });

  it('P35: runs maintenance mode with step-up, 503 business writes, exemptions and recovery', async () => {
    // RESTORE requires a backup/drill reference.
    const badRestore = await post(admin.agent, '/api/admin/ops/maintenance-windows', { mode: 'RESTORE', reason: 'drill' }, admin.csrf);
    expect(badRestore.status).toBe(400);
    expect(badRestore.body.error.code).toBe('invalid_request');

    const requested = await post(admin.agent, '/api/admin/ops/maintenance-windows', {
      mode: 'MAINTENANCE', reason: 'RC1 maintenance drill', notes: 'window for integration test',
    }, admin.csrf);
    expect(requested.status, JSON.stringify(requested.body)).toBe(201);
    expect(requested.body.window).toMatchObject({ mode: 'MAINTENANCE', status: 'REQUESTED' });
    const windowId = requested.body.window.id as string;

    // Approve without step-up → 403 (and the failed attempt is audited).
    const noStepUp = await post(admin.agent, `/api/admin/ops/maintenance-windows/${windowId}/approve`, {}, admin.csrf);
    expect(noStepUp.status).toBe(403);
    expect(noStepUp.body.error.code).toBe('step_up_required');
    // Start before approval → 409 transition error.
    const startTooEarly = await post(admin.agent, `/api/admin/ops/maintenance-windows/${windowId}/start`, {}, admin.csrf);
    expect(startTooEarly.status).toBe(409);
    expect(startTooEarly.body.error.code).toBe('invalid_maintenance_transition');
    // Manager lacks ops.maintenance.manage.
    const managerForbidden = await post(manager.agent, `/api/admin/ops/maintenance-windows/${windowId}/approve`, {}, manager.csrf);
    expect(managerForbidden.status).toBe(403);

    // Approve with step-up: action MAINTENANCE_APPROVE, target maintenance:<id>, params {}.
    const approveToken = await stepUpToken(admin, 'MAINTENANCE_APPROVE', `maintenance:${windowId}`, {});
    const approved = await post(admin.agent, `/api/admin/ops/maintenance-windows/${windowId}/approve`, {}, admin.csrf, { 'X-Step-Up-Token': approveToken });
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    expect(approved.body.window.status).toBe('APPROVED');
    expect(approved.body.window.approvedByUserId).toBe(ADMIN_ID);
    expect(approved.body.window.stepUpChallengeId).toEqual(expect.any(String));

    // Start with a second step-up token.
    const startToken = await stepUpToken(admin, 'MAINTENANCE_APPROVE', `maintenance:${windowId}`, {});
    const started = await post(admin.agent, `/api/admin/ops/maintenance-windows/${windowId}/start`, {}, admin.csrf, { 'X-Step-Up-Token': startToken });
    expect(started.status, JSON.stringify(started.body)).toBe(200);
    expect(started.body.window.status).toBe('ACTIVE');
    expect(started.body.window.startedAt).toEqual(expect.any(String));

    // ACTIVE: business writes 503, reads/auth/ops exempt.
    const blockedWrite = await admin.agent.post('/api/test/business-write').send({});
    expect(blockedWrite.status).toBe(503);
    expect(blockedWrite.body.error.code).toBe('maintenance_mode');
    expect(blockedWrite.body.maintenance).toMatchObject({ id: windowId, mode: 'MAINTENANCE' });
    expect(blockedWrite.headers['retry-after']).toBe('60');
    const customerBlocked = await post(customer.agent, '/api/customer/quick-order/preview', { items: [] }, customer.csrf);
    expect(customerBlocked.status).toBe(503);
    expect(customerBlocked.body.error.code).toBe('maintenance_mode');
    const readOk = await admin.agent.get('/api/test/read');
    expect(readOk.status).toBe(200);
    const healthOk = await admin.agent.get('/api/health');
    expect(healthOk.status).toBe(200);
    const opsExempt = await post(admin.agent, '/api/admin/ops/backups', { backupType: 'manual_full', status: 'pending' }, admin.csrf);
    expect(opsExempt.status).toBe(201);
    const securityExempt = await admin.agent.get('/api/admin/security/summary');
    expect(securityExempt.status).toBe(200);
    expect(securityExempt.body.maintenance.active).toMatchObject({ id: windowId, mode: 'MAINTENANCE' });

    // Only one ACTIVE window: a second approved window cannot start.
    const secondRequest = await post(admin.agent, '/api/admin/ops/maintenance-windows', { mode: 'MAINTENANCE', reason: 'second' }, admin.csrf);
    const secondId = secondRequest.body.window.id as string;
    const secondApproveToken = await stepUpToken(admin, 'MAINTENANCE_APPROVE', `maintenance:${secondId}`, {});
    const secondApproved = await post(admin.agent, `/api/admin/ops/maintenance-windows/${secondId}/approve`, {}, admin.csrf, { 'X-Step-Up-Token': secondApproveToken });
    expect(secondApproved.status).toBe(200);
    const secondStartToken = await stepUpToken(admin, 'MAINTENANCE_APPROVE', `maintenance:${secondId}`, {});
    const secondStart = await post(admin.agent, `/api/admin/ops/maintenance-windows/${secondId}/start`, {}, admin.csrf, { 'X-Step-Up-Token': secondStartToken });
    expect(secondStart.status).toBe(409);
    expect(secondStart.body.error.code).toBe('maintenance_active_exists');
    const cancelled = await post(admin.agent, `/api/admin/ops/maintenance-windows/${secondId}/cancel`, {}, admin.csrf);
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.window.status).toBe('CANCELLED');

    // End (no step-up): COMPLETED, incident auto-resolved, writes unblocked.
    const ended = await post(admin.agent, `/api/admin/ops/maintenance-windows/${windowId}/end`, {
      notes: 'drill complete', verification: { orders: 'ok', inventory: 'ok' },
    }, admin.csrf);
    expect(ended.status, JSON.stringify(ended.body)).toBe(200);
    expect(ended.body.window.status).toBe('COMPLETED');
    expect(ended.body.window.endedAt).toEqual(expect.any(String));
    const writeAfter = await admin.agent.post('/api/test/business-write').send({});
    expect(writeAfter.status).toBe(200);
    const incident = await pool.query(
      `SELECT status, resolution_note, category, severity FROM alert_incidents WHERE incident_key = $1`,
      [`maintenance:active:${windowId}`]
    );
    expect(incident.rows[0]).toMatchObject({ status: 'resolved', category: 'system', severity: 'warning' });
    expect(incident.rows[0].resolution_note).toContain('completed');
    const outbox = await pool.query(
      `SELECT event_type, status FROM domain_outbox WHERE aggregate_type = 'maintenance_window' AND aggregate_id = $1 ORDER BY created_at`,
      [windowId]
    );
    expect(outbox.rows.map(row => row.event_type)).toEqual(['SYSTEM_ALERT_RAISED', 'SYSTEM_ALERT_RESOLVED']);
    const audits = await pool.query(
      `SELECT action FROM audit_logs WHERE target_id = $1 ORDER BY created_at`,
      [windowId]
    );
    expect(audits.rows.map(row => row.action)).toEqual([
      'MAINTENANCE_WINDOW_REQUESTED',
      'MAINTENANCE_WINDOW_APPROVED',
      'MAINTENANCE_WINDOW_STARTED',
      'MAINTENANCE_WINDOW_COMPLETED',
    ]);
    const failedStepUpAudit = await pool.query(`SELECT COUNT(*)::int AS count FROM audit_logs WHERE action = 'STEP_UP_FAILED'`);
    expect(failedStepUpAudit.rows[0].count).toBeGreaterThanOrEqual(1);
  });

  it('P35: gates admin-only thresholds behind step-up and serves the security summary', async () => {
    const business = await manager.agent
      .patch('/api/admin/ops/thresholds')
      .set('X-CSRF-Token', manager.csrf)
      .send({ updates: [{ category: 'CUSTOMER', thresholdKey: 'dormant_days', value: 120 }] });
    expect(business.status, JSON.stringify(business.body)).toBe(200);
    expect(business.body.stepUpChallengeId).toBeNull();
    const managerAdmin = await manager.agent
      .patch('/api/admin/ops/thresholds')
      .set('X-CSRF-Token', manager.csrf)
      .send({ updates: [{ category: 'OPS', thresholdKey: 'backup_age_alert_hours', value: 24 }] });
    expect(managerAdmin.status).toBe(403);
    expect(managerAdmin.body.error.code).toBe('forbidden');
    const updates = [{ category: 'OPS', thresholdKey: 'backup_age_alert_hours', value: 24 }];
    const noStep = await admin.agent.patch('/api/admin/ops/thresholds').set('X-CSRF-Token', admin.csrf).send({ updates });
    expect(noStep.status).toBe(403);
    expect(noStep.body.error.code).toBe('step_up_required');
    const token = await stepUpToken(admin, 'SECURITY_POLICY_CHANGE', 'thresholds:policy', { updates });
    const stepped = await admin.agent
      .patch('/api/admin/ops/thresholds')
      .set('X-CSRF-Token', admin.csrf)
      .set('X-Step-Up-Token', token)
      .send({ updates });
    expect(stepped.status, JSON.stringify(stepped.body)).toBe(200);
    expect(stepped.body.updated).toEqual([{ category: 'OPS', thresholdKey: 'backup_age_alert_hours' }]);
    expect(stepped.body.stepUpChallengeId).toEqual(expect.any(String));
    const values = await admin.agent.get('/api/admin/ops/thresholds?category=OPS');
    expect(values.body.thresholds.find((row: { thresholdKey: string }) => row.thresholdKey === 'backup_age_alert_hours').value).toBe(24);
    // Parameter validation happens before step-up consumption: bad key → 400, no token burned.
    const badKey = await admin.agent
      .patch('/api/admin/ops/thresholds')
      .set('X-CSRF-Token', admin.csrf)
      .send({ updates: [{ category: 'OPS', thresholdKey: 'bad key!', value: 1 }] });
    expect(badKey.status).toBe(400);
    expect(badKey.body.error.code).toBe('invalid_threshold_key');

    const summary = await admin.agent.get('/api/admin/security/summary');
    expect(summary.status, JSON.stringify(summary.body)).toBe(200);
    expect(summary.body.accounts).toMatchObject({
      internalTotal: 4,
      internalActive: 4,
      internalMfaActive: 4,
      internalMfaCoveragePercent: 100,
      customerTotal: 1,
      customerActive: 1,
    });
    expect(summary.body.maintenance.active).toBeNull();
    expect(summary.body.backups).toMatchObject({
      lastCompletedType: 'daily_full',
      ageAlertThresholdHours: 24,
      ageBreach: true,
      failedLast7d: 0,
    });
    expect(summary.body.backups.ageHours).toBeGreaterThan(24);
    expect(summary.body.alerts).toMatchObject({ open: 0, resolved: 1 });
    expect(summary.body.audit.pendingArchiveRuns).toBe(0);
    expect(summary.body.notifications.channelsTotal).toBe(0);
    const managerSummary = await manager.agent.get('/api/admin/security/summary');
    expect(managerSummary.status).toBe(403);
    const salesSummary = await sales1.agent.get('/api/admin/security/summary');
    expect(salesSummary.status).toBe(403);
  });

  it('P31: worker enqueues one follow-up reminder per scheduled time to the current owner', async () => {
    const firstRun = await runNotificationWorkerOnce(pool, { alertProducers: false });
    expect(firstRun.followups).toMatchObject({ scanned: 1, enqueued: 1, failed: 0 });
    const remindersForSales1 = await pool.query(
      `SELECT n.title, n.body, n.internal_user_id, n.deep_link FROM notifications n
       WHERE n.event_type = 'CUSTOMER_FOLLOWUP_DUE' AND n.internal_user_id = $1`,
      [SALES1_ID]
    );
    expect(remindersForSales1.rows).toHaveLength(1);
    expect(remindersForSales1.rows[0].body).toContain('Acme Trading');
    expect(remindersForSales1.rows[0].deep_link).toBe('/?tab=followups');
    const secondRun = await runNotificationWorkerOnce(pool, { alertProducers: false });
    expect(secondRun.followups).toMatchObject({ scanned: 1, enqueued: 0, skipped: 1, failed: 0 });
    const stillOne = await pool.query(
      `SELECT COUNT(*)::int AS count FROM notifications WHERE event_type = 'CUSTOMER_FOLLOWUP_DUE' AND internal_user_id = $1`,
      [SALES1_ID]
    );
    expect(stillOne.rows[0].count).toBe(1);

    // Reassign the customer and reschedule: the new owner gets the next reminder,
    // the old owner receives no further one (and cannot see the customer elsewhere).
    await pool.query(`UPDATE customer_companies SET assigned_sales_user_id = $2 WHERE id = $1`, [COMPANY_ID, SALES2_ID]);
    await pool.query(`UPDATE customer_followups SET next_contact_at = now() - interval '10 minutes', updated_at = now() WHERE id = $1`, [FOLLOWUP_ID]);
    const thirdRun = await runNotificationWorkerOnce(pool, { alertProducers: false });
    expect(thirdRun.followups).toMatchObject({ scanned: 1, enqueued: 1, failed: 0 });
    const remindersForSales2 = await pool.query(
      `SELECT COUNT(*)::int AS count FROM notifications WHERE event_type = 'CUSTOMER_FOLLOWUP_DUE' AND internal_user_id = $1`,
      [SALES2_ID]
    );
    expect(remindersForSales2.rows[0].count).toBe(1);
    const oldOwners = await pool.query(
      `SELECT COUNT(*)::int AS count FROM notifications WHERE event_type = 'CUSTOMER_FOLLOWUP_DUE' AND internal_user_id = $1`,
      [SALES1_ID]
    );
    expect(oldOwners.rows[0].count).toBe(1);
    const oldOwnerFollowups = await sales1.agent.get(`/api/sales/customers/${COMPANY_ID}/followups`);
    expect(oldOwnerFollowups.status).toBe(404);
    // Restore ownership for the remaining tests.
    await pool.query(`UPDATE customer_companies SET assigned_sales_user_id = $2 WHERE id = $1`, [COMPANY_ID, SALES1_ID]);
  });

  it('P34: alert producers raise outbox-lag/backup-age incidents once and auto-resolve on recovery', async () => {
    const staleOutboxId = randomUUID();
    await pool.query(
      `INSERT INTO domain_outbox
        (id, event_type, category_id, aggregate_type, aggregate_id, payload, dedupe_key, mandatory, status,
         attempts, max_attempts, next_attempt_at, created_at, updated_at)
       VALUES ($1, 'ORDER_SUBMITTED', 'order', 'test', 'stale', '{}'::jsonb, $2, false, 'pending', 0, 8,
               now() - interval '40 minutes', now() - interval '40 minutes', now() - interval '40 minutes')`,
      [staleOutboxId, `test:stale-outbox:${staleOutboxId}`]
    );
    const before = await evaluateAlertProducers(pool);
    expect(before.checked.outboxLag).toMatchObject({ key: 'ops:outbox_lag', breach: true, raised: 1 });
    expect(before.checked.backupAge).toMatchObject({ key: 'ops:backup_age', breach: true, raised: 1 });
    const incidents = await pool.query(
      `SELECT incident_key, category, severity, status, summary FROM alert_incidents
       WHERE incident_key IN ('ops:outbox_lag', 'ops:backup_age') ORDER BY incident_key`
    );
    expect(incidents.rows).toHaveLength(2);
    expect(incidents.rows[0]).toMatchObject({ incident_key: 'ops:backup_age', category: 'backup', severity: 'warning', status: 'open' });
    expect(incidents.rows[1]).toMatchObject({ incident_key: 'ops:outbox_lag', category: 'outbox', severity: 'critical', status: 'open' });
    expect(incidents.rows[1].summary).toContain('threshold 15');
    const raisedEvents = await pool.query(
      `SELECT COUNT(*)::int AS count FROM domain_outbox WHERE event_type = 'SYSTEM_ALERT_RAISED' AND aggregate_type = 'alert_incident'`
    );
    expect(raisedEvents.rows[0].count).toBe(2);
    // Second run while still breaching: no duplicate incident/notification.
    const again = await evaluateAlertProducers(pool);
    expect(again.raised).toBe(0);
    expect(again.checked.outboxLag.breach).toBe(true);
    const incidentsAgain = await pool.query(`SELECT COUNT(*)::int AS count FROM alert_incidents WHERE incident_key IN ('ops:outbox_lag', 'ops:backup_age')`);
    expect(incidentsAgain.rows[0].count).toBe(2);

    // Recover both conditions → auto-resolve + resolved notifications, no reopen.
    await pool.query(`UPDATE domain_outbox SET status = 'delivered', delivered_at = now(), updated_at = now() WHERE id = $1`, [staleOutboxId]);
    await pool.query(`UPDATE backup_runs SET completed_at = now(), updated_at = now() WHERE id = $1`, [BACKUP_ID]);
    const recovered = await evaluateAlertProducers(pool);
    expect(recovered.checked.outboxLag).toMatchObject({ breach: false, resolved: 1 });
    expect(recovered.checked.backupAge).toMatchObject({ breach: false, resolved: 1 });
    const resolved = await pool.query(
      `SELECT incident_key, status, resolved_at, resolution_note FROM alert_incidents
       WHERE incident_key IN ('ops:outbox_lag', 'ops:backup_age') ORDER BY incident_key`
    );
    expect(resolved.rows.every(row => row.status === 'resolved' && row.resolved_at !== null)).toBe(true);
    expect(resolved.rows[0].resolution_note).toContain('Auto-resolved');
    const resolvedEvents = await pool.query(
      `SELECT COUNT(*)::int AS count FROM domain_outbox WHERE event_type = 'SYSTEM_ALERT_RESOLVED' AND aggregate_type = 'alert_incident'`
    );
    expect(resolvedEvents.rows[0].count).toBe(2);
    const stable = await evaluateAlertProducers(pool);
    expect(stable.raised).toBe(0);
    expect(stable.resolved).toBe(0);
    // A recurrence opens a NEW incident (timestamped key), never reopening the resolved one.
    await pool.query(`UPDATE backup_runs SET completed_at = now() - interval '40 hours' WHERE id = $1`, [BACKUP_ID]);
    const recurrence = await evaluateAlertProducers(pool);
    expect(recurrence.checked.backupAge.raised).toBe(1);
    const allBackup = await pool.query(`SELECT incident_key, status FROM alert_incidents WHERE incident_key LIKE 'ops:backup_age%' ORDER BY detected_at`);
    expect(allBackup.rows).toHaveLength(2);
    expect(allBackup.rows[0].status).toBe('resolved');
    expect(allBackup.rows[1].status).toBe('open');
    expect(allBackup.rows[1].incident_key).toMatch(/^ops:backup_age:/);
    // Clean up: restore fresh backup and resolve the recurrence for later assertions.
    await pool.query(`UPDATE backup_runs SET completed_at = now() WHERE id = $1`, [BACKUP_ID]);
    await evaluateAlertProducers(pool);
  });

  it('P32: quick order revalidates current price/MOQ/stock and adds a batch to the cart atomically', async () => {
    const reorder = await customer.agent.get('/api/customer/quick-order/reorder');
    expect(reorder.status, JSON.stringify(reorder.body)).toBe(200);
    expect(reorder.body).toMatchObject({ companyId: COMPANY_ID, historyWindow: 'all_confirmed_orders' });
    expect(reorder.body.lines).toHaveLength(1);
    expect(reorder.body.lines[0]).toMatchObject({
      skuId: SKU_ID,
      skuCode: 'SKU-AK-1001',
      quantity: 20,
      eligible: true,
      unitPriceCents: 10000,
      priceSource: 'base',
      stockAvailable: 90,
      lastQuantity: 20,
      lastPaidUnitPriceCents: 10000,
      moq: 10,
    });
    expect(reorder.body.totals).toMatchObject({ lines: 1, eligibleLines: 1, blockedLines: 0, eligibleTotalCents: 200000, allEligible: true });

    // Historical price is not reused: change the current base price; previews must quote the new current price.
    await pool.query('UPDATE product_skus SET base_price_cents = 12000 WHERE id = $1', [SKU_ID]);
    const preview = await post(customer.agent, '/api/customer/quick-order/preview', {
      items: [{ skuId: SKU_ID, quantity: 10 }],
    }, customer.csrf);
    expect(preview.status).toBe(200);
    expect(preview.body.lines[0]).toMatchObject({ eligible: true, unitPriceCents: 12000, lineTotalCents: 120000, priceSource: 'base' });
    // MOQ and stock violations are reported per line (not thrown).
    const blocked = await post(customer.agent, '/api/customer/quick-order/preview', {
      items: [{ skuId: SKU_ID, quantity: 5 }, { skuId: SKU_ID, quantity: 20 }],
    }, customer.csrf);
    expect(blocked.status).toBe(400); // duplicate skuId rejected at input validation
    const blocked2 = await post(customer.agent, '/api/customer/quick-order/preview', {
      items: [{ skuId: SKU_ID, quantity: 5 }],
    }, customer.csrf);
    expect(blocked2.status).toBe(200);
    expect(blocked2.body.lines[0]).toMatchObject({ eligible: false, unitPriceCents: 12000 });
    expect(blocked2.body.lines[0].reasons.map((r: { code: string }) => r.code)).toContain('below_moq');
    const tooMany = await post(customer.agent, '/api/customer/quick-order/preview', {
      items: [{ skuId: SKU_ID, quantity: 95 }],
    }, customer.csrf);
    expect(tooMany.body.lines[0].reasons.map((r: { code: string }) => r.code)).toContain('insufficient_stock');
    expect(tooMany.body.totals.allEligible).toBe(false);

    // List import: valid rows priced, malformed/unknown rows reported, nothing executed.
    const imported = await post(customer.agent, '/api/customer/quick-order/list-import', {
      text: 'sku_code,quantity\nSKU-AK-1001,10\nNOPE-404,5\nBAD SKU!,x\nSKU-AK-1001,20\n',
    }, customer.csrf);
    expect(imported.status, JSON.stringify(imported.body)).toBe(200);
    expect(imported.body.lines).toHaveLength(1);
    expect(imported.body.lines[0]).toMatchObject({ skuCode: 'SKU-AK-1001', quantity: 10, eligible: true, unitPriceCents: 12000 });
    expect(imported.body.importErrors.map((e: { message: string }) => e.message).join(' ')).toContain('Unknown SKU code');
    expect(imported.body.importErrors.length).toBeGreaterThanOrEqual(2);

    // Sales preview: current owner only.
    const salesOk = await post(sales1.agent, '/api/sales/quick-order/preview', {
      companyId: COMPANY_ID, items: [{ skuId: SKU_ID, quantity: 10 }],
    }, sales1.csrf);
    expect(salesOk.status).toBe(200);
    expect(salesOk.body.lines[0].unitPriceCents).toBe(12000);
    const salesForbidden = await post(sales2.agent, '/api/sales/quick-order/preview', {
      companyId: COMPANY_ID, items: [{ skuId: SKU_ID, quantity: 10 }],
    }, sales2.csrf);
    expect(salesForbidden.status).toBe(404);
    expect(salesForbidden.body.error.code).toBe('company_not_found');

    // Cart: blocked batch writes nothing; valid batch writes via authoritative cart service.
    const cart0 = await customer.agent.get('/api/cart');
    expect(cart0.status).toBe(200);
    const rev0 = cart0.body.cart?.revision ?? cart0.body.revision;
    expect(Number.isInteger(rev0)).toBe(true);
    const blockedAdd = await post(customer.agent, '/api/customer/quick-order/add-to-cart', {
      expectedRevision: rev0,
      items: [{ skuId: SKU_ID, quantity: 5 }],
    }, customer.csrf);
    expect(blockedAdd.status).toBe(409);
    expect(blockedAdd.body.error.code).toBe('quick_order_blocked');
    const cartAfterBlocked = await customer.agent.get('/api/cart');
    expect((cartAfterBlocked.body.cart?.revision ?? cartAfterBlocked.body.revision)).toBe(rev0);
    expect(cartAfterBlocked.body.cart?.items ?? cartAfterBlocked.body.items ?? []).toHaveLength(0);
    const added = await post(customer.agent, '/api/customer/quick-order/add-to-cart', {
      expectedRevision: rev0,
      items: [{ skuId: SKU_ID, quantity: 10 }],
    }, customer.csrf);
    expect(added.status, JSON.stringify(added.body)).toBe(200);
    expect(added.body.addedSkuIds).toEqual([SKU_ID]);
    expect(added.body.cart.items).toHaveLength(1);
    expect(added.body.cart.items[0]).toMatchObject({ skuId: SKU_ID, quantity: 10 });
    const stale = await post(customer.agent, '/api/customer/quick-order/add-to-cart', {
      expectedRevision: rev0,
      items: [{ skuId: SKU_ID, quantity: 10 }],
    }, customer.csrf);
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('cart_revision_conflict');
    await pool.query('UPDATE product_skus SET base_price_cents = 10000 WHERE id = $1', [SKU_ID]);
  });

  it('P33/P34: external worker fans out stub group deliveries, dead-letters missing mappings and channel test needs step-up', async () => {
    // Configure a stub group channel + mapping (non-production only).
    const channel = await post(admin.agent, '/api/admin/notifications/channels', {
      channelType: 'wecom_group_webhook',
      name: 'Sales group stub',
      status: 'enabled',
      config: { groupName: 'Sales group', mentionPolicy: 'current_sales_only', transport: 'stub' },
      credentials: { webhookUrl: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=NOT-A-REAL-KEY' },
      allowedHosts: ['qyapi.weixin.qq.com'],
      eventTypes: ['ORDER_PENDING_CONFIRMATION'],
    }, admin.csrf);
    expect(channel.status, JSON.stringify(channel.body)).toBe(201);
    const channelId = channel.body.channel.id as string;
    const mapped = await admin.agent
      .put('/api/admin/notifications/wecom-mappings')
      .set('X-CSRF-Token', admin.csrf)
      .send({ mappings: [{ internalUserId: SALES1_ID, wecomUserId: 'zhang.san', active: true }] });
    expect(mapped.status, JSON.stringify(mapped.body)).toBe(200);

    // Enqueue a delivered group event via the P16 worker, then run the external worker (stub).
    const event = await withTransaction(pool, client =>
      enqueueOutbox(client, {
        eventType: 'ORDER_SUBMITTED',
        aggregateType: 'order',
        aggregateId: ORDER_PENDING,
        orderId: ORDER_PENDING,
        companyId: COMPANY_ID,
        data: { orderId: ORDER_PENDING, orderNo: 'OD2026121502' },
        wecomGroupEvent: 'ORDER_PENDING_CONFIRMATION',
      })
    );
    expect(event.inserted).toBe(true);
    const tick = await runNotificationWorkerOnce(pool, { followupReminders: false, alertProducers: false });
    expect(tick.outbox.delivered).toBeGreaterThanOrEqual(1);
    const external = await runExternalWorkerOnce(pool, { appBaseUrl: 'https://app.example.test' });
    expect(external.externalSent).toBe(0);
    expect(external.fanOut.created).toBe(1);
    expect(external.delivered).toBe(1);
    const delivery = await pool.query(
      `SELECT id, status, provider_message_id, response_code, attempts, last_error_code, channel_id, outbox_id
       FROM notification_deliveries WHERE outbox_id = $1 AND channel = 'wecom_group_webhook'`,
      [event.id]
    );
    expect(delivery.rows).toHaveLength(1);
    expect(delivery.rows[0]).toMatchObject({
      status: 'delivered',
      response_code: 0,
      attempts: 1,
      last_error_code: null,
      channel_id: channelId,
      outbox_id: event.id,
    });
    expect(delivery.rows[0].provider_message_id).toMatch(/^stub-wecom:/);
    const stubAudit = await pool.query(
      `SELECT details FROM audit_logs WHERE action = 'NOTIFICATION_DELIVERY_STUBBED' AND target_id = $1`,
      [delivery.rows[0].id]
    );
    expect(stubAudit.rows[0]?.details).toMatchObject({ externalSent: false, stub: true, eventType: 'ORDER_SUBMITTED' });
    const health = await pool.query(`SELECT consecutive_failures, last_success_at FROM channel_health WHERE channel_id = $1`, [channelId]);
    expect(health.rows[0]).toMatchObject({ consecutive_failures: 0 });
    expect(health.rows[0].last_success_at).not.toBeNull();
    // Idempotent: running again creates/sends nothing new.
    const again = await runExternalWorkerOnce(pool, { appBaseUrl: 'https://app.example.test' });
    expect(again.fanOut.created).toBe(0);
    expect(again.scanned).toBe(0);

    // Missing mapping: no group message; dead_letter config_error + admin config notice.
    await pool.query(`UPDATE wecom_user_mappings SET active = false WHERE internal_user_id = $1`, [SALES1_ID]);
    const secondEvent = await withTransaction(pool, client =>
      enqueueOutbox(client, {
        eventType: 'ORDER_SUBMITTED',
        aggregateType: 'order',
        aggregateId: ORDER_CANCELLED,
        orderId: ORDER_CANCELLED,
        companyId: COMPANY_ID,
        data: { orderId: ORDER_CANCELLED, orderNo: 'OD2026121503' },
        wecomGroupEvent: 'ORDER_PENDING_CONFIRMATION',
        dedupeSeed: 'group-missing-mapping',
      })
    );
    await runNotificationWorkerOnce(pool, { followupReminders: false, alertProducers: false });
    const externalMissing = await runExternalWorkerOnce(pool, { appBaseUrl: 'https://app.example.test' });
    expect(externalMissing.deadLettered).toBe(1);
    const missingDelivery = await pool.query(
      `SELECT status, last_error_code, last_error_summary FROM notification_deliveries WHERE outbox_id = $1 AND channel = 'wecom_group_webhook'`,
      [secondEvent.id]
    );
    expect(missingDelivery.rows[0]).toMatchObject({ status: 'dead_letter', last_error_code: 'config_error' });
    expect(missingDelivery.rows[0].last_error_summary).toContain('no group message was sent');
    const configNotice = await pool.query(
      `SELECT event_type, status FROM domain_outbox WHERE event_type = 'CHANNEL_CONFIG_PROBLEM' ORDER BY created_at DESC LIMIT 1`
    );
    expect(configNotice.rows[0]?.event_type).toBe('CHANNEL_CONFIG_PROBLEM');
    const failedHealth = await pool.query(`SELECT consecutive_failures FROM channel_health WHERE channel_id = $1`, [channelId]);
    expect(failedHealth.rows[0].consecutive_failures).toBe(1);

    // Channel test: step-up CHANNEL_TEST / channel:<id> / params {}; stub only; no external send.
    const noStep = await post(admin.agent, `/api/admin/notifications/channels/${channelId}/test`, {}, admin.csrf);
    expect(noStep.status).toBe(403);
    expect(noStep.body.error.code).toBe('step_up_required');
    const testToken = await stepUpToken(admin, 'CHANNEL_TEST', `channel:${channelId}`, {});
    const tested = await post(admin.agent, `/api/admin/notifications/channels/${channelId}/test`, {}, admin.csrf, { 'X-Step-Up-Token': testToken });
    expect(tested.status, JSON.stringify(tested.body)).toBe(200);
    expect(tested.body).toMatchObject({ ok: true, mode: 'stub', externalSent: false });
    expect(tested.body.channel).toMatchObject({ id: channelId, transport: 'stub', credentialsConfigured: true });
    expect(tested.body.message).toContain('no external message was sent');
    const testedRow = await pool.query(`SELECT last_tested_at FROM notification_channels WHERE id = $1`, [channelId]);
    expect(testedRow.rows[0].last_tested_at).not.toBeNull();
    const testAudit = await pool.query(`SELECT COUNT(*)::int AS count FROM audit_logs WHERE action = 'NOTIFICATION_CHANNEL_TESTED' AND target_id = $1`, [channelId]);
    expect(testAudit.rows[0].count).toBe(1);
  });
});
