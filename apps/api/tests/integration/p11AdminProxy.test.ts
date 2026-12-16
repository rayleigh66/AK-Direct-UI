import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Express } from 'express';
import pg from 'pg';
import request, { type Response as SupertestResponse } from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { hashPassword } from '../../src/auth/password.js';
import type { AuthConfig } from '../../src/auth/types.js';
import { createPool } from '../../src/db/pool.js';
import { checkReadiness } from '../../src/db/readiness.js';
import { runMigrations } from '../../src/db/migrate.js';
import { assertSafeTestDatabase } from '../support/testDatabaseSafety.js';
import {
  TEST_SECURITY_KEY,
  ensureInternalMfaEnrollment,
  prepareInternalSecondFactor,
} from '../support/internalMfa.js';

/**
 * P11 privileged administrator proxy operations (R02-Q08): real endpoints on
 * `/api/admin/orders/:id/{plans,confirm,extension-requests,release-requests}`,
 * `orders.operate_on_behalf` + one-time `ORDER_OPERATE_ON_BEHALF` step-up +
 * mandatory reason, real actor/on-behalf audit, no customer acceptance, and no
 * bypass of price floor / BELOW_FLOOR / acceptance / inventory / status rules.
 */

const { Client, Pool } = pg;
const safeDatabase = process.env.TEST_DATABASE_URL
  ? assertSafeTestDatabase(process.env.TEST_DATABASE_URL)
  : null;
const describeDb = safeDatabase ? describe : describe.skip;
const databaseUrl = () => safeDatabase!.databaseUrl;

const PASSWORD = 'TestPass123!Strong';
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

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
interface Actor {
  id: string;
  username: string;
  agent: TestAgent;
  csrf: string;
}

const ADMIN_EMAIL = 'p11proxy.admin@example.test';
const MANAGER_EMAIL = 'p11proxy.manager@example.test';
const SALES1_EMAIL = 'p11proxy.sales1@example.test';
const SALES2_EMAIL = 'p11proxy.sales2@example.test';

let pool: Pool;
let app: Express;
let mediaRoot = '';
let admin: Actor;
let manager: Actor;
let sales1: Actor;
let sales2: Actor;
let customer: Actor & { userId: string };
let companyId = '';
let warehouseId = '';
let productCounter = 0;

async function resetSchema(): Promise<void> {
  const client = new Client({ connectionString: databaseUrl() });
  await client.connect();
  await client.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await client.end();
}

async function createInternal(name: string, email: string, roles: string[]): Promise<string> {
  const id = randomUUID();
  await pool.query(
    `INSERT INTO internal_users
      (id, name, email, password_hash, must_change_password, status, created_at, updated_at)
     VALUES ($1, $2, $3, $4, false, 'active', now(), now())`,
    [id, name, email.toLowerCase(), await hashPassword(PASSWORD)]
  );
  for (const role of roles) {
    await pool.query('INSERT INTO internal_user_roles (internal_user_id, role_id) VALUES ($1, $2)', [id, role]);
  }
  await ensureInternalMfaEnrollment(pool, id, email.toLowerCase());
  return id;
}

async function csrfFor(agent: TestAgent): Promise<string> {
  const response = await agent.get('/api/auth/csrf');
  expect(response.status).toBe(200);
  return response.body.csrfToken as string;
}

async function loginInternal(email: string, id: string): Promise<Actor> {
  const agent = request.agent(app);
  const csrf = await csrfFor(agent);
  const totpCode = await prepareInternalSecondFactor(pool, email);
  const response = await agent
    .post('/api/auth/login')
    .set('X-CSRF-Token', csrf)
    .send({ username: email, password: PASSWORD, totpCode });
  expect(response.status, JSON.stringify(response.body)).toBe(200);
  return { id, username: email, agent, csrf };
}

async function loginCustomer(username: string, userId: string): Promise<Actor & { userId: string }> {
  const agent = request.agent(app);
  const csrf = await csrfFor(agent);
  const response = await agent
    .post('/api/auth/login')
    .set('X-CSRF-Token', csrf)
    .send({ username, password: PASSWORD });
  expect(response.status, JSON.stringify(response.body)).toBe(200);
  return { id: userId, userId, username, agent, csrf };
}

function post(actor: Actor, pathName: string, body: unknown, headers: Record<string, string> = {}) {
  let req = actor.agent.post(pathName).set('X-CSRF-Token', actor.csrf);
  for (const [key, value] of Object.entries(headers)) req = req.set(key, value);
  return req.send(body as object);
}
function put(actor: Actor, pathName: string, body: unknown) {
  return actor.agent.put(pathName).set('X-CSRF-Token', actor.csrf).send(body as object);
}

async function createCompany(): Promise<{ companyId: string; userId: string; username: string }> {
  const id = randomUUID();
  const userId = randomUUID();
  const username = 'AK900101A';
  await pool.query(
    `INSERT INTO customer_companies
      (id, customer_code, short_name, country_alpha3, assigned_sales_user_id, status,
       created_at, updated_at)
     VALUES ($1, 'C000911', 'Proxy Customer', 'USA', $2, 'active', now(), now())`,
    [id, sales1.id]
  );
  await pool.query(
    `INSERT INTO customer_users
      (id, company_id, username, account_letter, password_hash, must_change_password, status)
     VALUES ($1, $2, $3, 'A', $4, false, 'active')`,
    [userId, id, username, await hashPassword(PASSWORD)]
  );
  await pool.query(
    `INSERT INTO brand_grants (company_id, brand_id) VALUES ($1, 'brand-aoking') ON CONFLICT DO NOTHING`,
    [id]
  );
  return { companyId: id, userId, username };
}

async function createPublishedProduct(priceCents: number, onHand = 1000): Promise<{
  productId: string;
  skuId: string;
  skuCode: string;
}> {
  productCounter += 1;
  const productCode = `P11P-${String(productCounter).padStart(4, '0')}`;
  const skuCode = `${productCode}-BLK`;
  const product = await post(admin, '/api/admin/catalog/products', {
    brandId: 'brand-aoking',
    productCode,
    title: `代操作测试商品 ${productCounter}`,
    titleEn: `Proxy Test Product ${productCounter}`,
    descriptionEn: 'P11 proxy test product',
    category: 'Business Backpacks',
    material: 'Polyester',
    capacityOrSize: '20L',
  });
  expect(product.status, JSON.stringify(product.body)).toBe(201);
  const productId = product.body.product.id as string;
  const image = await admin.agent
    .post(`/api/admin/catalog/products/${productId}/images`)
    .set('X-CSRF-Token', admin.csrf)
    .set('Content-Type', 'image/png')
    .send(PNG);
  expect(image.status).toBe(201);
  const sku = await post(admin, `/api/admin/catalog/products/${productId}/skus`, {
    skuCode,
    colorName: '哑光黑',
    colorNameEn: 'Matte Black',
    colorHex: '#1c1c1e',
    basePriceCents: priceCents,
    imageId: image.body.image.id,
    initialInventory: { warehouseId, onHand, unsellable: 0 },
  });
  expect(sku.status, JSON.stringify(sku.body)).toBe(201);
  const published = await post(admin, `/api/admin/catalog/products/${productId}/publish`, {});
  expect(published.status, JSON.stringify(published.body)).toBe(200);
  return { productId, skuId: sku.body.sku.id, skuCode };
}

async function addToCart(skuId: string, quantity: number): Promise<SupertestResponse> {
  const cart = await customer.agent.get('/api/cart');
  return put(customer, `/api/cart/items/${skuId}`, { quantity, expectedRevision: cart.body.cart.revision });
}

async function submitOrder(): Promise<Record<string, any>> {
  const cart = await customer.agent.get('/api/cart');
  const response = await post(customer, '/api/orders', {
    idempotencyKey: randomUUID(),
    expectedCartRevision: cart.body.cart.revision,
    shippingMethod: 'Sea',
    destinationCountryAlpha3: 'USA',
    expectedShipDate: '2027-02-01',
    shippingRequirements: 'Standard export master cartons with pallet stretch wrap.',
  });
  expect(response.status, JSON.stringify(response.body)).toBe(201);
  return response.body.order;
}

async function adminOrder(orderId: string): Promise<Record<string, any>> {
  const response = await admin.agent.get(`/api/admin/orders/${orderId}`);
  expect(response.status, JSON.stringify(response.body)).toBe(200);
  return response.body.order;
}

async function issueStepUp(actor: Actor, email: string, action: string, target: string, params: unknown): Promise<string> {
  const totpCode = await prepareInternalSecondFactor(pool, email);
  const response = await post(actor, '/api/auth/step-up', { action, target, params, password: PASSWORD, totpCode });
  expect(response.status, JSON.stringify(response.body)).toBe(200);
  return response.body.stepUpToken as string;
}

/** Issues an ORDER_OPERATE_ON_BEHALF step-up for `params` and posts `body`. */
async function proxyPost(
  actor: Actor,
  email: string,
  pathName: string,
  body: Record<string, unknown>,
  options: {
    orderId: string;
    stepUp?: boolean;
    token?: string;
    targetOverride?: string;
    paramsOverride?: unknown;
    actionOverride?: string;
  }
): Promise<SupertestResponse> {
  let token = options.token;
  if (options.stepUp !== false && !token) {
    token = await issueStepUp(
      actor,
      email,
      options.actionOverride ?? 'ORDER_OPERATE_ON_BEHALF',
      options.targetOverride ?? `order:${options.orderId}`,
      options.paramsOverride ?? body
    );
  }
  return post(actor, pathName, body, token ? { 'X-Step-Up-Token': token } : {});
}

async function customerAccept(orderId: string): Promise<SupertestResponse> {
  const order = (await customer.agent.get(`/api/orders/${orderId}`)).body.order;
  return post(customer, `/api/orders/${orderId}/plan-decision`, {
    expectedRevision: order.revision,
    expectedPlanVersion: order.currentPlan.version,
    planDigest: order.currentPlan.planDigest,
    outcome: 'ACCEPTED',
    idempotencyKey: randomUUID(),
  });
}

async function customerAcceptOk(orderId: string): Promise<Record<string, any>> {
  const response = await customerAccept(orderId);
  expect(response.status, JSON.stringify(response.body)).toBe(200);
  return response.body.order;
}

async function setFloor(skuId: string, floorPriceCents: number): Promise<void> {
  const params = { floorPriceCents };
  const token = await issueStepUp(admin, ADMIN_EMAIL, 'FLOOR_PRICE_CHANGE', `sku:${skuId}`, params);
  const response = await putWithHeader(
    admin,
    `/api/admin/pricing/skus/${skuId}/floor-price`,
    { ...params, reason: 'p11 proxy floor' },
    token
  );
  expect(response.status, JSON.stringify(response.body)).toBe(200);
}

async function putWithHeader(actor: Actor, pathName: string, body: unknown, token: string) {
  return actor.agent
    .put(pathName)
    .set('X-CSRF-Token', actor.csrf)
    .set('X-Step-Up-Token', token)
    .send(body as object);
}

async function decideBelowFloor(approvalId: string, expectedPlanVersion: number, note: string): Promise<SupertestResponse> {
  const approval = await pool.query<{ order_id: string }>(
    'SELECT order_id FROM order_price_approvals WHERE id = $1',
    [approvalId]
  );
  const orderId = approval.rows[0]!.order_id;
  const params = {
    operation: 'BELOW_FLOOR_DECISION',
    approvalId,
    decision: 'APPROVED',
    note,
    expectedPlanVersion,
  };
  const token = await issueStepUp(admin, ADMIN_EMAIL, 'FLOOR_EXCEPTION_APPROVE', `order:${orderId}`, params);
  return post(
    admin,
    `/api/admin/order-approvals/price/${approvalId}/decision`,
    { decision: 'APPROVED', note, expectedPlanVersion, idempotencyKey: randomUUID() },
    { 'X-Step-Up-Token': token }
  );
}

async function reserveCount(orderId: string): Promise<number> {
  const result = await pool.query<{ count: number }>(
    'SELECT count(*)::int AS count FROM order_reservations WHERE order_id = $1',
    [orderId]
  );
  return result.rows[0]!.count;
}

describeDb('P11 privileged administrator proxy operations', () => {
  beforeAll(async () => {
    if (!safeDatabase) return;
    await resetSchema();
    await runMigrations(databaseUrl());
    pool = createPool(databaseUrl());
    mediaRoot = await mkdtemp(path.join(tmpdir(), 'aoking-p11proxy-media-'));
    app = createApp({ checkReadiness: () => checkReadiness(pool), auth: { pool, config }, mediaRoot });

    const adminId = await createInternal('Proxy Admin', ADMIN_EMAIL, ['admin']);
    const managerId = await createInternal('Proxy Manager', MANAGER_EMAIL, ['business_admin']);
    const sales1Id = await createInternal('Proxy Sales One', SALES1_EMAIL, ['sales']);
    const sales2Id = await createInternal('Proxy Sales Two', SALES2_EMAIL, ['sales']);
    admin = await loginInternal(ADMIN_EMAIL, adminId);
    manager = await loginInternal(MANAGER_EMAIL, managerId);
    sales1 = await loginInternal(SALES1_EMAIL, sales1Id);
    sales2 = await loginInternal(SALES2_EMAIL, sales2Id);

    const company = await createCompany();
    companyId = company.companyId;
    customer = await loginCustomer(company.username, company.userId);

    const warehouse = await post(admin, '/api/admin/warehouses', {
      code: 'WH-P11P',
      name: '代操作仓',
      nameEn: 'Proxy Warehouse',
    });
    expect(warehouse.status).toBe(201);
    warehouseId = warehouse.body.warehouse.id;

    const grant = await post(admin, `/api/admin/companies/${companyId}/buyer-authorizations`, {
      customerUserId: customer.userId,
      idempotencyKey: randomUUID(),
    });
    expect(grant.status, JSON.stringify(grant.body)).toBe(201);
  }, 120_000);

  afterAll(async () => {
    if (!safeDatabase) return;
    await pool.end();
    await rm(mediaRoot, { recursive: true, force: true });
    await resetSchema();
  }, 30_000);

  it('runs proxy plan save and confirmation with reason, step-up, privileged audit, on-behalf history and no buyer acceptance', async () => {
    const item = await createPublishedProduct(12_000);
    const added = await addToCart(item.skuId, 10);
    expect(added.status, JSON.stringify(added.body)).toBe(200);
    const order = await submitOrder();
    expect(order.status).toBe('PENDING_CONFIRMATION');

    const planBody = {
      expectedRevision: order.revision,
      expectedPlanVersion: 0,
      lines: [{ skuId: item.skuId, quantity: 10, unitPriceCents: 12_000 }],
      idempotencyKey: randomUUID(),
      reason: 'Customer called; assigned salesperson unavailable',
    };
    const planPath = `/api/admin/orders/${order.id}/plans`;

    // Permission: manager and salesperson cannot use the proxy route.
    const managerAttempt = await post(manager, planPath, planBody);
    expect(managerAttempt.status).toBe(403);
    expect(managerAttempt.body.error.code).toBe('forbidden');
    const salesAttempt = await post(sales1, planPath, planBody);
    expect(salesAttempt.status).toBe(403);
    const sales2Attempt = await post(sales2, planPath, planBody);
    expect(sales2Attempt.status).toBe(403);

    // Reason is mandatory (even before step-up).
    const noReason = await post(admin, planPath, { ...planBody, reason: '' });
    expect(noReason.status).toBe(400);
    expect(noReason.body.error.code).toBe('reason_required');

    // No step-up token => 403 step_up_required.
    const noStep = await proxyPost(admin, ADMIN_EMAIL, planPath, planBody, {
      orderId: order.id,
      stepUp: false,
    });
    expect(noStep.status).toBe(403);
    expect(noStep.body.error.code).toBe('step_up_required');

    // Token bound to another target or another payload is rejected.
    const wrongTarget = await proxyPost(admin, ADMIN_EMAIL, planPath, planBody, {
      orderId: order.id,
      targetOverride: `order:${randomUUID()}`,
    });
    expect(wrongTarget.status).toBe(403);
    expect(wrongTarget.body.error.code).toBe('step_up_required');
    const wrongParams = await proxyPost(admin, ADMIN_EMAIL, planPath, planBody, {
      orderId: order.id,
      paramsOverride: { ...planBody, reason: 'a different reason' },
    });
    expect(wrongParams.status).toBe(403);
    expect(wrongParams.body.error.code).toBe('step_up_required');

    // Correct reason + step-up (params = body without stepUpToken).
    const saved = await proxyPost(admin, ADMIN_EMAIL, planPath, planBody, { orderId: order.id });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body.plan).toMatchObject({ version: 1, status: 'SUBMITTED', requiresPriceApproval: false });
    expect(saved.body.proxy).toEqual({
      operatorUserId: admin.id,
      operatorLabel: ADMIN_EMAIL,
      onBehalfOfUserId: sales1.id,
      onBehalfOfLabel: SALES1_EMAIL,
      reason: planBody.reason,
      privileged: true,
    });
    // The plan records the real actor (admin), never the proxied salesperson.
    expect(saved.body.plan.createdByLabel).toBe(ADMIN_EMAIL);

    // Privileged audit row: real actor + on_behalf_of + reason + challenge.
    const audit = await pool.query(
      `SELECT actor_id, actor_label, actor_role, privileged, on_behalf_of_user_id,
              reason, step_up_challenge_id, session_id, details
         FROM audit_logs WHERE action = 'SAVE_ORDER_PLAN' AND target_id = $1`,
      [order.id]
    );
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0]).toMatchObject({
      actor_id: admin.id,
      actor_label: ADMIN_EMAIL,
      actor_role: 'admin',
      privileged: true,
      on_behalf_of_user_id: sales1.id,
      reason: planBody.reason,
    });
    expect(audit.rows[0]!.step_up_challenge_id).toBeTruthy();
    expect(audit.rows[0]!.session_id).toBeTruthy();
    // Audit details pass through the shared privacy redactor: email labels are
    // masked, while the ids, on-behalf id and reason remain authoritative; the
    // human labels stay visible on the order history below.
    expect(audit.rows[0]!.details).toMatchObject({
      proxy: true,
      privileged: true,
      operatorUserId: admin.id,
      onBehalfOfUserId: sales1.id,
      onBehalfOfLabel: '[REDACTED_EMAIL]',
    });

    // Order history carries the real actor + proxy details; DTO exposes it.
    const afterPlan = await adminOrder(order.id);
    expect(afterPlan.submittedByUsername).not.toBe(ADMIN_EMAIL);
    const planEvent = afterPlan.history.find((event: { eventType: string }) => event.eventType === 'PLAN_SUBMITTED');
    expect(planEvent).toMatchObject({
      actorType: 'internal',
      actorLabel: ADMIN_EMAIL,
      details: {
        proxy: true,
        privileged: true,
        operatorUserId: admin.id,
        operatorLabel: ADMIN_EMAIL,
        onBehalfOfUserId: sales1.id,
        onBehalfOfLabel: SALES1_EMAIL,
        reason: planBody.reason,
      },
    });
    expect(planEvent.details.stepUpChallengeId).toBeTruthy();
    expect(afterPlan.lastPrivilegedOperation).toMatchObject({
      eventType: 'PLAN_SUBMITTED',
      actorId: admin.id,
      actorLabel: ADMIN_EMAIL,
      onBehalfOfUserId: sales1.id,
      onBehalfOfLabel: SALES1_EMAIL,
      reason: planBody.reason,
    });

    // Idempotent retry with the same body/key replays without consuming a new
    // token or creating another plan version.
    const replay = await proxyPost(admin, ADMIN_EMAIL, planPath, planBody, {
      orderId: order.id,
      token: 'replay-does-not-need-token',
    });
    expect(replay.status).toBe(200);
    expect(replay.body.plan.version).toBe(1);
    expect((await adminOrder(order.id)).revision).toBe(saved.body.order.revision);

    // Admin can NEVER accept (or reject) a plan on the buyer's behalf.
    const acceptBody = {
      expectedRevision: saved.body.order.revision,
      expectedPlanVersion: 1,
      planDigest: saved.body.plan.planDigest,
      outcome: 'ACCEPTED',
      idempotencyKey: randomUUID(),
      reason: 'admin tries to accept',
    };
    for (const forbiddenPath of [
      `/api/admin/orders/${order.id}/plan-decision`,
      `/api/admin/orders/${order.id}/accept`,
    ]) {
      const denied = await post(admin, forbiddenPath, acceptBody);
      expect(denied.status, `${forbiddenPath}: ${JSON.stringify(denied.body)}`).toBe(403);
      expect(denied.body.error.code).toBe('customer_only_action');
    }
    const deniedAudit = await pool.query(
      "SELECT action, target_id FROM audit_logs WHERE action = 'PROXY_CUSTOMER_ACCEPTANCE_DENIED' AND target_id = $1",
      [order.id]
    );
    expect(deniedAudit.rows.length).toBe(2);
    // The plan is still awaiting the buyer's acceptance.
    const stillPending = await adminOrder(order.id);
    expect(stillPending.currentPlan.status).toBe('SUBMITTED');
    expect(stillPending.currentPlan.acceptance).toBeNull();
    expect(stillPending.status).toBe('PENDING_CONFIRMATION');

    // Customer acceptance is still the only path to ACCEPTED.
    const accepted = await customerAcceptOk(order.id);
    expect(accepted.currentPlan.status).toBe('ACCEPTED');
    // Customer history omits actor metadata; the internal view records the
    // buyer as the real actor of the acceptance (never the admin proxy).
    const acceptedInternal = await adminOrder(order.id);
    const acceptEvent = acceptedInternal.history.find(
      (event: { eventType: string }) => event.eventType === 'PLAN_ACCEPTED'
    );
    expect(acceptEvent.actorType).toBe('customer');
    expect(acceptEvent.actorLabel).toBe(customer.username);

    // Proxy confirmation: reason + step-up required; consumes and audits.
    const confirmBody = {
      expectedRevision: accepted.revision,
      expectedPlanVersion: 1,
      planDigest: accepted.currentPlan.planDigest,
      acceptanceId: accepted.currentPlan.acceptance.id,
      allocations: [{ skuId: item.skuId, warehouseId, quantity: 10 }],
      idempotencyKey: randomUUID(),
      reason: 'Salesperson on leave; admin completes confirmation',
    };
    const confirmPath = `/api/admin/orders/${order.id}/confirm`;
    const confirmNoStep = await proxyPost(admin, ADMIN_EMAIL, confirmPath, confirmBody, {
      orderId: order.id,
      stepUp: false,
    });
    expect(confirmNoStep.status).toBe(403);
    expect(confirmNoStep.body.error.code).toBe('step_up_required');

    const confirmed = await proxyPost(admin, ADMIN_EMAIL, confirmPath, confirmBody, { orderId: order.id });
    expect(confirmed.status, JSON.stringify(confirmed.body)).toBe(200);
    expect(confirmed.body.order.status).toBe('CONFIRMED');
    expect(confirmed.body.order.confirmation.reservation.lines[0]).toMatchObject({
      skuId: item.skuId,
      warehouseId,
      quantity: 10,
      unitPriceCents: 12_000,
    });
    expect(confirmed.body.proxy).toMatchObject({
      operatorUserId: admin.id,
      operatorLabel: ADMIN_EMAIL,
      onBehalfOfUserId: sales1.id,
      onBehalfOfLabel: SALES1_EMAIL,
      reason: confirmBody.reason,
      privileged: true,
    });
    const confirmAudit = await pool.query(
      `SELECT actor_id, privileged, on_behalf_of_user_id, reason, step_up_challenge_id
         FROM audit_logs WHERE action = 'CONFIRM_ORDER' AND target_id = $1`,
      [order.id]
    );
    expect(confirmAudit.rows).toHaveLength(1);
    expect(confirmAudit.rows[0]).toMatchObject({
      actor_id: admin.id,
      privileged: true,
      on_behalf_of_user_id: sales1.id,
      reason: confirmBody.reason,
    });
    expect(confirmAudit.rows[0]!.step_up_challenge_id).toBeTruthy();
    const afterConfirm = await adminOrder(order.id);
    expect(afterConfirm.lastPrivilegedOperation).toMatchObject({
      eventType: 'CONFIRMED',
      actorId: admin.id,
      onBehalfOfUserId: sales1.id,
      onBehalfOfLabel: SALES1_EMAIL,
      reason: confirmBody.reason,
    });
    const confirmEvent = afterConfirm.history.find((event: { eventType: string }) => event.eventType === 'CONFIRMED');
    expect(confirmEvent.details).toMatchObject({
      proxy: true,
      privileged: true,
      onBehalfOfUserId: sales1.id,
      reason: confirmBody.reason,
    });
    // Customer DTO remains free of internal proxy fields.
    const customerView = (await customer.agent.get(`/api/orders/${order.id}`)).body.order;
    expect(customerView.status).toBe('CONFIRMED');
    expect(customerView).not.toHaveProperty('lastPrivilegedOperation');
    expect(JSON.stringify(customerView)).not.toContain('onBehalfOfUserId');
    expect(JSON.stringify(customerView)).not.toContain('stepUpChallengeId');
  }, 240_000);

  it('cannot bypass floor/BELOW_FLOOR approval, acceptance, inventory or status rules through the proxy', async () => {
    // --- BELOW_FLOOR loop through the proxy ---
    const item = await createPublishedProduct(12_000);
    await setFloor(item.skuId, 9_000);
    const added = await addToCart(item.skuId, 10);
    expect(added.status).toBe(200);
    const order = await submitOrder();
    // Floor configured => v1_engine, reference is the base price (12000 >= 9000).
    expect(order.pricingMode).toBe('v1_engine');
    expect(order.lines[0]).toMatchObject({ referenceUnitPriceCents: 12_000, priceSource: 'base_price' });

    // Admin proxy saves a manual below-floor price: BELOW_FLOOR approval required.
    const planBody = {
      expectedRevision: order.revision,
      expectedPlanVersion: 0,
      lines: [{ skuId: item.skuId, quantity: 10, unitPriceCents: 8_000 }],
      idempotencyKey: randomUUID(),
      reason: 'Customer negotiated launch price; admin enters on behalf',
    };
    const planPath = `/api/admin/orders/${order.id}/plans`;
    const saved = await proxyPost(admin, ADMIN_EMAIL, planPath, planBody, { orderId: order.id });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body.plan).toMatchObject({ requiresPriceApproval: true, belowFloor: true });
    expect(saved.body.plan.priceApproval).toMatchObject({
      status: 'PENDING',
      kind: 'BELOW_FLOOR',
      belowFloorSkuIds: [item.skuId],
      requestedByLabel: ADMIN_EMAIL,
    });
    const approvalId = saved.body.plan.priceApproval.id as string;

    // Buyer cannot accept while the below-floor approval is pending.
    const acceptPending = await customerAccept(order.id);
    expect(acceptPending.status).toBe(409);
    expect(acceptPending.body.error.code).toBe('price_approval_pending');
    // Proxy cannot confirm an unaccepted plan (acceptance cannot be bypassed).
    const confirmBeforeAccept = await proxyPost(
      admin,
      ADMIN_EMAIL,
      `/api/admin/orders/${order.id}/confirm`,
      {
        expectedRevision: saved.body.order.revision,
        expectedPlanVersion: 1,
        planDigest: saved.body.plan.planDigest,
        acceptanceId: randomUUID(),
        allocations: [{ skuId: item.skuId, warehouseId, quantity: 10 }],
        idempotencyKey: randomUUID(),
        reason: 'try to confirm without buyer acceptance',
      },
      { orderId: order.id }
    );
    expect(confirmBeforeAccept.status).toBe(409);
    expect(['plan_not_accepted', 'acceptance_invalid']).toContain(confirmBeforeAccept.body.error.code);
    expect(await reserveCount(order.id)).toBe(0);

    // Manager cannot approve a BELOW_FLOOR approval; admin needs step-up.
    const managerDecision = await post(
      manager,
      `/api/admin/order-approvals/price/${approvalId}/decision`,
      { decision: 'APPROVED', note: 'manager tries', expectedPlanVersion: 1, idempotencyKey: randomUUID() }
    );
    expect(managerDecision.status).toBe(403);
    const noStepDecision = await post(
      admin,
      `/api/admin/order-approvals/price/${approvalId}/decision`,
      { decision: 'APPROVED', note: 'ok', expectedPlanVersion: 1, idempotencyKey: randomUUID() }
    );
    expect(noStepDecision.status).toBe(403);
    expect(noStepDecision.body.error.code).toBe('step_up_required');

    const approved = await decideBelowFloor(approvalId, 1, 'below-floor approved for launch');
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    expect(approved.body.approval).toMatchObject({ status: 'APPROVED', kind: 'BELOW_FLOOR' });

    const acceptedAfterApproval = await customerAcceptOk(order.id);
    const confirmed = await proxyPost(
      admin,
      ADMIN_EMAIL,
      `/api/admin/orders/${order.id}/confirm`,
      {
        expectedRevision: acceptedAfterApproval.revision,
        expectedPlanVersion: 1,
        planDigest: acceptedAfterApproval.currentPlan.planDigest,
        acceptanceId: acceptedAfterApproval.currentPlan.acceptance.id,
        allocations: [{ skuId: item.skuId, warehouseId, quantity: 10 }],
        idempotencyKey: randomUUID(),
        reason: 'confirm below-floor approved plan on behalf',
      },
      { orderId: order.id }
    );
    expect(confirmed.status, JSON.stringify(confirmed.body)).toBe(200);
    expect(confirmed.body.order.status).toBe('CONFIRMED');
    expect(confirmed.body.order.confirmation.finalLines[0]).toMatchObject({
      unitPriceCents: 8_000,
      belowFloor: true,
      floorPriceCents: 9_000,
      priceSource: 'manual_override',
    });
    expect(Number(confirmed.body.order.finalTotalCents)).toBe(80_000);

    // Proxy plan/extension on an already confirmed order is a status conflict.
    const planOnConfirmed = await proxyPost(
      admin,
      ADMIN_EMAIL,
      planPath,
      {
        expectedRevision: confirmed.body.order.revision,
        expectedPlanVersion: 1,
        lines: [{ skuId: item.skuId, quantity: 10, unitPriceCents: 12_000 }],
        idempotencyKey: randomUUID(),
        reason: 'try to replace plan after confirmation',
      },
      { orderId: order.id }
    );
    expect(planOnConfirmed.status).toBe(409);
    expect(planOnConfirmed.body.error.code).toBe('order_status_conflict');

    // --- Proxy cannot bypass inventory ---
    const item2 = await createPublishedProduct(12_000);
    const added2 = await addToCart(item2.skuId, 10);
    expect(added2.status).toBe(200);
    const order2 = await submitOrder();
    const plan2 = await proxyPost(
      admin,
      ADMIN_EMAIL,
      `/api/admin/orders/${order2.id}/plans`,
      {
        expectedRevision: order2.revision,
        expectedPlanVersion: 0,
        lines: [{ skuId: item2.skuId, quantity: 10, unitPriceCents: 12_000 }],
        idempotencyKey: randomUUID(),
        reason: 'proxy plan for stock test',
      },
      { orderId: order2.id }
    );
    expect(plan2.status, JSON.stringify(plan2.body)).toBe(200);
    const accepted2 = await customerAcceptOk(order2.id);
    // Stock disappears after acceptance: confirmation must fail, with no reservation.
    await pool.query('UPDATE inventory_balances SET on_hand = 0 WHERE sku_id = $1 AND warehouse_id = $2', [
      item2.skuId,
      warehouseId,
    ]);
    const outOfStock = await proxyPost(
      admin,
      ADMIN_EMAIL,
      `/api/admin/orders/${order2.id}/confirm`,
      {
        expectedRevision: accepted2.revision,
        expectedPlanVersion: 1,
        planDigest: accepted2.currentPlan.planDigest,
        acceptanceId: accepted2.currentPlan.acceptance.id,
        allocations: [{ skuId: item2.skuId, warehouseId, quantity: 10 }],
        idempotencyKey: randomUUID(),
        reason: 'proxy confirm against depleted stock',
      },
      { orderId: order2.id }
    );
    expect(outOfStock.status, JSON.stringify(outOfStock.body)).toBe(409);
    expect(outOfStock.body.error.code).toBe('insufficient_stock');
    expect(await reserveCount(order2.id)).toBe(0);
    expect((await adminOrder(order2.id)).status).toBe('PENDING_CONFIRMATION');
  }, 300_000);

  it('proxies extension and release requests on behalf of the CURRENT owner after reassignment, with audit and approval', async () => {
    // Build and confirm an order as sales1.
    const item = await createPublishedProduct(12_000);
    const added = await addToCart(item.skuId, 10);
    expect(added.status).toBe(200);
    const order = await submitOrder();
    const plan = await proxyPost(
      admin,
      ADMIN_EMAIL,
      `/api/admin/orders/${order.id}/plans`,
      {
        expectedRevision: order.revision,
        expectedPlanVersion: 0,
        lines: [{ skuId: item.skuId, quantity: 10, unitPriceCents: 12_000 }],
        idempotencyKey: randomUUID(),
        reason: 'proxy plan for extension/release test',
      },
      { orderId: order.id }
    );
    expect(plan.status, JSON.stringify(plan.body)).toBe(200);
    const accepted = await customerAcceptOk(order.id);
    const confirmed = await proxyPost(
      admin,
      ADMIN_EMAIL,
      `/api/admin/orders/${order.id}/confirm`,
      {
        expectedRevision: accepted.revision,
        expectedPlanVersion: 1,
        planDigest: accepted.currentPlan.planDigest,
        acceptanceId: accepted.currentPlan.acceptance.id,
        allocations: [{ skuId: item.skuId, warehouseId, quantity: 10 }],
        idempotencyKey: randomUUID(),
        reason: 'proxy confirm for extension/release test',
      },
      { orderId: order.id }
    );
    expect(confirmed.status, JSON.stringify(confirmed.body)).toBe(200);
    const reservationVersion = confirmed.body.order.confirmation.reservation.version as number;

    // Reassign the company to sales2: proxy on_behalf_of must follow the CURRENT owner.
    await pool.query('UPDATE customer_companies SET assigned_sales_user_id = $2 WHERE id = $1', [
      companyId,
      sales2.id,
    ]);
    const beforeExtension = await adminOrder(order.id);
    expect(beforeExtension.currentAssignedSalesUserId).toBe(sales2.id);

    const extensionBody = {
      expectedRevision: beforeExtension.revision,
      expectedReservationVersion: reservationVersion,
      additionalHours: 6,
      reason: 'Customer asked for six more hours; sales2 unreachable',
      idempotencyKey: randomUUID(),
    };
    const extensionPath = `/api/admin/orders/${order.id}/extension-requests`;
    const extension = await proxyPost(admin, ADMIN_EMAIL, extensionPath, extensionBody, { orderId: order.id });
    expect(extension.status, JSON.stringify(extension.body)).toBe(201);
    expect(extension.body.request).toMatchObject({
      requestedByLabel: ADMIN_EMAIL,
      additionalHours: 6,
      status: 'PENDING',
    });
    expect(extension.body.proxy).toMatchObject({
      operatorUserId: admin.id,
      onBehalfOfUserId: sales2.id,
      onBehalfOfLabel: SALES2_EMAIL,
      reason: extensionBody.reason,
      privileged: true,
    });
    const extensionAudit = await pool.query(
      `SELECT actor_id, actor_role, privileged, on_behalf_of_user_id, reason, step_up_challenge_id
         FROM audit_logs WHERE action = 'REQUEST_RESERVATION_EXTENSION' AND target_id = $1`,
      [order.id]
    );
    expect(extensionAudit.rows).toHaveLength(1);
    expect(extensionAudit.rows[0]).toMatchObject({
      actor_id: admin.id,
      actor_role: 'admin',
      privileged: true,
      on_behalf_of_user_id: sales2.id,
      reason: extensionBody.reason,
    });
    expect(extensionAudit.rows[0]!.step_up_challenge_id).toBeTruthy();

    // Manager (orders.approve_extension) approves the proxy request.
    const extensionDecision = await post(
      manager,
      `/api/admin/order-approvals/extension/${extension.body.request.id}/decision`,
      {
        decision: 'APPROVED',
        note: 'six hours granted',
        expectedReservationVersion: reservationVersion,
        idempotencyKey: randomUUID(),
      }
    );
    expect(extensionDecision.status, JSON.stringify(extensionDecision.body)).toBe(200);
    const afterExtension = await adminOrder(order.id);
    expect(afterExtension.confirmation.reservation.totalExtensionHours).toBe(6);
    const extendedVersion = afterExtension.confirmation.reservation.version as number;

    // Proxy release request (verified unpaid + not shipped) then approval.
    const releaseBody = {
      expectedRevision: afterExtension.revision,
      expectedReservationVersion: extendedVersion,
      reason: 'Customer cancelled the balance; verified unpaid and unshipped',
      paymentVerification: 'unpaid',
      shipmentVerification: 'not_shipped',
      verificationNote: 'Checked with warehouse: nothing packed or shipped',
      idempotencyKey: randomUUID(),
    };
    const releasePath = `/api/admin/orders/${order.id}/release-requests`;
    const release = await proxyPost(admin, ADMIN_EMAIL, releasePath, releaseBody, { orderId: order.id });
    expect(release.status, JSON.stringify(release.body)).toBe(201);
    expect(release.body.request).toMatchObject({
      requestedByLabel: ADMIN_EMAIL,
      paymentVerification: 'unpaid',
      shipmentVerification: 'not_shipped',
      status: 'PENDING',
    });
    expect(release.body.proxy).toMatchObject({
      onBehalfOfUserId: sales2.id,
      onBehalfOfLabel: SALES2_EMAIL,
      reason: releaseBody.reason,
      privileged: true,
    });
    const releaseAudit = await pool.query(
      `SELECT actor_id, privileged, on_behalf_of_user_id, reason, step_up_challenge_id
         FROM audit_logs WHERE action = 'REQUEST_ORDER_RELEASE' AND target_id = $1`,
      [order.id]
    );
    expect(releaseAudit.rows).toHaveLength(1);
    expect(releaseAudit.rows[0]).toMatchObject({
      actor_id: admin.id,
      privileged: true,
      on_behalf_of_user_id: sales2.id,
      reason: releaseBody.reason,
    });
    expect(releaseAudit.rows[0]!.step_up_challenge_id).toBeTruthy();

    const releaseDecision = await post(
      manager,
      `/api/admin/order-approvals/release/${release.body.request.id}/decision`,
      {
        decision: 'APPROVED',
        note: 'release approved: unpaid and unshipped',
        expectedReservationVersion: extendedVersion,
        idempotencyKey: randomUUID(),
      }
    );
    expect(releaseDecision.status, JSON.stringify(releaseDecision.body)).toBe(200);
    const released = await adminOrder(order.id);
    expect(released.status).toBe('CANCELLED');
    expect(released.confirmation?.reservation?.effectiveStatus ?? 'RELEASED').toBe('RELEASED');
    const stock = await pool.query(
      'SELECT reserved FROM inventory_balances WHERE sku_id = $1 AND warehouse_id = $2',
      [item.skuId, warehouseId]
    );
    expect(stock.rows[0]!.reserved).toBe(0);

    // Proxy release/extension on a non-confirmed order fails the status rule.
    const item2 = await createPublishedProduct(12_000);
    const added2 = await addToCart(item2.skuId, 10);
    expect(added2.status).toBe(200);
    const pendingOrder = await submitOrder();
    const releaseOnPending = await proxyPost(
      admin,
      ADMIN_EMAIL,
      `/api/admin/orders/${pendingOrder.id}/release-requests`,
      {
        expectedRevision: pendingOrder.revision,
        expectedReservationVersion: 1,
        reason: 'release pending order',
        paymentVerification: 'unpaid',
        shipmentVerification: 'not_shipped',
        verificationNote: 'n/a',
        idempotencyKey: randomUUID(),
      },
      { orderId: pendingOrder.id }
    );
    expect(releaseOnPending.status).toBe(409);
    expect(releaseOnPending.body.error.code).toBe('order_status_conflict');

    // Customers/sales cannot call the admin proxy endpoints.
    const customerAttempt = await post(customer as unknown as Actor, extensionPath, {
      ...extensionBody,
      expectedRevision: 1,
      expectedReservationVersion: 1,
      reason: 'customer attempts proxy',
    });
    expect(customerAttempt.status).toBe(403);
    const salesAttempt = await post(sales2, extensionPath, {
      ...extensionBody,
      reason: 'sales attempts proxy',
    });
    expect(salesAttempt.status).toBe(403);
  }, 300_000);
});
