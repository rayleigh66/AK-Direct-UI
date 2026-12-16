import { randomUUID } from 'node:crypto';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAuthRouter } from '../../src/auth/routes.js';
import { hashPassword } from '../../src/auth/password.js';
import type { AuthConfig } from '../../src/auth/types.js';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { HttpError } from '../../src/http/errors.js';
import {
  createAdminAfterSalesRouter,
  createAdminFulfillmentRouter,
  createCustomerFulfillmentRouter,
  createSalesFulfillmentRouter,
} from '../../src/fulfillment/routes.js';
import { runNotificationWorkerOnce } from '../../src/notifications/worker.js';
import { generateTotp } from '../../src/security/totp.js';
import { assertSafeTestDatabase } from '../support/testDatabaseSafety.js';
import { TEST_SECURITY_KEY, ensureInternalMfaEnrollment } from '../support/internalMfa.js';

const { Client, Pool } = pg;
const safeDatabase = process.env.TEST_DATABASE_URL
  ? assertSafeTestDatabase(process.env.TEST_DATABASE_URL)
  : null;
const describeDb = safeDatabase ? describe : describe.skip;
const databaseUrl = () => safeDatabase!.databaseUrl;
const PASSWORD = 'TestPass123!Strong';

const config: AuthConfig = {
  cookieSecure: false,
  customerSessionIdleHours: 24,
  customerSessionAbsoluteDays: 30,
  internalSessionIdleHours: 0.5,
  internalSessionAbsoluteHours: 12,
  loginMaxAttempts: 5,
  loginWindowMinutes: 15,
  loginLockMinutes: 15,
  trustProxy: false,
  orderNumberTimeZone: 'UTC',
  securityEncryptionKey: TEST_SECURITY_KEY,
};

type TestAgent = ReturnType<typeof request.agent>;
let pool: Pool;
let app: Express;
let counter = 0;
let orderCounter = 0;

async function resetSchema(): Promise<void> {
  const client = new Client({ connectionString: databaseUrl() });
  await client.connect();
  await client.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await client.end();
}

async function csrf(agent: TestAgent): Promise<string> {
  const response = await agent.get('/api/auth/csrf');
  expect(response.status).toBe(200);
  return response.body.csrfToken as string;
}

function post(agent: TestAgent, url: string, body: unknown, token: string) {
  return agent.post(url).set('X-CSRF-Token', token).send(body as object);
}

interface Actor {
  id: string;
  email: string;
  agent: TestAgent;
  csrf: string;
}

async function createInternal(roles: string[]): Promise<{ id: string; email: string; secret: string }> {
  counter += 1;
  const id = randomUUID();
  const email = `p28.user.${counter}@example.test`;
  await pool.query(
    `INSERT INTO internal_users
      (id, name, email, password_hash, must_change_password, status, created_at, updated_at)
     VALUES ($1, $2, $3, $4, false, 'active', now(), now())`,
    [id, `P28 User ${counter}`, email, await hashPassword(PASSWORD)]
  );
  for (const role of roles) {
    await pool.query(
      'INSERT INTO internal_user_roles (internal_user_id, role_id, granted_by_user_id) VALUES ($1, $2, $1)',
      [id, role]
    );
  }
  const secret = await ensureInternalMfaEnrollment(pool, id, email);
  return { id, email, secret };
}

async function signIn(user: { id: string; email: string; secret: string }): Promise<Actor> {
  const agent = request.agent(app);
  const token = await csrf(agent);
  const login = await post(agent, '/api/auth/login', { username: user.email, password: PASSWORD, totpCode: generateTotp(user.secret) }, token);
  expect(login.status, JSON.stringify(login.body)).toBe(200);
  return { id: user.id, email: user.email, agent, csrf: token };
}

async function createCustomerCompany(assignedSalesUserId: string) {
  counter += 1;
  const companyId = randomUUID();
  const customerUserId = randomUUID();
  const customerUsername = `AK${String(500000 + counter).padStart(6, '0')}A`;
  await pool.query(
    `INSERT INTO customer_companies (id, customer_code, short_name, country_alpha3, assigned_sales_user_id, status)
     VALUES ($1, $2, $3, 'USA', $4, 'active')`,
    [companyId, `C${String(500000 + counter).padStart(6, '0')}`, 'P28 Notify Buyer', assignedSalesUserId]
  );
  await pool.query(
    `INSERT INTO customer_users (id, company_id, username, account_letter, password_hash, must_change_password, status)
     VALUES ($1, $2, $3, 'A', $4, false, 'active')`,
    [customerUserId, companyId, customerUsername, await hashPassword(PASSWORD)]
  );
  await pool.query("INSERT INTO brand_grants (company_id, brand_id, granted_at) VALUES ($1, 'brand-aoking', now())", [companyId]);
  return { companyId, customerUserId, customerUsername };
}

async function signInCustomer(username: string): Promise<TestAgent> {
  const agent = request.agent(app);
  const token = await csrf(agent);
  const login = await post(agent, '/api/auth/login', { username, password: PASSWORD }, token);
  expect(login.status, JSON.stringify(login.body)).toBe(200);
  return agent;
}

async function insertOrder(input: {
  companyId: string;
  customerUserId: string;
  salesUserId: string;
  status: string;
  promisedShipDate?: string | null;
  expectedShipDate?: string;
  shippedAt?: string | null;
  fulfillmentState?: string;
  inventoryState?: string;
  orderNo?: string;
}): Promise<{ id: string; orderNo: string; promisedShipDate: string | null; expectedShipDate: string }> {
  orderCounter += 1;
  const id = randomUUID();
  const orderNo = input.orderNo ?? `OD-261216-${String(8000 + orderCounter).padStart(4, '0')}`;
  const expected = input.expectedShipDate ?? '2026-12-25';
  await pool.query(
    `INSERT INTO orders
      (id, order_no, company_id, submitted_by_user_id, assigned_sales_user_id, status,
       revision, shipping_method, destination_country_alpha3, expected_ship_date,
       pricing_mode, pricing_version, is_reference_quote, reference_total_cents,
       final_total_cents, submitted_at, created_at, updated_at, confirmed_at,
       financial_state, risk_state, inventory_state, fulfillment_state,
       promised_ship_date, shipped_at)
     VALUES ($1, $2, $3, $4, $5, $6, 1, 'Air', 'USA', $7::date,
             'base_reference', 'v1', true, 100000, 100000, now(), now(), now(), now(),
             'SETTLED', 'NORMAL', $8, $9, $10::date, $11)`,
    [
      id,
      orderNo,
      input.companyId,
      input.customerUserId,
      input.salesUserId,
      input.status,
      expected,
      input.inventoryState ?? 'FULFILLMENT_LOCKED',
      input.fulfillmentState ?? 'READY',
      input.promisedShipDate ?? null,
      input.shippedAt ?? null,
    ]
  );
  return { id, orderNo, promisedShipDate: input.promisedShipDate ?? null, expectedShipDate: expected };
}

async function insertEvidence(input: {
  orderId: string;
  companyId: string;
  evidenceType: string;
  confirmedBy: 'customer' | 'internal';
  customerUserId?: string;
  internalUserId?: string;
  actorLabel: string;
}): Promise<void> {
  const internal = input.confirmedBy === 'internal';
  await pool.query(
    `INSERT INTO delivery_evidence
      (id, order_id, company_id, evidence_type, confirmed_by_type, customer_user_id, internal_user_id,
       actor_label, note, file_storage_key, file_mime_type, file_byte_size, file_sha256, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'test evidence', $9, $10, $11, $12, now())`,
    [
      randomUUID(),
      input.orderId,
      input.companyId,
      input.evidenceType,
      input.confirmedBy,
      internal ? null : input.customerUserId,
      internal ? input.internalUserId : null,
      input.actorLabel,
      internal ? 'private/finance/vouchers/00000000-0000-4000-8000-000000000000.pdf' : null,
      internal ? 'application/pdf' : null,
      internal ? 100 : null,
      internal ? 'c'.repeat(64) : null,
    ]
  );
}

interface OutboxRow {
  id: string;
  event_type: string;
  aggregate_type: string;
  aggregate_id: string;
  order_id: string | null;
  company_id: string | null;
  payload: {
    data?: Record<string, unknown>;
    recipients?: Record<string, unknown>;
    customer?: Record<string, unknown>;
    wecomGroupEvent?: string | null;
  };
  dedupe_key: string;
  mandatory: boolean;
  status: string;
}

async function outboxRows(eventType: string, aggregateId?: string): Promise<OutboxRow[]> {
  const params: unknown[] = [eventType];
  let where = 'WHERE event_type = $1';
  if (aggregateId) {
    params.push(aggregateId);
    where += ` AND aggregate_id = $${params.length}`;
  }
  const result = await pool.query<OutboxRow>(
    `SELECT id, event_type, aggregate_type, aggregate_id, order_id, company_id, payload, dedupe_key, mandatory, status
       FROM domain_outbox ${where} ORDER BY created_at ASC, id ASC`,
    params
  );
  return result.rows;
}

interface NotificationRow {
  event_type: string;
  recipient_type: string;
  internal_user_id: string | null;
  customer_user_id: string | null;
  title: string;
  body: string;
  deep_link: string | null;
}

async function notifications(eventType: string): Promise<NotificationRow[]> {
  const result = await pool.query<NotificationRow>(
    `SELECT event_type, recipient_type, internal_user_id, customer_user_id, title, body, deep_link
       FROM notifications WHERE event_type = $1 ORDER BY created_at ASC, id ASC`,
    [eventType]
  );
  return result.rows;
}

describeDb('P28 after-sales notifications, overdue reminders and shipment-overdue scan', () => {
  beforeAll(async () => {
    if (!safeDatabase) return;
    await resetSchema();
    await runMigrations(databaseUrl());
    pool = createPool(databaseUrl());
    const mediaRoot = `/tmp/aoking-p28-media-${process.pid}`;
    app = express();
    app.use(express.json({ limit: '1mb' }));
    app.use('/api/auth', createAuthRouter(pool, config));
    app.use('/api/admin/fulfillment', createAdminFulfillmentRouter(pool, config, { mediaRoot }));
    app.use('/api/admin/after-sales', createAdminAfterSalesRouter(pool, config));
    app.use('/api/sales', createSalesFulfillmentRouter(pool, config, { mediaRoot }));
    app.use('/api/customer', createCustomerFulfillmentRouter(pool, config, { mediaRoot }));
    app.use((_req: Request, res: Response) => {
      res.status(404).json({ error: { code: 'not_found', message: 'Route not found.' } });
    });
    app.use((error: unknown, _req: Request, res: Response, next: NextFunction) => {
      if (res.headersSent) {
        next(error);
        return;
      }
      if (error instanceof HttpError) {
        res.status(error.status).json({ error: { code: error.code, message: error.message }, ...(error.details ?? {}) });
        return;
      }
      console.error('Unhandled test API error:', error instanceof Error ? error.name : 'unknown');
      res.status(500).json({ error: { code: 'internal_error', message: 'Unexpected server error.' } });
    });
  }, 60_000);

  afterAll(async () => {
    if (!safeDatabase) return;
    await pool.end();
    await resetSchema();
  }, 60_000);

  it('enqueues and delivers after-sales lifecycle notifications and daily pending-case reminders', async () => {
    const adminUser = await createInternal(['admin']);
    const managerUser = await createInternal(['business_admin']);
    const salesUser = await createInternal(['sales']);
    const otherSalesUser = await createInternal(['sales']);
    const admin = await signIn(adminUser);
    const manager = await signIn(managerUser);
    const sales = await signIn(salesUser);
    const otherSales = await signIn(otherSalesUser);
    const { companyId, customerUserId, customerUsername } = await createCustomerCompany(sales.id);
    const customerAgent = await signInCustomer(customerUsername);

    // Order with an item for after-sales registration.
    orderCounter += 1;
    const productId = randomUUID();
    const skuId = randomUUID();
    const orderId = randomUUID();
    const orderNo = `OD-261216-${String(8100 + orderCounter).padStart(4, '0')}`;
    await pool.query(
      `INSERT INTO products (id, brand_id, product_code, title, title_en, category)
       VALUES ($1, 'brand-aoking', 'AK-P28', 'P28 Product', 'P28 Product', 'test')`,
      [productId]
    );
    await pool.query(
      `INSERT INTO product_skus (id, product_id, sku_code, color_name, color_name_en, color_hex, base_price_cents)
       VALUES ($1, $2, 'AK-S28', 'Black', 'Black', '#111111', 10000)`,
      [skuId, productId]
    );
    await pool.query(
      `INSERT INTO orders
        (id, order_no, company_id, submitted_by_user_id, assigned_sales_user_id, status,
         revision, shipping_method, destination_country_alpha3, expected_ship_date,
         pricing_mode, pricing_version, is_reference_quote, reference_total_cents,
         final_total_cents, submitted_at, created_at, updated_at, confirmed_at,
         financial_state, risk_state, inventory_state, fulfillment_state, promised_ship_date)
       VALUES ($1, $2, $3, $4, $5, 'CONFIRMED', 1, 'Air', 'USA', current_date + 10,
               'base_reference', 'v1', true, 200000, 200000, now(), now(), now(), now(),
               'SETTLED', 'NORMAL', 'FULFILLMENT_LOCKED', 'READY', current_date + 10)`,
      [orderId, orderNo, companyId, customerUserId, sales.id]
    );
    await pool.query(
      `INSERT INTO order_items
        (id, order_id, line_number, sku_id, product_id, brand_id, product_code, product_title,
         product_title_en, sku_code, color_name, color_name_en, color_hex, quantity,
         base_unit_price_cents, reference_unit_price_cents, line_reference_cents,
         price_source, pricing_version)
       VALUES ($1, $2, 1, $3, $4, 'brand-aoking', 'AK-P28', 'P28 Product', 'P28 Product',
               'AK-S28', 'Black', 'Black', '#111111', 20, 10000, 10000, 200000, 'base_price', 'v1')`,
      [randomUUID(), orderId, skuId, productId]
    );

    // --- Registration (internal by sales) ------------------------------------
    const case1Input = {
      orderId,
      summary: 'Two units arrived cracked; customer requests return',
      lines: [{ skuCode: 'AK-S28', issueType: 'RETURN', issueQuantity: 2 }],
      idempotencyKey: 'p28-case-internal-0001',
    };
    const registered = await post(sales.agent, '/api/sales/after-sales', case1Input, sales.csrf);
    expect(registered.status, JSON.stringify(registered.body)).toBe(201);
    const case1Id = registered.body.case.id as string;
    const replay = await post(sales.agent, '/api/sales/after-sales', case1Input, sales.csrf);
    expect(replay.status).toBe(201);
    expect(replay.body.case.id).toBe(case1Id);
    let rows = await outboxRows('AFTER_SALES_REGISTERED');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      aggregate_type: 'after_sales_case',
      aggregate_id: case1Id,
      order_id: orderId,
      company_id: companyId,
      mandatory: false,
      status: 'pending',
    });
    expect(rows[0].payload.data).toMatchObject({ orderId, orderNo, reportedByLabel: salesUser.email, summary: case1Input.summary });
    expect(rows[0].payload.recipients).toMatchObject({ currentSales: true, permissionKeys: ['after_sales.liability.confirm'], admins: true });
    expect(rows[0].payload.customer).toBeUndefined();
    expect(rows[0].payload.wecomGroupEvent).toBeUndefined();

    // --- Registration (customer self-service) --------------------------------
    const customerRegistered = await post(
      customerAgent,
      `/api/customer/orders/${orderId}/after-sales`,
      { summary: 'Wrong color delivered', lines: [{ skuCode: 'AK-S28', issueType: 'WRONG_ITEM', issueQuantity: 1 }], idempotencyKey: 'p28-case-customer-0001' },
      await csrf(customerAgent)
    );
    expect(customerRegistered.status, JSON.stringify(customerRegistered.body)).toBe(201);
    const case2Id = customerRegistered.body.case.id as string;
    rows = await outboxRows('AFTER_SALES_REGISTERED');
    expect(rows).toHaveLength(2);
    const customerRow = rows.find(row => row.aggregate_id === case2Id)!;
    expect(customerRow.payload.data).toMatchObject({ orderId, orderNo, reportedByLabel: customerUsername, summary: 'Wrong color delivered' });

    // --- Liability confirmation (manager) with dedupe ------------------------
    const liability = await post(
      manager.agent,
      `/api/admin/after-sales/${case1Id}/liability`,
      { liabilityStatus: 'CONFIRMED', ownerType: 'WAREHOUSE', ownerNote: 'packing damage', note: 'photos reviewed', idempotencyKey: 'p28-liability-0001' },
      manager.csrf
    );
    expect(liability.status, JSON.stringify(liability.body)).toBe(200);
    // Replay same key + same state with a new key → exactly one outbox row.
    await post(manager.agent, `/api/admin/after-sales/${case1Id}/liability`, { liabilityStatus: 'CONFIRMED', ownerType: 'WAREHOUSE', ownerNote: 'packing damage', note: 'photos reviewed', idempotencyKey: 'p28-liability-0001' }, manager.csrf);
    await post(manager.agent, `/api/admin/after-sales/${case1Id}/liability`, { liabilityStatus: 'CONFIRMED', ownerType: 'WAREHOUSE', ownerNote: 'packing damage', note: 're-confirmed', idempotencyKey: 'p28-liability-0001b' }, manager.csrf);
    let liabilityRows = await outboxRows('AFTER_SALES_LIABILITY_CONFIRMED', case1Id);
    expect(liabilityRows).toHaveLength(1);
    expect(liabilityRows[0].payload.data).toMatchObject({ orderId, orderNo, liabilityOwnerType: 'WAREHOUSE' });
    // A different liability outcome is a new occurrence.
    const notApplicable = await post(
      manager.agent,
      `/api/admin/after-sales/${case1Id}/liability`,
      { liabilityStatus: 'NOT_APPLICABLE', note: 'goodwill case', idempotencyKey: 'p28-liability-0002' },
      manager.csrf
    );
    expect(notApplicable.status, JSON.stringify(notApplicable.body)).toBe(200);
    liabilityRows = await outboxRows('AFTER_SALES_LIABILITY_CONFIRMED', case1Id);
    expect(liabilityRows).toHaveLength(2);
    expect(liabilityRows[1].payload.data).toMatchObject({ liabilityOwnerType: 'NOT_APPLICABLE' });

    // --- Status transitions: IN_PROGRESS → STATUS_CHANGED, COMPLETED → COMPLETED ---
    const inProgress = await post(manager.agent, `/api/admin/after-sales/${case1Id}/status`, { status: 'IN_PROGRESS', note: 'return arranged', idempotencyKey: 'p28-status-0001' }, manager.csrf);
    expect(inProgress.status, JSON.stringify(inProgress.body)).toBe(200);
    const statusRows = await outboxRows('AFTER_SALES_STATUS_CHANGED', case1Id);
    expect(statusRows).toHaveLength(1);
    expect(statusRows[0].payload.data).toMatchObject({ orderId, orderNo, fromStatus: 'LIABILITY_CONFIRMED', toStatus: 'IN_PROGRESS' });
    const completed = await post(manager.agent, `/api/admin/after-sales/${case1Id}/status`, { status: 'COMPLETED', note: 'goodwill closed', idempotencyKey: 'p28-status-0002' }, manager.csrf);
    expect(completed.status, JSON.stringify(completed.body)).toBe(200);
    const completedRows = await outboxRows('AFTER_SALES_COMPLETED', case1Id);
    expect(completedRows).toHaveLength(1);
    expect(completedRows[0].payload.data).toMatchObject({ orderId, orderNo, summary: case1Input.summary });

    // --- Worker delivery: current salesperson + manager + admin, never others --
    const firstRun = await runNotificationWorkerOnce(pool);
    expect(firstRun.outbox).toMatchObject({ failed: 0, deadLettered: 0 });
    const registeredNotifications = await notifications('AFTER_SALES_REGISTERED');
    expect(registeredNotifications).toHaveLength(6); // 2 cases × (admin, manager, current sales)
    const case1Registered = registeredNotifications.filter(n => n.body.includes(case1Input.summary));
    expect(case1Registered).toHaveLength(3);
    expect(new Set(case1Registered.map(n => n.internal_user_id))).toEqual(new Set([admin.id, manager.id, sales.id]));
    expect(case1Registered.every(n => n.recipient_type === 'internal')).toBe(true);
    expect(case1Registered.every(n => n.deep_link === `/?tab=after-sales&order=${orderId}`)).toBe(true);
    expect(case1Registered[0].title).toBe('After-sales case registered');
    expect(case1Registered[0].body).toContain(orderNo);
    expect(case1Registered[0].body).toContain(salesUser.email);
    expect(registeredNotifications.some(n => n.internal_user_id === otherSales.id)).toBe(false);
    const completedNotifications = await notifications('AFTER_SALES_COMPLETED');
    expect(completedNotifications).toHaveLength(3);
    expect(completedNotifications.every(n => n.deep_link === `/?tab=after-sales&order=${orderId}`)).toBe(true);
    expect(completedNotifications[0].title).toBe('After-sales case completed');
    expect(completedNotifications[0].body).toContain(case1Input.summary);
    expect(await notifications('AFTER_SALES_LIABILITY_CONFIRMED')).toHaveLength(6); // 2 occurrences × 3
    expect(await notifications('AFTER_SALES_STATUS_CHANGED')).toHaveLength(3);
    // Customer registration produces internal-only notifications; no customer rows.
    const customerNotificationRows = await pool.query<{ n: number }>(
      "SELECT COUNT(*)::int AS n FROM notifications WHERE recipient_type = 'customer'"
    );
    expect(customerNotificationRows.rows[0].n).toBe(0);
    // Idempotent worker replay: nothing pending, no duplicate notifications.
    const secondRun = await runNotificationWorkerOnce(pool);
    expect(secondRun.outbox.scanned).toBe(0);
    expect(await notifications('AFTER_SALES_REGISTERED')).toHaveLength(6);
    expect((await outboxRows('AFTER_SALES_REGISTERED')).every(row => row.status === 'delivered')).toBe(true);

    // --- Pending/overdue after-sales reminders (daily, idempotent) -----------
    await pool.query("UPDATE after_sales_cases SET opened_at = now() - interval '10 days' WHERE id = $1", [case2Id]);
    const asOf = new Date();
    const scan1 = await post(admin.agent, '/api/admin/after-sales/overdue-scan', { olderThanDays: 7, asOf: asOf.toISOString() }, admin.csrf);
    expect(scan1.status, JSON.stringify(scan1.body)).toBe(200);
    expect(scan1.body).toMatchObject({ scanned: 1, enqueued: 1, deduped: 0, olderThanDays: 7, dryRun: false });
    expect(scan1.body.cases[0]).toMatchObject({ caseId: case2Id, orderId, orderNo, ageDays: expect.any(Number) });
    expect(scan1.body.cases[0].ageDays).toBeGreaterThanOrEqual(10);
    const overdueRows = await outboxRows('AFTER_SALES_OVERDUE', case2Id);
    expect(overdueRows).toHaveLength(1);
    expect(overdueRows[0].payload.data).toMatchObject({ orderId, orderNo, ageDays: scan1.body.cases[0].ageDays, summary: 'Wrong color delivered' });
    expect(overdueRows[0].payload.recipients).toMatchObject({ currentSales: true, permissionKeys: ['after_sales.liability.confirm'], admins: true });
    // Same day retry → deduped; no second row or case event.
    const scan2 = await post(admin.agent, '/api/admin/after-sales/overdue-scan', { olderThanDays: 7, asOf: asOf.toISOString() }, admin.csrf);
    expect(scan2.body).toMatchObject({ scanned: 1, enqueued: 0, deduped: 1 });
    const scanManager = await post(manager.agent, '/api/admin/after-sales/overdue-scan', { olderThanDays: 7, asOf: asOf.toISOString() }, manager.csrf);
    expect(scanManager.body).toMatchObject({ scanned: 1, enqueued: 0, deduped: 1 });
    // Scoped salesperson also sees the case (current assignment) and dedupes.
    const scanSales = await post(sales.agent, '/api/admin/after-sales/overdue-scan', { olderThanDays: 7, asOf: asOf.toISOString() }, sales.csrf);
    expect(scanSales.body).toMatchObject({ scanned: 1, enqueued: 0, deduped: 1 });
    // A salesperson with no assignment in scope sees nothing.
    const scanOther = await post(otherSales.agent, '/api/admin/after-sales/overdue-scan', { olderThanDays: 7, asOf: asOf.toISOString() }, otherSales.csrf);
    expect(scanOther.status).toBe(200);
    expect(scanOther.body).toMatchObject({ scanned: 0, enqueued: 0, deduped: 0 });
    // Dry-run next day: preview only, no outbox row or case event.
    const nextDay = new Date(asOf.getTime() + 86_400_000);
    const dry = await post(admin.agent, '/api/admin/after-sales/overdue-scan', { olderThanDays: 7, asOf: nextDay.toISOString(), dryRun: true }, admin.csrf);
    expect(dry.body).toMatchObject({ scanned: 1, enqueued: 0, deduped: 0, dryRun: true });
    expect(await outboxRows('AFTER_SALES_OVERDUE', case2Id)).toHaveLength(1);
    // Next day: a fresh daily reminder is enqueued.
    const scanNext = await post(admin.agent, '/api/admin/after-sales/overdue-scan', { olderThanDays: 7, asOf: nextDay.toISOString() }, admin.csrf);
    expect(scanNext.body).toMatchObject({ scanned: 1, enqueued: 1, deduped: 0 });
    expect(await outboxRows('AFTER_SALES_OVERDUE', case2Id)).toHaveLength(2);
    const caseEvents = await pool.query<{ details: Record<string, unknown>; actor_type: string }>(
      "SELECT details, actor_type FROM after_sales_case_events WHERE case_id = $1 AND event_type = 'NOTE_ADDED' ORDER BY created_at",
      [case2Id]
    );
    expect(caseEvents.rows).toHaveLength(2);
    expect(caseEvents.rows[0]).toMatchObject({ actor_type: 'system', details: { systemReminder: 'AFTER_SALES_OVERDUE' } });

    const thirdRun = await runNotificationWorkerOnce(pool);
    expect(thirdRun.outbox).toMatchObject({ failed: 0, deadLettered: 0 });
    const overdueNotifications = await notifications('AFTER_SALES_OVERDUE');
    expect(overdueNotifications).toHaveLength(6); // 2 daily rows × 3 recipients
    expect(new Set(overdueNotifications.map(n => n.internal_user_id))).toEqual(new Set([admin.id, manager.id, sales.id]));
    expect(overdueNotifications[0].title).toBe('After-sales case overdue');
    expect(overdueNotifications[0].body).toContain(orderNo);
    expect(overdueNotifications[0].body).toContain('day(s)');
    expect(overdueNotifications[0].deep_link).toBe(`/?tab=after-sales&order=${orderId}`);

    // Customer cannot trigger internal reminder scans; audit rows recorded.
    expect((await post(customerAgent, '/api/admin/after-sales/overdue-scan', { olderThanDays: 7 }, await csrf(customerAgent))).status).toBe(403);
    const scans = await pool.query<{ action: string; details: Record<string, unknown> }>(
      "SELECT action, details FROM audit_logs WHERE action = 'AFTER_SALES_OVERDUE_SCAN' ORDER BY created_at"
    );
    expect(scans.rows.length).toBeGreaterThanOrEqual(2);
    expect(scans.rows.some(row => row.details.enqueued === 1)).toBe(true);
    // No scan audit for dryRun (count equals non-dry scans: admin1, admin2, manager, sales, other, adminNext = 6).
    expect(scans.rows).toHaveLength(6);
  });

  it('scans promised-shipment overdue orders with grace/idempotency and reports conservative customer-confirmation metrics', async () => {
    const adminUser = await createInternal(['admin']);
    const managerUser = await createInternal(['business_admin']);
    const salesUser = await createInternal(['sales']);
    const otherSalesUser = await createInternal(['sales']);
    const admin = await signIn(adminUser);
    const manager = await signIn(managerUser);
    const sales = await signIn(salesUser);
    const otherSales = await signIn(otherSalesUser);
    const { companyId, customerUserId, customerUsername } = await createCustomerCompany(sales.id);
    const customerAgent = await signInCustomer(customerUsername);

    const today = new Date();
    const dateOnly = (offsetDays: number): string => {
      const d = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() + offsetDays));
      return d.toISOString().slice(0, 10);
    };
    const overdueA = await insertOrder({
      companyId,
      customerUserId,
      salesUserId: sales.id,
      status: 'CONFIRMED',
      promisedShipDate: dateOnly(-3),
      expectedShipDate: dateOnly(-1),
    });
    const futureB = await insertOrder({
      companyId,
      customerUserId,
      salesUserId: sales.id,
      status: 'CONFIRMED',
      promisedShipDate: dateOnly(2),
      expectedShipDate: dateOnly(2),
    });
    const dueTodayC = await insertOrder({
      companyId,
      customerUserId,
      salesUserId: sales.id,
      status: 'CONFIRMED',
      promisedShipDate: dateOnly(0),
      expectedShipDate: dateOnly(0),
    });
    const completedCustomer = await insertOrder({
      companyId,
      customerUserId,
      salesUserId: sales.id,
      status: 'COMPLETED',
      promisedShipDate: dateOnly(-5),
      expectedShipDate: dateOnly(-5),
      fulfillmentState: 'COMPLETED',
      inventoryState: 'EXHAUSTED',
    });
    await insertEvidence({ orderId: completedCustomer.id, companyId, evidenceType: 'CUSTOMER_CONFIRMATION', confirmedBy: 'customer', customerUserId, actorLabel: customerUsername });
    const completedInternal = await insertOrder({
      companyId,
      customerUserId,
      salesUserId: sales.id,
      status: 'COMPLETED',
      promisedShipDate: dateOnly(-5),
      expectedShipDate: dateOnly(-5),
      fulfillmentState: 'COMPLETED',
      inventoryState: 'EXHAUSTED',
    });
    await insertEvidence({ orderId: completedInternal.id, companyId, evidenceType: 'SIGNED_POD', confirmedBy: 'internal', internalUserId: admin.id, actorLabel: adminUser.email });
    const shippedOverdue = await insertOrder({
      companyId,
      customerUserId,
      salesUserId: sales.id,
      status: 'SHIPPED',
      promisedShipDate: dateOnly(-12),
      expectedShipDate: dateOnly(-12),
      shippedAt: new Date(today.getTime() - 10 * 86_400_000).toISOString(),
      fulfillmentState: 'DISPATCHED',
      inventoryState: 'EXHAUSTED',
    });
    const shippedFresh = await insertOrder({
      companyId,
      customerUserId,
      salesUserId: sales.id,
      status: 'SHIPPED',
      promisedShipDate: dateOnly(-2),
      expectedShipDate: dateOnly(-2),
      shippedAt: new Date(today.getTime() - 1 * 86_400_000).toISOString(),
      fulfillmentState: 'DISPATCHED',
      inventoryState: 'EXHAUSTED',
    });

    const asOf = new Date();
    const scan = await post(admin.agent, '/api/admin/fulfillment/overdue-scan', { asOf: asOf.toISOString(), graceHours: 0, receiptOverdueDays: 7 }, admin.csrf);
    expect(scan.status, JSON.stringify(scan.body)).toBe(200);
    const ids = (scan.body.orders as Array<{ orderId: string }>).map(order => order.orderId);
    expect(ids).toContain(overdueA.id);
    expect(ids).not.toContain(futureB.id);
    expect(ids).not.toContain(dueTodayC.id);
    expect(ids).not.toContain(completedCustomer.id);
    expect(scan.body.scanned).toBe(1);
    expect(scan.body.enqueued).toBe(1);
    expect(scan.body.deduped).toBe(0);
    const overdueRow = (scan.body.orders as Array<Record<string, unknown>>)[0];
    expect(overdueRow).toMatchObject({
      orderId: overdueA.id,
      orderNo: overdueA.orderNo,
      companyName: 'P28 Notify Buyer',
      promisedShipDate: dateOnly(-3),
      dueDate: dateOnly(-3),
    });
    const dueEnd = new Date(`${dateOnly(-3)}T00:00:00.000Z`).getTime() + 86_400_000;
    expect(overdueRow.daysOverdue).toBe(Math.floor((asOf.getTime() - dueEnd) / 86_400_000));
    expect(overdueRow.hoursOverdue).toBeGreaterThanOrEqual(48);

    // Conservative customer-confirmation metrics (LEGACY).
    expect(scan.body.customerConfirmation).toMatchObject({
      policy: 'LEGACY_CONSERVATIVE',
      completedOrders: 2,
      customerConfirmedOrders: 1,
      internallyConfirmedOrders: 1,
      awaitingReceiptOrders: 2,
    });
    expect(scan.body.receiptOverdue).toMatchObject({ thresholdDays: 7, count: 1 });
    expect(scan.body.receiptOverdue.orders[0]).toMatchObject({ orderId: shippedOverdue.id, orderNo: shippedOverdue.orderNo });
    expect(scan.body.receiptOverdue.orders.map((row: { orderId: string }) => row.orderId)).not.toContain(shippedFresh.id);

    // Outbox row + fulfillment event facts.
    let rows = await outboxRows('SHIPMENT_OVERDUE', overdueA.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ aggregate_type: 'order', aggregate_id: overdueA.id, order_id: overdueA.id, mandatory: false, status: 'pending' });
    expect(rows[0].payload.data).toMatchObject({ orderId: overdueA.id, orderNo: overdueA.orderNo, promisedShipDate: dateOnly(-3) });
    expect(rows[0].payload.recipients).toMatchObject({ currentSales: true, permissionKeys: ['orders.read_all', 'sales.read_all'], admins: true });
    expect(rows[0].dedupe_key).toMatch(/^outbox:v1:[0-9a-f-]+:event:domain:outbox$/);
    expect((await pool.query("SELECT COUNT(*)::int AS n FROM order_fulfillment_events WHERE order_id = $1 AND event_type = 'SHIPMENT_OVERDUE_NOTIFIED'", [overdueA.id])).rows[0].n).toBe(1);

    // Same-day rerun is idempotent; a new day produces a fresh daily reminder.
    const retry = await post(admin.agent, '/api/admin/fulfillment/overdue-scan', { asOf: asOf.toISOString(), graceHours: 0, receiptOverdueDays: 7 }, admin.csrf);
    expect(retry.body).toMatchObject({ scanned: 1, enqueued: 0, deduped: 1 });
    expect(await outboxRows('SHIPMENT_OVERDUE', overdueA.id)).toHaveLength(1);
    const nextDay = new Date(asOf.getTime() + 86_400_000);
    // Next day: A gets its second daily reminder and C (due today) becomes overdue.
    const dry = await post(admin.agent, '/api/admin/fulfillment/overdue-scan', { asOf: nextDay.toISOString(), graceHours: 0, receiptOverdueDays: 7, dryRun: true }, admin.csrf);
    expect(dry.body).toMatchObject({ scanned: 2, enqueued: 0, deduped: 0, dryRun: true });
    expect((dry.body.orders as Array<{ orderId: string }>).map(order => order.orderId)).toEqual(expect.arrayContaining([overdueA.id, dueTodayC.id]));
    expect(await outboxRows('SHIPMENT_OVERDUE', overdueA.id)).toHaveLength(1);
    const nextRun = await post(admin.agent, '/api/admin/fulfillment/overdue-scan', { asOf: nextDay.toISOString(), graceHours: 0, receiptOverdueDays: 7 }, admin.csrf);
    expect(nextRun.body).toMatchObject({ scanned: 2, enqueued: 2, deduped: 0 });
    rows = await outboxRows('SHIPMENT_OVERDUE', overdueA.id);
    expect(rows).toHaveLength(2);
    expect(rows[1].dedupe_key).not.toBe(rows[0].dedupe_key);
    expect(rows[1].payload.data).toMatchObject({ orderId: overdueA.id, promisedShipDate: dateOnly(-3) });
    expect((await pool.query("SELECT COUNT(*)::int AS n FROM order_fulfillment_events WHERE order_id = $1 AND event_type = 'SHIPMENT_OVERDUE_NOTIFIED'", [overdueA.id])).rows[0].n).toBe(2);
    expect(await outboxRows('SHIPMENT_OVERDUE', dueTodayC.id)).toHaveLength(1);

    // Grace threshold: B becomes overdue only after its due day + grace hours.
    const bDueEnd = new Date(`${dateOnly(2)}T00:00:00.000Z`).getTime() + 86_400_000;
    const asOfB = new Date(bDueEnd + 3_600_000); // 1 hour past due end
    const graceZero = await post(admin.agent, '/api/admin/fulfillment/overdue-scan', { asOf: asOfB.toISOString(), graceHours: 0, receiptOverdueDays: 7, dryRun: true }, admin.csrf);
    expect((graceZero.body.orders as Array<{ orderId: string }>).map(order => order.orderId)).toContain(futureB.id);
    const graceTwo = await post(admin.agent, '/api/admin/fulfillment/overdue-scan', { asOf: asOfB.toISOString(), graceHours: 2, receiptOverdueDays: 7, dryRun: true }, admin.csrf);
    expect((graceTwo.body.orders as Array<{ orderId: string }>).map(order => order.orderId)).not.toContain(futureB.id);

    // Worker delivers SHIPMENT_OVERDUE to the current salesperson + managers
    // (holders of orders.read_all / sales.read_all) + admins. Earlier tests in
    // this file left their own admin/manager users active, so compute the
    // expected recipient set from current DB grants instead of hard-coding.
    const eligibleRecipients = await pool.query<{ id: string }>(
      `SELECT DISTINCT iu.id FROM internal_users iu
        WHERE iu.status = 'active' AND (
          iu.id = $1
          OR EXISTS (
            SELECT 1 FROM internal_user_roles ur JOIN role_permissions rp ON rp.role_id = ur.role_id
             WHERE ur.internal_user_id = iu.id AND rp.permission_id IN ('orders.read_all', 'sales.read_all')
          )
          OR EXISTS (
            SELECT 1 FROM internal_user_roles ur
             WHERE ur.internal_user_id = iu.id AND ur.role_id = 'admin'
          )
        )`,
      [sales.id]
    );
    const expectedRecipientIds = new Set(eligibleRecipients.rows.map(row => row.id));
    expect(expectedRecipientIds.has(admin.id)).toBe(true);
    expect(expectedRecipientIds.has(manager.id)).toBe(true);
    expect(expectedRecipientIds.has(sales.id)).toBe(true);
    expect(expectedRecipientIds.has(otherSales.id)).toBe(false);

    const workerRun = await runNotificationWorkerOnce(pool);
    expect(workerRun.outbox).toMatchObject({ failed: 0, deadLettered: 0 });
    const overdueNotifications = await notifications('SHIPMENT_OVERDUE');
    // 3 outbox rows (A day1, A day2, C day2) × eligible recipients.
    expect(overdueNotifications).toHaveLength(3 * expectedRecipientIds.size);
    expect(new Set(overdueNotifications.map(n => n.internal_user_id))).toEqual(expectedRecipientIds);
    expect(overdueNotifications.some(n => n.internal_user_id === otherSales.id)).toBe(false);
    expect(overdueNotifications.filter(n => n.deep_link === `/?tab=orders&order=${overdueA.id}`)).toHaveLength(2 * expectedRecipientIds.size);
    expect(overdueNotifications.filter(n => n.deep_link === `/?tab=orders&order=${dueTodayC.id}`)).toHaveLength(expectedRecipientIds.size);
    expect(overdueNotifications[0].title).toBe('Shipment overdue');
    expect(overdueNotifications[0].body).toContain(overdueA.orderNo);
    expect(overdueNotifications[0].body).toContain(dateOnly(-3));
    // Second worker pass adds nothing.
    expect((await runNotificationWorkerOnce(pool)).outbox.scanned).toBe(0);
    expect(await notifications('SHIPMENT_OVERDUE')).toHaveLength(3 * expectedRecipientIds.size);

    // Scope + permissions: sales/manager scans scoped correctly; customer denied.
    const otherScan = await post(otherSales.agent, '/api/admin/fulfillment/overdue-scan', { asOf: asOf.toISOString(), graceHours: 0 }, otherSales.csrf);
    expect(otherScan.status).toBe(200);
    expect((otherScan.body.orders as Array<{ orderId: string }>).map(order => order.orderId)).not.toContain(overdueA.id);
    expect(otherScan.body.customerConfirmation.completedOrders).toBe(0);
    const salesScan = await post(sales.agent, '/api/admin/fulfillment/overdue-scan', { asOf: asOf.toISOString(), graceHours: 0, dryRun: true }, sales.csrf);
    expect(salesScan.status).toBe(200);
    expect((salesScan.body.orders as Array<{ orderId: string }>).map(order => order.orderId)).toContain(overdueA.id);
    expect((await post(customerAgent, '/api/admin/fulfillment/overdue-scan', { asOf: asOf.toISOString() }, await csrf(customerAgent))).status).toBe(403);

    // Audit rows for non-dry runs only (first run + retry + other-sales scoped
    // scan + next-day run); dry-runs (admin + sales) are not audited.
    const audits = await pool.query<{ details: Record<string, unknown> }>(
      "SELECT details FROM audit_logs WHERE action = 'SHIPMENT_OVERDUE_SCAN' ORDER BY created_at"
    );
    expect(audits.rows).toHaveLength(4);
    expect(audits.rows[0].details).toMatchObject({ scanned: 1, enqueued: 1, graceHours: 0 });
    expect(audits.rows[1].details).toMatchObject({ scanned: 1, enqueued: 0, deduped: 1 });
    expect(audits.rows[2].details).toMatchObject({ scanned: 2, enqueued: 2 });
    expect(audits.rows[3].details).toMatchObject({ scanned: 0, enqueued: 0 });
  });
});
