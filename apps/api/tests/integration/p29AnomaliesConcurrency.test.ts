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
  createAdminCorrectionsRouter,
  createAdminFulfillmentRouter,
} from '../../src/fulfillment/routes.js';
import { runNotificationWorkerOnce } from '../../src/notifications/worker.js';
import { generateRecoveryCodes, hashRecoveryCodes } from '../../src/security/recoveryCodes.js';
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
let mediaRoot: string;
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

function post(agent: TestAgent, url: string, body: unknown, token: string, headers: Record<string, string> = {}) {
  let call = agent.post(url).set('X-CSRF-Token', token);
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
  const email = `p29.user.${counter}@example.test`;
  await pool.query(
    `INSERT INTO internal_users
      (id, name, email, password_hash, must_change_password, status, created_at, updated_at)
     VALUES ($1, $2, $3, $4, false, 'active', now(), now())`,
    [id, `P29 User ${counter}`, email, await hashPassword(PASSWORD)]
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
  const totpCode = await prepareInternalSecondFactor(pool, user.email);
  const login = await post(agent, '/api/auth/login', { username: user.email, password: PASSWORD, totpCode }, token);
  expect(login.status, JSON.stringify(login.body)).toBe(200);
  const codes = generateRecoveryCodes(20);
  const hashes = hashRecoveryCodes(codes, TEST_SECURITY_KEY);
  const batchId = randomUUID();
  for (const codeHash of hashes) {
    await pool.query(
      `INSERT INTO mfa_recovery_codes (id, user_type, internal_user_id, batch_id, code_hash, created_at)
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

interface OrderFixture {
  orderId: string;
  orderNo: string;
  companyId: string;
  customerUserId: string;
  salesId: string;
  productId: string;
  skuId: string;
  skuCode: string;
  warehouseId: string;
  warehouseCode: string;
  reservationLineId: string;
  quantity: number;
  onHand: number;
  reserved: number;
}

/**
 * Seeds a fully settled / fulfilment-locked CONFIRMED order with its own
 * company, product, SKU, warehouse, reservation and settlement so each
 * scenario has isolated stock facts.
 */
async function seedOrder(input: {
  salesId: string;
  quantity?: number;
  onHand?: number;
  reserved?: number;
  unitPriceCents?: number;
}): Promise<OrderFixture> {
  const quantity = input.quantity ?? 20;
  const onHand = input.onHand ?? 100;
  const reserved = input.reserved ?? quantity;
  const unitPriceCents = input.unitPriceCents ?? 10000;
  const seq = ++counter;
  const companyId = randomUUID();
  const customerUserId = randomUUID();
  const customerUsername = `AK${String(400000 + seq).padStart(6, '0')}A`;
  await pool.query(
    `INSERT INTO customer_companies (id, customer_code, short_name, country_alpha3, assigned_sales_user_id, status)
     VALUES ($1, $2, $3, 'USA', $4, 'active')`,
    [companyId, `C${String(400000 + seq).padStart(6, '0')}`, `P29 Buyer ${seq}`, input.salesId]
  );
  await pool.query(
    `INSERT INTO customer_users (id, company_id, username, account_letter, password_hash, must_change_password, status)
     VALUES ($1, $2, $3, 'A', $4, false, 'active')`,
    [customerUserId, companyId, customerUsername, await hashPassword(PASSWORD)]
  );
  await pool.query("INSERT INTO brand_grants (company_id, brand_id, granted_at) VALUES ($1, 'brand-aoking', now())", [companyId]);
  const orderId = randomUUID();
  const orderNo = `OD-261216-${String(3000 + seq).padStart(4, '0')}`;
  const productId = randomUUID();
  const skuId = randomUUID();
  const warehouseId = randomUUID();
  const productCode = `AK-P29-${seq}`;
  const skuCode = `AK-S29-${seq}`;
  const warehouseCode = `WH29-${seq}`;
  const orderItemId = randomUUID();
  const planId = randomUUID();
  const planLineId = randomUUID();
  const reservationId = randomUUID();
  const reservationLineId = randomUUID();
  const settlementId = randomUUID();
  const totalCents = quantity * unitPriceCents;
  await pool.query(
    `INSERT INTO products (id, brand_id, product_code, title, title_en, category)
     VALUES ($1, 'brand-aoking', $2, 'P29 Product', 'P29 Product', 'test')`,
    [productId, productCode]
  );
  await pool.query(
    `INSERT INTO product_skus (id, product_id, sku_code, color_name, color_name_en, color_hex, base_price_cents)
     VALUES ($1, $2, $3, 'Black', 'Black', '#111111', $4)`,
    [skuId, productId, skuCode, unitPriceCents]
  );
  await pool.query(
    `INSERT INTO warehouses (id, code, name, name_en) VALUES ($1, $2, 'Warehouse P29', 'Warehouse P29')`,
    [warehouseId, warehouseCode]
  );
  await pool.query(
    `INSERT INTO inventory_balances (sku_id, warehouse_id, on_hand, reserved, unsellable, version)
     VALUES ($1, $2, $3, $4, 0, 1)`,
    [skuId, warehouseId, onHand, reserved]
  );
  await pool.query(
    `INSERT INTO orders
      (id, order_no, company_id, submitted_by_user_id, assigned_sales_user_id, status,
       revision, shipping_method, destination_country_alpha3, expected_ship_date,
       pricing_mode, pricing_version, is_reference_quote, reference_total_cents,
       final_total_cents, submitted_at, created_at, updated_at, confirmed_at,
       financial_state, risk_state, inventory_state, fulfillment_state, promised_ship_date)
     VALUES ($1, $2, $3, $4, $5, 'CONFIRMED', 1, 'Air', 'USA', current_date + 7,
             'base_reference', 'v1', true, $6, $6, now(), now(), now(), now(),
             'SETTLED', 'NORMAL', 'FULFILLMENT_LOCKED', 'READY', current_date + 5)`,
    [orderId, orderNo, companyId, customerUserId, input.salesId, totalCents]
  );
  await pool.query(
    `INSERT INTO order_items
      (id, order_id, line_number, sku_id, product_id, brand_id, product_code, product_title,
       product_title_en, sku_code, color_name, color_name_en, color_hex, quantity,
       base_unit_price_cents, reference_unit_price_cents, line_reference_cents,
       price_source, pricing_version)
     VALUES ($1, $2, 1, $3, $4, 'brand-aoking', $5, 'P29 Product', 'P29 Product',
             $6, 'Black', 'Black', '#111111', $7, $8, $8, $9, 'base_price', 'v1')`,
    [orderItemId, orderId, skuId, productId, productCode, skuCode, quantity, unitPriceCents, totalCents]
  );
  await pool.query(
    `INSERT INTO order_plans
      (id, order_id, plan_version, status, created_by_user_id, created_by_label,
       plan_digest, price_fingerprint, price_epoch, requires_price_approval, quantity_total, total_cents)
     VALUES ($1, $2, 1, 'CONFIRMED', $3, 'Admin', $4, $5, 0, false, $6, $7)`,
    [planId, orderId, input.salesId, 'a'.repeat(64), 'b'.repeat(64), quantity, totalCents]
  );
  await pool.query(
    `INSERT INTO order_plan_lines
      (id, plan_id, line_number, order_item_id, sku_id, product_id, brand_id, product_code,
       product_title, product_title_en, sku_code, color_name, color_name_en, color_hex,
       quantity, reference_unit_price_cents, unit_price_cents, line_total_cents, price_changed)
     VALUES ($1, $2, 1, $3, $4, $5, 'brand-aoking', $6, 'P29 Product', 'P29 Product',
             $7, 'Black', 'Black', '#111111', $8, $9, $9, $10, false)`,
    [planLineId, planId, orderItemId, skuId, productId, productCode, skuCode, quantity, unitPriceCents, totalCents]
  );
  await pool.query(
    `INSERT INTO order_final_lines
      (id, order_id, line_number, sku_id, product_id, brand_id, product_code, product_title,
       product_title_en, sku_code, color_name, color_name_en, color_hex, quantity,
       reference_unit_price_cents, unit_price_cents, line_total_cents, price_changed)
     VALUES ($1, $2, 1, $3, $4, 'brand-aoking', $5, 'P29 Product', 'P29 Product',
             $6, 'Black', 'Black', '#111111', $7, $8, $8, $9, false)`,
    [randomUUID(), orderId, skuId, productId, productCode, skuCode, quantity, unitPriceCents, totalCents]
  );
  await pool.query(
    `INSERT INTO order_settlements
      (id, order_id, company_id, settlement_seq, order_total_cents, goods_cash_cents,
       approved_fee_cents, total_covered_cents, overpayment_pending_cents, status,
       settled_by_user_id, settled_by_label)
     VALUES ($1, $2, $3, 1, $4, $4, 0, $4, 0, 'ACTIVE', $5, 'Admin')`,
    [settlementId, orderId, companyId, totalCents, input.salesId]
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
     VALUES ($1, $2, $3, $4, 1, $5, $6, $7, $8, $9, $10, $11, $12)`,
    [reservationLineId, reservationId, orderId, planLineId, skuId, productCode, skuCode, warehouseId, warehouseCode, quantity, unitPriceCents, totalCents]
  );
  return {
    orderId,
    orderNo,
    companyId,
    customerUserId,
    salesId: input.salesId,
    productId,
    skuId,
    skuCode,
    warehouseId,
    warehouseCode,
    reservationLineId,
    quantity,
    onHand,
    reserved,
  };
}

async function dispatchOrder(agent: TestAgent, token: string, fx: OrderFixture, idemKey: string) {
  return post(
    agent,
    `/api/admin/fulfillment/orders/${fx.orderId}/dispatches`,
    {
      warehouseId: fx.warehouseId,
      lines: [{ reservationLineId: fx.reservationLineId, quantity: fx.quantity }],
      idempotencyKey: idemKey,
    },
    token
  );
}

async function stockOf(fx: OrderFixture): Promise<{ on_hand: number; reserved: number }> {
  const row = await pool.query<{ on_hand: number; reserved: number }>(
    'SELECT on_hand, reserved FROM inventory_balances WHERE sku_id = $1 AND warehouse_id = $2',
    [fx.skuId, fx.warehouseId]
  );
  return row.rows[0];
}

const PDF_BYTES = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n', 'latin1');

async function uploadEvidence(agent: TestAgent, token: string): Promise<{ storageKey: string; mimeType: string; byteSize: number; sha256: string }> {
  const response = await agent
    .post('/api/admin/fulfillment/attachments?purpose=correction_evidence')
    .set('X-CSRF-Token', token)
    .set('Content-Type', 'application/pdf')
    .send(PDF_BYTES);
  expect(response.status, JSON.stringify(response.body)).toBe(201);
  return response.body.attachment as { storageKey: string; mimeType: string; byteSize: number; sha256: string };
}

async function approveAndExecute(
  approver: Actor,
  executor: Actor,
  correctionId: string,
  label: string
): Promise<{ approved: Awaited<ReturnType<typeof post>>; executed: Awaited<ReturnType<typeof post>> }> {
  const approveToken = await stepUp(approver, 'INVENTORY_CORRECTION_APPROVE', `correction:${correctionId}`, { decision: 'APPROVE' });
  const approved = await post(
    approver.agent,
    `/api/admin/inventory/corrections/${correctionId}/decision`,
    { decision: 'APPROVE', note: `${label} approved`, idempotencyKey: `p29-approve-${correctionId}` },
    approver.csrf,
    { 'X-Step-Up-Token': approveToken }
  );
  expect(approved.status, JSON.stringify(approved.body)).toBe(200);
  const executeToken = await stepUp(executor, 'INVENTORY_CORRECTION_EXECUTE', `correction:${correctionId}`, {});
  const executed = await post(
    executor.agent,
    `/api/admin/inventory/corrections/${correctionId}/execute`,
    { idempotencyKey: `p29-execute-${correctionId}`, note: `${label} executed` },
    executor.csrf,
    { 'X-Step-Up-Token': executeToken }
  );
  return { approved, executed };
}

describeDb('P24/P29 dispatch anomalies, loss registration, freeze chain and concurrency', () => {
  beforeAll(async () => {
    if (!safeDatabase) return;
    await resetSchema();
    await runMigrations(databaseUrl());
    pool = createPool(databaseUrl());
    mediaRoot = `/tmp/aoking-p29-media-${process.pid}`;
    app = express();
    app.use(express.json({ limit: '1mb' }));
    app.use('/api/auth', createAuthRouter(pool, config));
    app.use('/api/admin/fulfillment', createAdminFulfillmentRouter(pool, config, { mediaRoot }));
    app.use('/api/admin/inventory/corrections', createAdminCorrectionsRouter(pool, config, { mediaRoot }));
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

  it('reverses a wrong dispatch via DISPATCH_ERROR/REVERSE_DISPATCH, freezes SKU/order, and resolves anomaly+freeze on execution', async () => {
    const adminUser = await createInternal(['admin']);
    const managerUser = await createInternal(['business_admin']);
    const salesUser = await createInternal(['sales']);
    const otherSalesUser = await createInternal(['sales']);
    const admin = await signIn(adminUser);
    const manager = await signIn(managerUser);
    const sales = await signIn(salesUser);
    const otherSales = await signIn(otherSalesUser);

    // --- A: shipped wrong item → report anomaly → REVERSE_DISPATCH chain ----
    const fx = await seedOrder({ salesId: sales.id, quantity: 20, onHand: 100 });
    const dispatched = await dispatchOrder(admin.agent, admin.csrf, fx, 'p29-dispatch-A');
    expect(dispatched.status, JSON.stringify(dispatched.body)).toBe(201);
    expect(await stockOf(fx)).toMatchObject({ on_hand: 80, reserved: 0 });
    const dispatchRow = await pool.query<{ id: string; line_id: string }>(
      `SELECT d.id, dl.id AS line_id FROM shipment_dispatches d
         JOIN shipment_dispatch_lines dl ON dl.dispatch_id = d.id
        WHERE d.order_id = $1`,
      [fx.orderId]
    );
    expect(dispatchRow.rows).toHaveLength(1);
    const dispatchLineId = dispatchRow.rows[0].line_id;
    const evidence = await uploadEvidence(admin.agent, admin.csrf);

    // An outside salesperson cannot report on this order.
    const forbidden = await post(
      otherSales.agent,
      `/api/admin/fulfillment/orders/${fx.orderId}/dispatch-anomalies`,
      { anomalyType: 'WRONG_ITEM', reason: 'nope', lines: [{ dispatchLineId }], idempotencyKey: 'p29-anomaly-forbidden' },
      otherSales.csrf
    );
    expect(forbidden.status).toBe(404);

    const anomalyInput = {
      anomalyType: 'WRONG_ITEM',
      reason: 'wrong color shipped; full carton to be returned',
      estimatedLossCents: 50000,
      evidence,
      lines: [{ dispatchLineId, note: 'whole carton wrong color' }],
      idempotencyKey: 'p29-anomaly-A-0001',
    };
    const reported = await post(sales.agent, `/api/admin/fulfillment/orders/${fx.orderId}/dispatch-anomalies`, anomalyInput, sales.csrf);
    expect(reported.status, JSON.stringify(reported.body)).toBe(201);
    const correctionId = reported.body.correction.id as string;
    expect(reported.body.record).toMatchObject({ kind: 'ANOMALY', anomalyType: 'WRONG_ITEM', severity: 'HIGH', estimatedLossCents: 50000, correctionRequestId: correctionId });
    expect(reported.body.correction).toMatchObject({ id: correctionId, requestType: 'DISPATCH_ERROR', status: 'PENDING', lineCount: 1 });
    expect(reported.body.correction.lines[0]).toMatchObject({
      lineKind: 'REVERSE_DISPATCH',
      quantity: 20,
      deltaOnHand: 20,
      deltaReserved: 20,
      referenceDispatchLineId: dispatchLineId,
      referenceReservationLineId: fx.reservationLineId,
      skuId: fx.skuId,
      warehouseId: fx.warehouseId,
    });
    expect(reported.body.anomaly).toMatchObject({ status: 'OPEN', sourceType: 'FROZEN_DISPATCH', severity: 'HIGH', riskState: 'FROZEN' });
    expect(reported.body.freezes).toMatchObject({ riskState: { from: 'NORMAL', to: 'FROZEN' }, orderFreeze: { type: 'FINANCE_ANOMALY', created: true, status: 'ACTIVE' } });
    expect(reported.body.freezes.skuFreezes).toHaveLength(1);
    const anomalyId = reported.body.anomaly.id as string;

    // Replay is idempotent: same record/correction, no duplicate facts.
    const replay = await post(sales.agent, `/api/admin/fulfillment/orders/${fx.orderId}/dispatch-anomalies`, anomalyInput, sales.csrf);
    expect(replay.status).toBe(201);
    expect(replay.body.record.recordId).toBe(reported.body.record.recordId);
    expect(replay.body.correction.id).toBe(correctionId);
    const counts = await pool.query<{ corrections: number; anomalies: number; risk_freezes: number; sku_freezes: number; events: number }>(
      `SELECT
         (SELECT COUNT(*)::int FROM inventory_correction_requests WHERE order_id = $1) AS corrections,
         (SELECT COUNT(*)::int FROM finance_anomalies WHERE order_id = $1) AS anomalies,
         (SELECT COUNT(*)::int FROM order_risk_freezes WHERE order_id = $1) AS risk_freezes,
         (SELECT COUNT(*)::int FROM inventory_sku_freezes WHERE sku_id = $2) AS sku_freezes,
         (SELECT COUNT(*)::int FROM order_fulfillment_events WHERE order_id = $1 AND event_type = 'DISPATCH_ANOMALY_REPORTED') AS events`,
      [fx.orderId, fx.skuId]
    );
    expect(counts.rows[0]).toEqual({ corrections: 1, anomalies: 1, risk_freezes: 1, sku_freezes: 1, events: 1 });

    // Stored anomaly/freeze facts: frozen order, frozen SKU, amount + marker.
    const orderState = await pool.query<{ risk_state: string; status: string }>('SELECT risk_state, status FROM orders WHERE id = $1', [fx.orderId]);
    expect(orderState.rows[0]).toMatchObject({ risk_state: 'FROZEN', status: 'SHIPPED' });
    const anomalyRow = await pool.query<{ id: string; source_type: string; source_id: string; status: string; severity: string; title: string; description: string; detected_by_label: string }>(
      'SELECT id, source_type, source_id, status, severity, title, description, detected_by_label FROM finance_anomalies WHERE id = $1',
      [anomalyId]
    );
    expect(anomalyRow.rows[0]).toMatchObject({ source_type: 'FROZEN_DISPATCH', source_id: correctionId, status: 'OPEN', severity: 'HIGH' });
    expect(anomalyRow.rows[0].title).toContain('Dispatch anomaly (WRONG_ITEM)');
    expect(anomalyRow.rows[0].description).toContain('$500.00');
    expect(anomalyRow.rows[0].description).toContain(`[correction:${correctionId}]`);
    const freezeRow = await pool.query<{ id: string; freeze_type: string; status: string; anomaly_id: string; reason: string }>(
      'SELECT id, freeze_type, status, anomaly_id, reason FROM order_risk_freezes WHERE order_id = $1',
      [fx.orderId]
    );
    expect(freezeRow.rows[0]).toMatchObject({ freeze_type: 'FINANCE_ANOMALY', status: 'ACTIVE', anomaly_id: anomalyId });
    expect(freezeRow.rows[0].reason).toContain(`[correction:${correctionId}]`);
    const skuFreezeRow = await pool.query<{ status: string; reason: string; discrepancy_id: string | null }>(
      'SELECT status, reason, discrepancy_id FROM inventory_sku_freezes WHERE sku_id = $1',
      [fx.skuId]
    );
    expect(skuFreezeRow.rows[0]).toMatchObject({ status: 'ACTIVE', discrepancy_id: null });
    expect(skuFreezeRow.rows[0].reason).toContain(`[correction:${correctionId}]`);
    // Mandatory outbox: correction approval request + finance anomaly opened.
    const outbox = await pool.query<{ event_type: string; mandatory: boolean; status: string; payload: { recipients?: Record<string, unknown> } }>(
      "SELECT event_type, mandatory, status, payload FROM domain_outbox WHERE order_id = $1 AND event_type IN ('INVENTORY_CORRECTION_REQUESTED','FINANCE_ANOMALY_OPENED') ORDER BY created_at",
      [fx.orderId]
    );
    expect(outbox.rows.map(row => row.event_type)).toEqual(expect.arrayContaining(['INVENTORY_CORRECTION_REQUESTED', 'FINANCE_ANOMALY_OPENED']));
    expect(outbox.rows.every(row => row.mandatory === true)).toBe(true);

    // Approve + execute via the standard separated correction endpoints.
    const approved = await post(admin.agent, `/api/admin/inventory/corrections/${correctionId}/decision`, { decision: 'APPROVE', note: 'reverse wrong dispatch', idempotencyKey: 'p29-approve-A' }, admin.csrf, {
      'X-Step-Up-Token': await stepUp(admin, 'INVENTORY_CORRECTION_APPROVE', `correction:${correctionId}`, { decision: 'APPROVE' }),
    });
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    const executed = await post(admin.agent, `/api/admin/inventory/corrections/${correctionId}/execute`, { idempotencyKey: 'p29-execute-A', note: 'dispatch reversed' }, admin.csrf, {
      'X-Step-Up-Token': await stepUp(admin, 'INVENTORY_CORRECTION_EXECUTE', `correction:${correctionId}`, {}),
    });
    expect(executed.status, JSON.stringify(executed.body)).toBe(200);
    expect(executed.body.correction.executedAt).not.toBeNull();

    // Dispatch facts preserved (row voided, ledger reversed); stock restored.
    expect(await stockOf(fx)).toMatchObject({ on_hand: 100, reserved: 20 });
    const dispatchAfter = await pool.query<{ status: string }>('SELECT status FROM shipment_dispatches WHERE id = $1', [dispatchRow.rows[0].id]);
    expect(dispatchAfter.rows[0].status).toBe('VOIDED_BY_CORRECTION');
    expect((await pool.query('SELECT COUNT(*)::int AS n FROM shipment_dispatches WHERE order_id = $1', [fx.orderId])).rows[0].n).toBe(1);
    const ledger = await pool.query<{ action: string; quantity: number }>(
      'SELECT action, quantity FROM shipment_dispatch_ledger WHERE order_id = $1 ORDER BY created_at, action',
      [fx.orderId]
    );
    expect(ledger.rows).toEqual(expect.arrayContaining([{ action: 'DISPATCH', quantity: 20 }, { action: 'CORRECTION_REVERSE', quantity: 20 }]));
    expect((await pool.query('SELECT COUNT(*)::int AS n FROM inventory_correction_ledger WHERE correction_request_id = $1', [correctionId])).rows[0].n).toBe(1);
    // Order status is NOT silently reverted; risk freeze released; anomaly resolved.
    expect(orderState.rows[0].status).toBe('SHIPPED');
    const orderAfter = await pool.query<{ risk_state: string }>('SELECT risk_state FROM orders WHERE id = $1', [fx.orderId]);
    expect(orderAfter.rows[0].risk_state).toBe('NORMAL');
    expect((await pool.query('SELECT status FROM order_risk_freezes WHERE order_id = $1', [fx.orderId])).rows[0].status).toBe('RELEASED');
    expect((await pool.query('SELECT status FROM inventory_sku_freezes WHERE sku_id = $1', [fx.skuId])).rows[0].status).toBe('RELEASED');
    const anomalyAfter = await pool.query<{ status: string; resolved_by_label: string | null; resolution_note: string | null; resolved_at: Date | null }>(
      'SELECT status, resolved_by_label, resolution_note, resolved_at FROM finance_anomalies WHERE id = $1',
      [anomalyId]
    );
    expect(anomalyAfter.rows[0]).toMatchObject({ status: 'RESOLVED', resolved_by_label: adminUser.email });
    expect(anomalyAfter.rows[0].resolution_note).toContain(correctionId);
    const events = await pool.query<{ event_type: string }>(
      "SELECT event_type FROM order_fulfillment_events WHERE order_id = $1 AND event_type IN ('DISPATCH_ANOMALY_RESOLVED','DISPATCH_ANOMALY_FREEZE_RELEASED','CORRECTION_EXECUTED') ORDER BY created_at",
      [fx.orderId]
    );
    expect(events.rows.map(row => row.event_type)).toEqual(expect.arrayContaining(['DISPATCH_ANOMALY_RESOLVED', 'DISPATCH_ANOMALY_FREEZE_RELEASED', 'CORRECTION_EXECUTED']));
    expect((await pool.query("SELECT COUNT(*)::int AS n FROM domain_outbox WHERE order_id = $1 AND event_type = 'FINANCE_ANOMALY_RESOLVED'", [fx.orderId])).rows[0].n).toBe(1);

    // List projection shows the resolved chain.
    const listed = await admin.agent.get(`/api/admin/fulfillment/orders/${fx.orderId}/dispatch-anomalies`);
    expect(listed.status).toBe(200);
    expect(listed.body.anomalies).toHaveLength(1);
    expect(listed.body.anomalies[0]).toMatchObject({ kind: 'ANOMALY', anomalyType: 'WRONG_ITEM', estimatedLossCents: 50000, correctionRequestId: correctionId });
    expect(listed.body.anomalies[0].correction).toMatchObject({ status: 'EXECUTED', executedByLabel: expect.any(String) });
    expect(listed.body.anomalies[0].correction.executedAt).not.toBeNull();
    expect(listed.body.anomalies[0].anomaly.status).toBe('RESOLVED');

    // --- B: loss registration on an undispatched order freezes dispatch -----
    const lossOrder = await seedOrder({ salesId: sales.id, quantity: 10, onHand: 100 });
    const lossEvidence = await uploadEvidence(sales.agent, sales.csrf);
    const lossReported = await post(
      sales.agent,
      `/api/admin/fulfillment/orders/${lossOrder.orderId}/losses`,
      {
        anomalyType: 'DAMAGED',
        reason: 'water damage found during pre-dispatch inspection',
        estimatedLossCents: 125000,
        evidence: lossEvidence,
        lines: [{ skuId: lossOrder.skuId, warehouseId: lossOrder.warehouseId, quantity: 1, note: 'one carton written off' }],
        idempotencyKey: 'p29-loss-B-0001',
      },
      sales.csrf
    );
    expect(lossReported.status, JSON.stringify(lossReported.body)).toBe(201);
    const lossCorrectionId = lossReported.body.correction.id as string;
    expect(lossReported.body.record).toMatchObject({ kind: 'LOSS', anomalyType: 'DAMAGED', severity: 'MEDIUM', estimatedLossCents: 125000 });
    expect(lossReported.body.correction.lines[0]).toMatchObject({ lineKind: 'ADJUST_ON_HAND', quantity: 1, deltaOnHand: -1, deltaReserved: 0 });
    expect(lossReported.body.accountingBoundary).toContain('does not post a GL/P&L');
    expect((await pool.query('SELECT status, title, description FROM finance_anomalies WHERE order_id = $1', [lossOrder.orderId])).rows[0]).toMatchObject({ status: 'OPEN' });
    const lossAnomaly = await pool.query<{ description: string }>('SELECT description FROM finance_anomalies WHERE order_id = $1', [lossOrder.orderId]);
    expect(lossAnomaly.rows[0].description).toContain('$1,250.00 (125000 cents)');
    expect(lossAnomaly.rows[0].description).toContain(`[correction:${lossCorrectionId}]`);

    // Freeze blocks dispatch before approval/execution (no stock or dispatch facts).
    const blocked = await dispatchOrder(admin.agent, admin.csrf, lossOrder, 'p29-dispatch-B-blocked');
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.code).toBe('order_risk_frozen');
    expect(await stockOf(lossOrder)).toMatchObject({ on_hand: 100, reserved: 10 });
    expect((await pool.query('SELECT COUNT(*)::int AS n FROM shipment_dispatches WHERE order_id = $1', [lossOrder.orderId])).rows[0].n).toBe(0);

    // Approve + execute the write-off: stock 100 → 99; freeze released; dispatch succeeds.
    const lossApproved = await post(admin.agent, `/api/admin/inventory/corrections/${lossCorrectionId}/decision`, { decision: 'APPROVE', note: 'write-off approved', idempotencyKey: 'p29-approve-B' }, admin.csrf, {
      'X-Step-Up-Token': await stepUp(admin, 'INVENTORY_CORRECTION_APPROVE', `correction:${lossCorrectionId}`, { decision: 'APPROVE' }),
    });
    expect(lossApproved.status).toBe(200);
    const lossExecuted = await post(admin.agent, `/api/admin/inventory/corrections/${lossCorrectionId}/execute`, { idempotencyKey: 'p29-execute-B', note: 'written off' }, admin.csrf, {
      'X-Step-Up-Token': await stepUp(admin, 'INVENTORY_CORRECTION_EXECUTE', `correction:${lossCorrectionId}`, {}),
    });
    expect(lossExecuted.status, JSON.stringify(lossExecuted.body)).toBe(200);
    expect(await stockOf(lossOrder)).toMatchObject({ on_hand: 99, reserved: 10 });
    expect((await pool.query('SELECT risk_state FROM orders WHERE id = $1', [lossOrder.orderId])).rows[0].risk_state).toBe('NORMAL');
    expect((await pool.query('SELECT status FROM finance_anomalies WHERE order_id = $1', [lossOrder.orderId])).rows[0].status).toBe('RESOLVED');
    const resumed = await dispatchOrder(admin.agent, admin.csrf, lossOrder, 'p29-dispatch-B');
    expect(resumed.status, JSON.stringify(resumed.body)).toBe(201);
    expect(await stockOf(lossOrder)).toMatchObject({ on_hand: 89, reserved: 0 });

    // Loss registration view + audit + excessive write-off rejected up-front.
    const lossView = await admin.agent.get(`/api/admin/fulfillment/orders/${lossOrder.orderId}/losses`);
    expect(lossView.status).toBe(200);
    expect(lossView.body.losses).toHaveLength(1);
    expect(lossView.body.losses[0]).toMatchObject({ kind: 'LOSS', estimatedLossCents: 125000 });
    expect(lossView.body.losses[0].correction.status).toBe('EXECUTED');
    expect(lossView.body.accountingBoundary).toContain('does not post a GL/P&L');
    const lossAudit = await pool.query<{ action: string; details: Record<string, unknown> }>(
      "SELECT action, details FROM audit_logs WHERE action = 'DISPATCH_LOSS_RECORDED' AND target_id = $1",
      [lossOrder.orderId]
    );
    expect(lossAudit.rows).toHaveLength(1);
    expect(lossAudit.rows[0].details).toMatchObject({ estimatedLossCents: 125000, correctionRequestId: lossCorrectionId });

    const excessiveOrder = await seedOrder({ salesId: sales.id, quantity: 10, onHand: 100 });
    const excessive = await post(
      sales.agent,
      `/api/admin/fulfillment/orders/${excessiveOrder.orderId}/losses`,
      { anomalyType: 'DAMAGED', reason: 'too much', estimatedLossCents: 100, lines: [{ skuId: excessiveOrder.skuId, warehouseId: excessiveOrder.warehouseId, quantity: 95 }], idempotencyKey: 'p29-loss-excessive' },
      sales.csrf
    );
    expect(excessive.status).toBe(409);
    expect(excessive.body.error.code).toBe('inventory_invariant_violation');
    expect((await pool.query('SELECT COUNT(*)::int AS n FROM inventory_correction_requests WHERE order_id = $1', [excessiveOrder.orderId])).rows[0].n).toBe(0);

    // Worker delivers the finance anomaly open/resolve notifications.
    const workerRun = await runNotificationWorkerOnce(pool);
    expect(workerRun.outbox).toMatchObject({ failed: 0, deadLettered: 0 });
    const anomalyNotifications = await pool.query<{ event_type: string; internal_user_id: string; deep_link: string; title: string }>(
      "SELECT event_type, internal_user_id, deep_link, title FROM notifications WHERE event_type IN ('FINANCE_ANOMALY_OPENED','FINANCE_ANOMALY_RESOLVED') ORDER BY created_at, id"
    );
    const opened = anomalyNotifications.rows.filter(row => row.event_type === 'FINANCE_ANOMALY_OPENED');
    const resolved = anomalyNotifications.rows.filter(row => row.event_type === 'FINANCE_ANOMALY_RESOLVED');
    // 2 anomalies × (admin + manager + current sales)
    expect(opened).toHaveLength(6);
    expect(resolved).toHaveLength(6);
    expect(new Set(opened.map(row => row.internal_user_id))).toEqual(new Set([admin.id, manager.id, sales.id]));
    expect(opened.every(row => row.title === 'Finance anomaly opened')).toBe(true);
    expect(opened.some(row => row.deep_link === `/?tab=finance&order=${fx.orderId}`)).toBe(true);
    expect(resolved.some(row => row.deep_link === `/?tab=finance&order=${lossOrder.orderId}`)).toBe(true);
  });

  it('serializes concurrent dispatch/correction races and keeps the order frozen when another linked correction is pending', async () => {
    const adminAUser = await createInternal(['admin']);
    const adminBUser = await createInternal(['admin']);
    const salesUser = await createInternal(['sales']);
    const adminA1 = await signIn(adminAUser);
    const adminA2 = await signIn(adminAUser);
    const adminB = await signIn(adminBUser);
    const sales = await signIn(salesUser);

    // --- Same idempotency key, two sessions, concurrent dispatch ------------
    const orderD = await seedOrder({ salesId: sales.id, quantity: 10, onHand: 100 });
    const sameKeyPayload = {
      warehouseId: orderD.warehouseId,
      lines: [{ reservationLineId: orderD.reservationLineId, quantity: orderD.quantity }],
      idempotencyKey: 'p29-race-same-key-0001',
    };
    const [sameA, sameB] = await Promise.all([
      post(adminA1.agent, `/api/admin/fulfillment/orders/${orderD.orderId}/dispatches`, sameKeyPayload, adminA1.csrf),
      post(adminA2.agent, `/api/admin/fulfillment/orders/${orderD.orderId}/dispatches`, sameKeyPayload, adminA2.csrf),
    ]);
    expect([sameA.status, sameB.status].sort()).toEqual([201, 201]);
    expect(sameA.body.dispatch.id).toBe(sameB.body.dispatch.id);
    expect((await pool.query('SELECT COUNT(*)::int AS n FROM shipment_dispatches WHERE order_id = $1', [orderD.orderId])).rows[0].n).toBe(1);
    expect((await pool.query('SELECT COUNT(*)::int AS n FROM shipment_dispatch_ledger WHERE order_id = $1', [orderD.orderId])).rows[0].n).toBe(1);
    expect(await stockOf(orderD)).toMatchObject({ on_hand: 90, reserved: 0 });

    // --- Different idempotency keys, concurrent dispatch: exactly one wins ---
    const orderE = await seedOrder({ salesId: sales.id, quantity: 10, onHand: 100 });
    const [raceA, raceB] = await Promise.all([
      dispatchOrder(adminA1.agent, adminA1.csrf, orderE, 'p29-race-diff-a'),
      dispatchOrder(adminB.agent, adminB.csrf, orderE, 'p29-race-diff-b'),
    ]);
    expect([raceA.status, raceB.status].sort()).toEqual([201, 409]);
    const loser = raceA.status === 409 ? raceA : raceB;
    expect(['order_not_dispatchable', 'dispatch_exceeds_reservation', 'order_not_ready_for_dispatch']).toContain(loser.body.error.code);
    expect((await pool.query('SELECT COUNT(*)::int AS n FROM shipment_dispatches WHERE order_id = $1', [orderE.orderId])).rows[0].n).toBe(1);
    expect((await pool.query('SELECT COUNT(*)::int AS n FROM shipment_dispatch_ledger WHERE order_id = $1', [orderE.orderId])).rows[0].n).toBe(1);
    expect(await stockOf(orderE)).toMatchObject({ on_hand: 90, reserved: 0 });

    // --- Concurrent viable corrections on the same order/SKU both apply ------
    const orderF = await seedOrder({ salesId: sales.id, quantity: 10, onHand: 200 });
    const lossF1 = await post(
      sales.agent,
      `/api/admin/fulfillment/orders/${orderF.orderId}/losses`,
      { anomalyType: 'DAMAGED', reason: 'loss batch 1', estimatedLossCents: 10000, lines: [{ skuId: orderF.skuId, warehouseId: orderF.warehouseId, quantity: 10 }], idempotencyKey: 'p29-loss-F1' },
      sales.csrf
    );
    const lossF2 = await post(
      sales.agent,
      `/api/admin/fulfillment/orders/${orderF.orderId}/losses`,
      { anomalyType: 'DAMAGED', reason: 'loss batch 2', estimatedLossCents: 10000, lines: [{ skuId: orderF.skuId, warehouseId: orderF.warehouseId, quantity: 10 }], idempotencyKey: 'p29-loss-F2' },
      sales.csrf
    );
    expect(lossF1.status, JSON.stringify(lossF1.body)).toBe(201);
    expect(lossF2.status, JSON.stringify(lossF2.body)).toBe(201);
    const corrF1 = lossF1.body.correction.id as string;
    const corrF2 = lossF2.body.correction.id as string;
    // Second report reuses the same open anomaly/order freeze/SKU freeze.
    expect(lossF2.body.anomaly.anomalyCreated).toBe(false);
    expect(lossF2.body.freezes.orderFreeze.created).toBe(false);
    const shared = await pool.query<{ anomalies: number; freezes: number; sku_freezes: number }>(
      `SELECT
         (SELECT COUNT(*)::int FROM finance_anomalies WHERE order_id = $1) AS anomalies,
         (SELECT COUNT(*)::int FROM order_risk_freezes WHERE order_id = $1 AND status = 'ACTIVE') AS freezes,
         (SELECT COUNT(*)::int FROM inventory_sku_freezes WHERE sku_id = $2 AND status = 'ACTIVE') AS sku_freezes`,
      [orderF.orderId, orderF.skuId]
    );
    expect(shared.rows[0]).toEqual({ anomalies: 1, freezes: 1, sku_freezes: 1 });
    // Approve both, then execute concurrently with two admins.
    for (const [approver, corrId, label] of [[adminA1, corrF1, 'F1'], [adminA1, corrF2, 'F2']] as const) {
      const token = await stepUp(approver, 'INVENTORY_CORRECTION_APPROVE', `correction:${corrId}`, { decision: 'APPROVE' });
      const approved = await post(approver.agent, `/api/admin/inventory/corrections/${corrId}/decision`, { decision: 'APPROVE', note: `${label} approved`, idempotencyKey: `p29-approve-${corrId}` }, approver.csrf, { 'X-Step-Up-Token': token });
      expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    }
    const tokenF1 = await stepUp(adminA1, 'INVENTORY_CORRECTION_EXECUTE', `correction:${corrF1}`, {});
    const tokenF2 = await stepUp(adminB, 'INVENTORY_CORRECTION_EXECUTE', `correction:${corrF2}`, {});
    const [execF1, execF2] = await Promise.all([
      post(adminA1.agent, `/api/admin/inventory/corrections/${corrF1}/execute`, { idempotencyKey: 'p29-exec-F1' }, adminA1.csrf, { 'X-Step-Up-Token': tokenF1 }),
      post(adminB.agent, `/api/admin/inventory/corrections/${corrF2}/execute`, { idempotencyKey: 'p29-exec-F2' }, adminB.csrf, { 'X-Step-Up-Token': tokenF2 }),
    ]);
    expect([execF1.status, execF2.status].sort(), JSON.stringify([execF1.body, execF2.body])).toEqual([200, 200]);
    expect(await stockOf(orderF)).toMatchObject({ on_hand: 180, reserved: 10 });
    expect((await pool.query('SELECT COUNT(*)::int AS n FROM inventory_correction_ledger WHERE correction_request_id IN ($1, $2)', [corrF1, corrF2])).rows[0].n).toBe(2);
    expect((await pool.query('SELECT COUNT(*)::int AS n FROM inventory_correction_requests WHERE id IN ($1, $2) AND executed_at IS NOT NULL', [corrF1, corrF2])).rows[0].n).toBe(2);
    // Both markers executed → anomaly resolved, order + SKU freeze released.
    const fState = await pool.query<{ risk_state: string; anomaly_status: string; freeze_status: string; sku_freeze_status: string; resolved_events: number }>(
      `SELECT o.risk_state,
              (SELECT status FROM finance_anomalies WHERE order_id = o.id LIMIT 1) AS anomaly_status,
              (SELECT status FROM order_risk_freezes WHERE order_id = o.id LIMIT 1) AS freeze_status,
              (SELECT status FROM inventory_sku_freezes WHERE sku_id = $2 LIMIT 1) AS sku_freeze_status,
              (SELECT COUNT(*)::int FROM order_fulfillment_events WHERE order_id = o.id AND event_type = 'DISPATCH_ANOMALY_RESOLVED') AS resolved_events
         FROM orders o WHERE o.id = $1`,
      [orderF.orderId, orderF.skuId]
    );
    expect(fState.rows[0]).toMatchObject({ risk_state: 'NORMAL', anomaly_status: 'RESOLVED', freeze_status: 'RELEASED', sku_freeze_status: 'RELEASED', resolved_events: 1 });
    // Dispatch after resolution succeeds: 180 - 10 = 170 on hand.
    const resumedF = await dispatchOrder(adminA1.agent, adminA1.csrf, orderF, 'p29-dispatch-F');
    expect(resumedF.status, JSON.stringify(resumedF.body)).toBe(201);
    expect(await stockOf(orderF)).toMatchObject({ on_hand: 170, reserved: 0 });

    // --- Concurrent corrections where the second violates stock invariants ---
    // reserved 50, on hand 100: two 30-unit write-offs each pass pre-checks at
    // report time (70 >= 50), but only one can execute (70-30 = 40 < 50).
    const orderG = await seedOrder({ salesId: sales.id, quantity: 10, onHand: 100, reserved: 50 });
    const gReport1 = await post(
      sales.agent,
      `/api/admin/fulfillment/orders/${orderG.orderId}/losses`,
      { anomalyType: 'DAMAGED', reason: 'write-off 1', estimatedLossCents: 30000, lines: [{ skuId: orderG.skuId, warehouseId: orderG.warehouseId, quantity: 30 }], idempotencyKey: 'p29-loss-G1' },
      sales.csrf
    );
    const gReport2 = await post(
      sales.agent,
      `/api/admin/fulfillment/orders/${orderG.orderId}/losses`,
      { anomalyType: 'DAMAGED', reason: 'write-off 2', estimatedLossCents: 30000, lines: [{ skuId: orderG.skuId, warehouseId: orderG.warehouseId, quantity: 30 }], idempotencyKey: 'p29-loss-G2' },
      sales.csrf
    );
    expect(gReport1.status, JSON.stringify(gReport1.body)).toBe(201);
    expect(gReport2.status, JSON.stringify(gReport2.body)).toBe(201);
    const corrG1 = gReport1.body.correction.id as string;
    const corrG2 = gReport2.body.correction.id as string;
    for (const corrId of [corrG1, corrG2]) {
      const token = await stepUp(adminA1, 'INVENTORY_CORRECTION_APPROVE', `correction:${corrId}`, { decision: 'APPROVE' });
      const approved = await post(adminA1.agent, `/api/admin/inventory/corrections/${corrId}/decision`, { decision: 'APPROVE', note: 'approved write-off', idempotencyKey: `p29-approve-${corrId}` }, adminA1.csrf, { 'X-Step-Up-Token': token });
      expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    }
    const tokenG1 = await stepUp(adminA1, 'INVENTORY_CORRECTION_EXECUTE', `correction:${corrG1}`, {});
    const tokenG2 = await stepUp(adminB, 'INVENTORY_CORRECTION_EXECUTE', `correction:${corrG2}`, {});
    const [execG1, execG2] = await Promise.all([
      post(adminA1.agent, `/api/admin/inventory/corrections/${corrG1}/execute`, { idempotencyKey: 'p29-exec-G1' }, adminA1.csrf, { 'X-Step-Up-Token': tokenG1 }),
      post(adminB.agent, `/api/admin/inventory/corrections/${corrG2}/execute`, { idempotencyKey: 'p29-exec-G2' }, adminB.csrf, { 'X-Step-Up-Token': tokenG2 }),
    ]);
    expect([execG1.status, execG2.status].sort()).toEqual([200, 409]);
    const failedExec = execG1.status === 409 ? execG1 : execG2;
    expect(failedExec.body.error.code).toBe('inventory_invariant_violation');
    const winnerId = execG1.status === 200 ? corrG1 : corrG2;
    const failedId = execG1.status === 409 ? corrG1 : corrG2;
    expect(await stockOf(orderG)).toMatchObject({ on_hand: 70, reserved: 50 });
    expect((await pool.query('SELECT COUNT(*)::int AS n FROM inventory_correction_ledger WHERE correction_request_id IN ($1, $2)', [corrG1, corrG2])).rows[0].n).toBe(1);
    // Safety: one correction executed, the other still pending → anomaly stays
    // OPEN, order/SKU stay frozen, and dispatch remains blocked.
    const gMid = await pool.query<{ risk_state: string; anomaly_status: string; freeze_status: string; sku_freeze_status: string }>(
      `SELECT o.risk_state,
              (SELECT status FROM finance_anomalies WHERE order_id = o.id LIMIT 1) AS anomaly_status,
              (SELECT status FROM order_risk_freezes WHERE order_id = o.id LIMIT 1) AS freeze_status,
              (SELECT status FROM inventory_sku_freezes WHERE sku_id = $2 LIMIT 1) AS sku_freeze_status
         FROM orders o WHERE o.id = $1`,
      [orderG.orderId, orderG.skuId]
    );
    expect(gMid.rows[0]).toMatchObject({ risk_state: 'FROZEN', anomaly_status: 'OPEN', freeze_status: 'ACTIVE', sku_freeze_status: 'ACTIVE' });
    const gBlocked = await dispatchOrder(adminA1.agent, adminA1.csrf, orderG, 'p29-dispatch-G-blocked');
    expect(gBlocked.status).toBe(409);
    expect(gBlocked.body.error.code).toBe('order_risk_frozen');
    expect((await pool.query('SELECT status, executed_at FROM inventory_correction_requests WHERE id = $1', [failedId])).rows[0]).toMatchObject({ status: 'APPROVED', executed_at: null });

    // Reject the unexecutable correction, then execute a viable 15-unit write-off
    // (70 → 55, still >= reserved 50): anomaly resolves and freezes release.
    const rejected = await post(adminA1.agent, `/api/admin/inventory/corrections/${failedId}/decision`, { decision: 'REJECT', note: 'viable quantity exceeded; split write-off', idempotencyKey: `p29-reject-${failedId}` }, adminA1.csrf);
    expect(rejected.status, JSON.stringify(rejected.body)).toBe(200);
    expect(rejected.body.correction.status).toBe('REJECTED');
    const gReport3 = await post(
      sales.agent,
      `/api/admin/fulfillment/orders/${orderG.orderId}/losses`,
      { anomalyType: 'DAMAGED', reason: 'remaining viable write-off', estimatedLossCents: 15000, lines: [{ skuId: orderG.skuId, warehouseId: orderG.warehouseId, quantity: 15 }], idempotencyKey: 'p29-loss-G3' },
      sales.csrf
    );
    expect(gReport3.status, JSON.stringify(gReport3.body)).toBe(201);
    const corrG3 = gReport3.body.correction.id as string;
    const gFinal = await approveAndExecute(adminA1, adminA1, corrG3, 'G3');
    expect(gFinal.executed.status, JSON.stringify(gFinal.executed.body)).toBe(200);
    expect(await stockOf(orderG)).toMatchObject({ on_hand: 55, reserved: 50 });
    const gDone = await pool.query<{ risk_state: string; anomaly_status: string; freeze_status: string; sku_freeze_status: string }>(
      `SELECT o.risk_state,
              (SELECT status FROM finance_anomalies WHERE order_id = o.id LIMIT 1) AS anomaly_status,
              (SELECT status FROM order_risk_freezes WHERE order_id = o.id LIMIT 1) AS freeze_status,
              (SELECT status FROM inventory_sku_freezes WHERE sku_id = $2 LIMIT 1) AS sku_freeze_status
         FROM orders o WHERE o.id = $1`,
      [orderG.orderId, orderG.skuId]
    );
    expect(gDone.rows[0]).toMatchObject({ risk_state: 'NORMAL', anomaly_status: 'RESOLVED', freeze_status: 'RELEASED', sku_freeze_status: 'RELEASED' });
    expect(winnerId).toBeTruthy();
    const gResumed = await dispatchOrder(adminA1.agent, adminA1.csrf, orderG, 'p29-dispatch-G');
    expect(gResumed.status, JSON.stringify(gResumed.body)).toBe(201);
    expect(await stockOf(orderG)).toMatchObject({ on_hand: 45, reserved: 40 });
  });
});
