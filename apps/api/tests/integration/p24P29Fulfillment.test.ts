import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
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
import { generateRecoveryCodes, hashRecoveryCodes } from '../../src/security/recoveryCodes.js';
import { generateTotp } from '../../src/security/totp.js';
import {
  createAdminAfterSalesRouter,
  createAdminCorrectionsRouter,
  createAdminFulfillmentRouter,
  createCustomerFulfillmentRouter,
  createSalesFulfillmentRouter,
} from '../../src/fulfillment/routes.js';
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

function post(agent: TestAgent, path: string, body: unknown, token: string, headers: Record<string, string> = {}) {
  let call = agent.post(path).set('X-CSRF-Token', token);
  for (const [key, value] of Object.entries(headers)) call = call.set(key, value);
  return call.send(body as object);
}

interface Actor {
  id: string;
  email: string;
  agent: TestAgent;
  csrf: string;
  recoveryCodes: string[];
  recoveryIndex: number;
}

async function createInternal(roles: string[]): Promise<{ id: string; email: string; secret: string }> {
  counter += 1;
  const id = randomUUID();
  const email = `p24.user.${counter}@example.test`;
  await pool.query(
    `INSERT INTO internal_users
      (id, name, email, password_hash, must_change_password, status, created_at, updated_at)
     VALUES ($1, $2, $3, $4, false, 'active', now(), now())`,
    [id, `P24 User ${counter}`, email, await hashPassword(PASSWORD)]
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
  const login = await post(
    agent,
    '/api/auth/login',
    { username: user.email, password: PASSWORD, totpCode: generateTotp(user.secret) },
    token
  );
  expect(login.status, JSON.stringify(login.body)).toBe(200);
  const codes = generateRecoveryCodes(20);
  const hashes = hashRecoveryCodes(codes, TEST_SECURITY_KEY);
  const batchId = randomUUID();
  for (const codeHash of hashes) {
    await pool.query(
      `INSERT INTO mfa_recovery_codes
        (id, user_type, internal_user_id, batch_id, code_hash, created_at)
       VALUES ($1, 'internal', $2, $3, $4, now())`,
      [randomUUID(), user.id, batchId, codeHash]
    );
  }
  return { id: user.id, email: user.email, agent, csrf: token, recoveryCodes: codes, recoveryIndex: 0 };
}

async function stepUp(actor: Actor, action: string, target: string, params: Record<string, unknown>): Promise<string> {
  const recoveryCode = actor.recoveryCodes[actor.recoveryIndex];
  actor.recoveryIndex += 1;
  const response = await post(
    actor.agent,
    '/api/auth/step-up',
    { action, target, params, password: PASSWORD, recoveryCode },
    actor.csrf
  );
  expect(response.status, JSON.stringify(response.body)).toBe(200);
  return response.body.stepUpToken as string;
}

async function createCustomerCompany(assignedSalesUserId: string) {
  counter += 1;
  const companyId = randomUUID();
  const customerUserId = randomUUID();
  const customerUsername = `AK${String(700000 + counter).padStart(6, '0')}A`;
  await pool.query(
    `INSERT INTO customer_companies
      (id, customer_code, short_name, country_alpha3, assigned_sales_user_id, status)
     VALUES ($1, $2, 'P24 Test Customer', 'USA', $3, 'active')`,
    [companyId, `C${String(700000 + counter).padStart(6, '0')}`, assignedSalesUserId]
  );
  await pool.query(
    `INSERT INTO customer_users
      (id, company_id, username, account_letter, password_hash, must_change_password, status)
     VALUES ($1, $2, $3, 'A', $4, false, 'active')`,
    [customerUserId, companyId, customerUsername, await hashPassword(PASSWORD)]
  );
  await pool.query(
    "INSERT INTO brand_grants (company_id, brand_id, granted_at) VALUES ($1, 'brand-aoking', now())",
    [companyId]
  );
  return { companyId, customerUserId, customerUsername };
}

async function signInCustomer(username: string): Promise<TestAgent> {
  const agent = request.agent(app);
  const token = await csrf(agent);
  const login = await post(agent, '/api/auth/login', { username, password: PASSWORD }, token);
  expect(login.status, JSON.stringify(login.body)).toBe(200);
  return agent;
}

interface FulfillmentFixture {
  orderId: string;
  orderNo: string;
  companyId: string;
  customerUserId: string;
  customerUsername: string;
  salesUserId: string;
  productId: string;
  skuId: string;
  skuCode: string;
  warehouseId: string;
  warehouseCode: string;
  reservationLineId: string;
}

/**
 * Seeds a fully settled, fulfilment-locked CONFIRMED order with one SKU (qty
 * 20), one warehouse reservation line, stock 100/20 and a settlement lock —
 * exactly the facts the dispatch DB guard validates.
 */
async function seedDispatchOrder(adminId: string, salesId: string): Promise<FulfillmentFixture> {
  const { companyId, customerUserId, customerUsername } = await createCustomerCompany(salesId);
  const seq = counter;
  const orderId = randomUUID();
  const orderNo = `OD-261215-${String(9000 + seq).padStart(4, '0')}`;
  const productCode = `AK-P${seq}`;
  const skuCode = `AK-S${seq}`;
  const warehouseCode = `WH-${seq}`;
  const productId = randomUUID();
  const skuId = randomUUID();
  const warehouseId = randomUUID();
  const orderItemId = randomUUID();
  const planId = randomUUID();
  const planLineId = randomUUID();
  const reservationId = randomUUID();
  const reservationLineId = randomUUID();
  const settlementId = randomUUID();
  await pool.query(
    `INSERT INTO products (id, brand_id, product_code, title, title_en, category)
     VALUES ($1, 'brand-aoking', $2, 'P24 Test Product', 'P24 Test Product', 'test')`,
    [productId, productCode]
  );
  await pool.query(
    `INSERT INTO product_skus (id, product_id, sku_code, color_name, color_name_en, color_hex, base_price_cents)
     VALUES ($1, $2, $3, 'Black', 'Black', '#111111', 10000)`,
    [skuId, productId, skuCode]
  );
  await pool.query(
    `INSERT INTO warehouses (id, code, name, name_en) VALUES ($1, $2, 'Warehouse A', 'Warehouse A')`,
    [warehouseId, warehouseCode]
  );
  await pool.query(
    `INSERT INTO inventory_balances (sku_id, warehouse_id, on_hand, reserved, unsellable, version)
     VALUES ($1, $2, 100, 20, 0, 1)`,
    [skuId, warehouseId]
  );
  await pool.query(
    `INSERT INTO orders
      (id, order_no, company_id, submitted_by_user_id, assigned_sales_user_id, status,
       revision, shipping_method, destination_country_alpha3, expected_ship_date,
       pricing_mode, pricing_version, is_reference_quote, reference_total_cents,
       final_total_cents, submitted_at, created_at, updated_at, confirmed_at,
       financial_state, risk_state, inventory_state, fulfillment_state, promised_ship_date)
     VALUES ($1, $2, $3, $4, $5, 'CONFIRMED', 1, 'Air', 'USA', current_date + 7,
             'base_reference', 'v1', true, 200000, 200000, now(), now(), now(), now(),
             'SETTLED', 'NORMAL', 'FULFILLMENT_LOCKED', 'READY', current_date + 5)`,
    [orderId, orderNo, companyId, customerUserId, salesId]
  );
  await pool.query(
    `INSERT INTO order_items
      (id, order_id, line_number, sku_id, product_id, brand_id, product_code, product_title,
       product_title_en, sku_code, color_name, color_name_en, color_hex, quantity,
       base_unit_price_cents, reference_unit_price_cents, line_reference_cents,
       price_source, pricing_version)
     VALUES ($1, $2, 1, $3, $4, 'brand-aoking', $5, 'P24 Test Product', 'P24 Test Product',
             $6, 'Black', 'Black', '#111111', 20, 10000, 10000, 200000, 'base_price', 'v1')`,
    [orderItemId, orderId, skuId, productId, productCode, skuCode]
  );
  await pool.query(
    `INSERT INTO order_plans
      (id, order_id, plan_version, status, created_by_user_id, created_by_label,
       plan_digest, price_fingerprint, price_epoch, requires_price_approval, quantity_total, total_cents)
     VALUES ($1, $2, 1, 'CONFIRMED', $3, 'Admin', $4, $5, 0, false, 20, 200000)`,
    [planId, orderId, adminId, 'a'.repeat(64), 'b'.repeat(64)]
  );
  await pool.query(
    `INSERT INTO order_plan_lines
      (id, plan_id, line_number, order_item_id, sku_id, product_id, brand_id, product_code,
       product_title, product_title_en, sku_code, color_name, color_name_en, color_hex,
       quantity, reference_unit_price_cents, unit_price_cents, line_total_cents, price_changed)
     VALUES ($1, $2, 1, $3, $4, $5, 'brand-aoking', $6, 'P24 Test Product', 'P24 Test Product',
             $7, 'Black', 'Black', '#111111', 20, 10000, 10000, 200000, false)`,
    [planLineId, planId, orderItemId, skuId, productId, productCode, skuCode]
  );
  await pool.query(
    `INSERT INTO order_final_lines
      (id, order_id, line_number, sku_id, product_id, brand_id, product_code, product_title,
       product_title_en, sku_code, color_name, color_name_en, color_hex, quantity,
       reference_unit_price_cents, unit_price_cents, line_total_cents, price_changed)
     VALUES ($1, $2, 1, $3, $4, 'brand-aoking', $5, 'P24 Test Product', 'P24 Test Product',
             $6, 'Black', 'Black', '#111111', 20, 10000, 10000, 200000, false)`,
    [randomUUID(), orderId, skuId, productId, productCode, skuCode]
  );
  await pool.query(
    `INSERT INTO order_settlements
      (id, order_id, company_id, settlement_seq, order_total_cents, goods_cash_cents,
       approved_fee_cents, total_covered_cents, overpayment_pending_cents, status,
       settled_by_user_id, settled_by_label)
     VALUES ($1, $2, $3, 1, 200000, 200000, 0, 200000, 0, 'ACTIVE', $4, 'Admin')`,
    [settlementId, orderId, companyId, adminId]
  );
  await pool.query(
    `INSERT INTO order_reservations
      (id, order_id, company_id, status, reservation_version, confirmed_at, expires_at,
       hard_deadline_at, fulfillment_locked_at, fulfillment_lock_settlement_id)
     VALUES ($1, $2, $3, 'ACTIVE', 1, now(), now() + interval '72 hours',
             now() + interval '312 hours', now(), $4)`,
    [reservationId, orderId, companyId, settlementId]
  );
  await pool.query(
    `INSERT INTO order_reservation_lines
      (id, reservation_id, order_id, plan_line_id, line_number, sku_id, product_code,
       sku_code, warehouse_id, warehouse_code, quantity, unit_price_cents, line_total_cents)
     VALUES ($1, $2, $3, $4, 1, $5, $6, $7, $8, $9, 20, 10000, 200000)`,
    [reservationLineId, reservationId, orderId, planLineId, skuId, productCode, skuCode, warehouseId, warehouseCode]
  );
  return { orderId, orderNo, companyId, customerUserId, customerUsername, salesUserId: salesId, productId, skuId, skuCode, warehouseId, warehouseCode, reservationLineId };
}

async function seedShippedOrder(adminId: string, salesId: string, orderNo: string): Promise<{ orderId: string; companyId: string; customerUserId: string; customerUsername: string }> {
  const { companyId, customerUserId, customerUsername } = await createCustomerCompany(salesId);
  const orderId = randomUUID();
  await pool.query(
    `INSERT INTO orders
      (id, order_no, company_id, submitted_by_user_id, assigned_sales_user_id, status,
       revision, shipping_method, destination_country_alpha3, expected_ship_date,
       pricing_mode, pricing_version, is_reference_quote, reference_total_cents,
       final_total_cents, submitted_at, created_at, updated_at, confirmed_at, shipped_at,
       financial_state, risk_state, inventory_state, fulfillment_state)
     VALUES ($1, $2, $3, $4, $5, 'SHIPPED', 1, 'Air', 'USA', current_date + 7,
             'base_reference', 'v1', true, 50000, 50000, now(), now(), now(), now(), now(),
             'SETTLED', 'NORMAL', 'EXHAUSTED', 'DISPATCHED')`,
    [orderId, orderNo, companyId, customerUserId, salesId]
  );
  return { orderId, companyId, customerUserId, customerUsername };
}

function buildTestApp(): Express {
  const mediaRoot = path.join(os.tmpdir(), `aoking-p24-media-${process.pid}`);
  const testApp = express();
  testApp.use(express.json({ limit: '1mb' }));
  testApp.use('/api/auth', createAuthRouter(pool, config));
  testApp.use('/api/admin/fulfillment', createAdminFulfillmentRouter(pool, config, { mediaRoot }));
  testApp.use('/api/admin/after-sales', createAdminAfterSalesRouter(pool, config));
  testApp.use('/api/admin/inventory/corrections', createAdminCorrectionsRouter(pool, config, { mediaRoot }));
  testApp.use('/api/sales', createSalesFulfillmentRouter(pool, config, { mediaRoot }));
  testApp.use('/api/customer', createCustomerFulfillmentRouter(pool, config, { mediaRoot }));
  testApp.use((_req: Request, res: Response) => {
    res.status(404).json({ error: { code: 'not_found', message: 'Route not found.' } });
  });
  testApp.use((error: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      next(error);
      return;
    }
    if (error instanceof HttpError) {
      res.status(error.status).json({
        error: { code: error.code, message: error.message },
        ...(error.details ?? {}),
      });
      return;
    }
    console.error('Unhandled test API error:', error instanceof Error ? error.name : 'unknown');
    res.status(500).json({ error: { code: 'internal_error', message: 'Unexpected server error.' } });
  });
  return testApp;
}

const PDF_BYTES = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n', 'latin1');

describeDb('P24–P29 fulfilment, logistics, after-sales and inventory corrections', () => {
  beforeAll(async () => {
    if (!safeDatabase) return;
    await resetSchema();
    await runMigrations(databaseUrl());
    pool = createPool(databaseUrl());
    app = buildTestApp();
  }, 60_000);

  afterAll(async () => {
    if (!safeDatabase) return;
    await pool.end();
    await resetSchema();
  }, 60_000);

  it('issues required documents, packs, dispatches stock atomically, records logistics and confirms signed delivery', async () => {
    const adminUser = await createInternal(['admin']);
    const salesUser = await createInternal(['sales']);
    const admin = await signIn(adminUser);
    const sales = await signIn(salesUser);
    const fx = await seedDispatchOrder(admin.id, sales.id);

    // Rules matrix: only Air/PI is required and active.
    const rulesPayload = {
      rules: ['Express', 'Air', 'Sea', 'Customer Pickup', 'Other'].flatMap(shippingMethod =>
        ['PI', 'CI', 'PL'].map(docType => ({
          shippingMethod,
          docType,
          required: shippingMethod === 'Air' && docType === 'PI',
          active: shippingMethod === 'Air' && docType === 'PI',
        }))
      ),
    };
    expect((await put(admin.agent, '/api/admin/fulfillment/document-rules', rulesPayload, admin.csrf)).status).toBe(200);
    const rulesAfter = await admin.agent.get('/api/admin/fulfillment/document-rules');
    expect(rulesAfter.body.rules).toHaveLength(15);

    // Template + version + publish.
    const templateResponse = await post(admin.agent, '/api/admin/fulfillment/document-templates', { docType: 'PI', name: 'Default PI' }, admin.csrf);
    expect(templateResponse.status, JSON.stringify(templateResponse.body)).toBe(201);
    const templateId = templateResponse.body.template.id as string;
    const versionResponse = await post(admin.agent, `/api/admin/fulfillment/document-templates/${templateId}/versions`, { bodyFormat: 'HTML', bodyTemplate: '<h2>Proforma Invoice</h2>', changeNote: 'initial' }, admin.csrf);
    expect(versionResponse.status, JSON.stringify(versionResponse.body)).toBe(201);
    const versionId = versionResponse.body.version.id as string;
    const publishTemplate = await post(admin.agent, `/api/admin/fulfillment/document-templates/versions/${versionId}/publish`, {}, admin.csrf);
    expect(publishTemplate.status).toBe(200);

    // Queue shows the missing required document blocker.
    const queue = await admin.agent.get('/api/admin/fulfillment/dispatch-queue');
    expect(queue.status).toBe(200);
    const queueRow = (queue.body.items as Array<Record<string, unknown>>).find(row => row.orderId === fx.orderId)!;
    expect(queueRow).toMatchObject({ totalQuantity: 20, dispatchedQuantity: 0, warehouseCount: 1, missingDocuments: ['PI'] });
    expect(queueRow.blockers).toContain('missing_required_documents');

    // Sales also reads the admin queue, scoped to own customers.
    const salesQueue = await sales.agent.get('/api/admin/fulfillment/dispatch-queue');
    expect(salesQueue.status).toBe(200);
    expect((salesQueue.body.items as Array<{ orderId: string }>).some(row => row.orderId === fx.orderId)).toBe(true);

    // Generate PI as sales (draft), issue + publish as admin.
    const generated = await post(sales.agent, `/api/sales/orders/${fx.orderId}/documents`, { docType: 'PI', templateVersionId: versionId, idempotencyKey: 'p24-doc-gen-0001' }, sales.csrf);
    expect(generated.status, JSON.stringify(generated.body)).toBe(201);
    const documentId = generated.body.document.id as string;
    expect(generated.body.document).toMatchObject({ status: 'DRAFT', docType: 'PI', version: 1, documentNo: `${fx.orderNo}-PI-v1` });

    // Unpublished document does not satisfy required docs yet.
    const blockedDispatch = await post(admin.agent, `/api/admin/fulfillment/orders/${fx.orderId}/dispatches`, { warehouseId: fx.warehouseId, lines: [{ reservationLineId: fx.reservationLineId, quantity: 20 }], idempotencyKey: 'p24-dispatch-blocked' }, admin.csrf);
    expect(blockedDispatch.status).toBe(409);
    expect(blockedDispatch.body.error.code).toBe('missing_required_documents');
    expect((await admin.agent.get(`/api/admin/fulfillment/orders/${fx.orderId}`)).body.blockers).toContain('missing_required_documents');

    expect((await post(admin.agent, `/api/admin/fulfillment/documents/${documentId}/issue`, { idempotencyKey: 'p24-doc-issue-0001' }, admin.csrf)).status).toBe(200);
    // Customer must not see drafts / issued-but-unpublished documents.
    const customerAgent = await signInCustomer(fx.customerUsername);
    expect((await customerAgent.get(`/api/customer/orders/${fx.orderId}/documents`)).body.documents).toHaveLength(0);
    expect((await customerAgent.get(`/api/customer/documents/${documentId}/download`)).status).toBe(404);
    expect((await post(admin.agent, `/api/admin/fulfillment/documents/${documentId}/publish`, { idempotencyKey: 'p24-doc-pub-0001' }, admin.csrf)).status).toBe(200);
    expect((await admin.agent.get(`/api/admin/fulfillment/documents/${documentId}/download`)).status).toBe(200);

    // Global document index + fallback alias + queue filters used by the client.
    const docIndex = await admin.agent.get(`/api/admin/fulfillment/documents?docType=PI&orderId=${fx.orderId}`);
    expect(docIndex.status).toBe(200);
    expect(docIndex.body.documents).toHaveLength(1);
    expect(docIndex.body.documents[0]).toMatchObject({ id: documentId, orderNo: fx.orderNo, status: 'ISSUED', publishedToCustomer: true });
    const docQueue = await admin.agent.get('/api/admin/fulfillment/document-queue?status=ISSUED');
    expect(docQueue.status).toBe(200);
    expect((docQueue.body.documents as Array<{ id: string }>).some(doc => doc.id === documentId)).toBe(true);
    const filteredQueue = await admin.agent.get(`/api/admin/fulfillment/dispatch-queue?financialState=SETTLED&fulfillmentState=READY&warehouseId=${fx.warehouseId}`);
    expect(filteredQueue.status).toBe(200);
    expect((filteredQueue.body.items as Array<{ orderId: string }>).some(row => row.orderId === fx.orderId)).toBe(true);

    // Packing: full + tail carton (PACKED requires dims/weights).
    const packingPayload = {
      cartons: [
        { cartonNo: 'C1', cartonType: 'FULL', status: 'PACKED', lengthCm: 60, widthCm: 40, heightCm: 30, grossWeightKg: 12, netWeightKg: 10, measuredWeightKg: 12.2, shippingMarks: 'AOKING/1-2', items: [{ skuId: fx.skuId, quantity: 12 }] },
        { cartonNo: 'C2', cartonType: 'TAIL', status: 'PACKED', lengthCm: 60, widthCm: 40, heightCm: 20, grossWeightKg: 8, netWeightKg: 7, shippingMarks: 'AOKING/2-2', items: [{ skuId: fx.skuId, quantity: 8 }] },
      ],
    };
    const savedPacking = await put(sales.agent, `/api/sales/orders/${fx.orderId}/packing`, packingPayload, sales.csrf);
    expect(savedPacking.status, JSON.stringify(savedPacking.body)).toBe(200);
    expect(savedPacking.body.packing.cartons).toHaveLength(2);
    expect(savedPacking.body.packing.cartons[0].items[0]).toMatchObject({ skuCode: fx.skuCode, quantity: 12 });
    expect(savedPacking.body.packing.cartons[0].cbm).toBeGreaterThan(0);

    // Dispatch all 20 units from WH-A as admin.
    const dispatched = await post(admin.agent, `/api/admin/fulfillment/orders/${fx.orderId}/dispatches`, {
      warehouseId: fx.warehouseId,
      lines: [{ reservationLineId: fx.reservationLineId, quantity: 20 }],
      note: 'loaded and sealed',
      idempotencyKey: 'p24-dispatch-0001',
    }, admin.csrf);
    expect(dispatched.status, JSON.stringify(dispatched.body)).toBe(201);
    const dispatchId = dispatched.body.dispatch.id as string;
    expect(dispatched.body.dispatch).toMatchObject({ status: 'POSTED', warehouseCode: fx.warehouseCode, lines: [{ skuCode: fx.skuCode, quantity: 20 }] });
    // Idempotent replay returns the same dispatch without a second deduction.
    const replay = await post(admin.agent, `/api/admin/fulfillment/orders/${fx.orderId}/dispatches`, {
      warehouseId: fx.warehouseId,
      lines: [{ reservationLineId: fx.reservationLineId, quantity: 20 }],
      note: 'loaded and sealed',
      idempotencyKey: 'p24-dispatch-0001',
    }, admin.csrf);
    expect(replay.status, JSON.stringify(replay.body)).toBe(201);
    expect(replay.body.dispatch.id).toBe(dispatchId);
    const balances = await pool.query<{ on_hand: number; reserved: number; version: string }>(
      'SELECT on_hand, reserved, version::text FROM inventory_balances WHERE sku_id = $1 AND warehouse_id = $2',
      [fx.skuId, fx.warehouseId]
    );
    expect(balances.rows[0]).toMatchObject({ on_hand: 80, reserved: 0 });
    expect(Number(balances.rows[0].version)).toBe(2);
    expect((await pool.query('SELECT count(*)::int AS n FROM shipment_dispatch_ledger WHERE order_id = $1', [fx.orderId])).rows[0].n).toBe(1);
    expect((await pool.query('SELECT count(*)::int AS n FROM shipment_dispatches WHERE order_id = $1', [fx.orderId])).rows[0].n).toBe(1);
    const orderAfter = await pool.query<{ status: string; inventory_state: string; fulfillment_state: string; shipped_at: Date | null }>(
      'SELECT status, inventory_state, fulfillment_state, shipped_at FROM orders WHERE id = $1',
      [fx.orderId]
    );
    expect(orderAfter.rows[0]).toMatchObject({ status: 'SHIPPED', inventory_state: 'EXHAUSTED', fulfillment_state: 'DISPATCHED' });
    expect(orderAfter.rows[0].shipped_at).not.toBeNull();
    expect((await pool.query("SELECT count(*)::int AS n FROM order_status_history WHERE order_id = $1 AND event_type = 'SHIPPED'", [fx.orderId])).rows[0].n).toBe(1);

    // A second dispatch after all units shipped is rejected; packing is locked.
    const secondDispatch = await post(admin.agent, `/api/admin/fulfillment/orders/${fx.orderId}/dispatches`, { warehouseId: fx.warehouseId, lines: [{ reservationLineId: fx.reservationLineId, quantity: 1 }], idempotencyKey: 'p24-dispatch-0002' }, admin.csrf);
    expect(secondDispatch.status).toBe(409);
    expect(secondDispatch.body.error.code).toBe('order_not_dispatchable');
    const repack = await put(sales.agent, `/api/sales/orders/${fx.orderId}/packing`, { cartons: [] }, sales.csrf);
    expect(repack.status).toBe(409);
    expect(repack.body.error.code).toBe('packing_locked');

    // Logistics maintenance + history + promised ship date.
    const logistics = await patch(sales.agent, `/api/sales/orders/${fx.orderId}/logistics`, {
      transportMode: 'Air', carrier: 'DHL', forwarder: 'AOKING Forwarding', trackingNo: 'TRK-9001',
      trackingUrl: 'https://track.example/TRK-9001', etaDate: '2026-12-30', status: 'IN_TRANSIT',
      promisedShipDate: '2026-12-20', note: 'booked', idempotencyKey: 'p24-logistics-0001',
    }, sales.csrf);
    expect(logistics.status, JSON.stringify(logistics.body)).toBe(200);
    expect(logistics.body.logistics).toMatchObject({ carrier: 'DHL', trackingNo: 'TRK-9001', status: 'IN_TRANSIT', version: 1 });
    expect(logistics.body.history).toHaveLength(1);
    const promised = await pool.query<{ promised_ship_date: string }>(
      "SELECT to_char(promised_ship_date, 'YYYY-MM-DD') AS promised_ship_date FROM orders WHERE id = $1",
      [fx.orderId]
    );
    expect(promised.rows[0].promised_ship_date).toBe('2026-12-20');

    // Internal delivery confirmation requires real evidence + all units shipped.
    const evidenceUpload = await admin.agent
      .post('/api/admin/fulfillment/attachments?purpose=delivery_evidence')
      .set('X-CSRF-Token', admin.csrf)
      .set('Content-Type', 'application/pdf')
      .send(PDF_BYTES);
    expect(evidenceUpload.status, JSON.stringify(evidenceUpload.body)).toBe(201);
    const voucher = evidenceUpload.body.attachment as { storageKey: string; mimeType: string; byteSize: number; sha256: string };
    expect(voucher.mimeType).toBe('application/pdf');
    const noEvidence = await post(sales.agent, `/api/sales/orders/${fx.orderId}/delivery-confirmations`, { evidenceType: 'SIGNED_POD', idempotencyKey: 'p24-delivery-no-evidence' }, sales.csrf);
    expect(noEvidence.status).toBe(400);
    expect(noEvidence.body.error.code).toBe('evidence_required');
    const delivered = await post(sales.agent, `/api/sales/orders/${fx.orderId}/delivery-confirmations`, { evidenceType: 'SIGNED_POD', voucher, capturedAt: '2026-12-21T10:00:00.000Z', note: 'signed POD received', idempotencyKey: 'p24-delivery-0001' }, sales.csrf);
    expect(delivered.status, JSON.stringify(delivered.body)).toBe(201);
    expect(delivered.body.order).toMatchObject({ status: 'COMPLETED', fulfillmentState: 'COMPLETED' });
    const completed = await pool.query<{ status: string; fulfillment_state: string; delivered_at: Date | null; completed_at: Date | null }>(
      'SELECT status, fulfillment_state, delivered_at, completed_at FROM orders WHERE id = $1',
      [fx.orderId]
    );
    expect(completed.rows[0]).toMatchObject({ status: 'COMPLETED', fulfillment_state: 'COMPLETED' });
    expect(completed.rows[0].delivered_at).not.toBeNull();
    expect(completed.rows[0].completed_at).not.toBeNull();
    expect((await pool.query("SELECT count(*)::int AS n FROM delivery_evidence WHERE order_id = $1 AND evidence_type = 'SIGNED_POD'", [fx.orderId])).rows[0].n).toBe(1);
    // Replay of the same idempotency key does not insert a second evidence row.
    const deliveredReplay = await post(sales.agent, `/api/sales/orders/${fx.orderId}/delivery-confirmations`, { evidenceType: 'SIGNED_POD', voucher, capturedAt: '2026-12-21T10:00:00.000Z', note: 'signed POD received', idempotencyKey: 'p24-delivery-0001' }, sales.csrf);
    expect(deliveredReplay.status).toBe(201);
    expect(deliveredReplay.body.confirmation.id).toBe(delivered.body.confirmation.id);
    expect((await pool.query('SELECT count(*)::int AS n FROM delivery_evidence WHERE order_id = $1', [fx.orderId])).rows[0].n).toBe(1);

    // Customer timeline, published documents, public logistics.
    const timeline = await customerAgent.get(`/api/customer/orders/${fx.orderId}/timeline`);
    expect(timeline.status).toBe(200);
    const nodes = (timeline.body.events as Array<{ node: string }>).map(event => event.node);
    expect(nodes).toEqual(expect.arrayContaining(['SUBMITTED', 'CONFIRMED', 'PAID', 'PREPARING', 'SHIPPED', 'DELIVERED', 'COMPLETED']));
    expect(timeline.body.currentStage).toBe('COMPLETED');
    const customerDocs = await customerAgent.get(`/api/customer/orders/${fx.orderId}/documents`);
    expect(customerDocs.body.documents).toHaveLength(1);
    expect(customerDocs.body.documents[0]).toMatchObject({ docType: 'PI', version: 1, documentNo: `${fx.orderNo}-PI-v1` });
    // V1 documents are served as real PDF binaries by default; the HTML
    // snapshot export of the same snapshot remains available via ?format=html.
    const customerDownload = await customerAgent.get(`/api/customer/documents/${documentId}/download`);
    expect(customerDownload.status).toBe(200);
    expect(String(customerDownload.headers['content-type'])).toContain('application/pdf');
    const customerPdf = Buffer.isBuffer(customerDownload.body)
      ? customerDownload.body
      : Buffer.from(customerDownload.body ?? '');
    expect(customerPdf.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    const customerPdfRaw = customerPdf.toString('latin1');
    expect(customerPdfRaw).toContain('Proforma Invoice');
    expect(customerPdfRaw).toContain(fx.orderNo);
    const customerHtml = await customerAgent.get(`/api/customer/documents/${documentId}/download?format=html`);
    expect(customerHtml.status).toBe(200);
    expect(String(customerHtml.headers['content-type'])).toContain('text/html');
    expect(customerHtml.text).toContain('Proforma Invoice');
    expect(customerHtml.text).toContain(fx.orderNo);
    const customerLogistics = await customerAgent.get(`/api/customer/orders/${fx.orderId}/logistics`);
    expect(customerLogistics.body.logistics).toMatchObject({ carrier: 'DHL', trackingNo: 'TRK-9001', status: 'DELIVERED' });

    // Customer self confirmation of receipt on another shipped order.
    const shipped = await seedShippedOrder(admin.id, sales.id, 'OD-261215-9002');
    const customerAgent2 = await signInCustomer(shipped.customerUsername);
    const confirmed = await post(customerAgent2, `/api/customer/orders/${shipped.orderId}/confirm-receipt`, { idempotencyKey: 'p24-customer-receipt-0001' }, await csrf(customerAgent2));
    expect(confirmed.status, JSON.stringify(confirmed.body)).toBe(200);
    expect(confirmed.body.order.status).toBe('COMPLETED');
    const customerEvidence = await pool.query<{ confirmed_by_type: string }>(
      'SELECT confirmed_by_type FROM delivery_evidence WHERE order_id = $1',
      [shipped.orderId]
    );
    expect(customerEvidence.rows[0].confirmed_by_type).toBe('customer');
  });

  it('registers after-sales, confirms liability, approves/executes corrections with step-up and reports statistics', async () => {
    const adminUser = await createInternal(['admin']);
    const managerUser = await createInternal(['business_admin']);
    const salesUser = await createInternal(['sales']);
    const admin = await signIn(adminUser);
    const manager = await signIn(managerUser);
    const sales = await signIn(salesUser);
    const fx = await seedDispatchOrder(admin.id, sales.id);
    const customerAgent = await signInCustomer(fx.customerUsername);

    // Register an after-sales case as the assigned salesperson (skuCode input).
    const registered = await post(sales.agent, '/api/sales/after-sales', {
      orderId: fx.orderId,
      summary: 'Customer reported damaged units on arrival',
      lines: [{ skuCode: fx.skuCode, issueType: 'RETURN', issueQuantity: 2, description: 'two cracked units' }],
      idempotencyKey: 'p28-case-0001',
    }, sales.csrf);
    expect(registered.status, JSON.stringify(registered.body)).toBe(201);
    const caseId = registered.body.case.id as string;
    const caseLineId = registered.body.case.lines[0].id as string;
    expect(registered.body.case).toMatchObject({ status: 'OPEN', liabilityStatus: 'PENDING', orderId: fx.orderId, reportedByType: 'internal' });
    expect(registered.body.case.lines[0]).toMatchObject({ skuCode: fx.skuCode, issueType: 'RETURN', issueQuantity: 2, completedQuantity: 0 });

    // Lists: admin + sales (own scope) + customer public view.
    expect((await admin.agent.get(`/api/admin/after-sales?orderId=${fx.orderId}`)).body.cases).toHaveLength(1);
    expect((await sales.agent.get(`/api/admin/after-sales?orderId=${fx.orderId}`)).body.cases).toHaveLength(1);
    const customerCases = await customerAgent.get(`/api/customer/after-sales?orderId=${fx.orderId}`);
    expect(customerCases.status).toBe(200);
    expect(customerCases.body.cases).toHaveLength(1);
    expect(customerCases.body.cases[0]).toMatchObject({ id: caseId, status: 'OPEN' });
    expect(customerCases.body.cases[0].lines[0]).toMatchObject({ issueType: 'RETURN', issueQuantity: 2, completedQuantity: 0 });

    // Liability: only manager/admin (business_admin has after_sales.liability.confirm).
    const salesLiability = await post(sales.agent, `/api/admin/after-sales/${caseId}/liability`, { liabilityStatus: 'CONFIRMED', ownerType: 'WAREHOUSE' }, sales.csrf);
    expect(salesLiability.status).toBe(403);
    const liability = await post(manager.agent, `/api/admin/after-sales/${caseId}/liability`, { liabilityStatus: 'CONFIRMED', ownerType: 'WAREHOUSE', ownerNote: 'packing damage', note: 'carrier photos reviewed', idempotencyKey: 'p28-liability-0001' }, manager.csrf);
    expect(liability.status, JSON.stringify(liability.body)).toBe(200);
    expect(liability.body.case).toMatchObject({ status: 'LIABILITY_CONFIRMED', liabilityStatus: 'CONFIRMED', liabilityOwnerType: 'WAREHOUSE' });

    // Sales requests an AFTER_SALES_RETURN correction with evidence.
    const evidenceUpload = await sales.agent
      .post('/api/admin/fulfillment/attachments?purpose=correction_evidence')
      .set('X-CSRF-Token', sales.csrf)
      .set('Content-Type', 'application/pdf')
      .send(PDF_BYTES);
    expect(evidenceUpload.status, JSON.stringify(evidenceUpload.body)).toBe(201);
    const correctionEvidence = evidenceUpload.body.attachment as { storageKey: string; mimeType: string; byteSize: number; sha256: string };
    const created = await post(sales.agent, '/api/admin/inventory/corrections', {
      requestType: 'AFTER_SALES_RETURN',
      orderId: fx.orderId,
      afterSalesCaseId: caseId,
      reason: 'two units returned to warehouse A',
      evidence: correctionEvidence,
      lines: [{
        skuId: fx.skuId,
        warehouseId: fx.warehouseId,
        lineKind: 'AFTER_SALES_RETURN_IN',
        quantity: 2,
        referenceAfterSalesCaseLineId: caseLineId,
        note: 'inspection passed',
      }],
      idempotencyKey: 'p29-correction-0001',
    }, sales.csrf);
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const correctionId = created.body.correction.id as string;
    expect(created.body.correction).toMatchObject({ status: 'PENDING', requestType: 'AFTER_SALES_RETURN', afterSalesCaseId: caseId });
    expect(created.body.correction.lines[0]).toMatchObject({ lineKind: 'AFTER_SALES_RETURN_IN', quantity: 2, deltaOnHand: 2, deltaReserved: 0 });

    // Evidence download is internal-only and works for the requester.
    expect((await sales.agent.get(`/api/admin/inventory/corrections/${correctionId}/evidence`)).status).toBe(200);
    expect((await customerAgent.get(`/api/admin/inventory/corrections/${correctionId}/evidence`)).status).toBe(403);

    // Step-up is bound to action/target/params: missing token rejected.
    const noStepUp = await post(admin.agent, `/api/admin/inventory/corrections/${correctionId}/decision`, { decision: 'APPROVE', note: 'ok', idempotencyKey: 'p29-approve-nostep' }, admin.csrf);
    expect(noStepUp.status).toBe(403);
    expect(noStepUp.body.error.code).toBe('step_up_required');
    const approveToken = await stepUp(admin, 'INVENTORY_CORRECTION_APPROVE', `correction:${correctionId}`, { decision: 'APPROVE' });
    // Wrong params cannot consume the token.
    const wrongParams = await post(admin.agent, `/api/admin/inventory/corrections/${correctionId}/decision`, { decision: 'APPROVE', note: 'ok', idempotencyKey: 'p29-approve-wrong' }, admin.csrf, { 'X-Step-Up-Token': await stepUp(admin, 'INVENTORY_CORRECTION_APPROVE', `correction:${correctionId}`, { decision: 'REJECT' }) });
    expect(wrongParams.status).toBe(403);
    expect(wrongParams.body.error.code).toBe('step_up_required');
    const approved = await post(admin.agent, `/api/admin/inventory/corrections/${correctionId}/decision`, { decision: 'APPROVE', note: 'verified return', idempotencyKey: 'p29-approve-0001' }, admin.csrf, { 'X-Step-Up-Token': approveToken });
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    expect(approved.body.correction).toMatchObject({ status: 'APPROVED' });
    expect(approved.body.correction.decidedByLabel).toBeTruthy();

    // Execute requires the independent step-up action and runs the 013 function.
    const executeNoStepUp = await post(admin.agent, `/api/admin/inventory/corrections/${correctionId}/execute`, { idempotencyKey: 'p29-execute-nostep' }, admin.csrf);
    expect(executeNoStepUp.status).toBe(403);
    expect(executeNoStepUp.body.error.code).toBe('step_up_required');
    const executeToken = await stepUp(admin, 'INVENTORY_CORRECTION_EXECUTE', `correction:${correctionId}`, {});
    const executed = await post(admin.agent, `/api/admin/inventory/corrections/${correctionId}/execute`, { idempotencyKey: 'p29-execute-0001', note: 'returned to stock' }, admin.csrf, { 'X-Step-Up-Token': executeToken });
    expect(executed.status, JSON.stringify(executed.body)).toBe(200);
    // The 013 schema keeps status APPROVED and records execution via executed_at;
    // the UI derives the EXECUTED badge from executedAt.
    expect(executed.body.correction).toMatchObject({ status: 'APPROVED' });
    expect(executed.body.correction.executedAt).not.toBeNull();
    expect(executed.body.correction.executedByLabel).toBeTruthy();
    const balances = await pool.query<{ on_hand: number; reserved: number }>(
      'SELECT on_hand, reserved FROM inventory_balances WHERE sku_id = $1 AND warehouse_id = $2',
      [fx.skuId, fx.warehouseId]
    );
    expect(balances.rows[0]).toMatchObject({ on_hand: 102, reserved: 20 });
    expect((await pool.query('SELECT count(*)::int AS n FROM inventory_correction_ledger WHERE correction_request_id = $1', [correctionId])).rows[0].n).toBe(1);
    const caseLineAfter = await pool.query<{ returned_quantity: number; completed_quantity: number }>(
      'SELECT returned_quantity, completed_quantity FROM after_sales_case_lines WHERE id = $1',
      [caseLineId]
    );
    expect(caseLineAfter.rows[0]).toMatchObject({ returned_quantity: 2, completed_quantity: 2 });
    const caseAfterExecute = await sales.agent.get(`/api/admin/after-sales/${caseId}`);
    expect(caseAfterExecute.body.case).toMatchObject({ status: 'IN_PROGRESS' });
    expect((caseAfterExecute.body.case.events as Array<{ eventType: string }>).map(event => event.eventType)).toContain('RETURN_RECEIVED');

    // Complete the case and verify statistics count completed_quantity once.
    const completed = await post(admin.agent, `/api/admin/after-sales/${caseId}/status`, { status: 'COMPLETED', note: 'return inspected and closed', idempotencyKey: 'p28-complete-0001' }, admin.csrf);
    expect(completed.status, JSON.stringify(completed.body)).toBe(200);
    expect(completed.body.case.status).toBe('COMPLETED');
    expect(completed.body.case.closedAt).not.toBeNull();
    const stats = await admin.agent.get('/api/admin/after-sales/stats');
    expect(stats.status).toBe(200);
    expect(stats.body.totals).toMatchObject({ caseCount: 1, issueQuantity: 2, returnedQuantity: 2, completedQuantity: 2 });
    expect(stats.body.bySku[0]).toMatchObject({ skuCode: fx.skuCode, caseCount: 1, returnedQuantity: 2, completedQuantity: 2 });
    expect(stats.body.byLiability[0]).toMatchObject({ liabilityStatus: 'CONFIRMED', liabilityOwnerType: 'WAREHOUSE', caseCount: 1 });

    // Reject flow: no step-up needed, note required, stock unchanged.
    const toReject = await post(sales.agent, '/api/admin/inventory/corrections', {
      requestType: 'STOCK_COUNT_RESOLUTION',
      orderId: fx.orderId,
      reason: 'count variance',
      lines: [{ skuId: fx.skuId, warehouseId: fx.warehouseId, lineKind: 'ADJUST_ON_HAND', quantity: 1, deltaOnHand: -1 }],
      idempotencyKey: 'p29-correction-reject-0001',
    }, sales.csrf);
    expect(toReject.status, JSON.stringify(toReject.body)).toBe(201);
    const rejectId = toReject.body.correction.id as string;
    const rejectNoNote = await post(admin.agent, `/api/admin/inventory/corrections/${rejectId}/decision`, { decision: 'REJECT', idempotencyKey: 'p29-reject-nonote' }, admin.csrf);
    expect(rejectNoNote.status).toBe(400);
    const rejected = await post(admin.agent, `/api/admin/inventory/corrections/${rejectId}/decision`, { decision: 'REJECT', note: 'no supporting evidence', idempotencyKey: 'p29-reject-0001' }, admin.csrf);
    expect(rejected.status, JSON.stringify(rejected.body)).toBe(200);
    expect(rejected.body.correction).toMatchObject({ status: 'REJECTED', decisionNote: 'no supporting evidence' });
    expect((await pool.query('SELECT on_hand FROM inventory_balances WHERE sku_id = $1 AND warehouse_id = $2', [fx.skuId, fx.warehouseId])).rows[0].on_hand).toBe(102);

    // Self-approval: a manager who requested a correction cannot approve it.
    const managerCorrection = await post(manager.agent, '/api/admin/inventory/corrections', {
      requestType: 'STOCK_COUNT_RESOLUTION',
      orderId: fx.orderId,
      reason: 'manager count adjustment',
      lines: [{ skuId: fx.skuId, warehouseId: fx.warehouseId, lineKind: 'ADJUST_ON_HAND', quantity: 1, deltaOnHand: 1 }],
      idempotencyKey: 'p29-correction-manager-0001',
    }, manager.csrf);
    expect(managerCorrection.status, JSON.stringify(managerCorrection.body)).toBe(201);
    const managerCorrectionId = managerCorrection.body.correction.id as string;
    const managerToken = await stepUp(manager, 'INVENTORY_CORRECTION_APPROVE', `correction:${managerCorrectionId}`, { decision: 'APPROVE' });
    const selfApprove = await post(manager.agent, `/api/admin/inventory/corrections/${managerCorrectionId}/decision`, { decision: 'APPROVE', note: 'self', idempotencyKey: 'p29-self-approve' }, manager.csrf, { 'X-Step-Up-Token': managerToken });
    expect(selfApprove.status).toBe(409);
    expect(selfApprove.body.error.code).toBe('self_approval_forbidden');
    expect((await pool.query('SELECT status FROM inventory_correction_requests WHERE id = $1', [managerCorrectionId])).rows[0].status).toBe('PENDING');

    // Filters and customer isolation.
    const filtered = await admin.agent.get(`/api/admin/inventory/corrections?afterSalesCaseId=${caseId}`);
    expect(filtered.status).toBe(200);
    expect(filtered.body.corrections).toHaveLength(1);
    expect(filtered.body.corrections[0].id).toBe(correctionId);
    expect((await admin.agent.get('/api/admin/after-sales?status=COMPLETED')).body.cases).toHaveLength(1);
    expect((await customerAgent.get('/api/admin/after-sales')).status).toBe(403);
  });
});

function put(agent: TestAgent, path: string, body: unknown, token: string) {
  return agent.put(path).set('X-CSRF-Token', token).send(body as object);
}

function patch(agent: TestAgent, path: string, body: unknown, token: string) {
  return agent.patch(path).set('X-CSRF-Token', token).send(body as object);
}
