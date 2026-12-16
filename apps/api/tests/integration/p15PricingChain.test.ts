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
 * P15 unified pricing engine end-to-end: customer catalogue/cart effective
 * prices, order submission reference snapshot, plan pricing snapshots,
 * BELOW_FLOOR approvals (admin + step-up), floor exceptions, acceptance and
 * confirmation revalidation, promo expiry reference retention and 4B-05
 * `base_reference` compatibility.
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

let pool: Pool;
let app: Express;
let mediaRoot = '';
let admin: Actor;
let manager: Actor;
let sales: Actor;
let companyId = '';
let customer: Actor & { userId: string };
let warehouseId = '';
let productCounter = 0;
let pendingPlan: Record<string, any> | null = null;

const ADMIN_EMAIL = 'p15.admin@example.test';
const MANAGER_EMAIL = 'p15.manager@example.test';
const SALES_EMAIL = 'p15.sales@example.test';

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
function put(actor: Actor, pathName: string, body: unknown, headers: Record<string, string> = {}) {
  let req = actor.agent.put(pathName).set('X-CSRF-Token', actor.csrf);
  for (const [key, value] of Object.entries(headers)) req = req.set(key, value);
  return req.send(body as object);
}
function patch(actor: Actor, pathName: string, body: unknown) {
  return actor.agent.patch(pathName).set('X-CSRF-Token', actor.csrf).send(body as object);
}

async function createCompany(): Promise<{ companyId: string; userId: string; username: string }> {
  const id = randomUUID();
  const userId = randomUUID();
  const username = 'AK900001A';
  await pool.query(
    `INSERT INTO customer_companies
      (id, customer_code, short_name, country_alpha3, assigned_sales_user_id, status,
       created_at, updated_at)
     VALUES ($1, 'C000901', 'Pricing Chain Customer', 'USA', $2, 'active', now(), now())`,
    [id, sales.id]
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
  const productCode = `P15-${String(productCounter).padStart(4, '0')}`;
  const skuCode = `${productCode}-BLK`;
  const product = await post(admin, '/api/admin/catalog/products', {
    brandId: 'brand-aoking',
    productCode,
    title: `定价链路商品 ${productCounter}`,
    titleEn: `Pricing Chain Product ${productCounter}`,
    descriptionEn: 'P15 test product',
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
  return put(customer, `/api/cart/items/${skuId}`, {
    quantity,
    expectedRevision: cart.body.cart.revision,
  });
}

async function submitOrder(): Promise<Record<string, any>> {
  const cart = await customer.agent.get('/api/cart');
  const response = await post(customer, '/api/orders', {
    idempotencyKey: randomUUID(),
    expectedCartRevision: cart.body.cart.revision,
    shippingMethod: 'Sea',
    destinationCountryAlpha3: 'USA',
    expectedShipDate: '2027-01-15',
    shippingRequirements: 'Standard export master cartons with pallet stretch wrap.',
  });
  expect(response.status, JSON.stringify(response.body)).toBe(201);
  return response.body.order;
}

async function salesOrder(orderId: string): Promise<Record<string, any>> {
  const response = await sales.agent.get(`/api/sales/orders/${orderId}`);
  expect(response.status, JSON.stringify(response.body)).toBe(200);
  return response.body.order;
}

async function savePlan(
  orderId: string,
  lines: Array<{ skuId: string; quantity: number; unitPriceCents: number }>
): Promise<SupertestResponse> {
  const order = await salesOrder(orderId);
  return post(sales, `/api/sales/orders/${orderId}/plans`, {
    expectedRevision: order.revision,
    expectedPlanVersion: order.currentPlan?.version ?? 0,
    lines,
    idempotencyKey: randomUUID(),
  });
}

async function savePlanOk(
  orderId: string,
  lines: Array<{ skuId: string; quantity: number; unitPriceCents: number }>
): Promise<Record<string, any>> {
  const response = await savePlan(orderId, lines);
  expect(response.status, JSON.stringify(response.body)).toBe(200);
  return response.body;
}

async function acceptPlan(orderId: string): Promise<SupertestResponse> {
  const order = (await customer.agent.get(`/api/orders/${orderId}`)).body.order;
  return post(customer, `/api/orders/${orderId}/plan-decision`, {
    expectedRevision: order.revision,
    expectedPlanVersion: order.currentPlan.version,
    planDigest: order.currentPlan.planDigest,
    outcome: 'ACCEPTED',
    idempotencyKey: randomUUID(),
  });
}

async function acceptPlanOk(orderId: string): Promise<Record<string, any>> {
  const response = await acceptPlan(orderId);
  expect(response.status, JSON.stringify(response.body)).toBe(200);
  return response.body.order;
}

async function confirmOrder(orderId: string, allocations: Array<{ skuId: string; quantity: number }>): Promise<SupertestResponse> {
  const order = await salesOrder(orderId);
  return post(sales, `/api/sales/orders/${orderId}/confirm`, {
    expectedRevision: order.revision,
    expectedPlanVersion: order.currentPlan.version,
    planDigest: order.currentPlan.planDigest,
    acceptanceId: order.currentPlan.acceptance.id,
    allocations: allocations.map(item => ({ ...item, warehouseId })),
    idempotencyKey: randomUUID(),
  });
}

async function issueStepUp(actor: Actor, email: string, action: string, target: string, params: unknown): Promise<string> {
  const totpCode = await prepareInternalSecondFactor(pool, email);
  const response = await post(actor, '/api/auth/step-up', { action, target, params, password: PASSWORD, totpCode });
  expect(response.status, JSON.stringify(response.body)).toBe(200);
  return response.body.stepUpToken as string;
}

async function setFloor(skuId: string, floorPriceCents: number, reason = 'p15 floor'): Promise<void> {
  const token = await issueStepUp(admin, ADMIN_EMAIL, 'FLOOR_PRICE_CHANGE', `sku:${skuId}`, { floorPriceCents });
  const response = await put(
    admin,
    `/api/admin/pricing/skus/${skuId}/floor-price`,
    { floorPriceCents, reason },
    { 'X-Step-Up-Token': token }
  );
  expect(response.status, JSON.stringify(response.body)).toBe(200);
}

interface ExceptionInput {
  skuId: string;
  companyId?: string | null;
  tierId?: string | null;
  promotionId?: string | null;
  allowedMinUnitPriceCents: number;
  validFrom: string;
  validUntil: string;
  reason: string;
}

async function createException(input: ExceptionInput): Promise<Record<string, any>> {
  const params = {
    skuId: input.skuId,
    companyId: input.companyId ?? null,
    tierId: input.tierId ?? null,
    promotionId: input.promotionId ?? null,
    allowedMinUnitPriceCents: input.allowedMinUnitPriceCents,
    validFrom: input.validFrom,
    validUntil: input.validUntil,
    reason: input.reason,
  };
  const token = await issueStepUp(admin, ADMIN_EMAIL, 'FLOOR_EXCEPTION_CHANGE', `sku:${input.skuId}`, params);
  const response = await post(admin, '/api/admin/pricing/floor-exceptions', params, { 'X-Step-Up-Token': token });
  expect(response.status, JSON.stringify(response.body)).toBe(201);
  return response.body;
}

async function revokeException(exceptionId: string, reason: string): Promise<void> {
  const params = { operation: 'REVOKE', reason };
  const token = await issueStepUp(admin, ADMIN_EMAIL, 'FLOOR_EXCEPTION_CHANGE', `floor_exception:${exceptionId}`, params);
  const response = await post(
    admin,
    `/api/admin/pricing/floor-exceptions/${exceptionId}/revoke`,
    { reason },
    { 'X-Step-Up-Token': token }
  );
  expect(response.status, JSON.stringify(response.body)).toBe(200);
}

async function createPromotion(input: {
  name: string;
  skuId: string;
  fixedUnitPriceCents?: number;
  discountBp?: number;
  tierStackable?: boolean;
}): Promise<Record<string, any>> {
  const now = Date.now();
  const body = {
    name: input.name,
    discountType: input.fixedUnitPriceCents !== undefined ? 'FIXED_UNIT_PRICE' : 'PERCENTAGE',
    ...(input.fixedUnitPriceCents !== undefined
      ? { fixedUnitPriceCents: input.fixedUnitPriceCents }
      : { discountBp: input.discountBp }),
    startsAt: new Date(now - 60 * 60 * 1000).toISOString(),
    endsAt: new Date(now + 3 * 60 * 60 * 1000).toISOString(),
    tierStackable: input.tierStackable ?? false,
    status: 'DRAFT',
    skuIds: [input.skuId],
  };
  const created = await post(manager, '/api/admin/pricing/promotions', body);
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const activated = await post(manager, `/api/admin/pricing/promotions/${created.body.id}/status`, { status: 'ACTIVE' });
  expect(activated.status, JSON.stringify(activated.body)).toBe(200);
  return created.body;
}

async function decidePriceApproval(
  actor: Actor,
  approvalId: string,
  input: { decision: 'APPROVED' | 'REJECTED'; note?: string; expectedPlanVersion: number; stepUpToken?: string }
): Promise<SupertestResponse> {
  return post(
    actor,
    `/api/admin/order-approvals/price/${approvalId}/decision`,
    {
      decision: input.decision,
      note: input.note ?? '',
      expectedPlanVersion: input.expectedPlanVersion,
      idempotencyKey: randomUUID(),
    },
    input.stepUpToken ? { 'X-Step-Up-Token': input.stepUpToken } : {}
  );
}

async function decideBelowFloorOk(
  approvalId: string,
  expectedPlanVersion: number,
  note: string
): Promise<Record<string, any>> {
  const params = {
    operation: 'BELOW_FLOOR_DECISION',
    approvalId,
    decision: 'APPROVED',
    note,
    expectedPlanVersion,
  };
  const orderId = (await pool.query<{ order_id: string }>('SELECT order_id FROM order_price_approvals WHERE id = $1', [approvalId])).rows[0]!.order_id;
  const token = await issueStepUp(admin, ADMIN_EMAIL, 'FLOOR_EXCEPTION_APPROVE', `order:${orderId}`, params);
  const response = await decidePriceApproval(admin, approvalId, {
    decision: 'APPROVED',
    note,
    expectedPlanVersion,
    stepUpToken: token,
  });
  expect(response.status, JSON.stringify(response.body)).toBe(200);
  return response.body;
}

async function reserveCount(orderId: string): Promise<number> {
  const result = await pool.query<{ count: number }>(
    'SELECT count(*)::int AS count FROM order_reservations WHERE order_id = $1',
    [orderId]
  );
  return result.rows[0]!.count;
}

async function finalLineCount(orderId: string): Promise<number> {
  const result = await pool.query<{ count: number }>(
    'SELECT count(*)::int AS count FROM order_final_lines WHERE order_id = $1',
    [orderId]
  );
  return result.rows[0]!.count;
}

const HOUR = 60 * 60 * 1000;
const iso = (offsetMs: number) => new Date(Date.now() + offsetMs).toISOString();

describeDb('P15 pricing engine chain: snapshots, BELOW_FLOOR, floor exceptions and confirmation revalidation', () => {
  let tierSilverId = '';
  let tierGoldId = '';

  beforeAll(async () => {
    if (!safeDatabase) return;
    await resetSchema();
    await runMigrations(databaseUrl());
    pool = createPool(databaseUrl());
    mediaRoot = await mkdtemp(path.join(tmpdir(), 'aoking-p15-media-'));
    app = createApp({ checkReadiness: () => checkReadiness(pool), auth: { pool, config }, mediaRoot });

    const adminId = await createInternal('P15 Admin', ADMIN_EMAIL, ['admin']);
    const managerId = await createInternal('P15 Manager', MANAGER_EMAIL, ['business_admin']);
    const salesId = await createInternal('P15 Sales', SALES_EMAIL, ['sales']);
    admin = await loginInternal(ADMIN_EMAIL, adminId);
    manager = await loginInternal(MANAGER_EMAIL, managerId);
    sales = await loginInternal(SALES_EMAIL, salesId);

    const company = await createCompany();
    companyId = company.companyId;
    customer = await loginCustomer(company.username, company.userId);

    const warehouse = await post(admin, '/api/admin/warehouses', {
      code: 'WH-P15',
      name: '定价仓',
      nameEn: 'Pricing Warehouse',
    });
    expect(warehouse.status).toBe(201);
    warehouseId = warehouse.body.warehouse.id;

    // Buyer confirmer authorization (P11 reused by P15 acceptance).
    const grant = await post(admin, `/api/admin/companies/${companyId}/buyer-authorizations`, {
      customerUserId: customer.userId,
      idempotencyKey: randomUUID(),
    });
    expect(grant.status, JSON.stringify(grant.body)).toBe(201);

    // Customer tiers: 0% basic, 10% silver (1000.00 USD), 15% gold (5000.00 USD).
    const basic = await post(manager, '/api/admin/pricing/tiers', {
      code: 'tier-basic',
      name: '基础批发',
      nameEn: 'Basic',
      discountBp: 0,
      minPurchaseCents: 0,
      sortOrder: 1,
    });
    expect(basic.status).toBe(201);
    const silver = await post(manager, '/api/admin/pricing/tiers', {
      code: 'tier-silver',
      name: '白银',
      nameEn: 'Silver',
      discountBp: 1_000,
      minPurchaseCents: 100_000,
      sortOrder: 2,
    });
    expect(silver.status).toBe(201);
    tierSilverId = silver.body.id;
    const gold = await post(manager, '/api/admin/pricing/tiers', {
      code: 'tier-gold',
      name: '黄金',
      nameEn: 'Gold',
      discountBp: 1_500,
      minPurchaseCents: 500_000,
      sortOrder: 3,
    });
    expect(gold.status).toBe(201);
    tierGoldId = gold.body.id;

    await pool.query(
      'UPDATE customer_companies SET tier_id = $2, tier_assigned_at = now() WHERE id = $1',
      [companyId, tierSilverId]
    );
  }, 120_000);

  afterAll(async () => {
    if (!safeDatabase) return;
    await pool.end();
    await rm(mediaRoot, { recursive: true, force: true });
    await resetSchema();
  }, 30_000);

  it('keeps a no-policy order on the 4B base_reference path while writing a base snapshot', async () => {
    const item = await createPublishedProduct(8_000);
    // Remove the company tier for this legacy scenario.
    await pool.query('UPDATE customer_companies SET tier_id = NULL, tier_assigned_at = NULL WHERE id = $1', [companyId]);
    try {
      const added = await addToCart(item.skuId, 10);
      expect(added.status, JSON.stringify(added.body)).toBe(200);
      expect(added.body.cart.pricingMode).toBe('base_reference');
      expect(added.body.cart.items[0]).toMatchObject({
        unitPriceCents: 8_000,
        effectiveUnitPriceCents: 8_000,
        baseUnitPriceCents: 8_000,
        priceSource: 'base_price',
        blockedPolicy: false,
      });

      const order = await submitOrder();
      expect(order.pricingMode).toBe('base_reference');
      expect(order.pricingVersion).toBe('4b04-base-price-v1');
      expect(order.isReferenceQuote).toBe(true);
      expect(order.priceNote).toMatch(/Phase 4B-05/);
      expect(order.lines[0]).toMatchObject({
        referenceUnitPriceCents: 8_000,
        lineReferenceCents: 80_000,
        priceSource: 'base_price',
        blockedPolicy: false,
      });
      const submitted = await pool.query<{ details: Record<string, any> }>(
        "SELECT details FROM order_status_history WHERE order_id = $1 AND event_type = 'SUBMITTED'",
        [order.id]
      );
      expect(submitted.rows[0]!.details.pricing).toMatchObject({ pricingMode: 'base_reference' });

      const plan = await savePlanOk(order.id, [{ skuId: item.skuId, quantity: 10, unitPriceCents: 8_000 }]);
      expect(plan.order.pricingMode).toBe('base_reference');
      expect(plan.plan.pricingMode).toBe('base_reference');
      expect(plan.plan.belowFloor).toBe(false);
      expect(plan.plan.priceApproval).toBeNull();
      expect(plan.order.pricingSnapshot).toMatchObject({
        pricingMode: 'base_reference',
        planVersion: 1,
        engineVersion: 'pricing-engine-v1',
        roundingMode: 'HALF_UP',
        belowFloor: false,
        computedTotalCents: 80_000,
      });
      const snapshotRows = await pool.query(
        `SELECT s.pricing_mode, s.engine_version, l.price_source, l.effective_unit_price_cents,
                l.base_unit_price_cents, l.manual_override, l.below_floor
           FROM order_pricing_snapshots s JOIN order_pricing_snapshot_lines l ON l.snapshot_id = s.id
          WHERE s.order_id = $1`,
        [order.id]
      );
      expect(snapshotRows.rows).toEqual([
        {
          pricing_mode: 'base_reference',
          engine_version: 'pricing-engine-v1',
          price_source: 'base_price',
          effective_unit_price_cents: 8_000,
          base_unit_price_cents: 8_000,
          manual_override: false,
          below_floor: false,
        },
      ]);

      const accepted = await acceptPlanOk(order.id);
      expect(accepted.currentPlan.status).toBe('ACCEPTED');
      const confirmed = await confirmOrder(order.id, [{ skuId: item.skuId, quantity: 10 }]);
      expect(confirmed.status, JSON.stringify(confirmed.body)).toBe(200);
      expect(confirmed.body.order.status).toBe('CONFIRMED');
      expect(confirmed.body.order.pricingMode).toBe('base_reference');
      const finalLine = confirmed.body.order.confirmation.finalLines[0];
      expect(finalLine).toMatchObject({
        baseUnitPriceCents: 8_000,
        priceSource: 'base_price',
        belowFloor: false,
        manualOverride: false,
        floorPriceCents: null,
        floorExceptionId: null,
      });
      // Customer-facing order/final lines never expose floor internals.
      const customerConfirmed = (await customer.agent.get(`/api/orders/${order.id}`)).body.order;
      expect(customerConfirmed.confirmation.finalLines[0]).toMatchObject({
        baseUnitPriceCents: 8_000,
        priceSource: 'base_price',
        belowFloor: false,
        manualOverride: false,
      });
      expect(customerConfirmed.confirmation.finalLines[0]).not.toHaveProperty('floorExceptionId');
      expect(customerConfirmed.confirmation.finalLines[0]).not.toHaveProperty('floorPriceCents');
      expect(customerConfirmed.confirmation.finalLines[0]).not.toHaveProperty('breakdown');
    } finally {
      await pool.query(
        'UPDATE customer_companies SET tier_id = $2, tier_assigned_at = now() WHERE id = $1',
        [companyId, tierSilverId]
      );
    }
  }, 120_000);

  it('prices catalogue/cart/submission with tier + promotion, snapshots the reference and keeps it after promo expiry', async () => {
    await pool.query(
      'UPDATE customer_companies SET tier_id = $2, tier_assigned_at = now() WHERE id = $1',
      [companyId, tierSilverId]
    );
    const item = await createPublishedProduct(12_000);

    // Catalogue: silver tier 10% => 10800, customer DTO has no floor internals.
    const catalog = await customer.agent.get('/api/catalog/products');
    expect(catalog.status).toBe(200);
    const product = catalog.body.products.find((row: { id: string }) => row.id === item.productId);
    expect(product).toBeTruthy();
    const sku = product.skus.find((row: { id: string }) => row.id === item.skuId);
    expect(sku).not.toHaveProperty('floorPriceCents');
    expect(sku.basePriceCents).toBe(12_000);
    expect(sku.pricing).toMatchObject({
      pricingMode: 'v1_engine',
      pricingVersion: 'pricing-engine-v1',
      engineVersion: 'pricing-engine-v1',
      baseUnitPriceCents: 12_000,
      effectiveUnitPriceCents: 10_800,
      priceSource: 'tier_discount',
      tierDiscountBps: 1_000,
      tierUnitPriceCents: 10_800,
      promotion: null,
      discountCents: 1_200,
      blockedPolicy: false,
    });
    expect(JSON.stringify(product)).not.toContain('floorPriceCents');
    expect(JSON.stringify(product)).not.toContain('floorException');

    // P13 tier progress endpoints: canonical /api/customer/tier + alias.
    for (const tierPath of ['/api/customer/tier', '/api/catalog/tier']) {
      const tierResponse = await customer.agent.get(tierPath);
      expect(tierResponse.status, `${tierPath}: ${JSON.stringify(tierResponse.body)}`).toBe(200);
      expect(tierResponse.body).toMatchObject({
        tier: {
          id: tierSilverId,
          code: 'tier-silver',
          name: '白银',
          nameEn: 'Silver',
          discountBps: 1_000,
          minPurchaseCents: 100_000,
        },
        discountBps: 1_000,
        rollingPurchaseCents: 0,
        windowMonths: 12,
        nextTier: {
          id: tierGoldId,
          code: 'tier-gold',
          name: '黄金',
          nameEn: 'Gold',
          minPurchaseCents: 500_000,
          gapCents: 500_000,
          discountBps: 1_500,
        },
        isHighestTier: false,
        noHistory: false,
      });
      expect(tierResponse.body.downgrade).toMatchObject({ noPurchaseMonths: 18, intervalMonths: 12 });
      expect(tierResponse.body.windowStart).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }

    // Promotion (fixed 9000, non-stackable) replaces the tier price.
    const promo = await createPromotion({ name: 'Launch fixed', skuId: item.skuId, fixedUnitPriceCents: 9_000 });
    const catalogWithPromo = await customer.agent.get(`/api/catalog/products/${item.productId}`);
    expect(catalogWithPromo.status).toBe(200);
    expect(catalogWithPromo.body.product.skus[0].pricing).toMatchObject({
      effectiveUnitPriceCents: 9_000,
      priceSource: 'promotion',
      tierDiscountBps: null,
      promotion: { id: promo.id, name: 'Launch fixed', discountType: 'FIXED_UNIT_PRICE', unitPriceCents: 9_000 },
    });

    const added = await addToCart(item.skuId, 10);
    expect(added.status, JSON.stringify(added.body)).toBe(200);
    const cart = added.body.cart;
    expect(cart.pricingMode).toBe('v1_engine');
    expect(cart.pricingVersion).toBe('pricing-engine-v1');
    expect(cart.priceNote).not.toMatch(/Phase 4B-05/);
    expect(cart.referenceTotalCents).toBe(90_000);
    expect(cart.items[0]).toMatchObject({
      unitPriceCents: 9_000,
      effectiveUnitPriceCents: 9_000,
      baseUnitPriceCents: 12_000,
      priceSource: 'promotion',
      tierDiscountBps: null,
      promotion: { id: promo.id, unitPriceCents: 9_000 },
      blockedPolicy: false,
    });

    const order = await submitOrder();
    expect(order.pricingMode).toBe('v1_engine');
    expect(order.pricingVersion).toBe('pricing-engine-v1');
    expect(order.priceNote).not.toMatch(/Phase 4B-05/);
    expect(order.referenceTotalCents).toBe(90_000);
    expect(order.lines[0]).toMatchObject({
      baseUnitPriceCents: 12_000,
      referenceUnitPriceCents: 9_000,
      lineReferenceCents: 90_000,
      priceSource: 'promotion',
      promotionId: promo.id,
      promotionUnitPriceCents: 9_000,
      tierDiscountBps: null,
      blockedPolicy: false,
    });

    // Expire the promotion AFTER submission: the order reference price is an
    // immutable snapshot and must not be rewritten (R04-Q09).
    await pool.query("UPDATE promotions SET ends_at = now() - interval '1 minute' WHERE id = $1", [promo.id]);
    const afterExpiryCatalog = await customer.agent.get(`/api/catalog/products/${item.productId}`);
    expect(afterExpiryCatalog.body.product.skus[0].pricing.effectiveUnitPriceCents).toBe(10_800);

    // Plan at the submitted reference price: no manual override => no approval.
    const plan = await savePlanOk(order.id, [{ skuId: item.skuId, quantity: 10, unitPriceCents: 9_000 }]);
    expect(plan.plan.requiresPriceApproval).toBe(false);
    expect(plan.plan.priceApproval).toBeNull();
    expect(plan.plan.pricingMode).toBe('v1_engine');
    expect(plan.plan.belowFloor).toBe(false);
    expect(plan.plan.pricingSnapshotId).toBeTruthy();
    expect(plan.order.pricingSnapshot).toMatchObject({ pricingMode: 'v1_engine', promotionIds: [promo.id] });

    // Internal plan line exposes snapshot breakdown; customer DTO hides floor internals.
    const internalLine = plan.plan.lines[0];
    expect(internalLine).toMatchObject({
      baseUnitPriceCents: 12_000,
      referenceUnitPriceCents: 9_000,
      unitPriceCents: 9_000,
      priceSource: 'promotion',
      manualOverride: false,
      tierDiscountBps: null,
      promotionId: promo.id,
      promotionUnitPriceCents: 9_000,
      belowFloor: false,
      floorPriceCents: null,
      floorExceptionId: null,
    });
    expect(internalLine.breakdown.reference.policy).toEqual({
      priceSource: 'promotion',
      tierId: null,
      promotionId: promo.id,
    });

    const customerOrder = (await customer.agent.get(`/api/orders/${order.id}`)).body.order;
    expect(customerOrder.pricingMode).toBe('v1_engine');
    expect(customerOrder.currentPlan.lines[0]).toMatchObject({
      baseUnitPriceCents: 12_000,
      priceSource: 'promotion',
      promotionId: promo.id,
      manualOverride: false,
      belowFloor: false,
    });
    expect(customerOrder.currentPlan.lines[0]).not.toHaveProperty('floorPriceCents');
    expect(customerOrder.currentPlan.lines[0]).not.toHaveProperty('floorExceptionId');
    expect(customerOrder.currentPlan.lines[0]).not.toHaveProperty('breakdown');
    expect(JSON.stringify(customerOrder)).not.toContain('floorPriceCents');
    expect(JSON.stringify(customerOrder)).not.toContain('floorExceptionId');

    // Snapshot rows and columns.
    const snapshot = await pool.query(
      `SELECT s.pricing_mode, s.engine_version, s.rounding_mode, s.tier_id, s.tier_discount_bp,
              s.promotion_ids, s.exception_ids, s.below_floor, s.computed_total_cents, s.plan_id,
              l.tier_discount_bp AS line_tier_bp, l.tier_unit_price_cents, l.promotion_id,
              l.promotion_unit_price_cents, l.effective_unit_price_cents, l.floor_price_cents,
              l.below_floor AS line_below_floor, l.floor_exception_id, l.price_source,
              l.manual_override, l.line_total_cents
         FROM order_pricing_snapshots s JOIN order_pricing_snapshot_lines l ON l.snapshot_id = s.id
        WHERE s.order_id = $1`,
      [order.id]
    );
    expect(snapshot.rows).toHaveLength(1);
    expect(snapshot.rows[0]).toMatchObject({
      pricing_mode: 'v1_engine',
      engine_version: 'pricing-engine-v1',
      rounding_mode: 'HALF_UP',
      tier_id: tierSilverId,
      tier_discount_bp: null,
      promotion_ids: [promo.id],
      exception_ids: [],
      below_floor: false,
      computed_total_cents: '90000',
      line_tier_bp: null,
      tier_unit_price_cents: null,
      promotion_id: promo.id,
      promotion_unit_price_cents: 9_000,
      effective_unit_price_cents: 9_000,
      floor_price_cents: null,
      line_below_floor: false,
      floor_exception_id: null,
      price_source: 'promotion',
      manual_override: false,
      line_total_cents: '90000',
    });
    // Runtime-role compatibility: the snapshot is inserted before the plan and
    // never updated; (order_id, plan_version) uniquely identifies it.
    expect(snapshot.rows[0]!.plan_id).toBeNull();

    // Accept + confirm with the expired promotion: the reference price stands
    // and confirmation succeeds (floor is unset).
    await acceptPlanOk(order.id);
    const confirmed = await confirmOrder(order.id, [{ skuId: item.skuId, quantity: 10 }]);
    expect(confirmed.status, JSON.stringify(confirmed.body)).toBe(200);
    expect(confirmed.body.order.pricingMode).toBe('v1_engine');
    expect(confirmed.body.order.pricingSnapshot).toMatchObject({ promotionIds: [promo.id] });
    expect(confirmed.body.order.confirmation.finalLines[0]).toMatchObject({
      baseUnitPriceCents: 12_000,
      unitPriceCents: 9_000,
      priceSource: 'promotion',
      promotionId: promo.id,
      manualOverride: false,
      belowFloor: false,
    });
    const confirmationRow = await pool.query(
      'SELECT pricing_snapshot_id, below_floor FROM order_confirmations WHERE order_id = $1',
      [order.id]
    );
    expect(confirmationRow.rows[0]).toEqual({
      pricing_snapshot_id: plan.plan.pricingSnapshotId,
      below_floor: false,
    });
  }, 180_000);

  it('requires manager approval for a manual price change on a v1 order, without step-up', async () => {
    const item = await createPublishedProduct(10_000);
    const added = await addToCart(item.skuId, 12);
    expect(added.status).toBe(200);
    const order = await submitOrder();
    // Silver tier 10% => 9000 reference.
    expect(order.pricingMode).toBe('v1_engine');
    expect(order.lines[0]).toMatchObject({
      referenceUnitPriceCents: 9_000,
      priceSource: 'tier_discount',
      tierDiscountBps: 1_000,
      tierUnitPriceCents: 9_000,
      baseUnitPriceCents: 10_000,
    });

    // First save at the reference price has no approval; then a manual raise.
    const referencePlan = await savePlanOk(order.id, [{ skuId: item.skuId, quantity: 12, unitPriceCents: 9_000 }]);
    expect(referencePlan.plan.requiresPriceApproval).toBe(false);

    const manual = await savePlanOk(order.id, [{ skuId: item.skuId, quantity: 12, unitPriceCents: 9_500 }]);
    expect(manual.plan.requiresPriceApproval).toBe(true);
    expect(manual.plan.priceChanged).toBeUndefined();
    expect(manual.plan.priceApproval).toMatchObject({ status: 'PENDING', kind: 'PRICE_CHANGE', belowFloorSkuIds: [] });
    expect(manual.plan.lines[0]).toMatchObject({
      referenceUnitPriceCents: 9_000,
      unitPriceCents: 9_500,
      priceChanged: true,
      baseUnitPriceCents: 10_000,
      priceSource: 'manual_override',
      manualOverride: true,
      tierDiscountBps: null,
      promotionId: null,
      belowFloor: false,
    });

    const pendingAccept = await acceptPlan(order.id);
    expect(pendingAccept.status).toBe(409);
    expect(pendingAccept.body.error.code).toBe('price_approval_pending');

    const approvalId = manual.plan.priceApproval.id as string;
    const queue = await manager.agent.get('/api/admin/order-approvals?type=price&status=PENDING');
    expect(queue.status).toBe(200);
    const queued = queue.body.approvals.find((row: { id: string }) => row.id === approvalId);
    expect(queued).toMatchObject({ kind: 'PRICE_CHANGE', belowFloorSkuIds: [] });

    // Manager decides a PRICE_CHANGE approval without step-up (4B semantics).
    const decided = await decidePriceApproval(manager, approvalId, {
      decision: 'APPROVED',
      note: 'margin ok',
      expectedPlanVersion: manual.plan.version,
    });
    expect(decided.status, JSON.stringify(decided.body)).toBe(200);
    expect(decided.body.approval).toMatchObject({ status: 'APPROVED', kind: 'PRICE_CHANGE', belowFloorSkuIds: [] });

    const accepted = await acceptPlanOk(order.id);
    expect(accepted.currentPlan.priceApprovalStatus).toBe('APPROVED');
    const confirmed = await confirmOrder(order.id, [{ skuId: item.skuId, quantity: 12 }]);
    expect(confirmed.status, JSON.stringify(confirmed.body)).toBe(200);
    expect(confirmed.body.order.confirmation.finalLines[0]).toMatchObject({
      unitPriceCents: 9_500,
      referenceUnitPriceCents: 9_000,
      priceSource: 'manual_override',
      manualOverride: true,
      belowFloor: false,
    });
    expect(confirmed.body.order.finalTotalCents).toBe(114_000);
  }, 180_000);

  it('falls back to base when an automatic promo is below the floor, then runs the BELOW_FLOOR approval loop (admin + step-up)', async () => {
    const item = await createPublishedProduct(12_000);
    const promo = await createPromotion({ name: 'Promo blocked by floor', skuId: item.skuId, fixedUnitPriceCents: 8_000 });
    await setFloor(item.skuId, 9_000);

    // Customer catalogue: blocked policy falls back to base; no floor disclosed.
    const catalog = await customer.agent.get(`/api/catalog/products/${item.productId}`);
    expect(catalog.status).toBe(200);
    const sku = catalog.body.product.skus[0];
    expect(sku.pricing).toMatchObject({
      pricingMode: 'v1_engine',
      baseUnitPriceCents: 12_000,
      effectiveUnitPriceCents: 12_000,
      priceSource: 'base_price',
      tierDiscountBps: null,
      promotion: null,
      discountCents: 0,
      blockedPolicy: true,
    });
    expect(JSON.stringify(sku)).not.toContain('9000');
    expect(JSON.stringify(sku)).not.toContain('floor');

    const added = await addToCart(item.skuId, 10);
    expect(added.status).toBe(200);
    expect(added.body.cart.items[0]).toMatchObject({
      unitPriceCents: 12_000,
      effectiveUnitPriceCents: 12_000,
      priceSource: 'base_price',
      promotion: null,
      blockedPolicy: true,
    });
    expect(added.body.cart.referenceTotalCents).toBe(120_000);

    const order = await submitOrder();
    expect(order.pricingMode).toBe('v1_engine');
    expect(order.referenceTotalCents).toBe(120_000);
    expect(order.lines[0]).toMatchObject({
      referenceUnitPriceCents: 12_000,
      priceSource: 'base_price',
      blockedPolicy: true,
    });

    // Plan at the (blocked-policy fallback) reference: no approval needed.
    const basePlan = await savePlanOk(order.id, [{ skuId: item.skuId, quantity: 10, unitPriceCents: 12_000 }]);
    expect(basePlan.plan.requiresPriceApproval).toBe(false);
    expect(basePlan.plan.belowFloor).toBe(false);

    // Manual price below the current floor: BELOW_FLOOR approval, admin only.
    const below = await savePlanOk(order.id, [{ skuId: item.skuId, quantity: 10, unitPriceCents: 8_000 }]);
    expect(below.plan.belowFloor).toBe(true);
    expect(below.plan.requiresPriceApproval).toBe(true);
    expect(below.plan.priceApproval).toMatchObject({
      status: 'PENDING',
      kind: 'BELOW_FLOOR',
      belowFloorSkuIds: [item.skuId],
    });
    expect(below.plan.lines[0]).toMatchObject({
      unitPriceCents: 8_000,
      referenceUnitPriceCents: 12_000,
      priceSource: 'manual_override',
      manualOverride: true,
      belowFloor: true,
      floorPriceCents: 9_000,
      floorExceptionId: null,
    });
    expect(below.order.belowFloor).toBe(true);
    expect(below.order.pricingSnapshot).toMatchObject({ belowFloor: true, exceptionIds: [] });
    const approvalId = below.plan.priceApproval.id as string;
    const approvalDetail = await admin.agent.get(`/api/admin/order-approvals/price/${approvalId}`);
    expect(approvalDetail.status).toBe(200);
    expect(approvalDetail.body.approval.request).toMatchObject({
      kind: 'BELOW_FLOOR',
      belowFloorSkuIds: [item.skuId],
      pricingSnapshotId: below.plan.pricingSnapshotId,
      stepUpRequiredForDecision: true,
    });
    expect(approvalDetail.body.approval.request.floorSnapshot).toMatchObject({
      belowFloorSkuIds: [item.skuId],
      floors: { [item.skuId]: 9_000 },
    });
    expect(approvalDetail.body.approval.request.requestedPlan.lines[0]).toMatchObject({
      skuId: item.skuId,
      unitPriceCents: 8_000,
      priceSource: 'manual_override',
      belowFloor: true,
      floorPriceCents: 9_000,
    });

    // Admin notification goes to pricing.exception.approve holders only.
    const adminNotice = await pool.query(
      `SELECT internal_user_id, event_type, title FROM order_notifications
        WHERE order_id = $1 AND event_type = 'PRICE_APPROVAL_REQUIRED'`,
      [order.id]
    );
    expect(adminNotice.rows).toHaveLength(1);
    expect(adminNotice.rows[0]).toMatchObject({
      internal_user_id: admin.id,
      event_type: 'PRICE_APPROVAL_REQUIRED',
    });
    expect(String(adminNotice.rows[0]!.title)).toMatch(/Below-floor/);

    // Acceptance is blocked while the BELOW_FLOOR approval is pending.
    const pendingAccept = await acceptPlan(order.id);
    expect(pendingAccept.status).toBe(409);
    expect(pendingAccept.body.error.code).toBe('price_approval_pending');

    // Manager cannot decide BELOW_FLOOR (lacks pricing.exception.approve).
    const managerDenied = await decidePriceApproval(manager, approvalId, {
      decision: 'APPROVED',
      expectedPlanVersion: below.plan.version,
    });
    expect(managerDenied.status).toBe(403);
    expect(managerDenied.body.error.code).toBe('forbidden');

    // Admin without step-up: 403 step_up_required; token bound to other params fails.
    const noStep = await decidePriceApproval(admin, approvalId, {
      decision: 'APPROVED',
      note: 'ok',
      expectedPlanVersion: below.plan.version,
    });
    expect(noStep.status).toBe(403);
    expect(noStep.body.error.code).toBe('step_up_required');

    const wrongToken = await issueStepUp(admin, ADMIN_EMAIL, 'FLOOR_EXCEPTION_APPROVE', `order:${order.id}`, {
      operation: 'BELOW_FLOOR_DECISION',
      approvalId,
      decision: 'APPROVED',
      note: 'different note',
      expectedPlanVersion: below.plan.version,
    });
    const mismatched = await decidePriceApproval(admin, approvalId, {
      decision: 'APPROVED',
      note: 'ok',
      expectedPlanVersion: below.plan.version,
      stepUpToken: wrongToken,
    });
    expect(mismatched.status).toBe(403);
    expect(mismatched.body.error.code).toBe('step_up_required');

    const approved = await decideBelowFloorOk(approvalId, below.plan.version, 'one-off launch price approved');
    expect(approved.approval).toMatchObject({
      status: 'APPROVED',
      kind: 'BELOW_FLOOR',
      belowFloorSkuIds: [item.skuId],
      decisionNote: 'one-off launch price approved',
    });
    expect(approved.order.currentPlan.priceApproval).toMatchObject({
      status: 'APPROVED',
      kind: 'BELOW_FLOOR',
      belowFloorSkuIds: [item.skuId],
    });
    // Privileged audit row carries the real actor, step-up challenge and note.
    const audit = await pool.query(
      `SELECT privileged, on_behalf_of_user_id, step_up_challenge_id, reason, details
         FROM audit_logs WHERE action = 'APPROVE_PRICE_CHANGE' AND target_id = $1`,
      [order.id]
    );
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0]).toMatchObject({
      privileged: true,
      on_behalf_of_user_id: null,
      reason: 'one-off launch price approved',
    });
    expect(audit.rows[0]!.step_up_challenge_id).toBeTruthy();
    expect(audit.rows[0]!.details).toMatchObject({
      approvalKind: 'BELOW_FLOOR',
      belowFloorSkuIds: [item.skuId],
    });

    const accepted = await acceptPlanOk(order.id);
    expect(accepted.currentPlan.priceApprovalStatus).toBe('APPROVED');
    const confirmed = await confirmOrder(order.id, [{ skuId: item.skuId, quantity: 10 }]);
    expect(confirmed.status, JSON.stringify(confirmed.body)).toBe(200);
    expect(confirmed.body.order.status).toBe('CONFIRMED');
    expect(confirmed.body.order.confirmation.finalLines[0]).toMatchObject({
      unitPriceCents: 8_000,
      baseUnitPriceCents: 12_000,
      priceSource: 'manual_override',
      manualOverride: true,
      belowFloor: true,
      floorPriceCents: 9_000,
      floorExceptionId: null,
    });
    expect(confirmed.body.order.confirmation.finalLines[0].breakdown.floor).toMatchObject({
      belowFloor: true,
      floorPriceCents: 9_000,
      exceptionId: null,
      approvalCoveredAllBelowFloor: true,
    });
    expect(confirmed.body.order.confirmation.finalLines[0].breakdown.confirmation).toMatchObject({
      belowFloorSkuIds: [item.skuId],
    });
    const confirmationRow = await pool.query(
      'SELECT below_floor, pricing_snapshot_id FROM order_confirmations WHERE order_id = $1',
      [order.id]
    );
    expect(confirmationRow.rows[0]).toEqual({
      below_floor: true,
      pricing_snapshot_id: below.plan.pricingSnapshotId,
    });
    const confirmEvent = await pool.query<{ details: Record<string, unknown> }>(
      "SELECT details FROM order_status_history WHERE order_id = $1 AND event_type = 'CONFIRMED'",
      [order.id]
    );
    expect(confirmEvent.rows[0]!.details).toMatchObject({
      pricingMode: 'v1_engine',
      belowFloor: true,
      belowFloorSkuIds: [item.skuId],
      approvalKind: 'BELOW_FLOOR',
    });
    void promo;
  }, 240_000);

  it('covers an automatic below-floor promo with a scoped exception, blocks plan save without it, and revalidates exceptions at acceptance/confirmation', async () => {
    // --- Revoked exception before confirmation ---
    const item = await createPublishedProduct(12_000);
    const promo = await createPromotion({ name: 'Exception promo', skuId: item.skuId, fixedUnitPriceCents: 8_000 });
    await setFloor(item.skuId, 9_000);

    const exception1 = await createException({
      skuId: item.skuId,
      companyId,
      promotionId: promo.id,
      allowedMinUnitPriceCents: 8_000,
      validFrom: iso(-10 * 60 * 1000),
      validUntil: iso(2 * HOUR),
      reason: 'exception for launch promo',
    });

    const catalog = await customer.agent.get(`/api/catalog/products/${item.productId}`);
    expect(catalog.body.product.skus[0].pricing).toMatchObject({
      pricingMode: 'v1_engine',
      effectiveUnitPriceCents: 8_000,
      priceSource: 'promotion',
      promotion: { id: promo.id, unitPriceCents: 8_000 },
      blockedPolicy: false,
    });
    expect(JSON.stringify(catalog.body.product.skus[0])).not.toContain('floor');
    expect(JSON.stringify(catalog.body.product.skus[0])).not.toContain('exception');

    const added = await addToCart(item.skuId, 10);
    expect(added.status).toBe(200);
    expect(added.body.cart.items[0]).toMatchObject({
      unitPriceCents: 8_000,
      effectiveUnitPriceCents: 8_000,
      priceSource: 'promotion',
      blockedPolicy: false,
    });
    const order = await submitOrder();
    expect(order.lines[0]).toMatchObject({
      referenceUnitPriceCents: 8_000,
      priceSource: 'promotion',
      promotionId: promo.id,
      blockedPolicy: false,
    });

    // Plan at the auto reference price below floor: allowed via the exception,
    // no manual override and no BELOW_FLOOR approval.
    const plan = await savePlanOk(order.id, [{ skuId: item.skuId, quantity: 10, unitPriceCents: 8_000 }]);
    expect(plan.plan.requiresPriceApproval).toBe(false);
    expect(plan.plan.belowFloor).toBe(true);
    expect(plan.plan.priceApproval).toBeNull();
    expect(plan.plan.lines[0]).toMatchObject({
      priceSource: 'promotion',
      manualOverride: false,
      belowFloor: true,
      floorPriceCents: 9_000,
      floorExceptionId: exception1.id,
    });
    expect(plan.order.pricingSnapshot).toMatchObject({ belowFloor: true, exceptionIds: [exception1.id] });
    const snapshotLine = await pool.query(
      `SELECT floor_exception_id, below_floor, manual_override, price_source
         FROM order_pricing_snapshot_lines WHERE snapshot_id = $1`,
      [plan.plan.pricingSnapshotId]
    );
    expect(snapshotLine.rows[0]).toEqual({
      floor_exception_id: exception1.id,
      below_floor: true,
      manual_override: false,
      price_source: 'promotion',
    });

    await acceptPlanOk(order.id);

    // Revoke the exception before confirmation: confirmation must fail with
    // floor_price_reapproval_required and leave NO side effects.
    await revokeException(exception1.id, 'promo exception withdrawn');
    const blockedConfirm = await confirmOrder(order.id, [{ skuId: item.skuId, quantity: 10 }]);
    expect(blockedConfirm.status, JSON.stringify(blockedConfirm.body)).toBe(409);
    expect(blockedConfirm.body.error.code).toBe('floor_price_reapproval_required');
    expect(blockedConfirm.body).toMatchObject({
      approvalKind: 'BELOW_FLOOR',
      belowFloorSkuIds: [item.skuId],
      uncoveredSkuIds: [item.skuId],
      skuCodes: [item.skuCode],
      pendingBelowFloorApprovalIds: [],
    });
    expect(blockedConfirm.body.lines[0]).toMatchObject({
      skuId: item.skuId,
      unitPriceCents: 8_000,
      floorPriceCents: 9_000,
      coveredByException: false,
      coveredByApproval: false,
    });
    expect(await reserveCount(order.id)).toBe(0);
    expect(await finalLineCount(order.id)).toBe(0);
    const unchanged = await pool.query('SELECT status FROM orders WHERE id = $1', [order.id]);
    expect(unchanged.rows[0]!.status).toBe('PENDING_CONFIRMATION');
    const stock = await pool.query(
      'SELECT reserved FROM inventory_balances WHERE sku_id = $1 AND warehouse_id = $2',
      [item.skuId, warehouseId]
    );
    expect(stock.rows[0]!.reserved).toBe(0);

    // A fresh scoped exception restores the accepted plan's validity.
    const exception2 = await createException({
      skuId: item.skuId,
      companyId,
      promotionId: promo.id,
      allowedMinUnitPriceCents: 8_000,
      validFrom: iso(-5 * 60 * 1000),
      validUntil: iso(2 * HOUR),
      reason: 'replacement exception',
    });
    const confirmed = await confirmOrder(order.id, [{ skuId: item.skuId, quantity: 10 }]);
    expect(confirmed.status, JSON.stringify(confirmed.body)).toBe(200);
    expect(confirmed.body.order.confirmation.finalLines[0]).toMatchObject({
      unitPriceCents: 8_000,
      priceSource: 'promotion',
      manualOverride: false,
      belowFloor: true,
      floorPriceCents: 9_000,
      floorExceptionId: exception2.id,
    });

    // --- Plan save blocked for an automatic below-floor price without exception ---
    const itemF = await createPublishedProduct(12_000);
    const promoF = await createPromotion({ name: 'Blocked plan promo', skuId: itemF.skuId, fixedUnitPriceCents: 8_000 });
    const addedF = await addToCart(itemF.skuId, 10);
    expect(addedF.status).toBe(200);
    const orderF = await submitOrder();
    expect(orderF.lines[0]).toMatchObject({ referenceUnitPriceCents: 8_000, priceSource: 'promotion' });
    // Floor is configured AFTER submission, so the submitted reference is now below floor.
    await setFloor(itemF.skuId, 9_000);
    const blockedPlan = await savePlan(orderF.id, [{ skuId: itemF.skuId, quantity: 10, unitPriceCents: 8_000 }]);
    expect(blockedPlan.status, JSON.stringify(blockedPlan.body)).toBe(409);
    expect(blockedPlan.body.error.code).toBe('floor_price_blocked');
    expect(blockedPlan.body).toMatchObject({
      skuIds: [itemF.skuId],
      skuCodes: [itemF.skuCode],
      floorPriceCents: 9_000,
      effectiveUnitPriceCents: 8_000,
    });
    expect(blockedPlan.body.lines).toEqual([
      {
        skuId: itemF.skuId,
        skuCode: itemF.skuCode,
        effectiveUnitPriceCents: 8_000,
        floorPriceCents: 9_000,
      },
    ]);
    const untouched = await pool.query(
      'SELECT current_plan_version FROM orders WHERE id = $1',
      [orderF.id]
    );
    expect(untouched.rows[0]!.current_plan_version).toBe(0);
    const snapshotsForF = await pool.query('SELECT count(*)::int AS count FROM order_pricing_snapshots WHERE order_id = $1', [orderF.id]);
    expect(snapshotsForF.rows[0]!.count).toBe(0);

    // With a promotion-bound exception the same plan saves and confirms.
    const exceptionF = await createException({
      skuId: itemF.skuId,
      companyId,
      promotionId: promoF.id,
      allowedMinUnitPriceCents: 8_000,
      validFrom: iso(-5 * 60 * 1000),
      validUntil: iso(2 * HOUR),
      reason: 'exception unblocks auto price',
    });
    const unblocked = await savePlanOk(orderF.id, [{ skuId: itemF.skuId, quantity: 10, unitPriceCents: 8_000 }]);
    expect(unblocked.plan.belowFloor).toBe(true);
    expect(unblocked.plan.requiresPriceApproval).toBe(false);
    expect(unblocked.plan.lines[0]).toMatchObject({
      belowFloor: true,
      floorExceptionId: exceptionF.id,
      priceSource: 'promotion',
    });
    await acceptPlanOk(orderF.id);
    const confirmF = await confirmOrder(orderF.id, [{ skuId: itemF.skuId, quantity: 10 }]);
    expect(confirmF.status, JSON.stringify(confirmF.body)).toBe(200);
  }, 300_000);

  it('rejects a BELOW_FLOOR approval, supersedes it on a new price state and requires approval for the replacement price', async () => {
    const item = await createPublishedProduct(12_000);
    await setFloor(item.skuId, 9_000);
    const added = await addToCart(item.skuId, 10);
    expect(added.status).toBe(200);
    const order = await submitOrder();
    // Silver tier 10% on 12000 = 10800 (>= floor 9000); no exception needed.
    expect(order.lines[0]).toMatchObject({
      referenceUnitPriceCents: 10_800,
      priceSource: 'tier_discount',
      tierDiscountBps: 1_000,
    });

    // v1: manual 8000 (< floor 9000) => BELOW_FLOOR approval pending.
    const planV1 = await savePlanOk(order.id, [{ skuId: item.skuId, quantity: 10, unitPriceCents: 8_000 }]);
    const approval1 = planV1.plan.priceApproval.id as string;
    expect(planV1.plan.priceApproval).toMatchObject({ kind: 'BELOW_FLOOR', status: 'PENDING' });

    // Admin rejects with step-up bound to the exact REJECTED decision payload.
    const rejectNote = 'below the authorised launch floor';
    const rejectParams = {
      operation: 'BELOW_FLOOR_DECISION',
      approvalId: approval1,
      decision: 'REJECTED',
      note: rejectNote,
      expectedPlanVersion: planV1.plan.version,
    };
    const rejectToken = await issueStepUp(admin, ADMIN_EMAIL, 'FLOOR_EXCEPTION_APPROVE', `order:${order.id}`, rejectParams);
    const rejected = await decidePriceApproval(admin, approval1, {
      decision: 'REJECTED',
      note: rejectNote,
      expectedPlanVersion: planV1.plan.version,
      stepUpToken: rejectToken,
    });
    expect(rejected.status, JSON.stringify(rejected.body)).toBe(200);
    expect(rejected.body.approval).toMatchObject({
      status: 'REJECTED',
      kind: 'BELOW_FLOOR',
      belowFloorSkuIds: [item.skuId],
      decisionNote: rejectNote,
    });
    const rejectedOrder = await salesOrder(order.id);
    expect(rejectedOrder.currentPlan).toMatchObject({ version: 1, status: 'REJECTED' });
    expect(rejectedOrder.currentPlan.priceApproval).toMatchObject({ status: 'REJECTED', kind: 'BELOW_FLOOR' });
    const rejectAudit = await pool.query(
      `SELECT privileged, step_up_challenge_id, reason, details
         FROM audit_logs WHERE action = 'REJECT_PRICE_CHANGE' AND target_id = $1`,
      [order.id]
    );
    expect(rejectAudit.rows).toHaveLength(1);
    expect(rejectAudit.rows[0]).toMatchObject({ privileged: true, reason: rejectNote });
    expect(rejectAudit.rows[0]!.step_up_challenge_id).toBeTruthy();
    expect(rejectAudit.rows[0]!.details).toMatchObject({ approvalKind: 'BELOW_FLOOR', decision: 'REJECTED' });
    // The rejected plan is no longer acceptable; the customer must wait for a
    // revised plan (the exact code is plan_not_acceptable or price_approval_rejected,
    // matching the 4B-05 acceptance contract).
    const acceptRejected = await acceptPlan(order.id);
    expect(acceptRejected.status).toBe(409);
    expect(['plan_not_acceptable', 'price_approval_rejected']).toContain(acceptRejected.body.error.code);

    // v2: new manual 8500 (< floor) creates a new epoch and a fresh BELOW_FLOOR request.
    const planV2 = await savePlanOk(order.id, [{ skuId: item.skuId, quantity: 10, unitPriceCents: 8_500 }]);
    const approval2 = planV2.plan.priceApproval.id as string;
    expect(planV2.plan.priceApproval).toMatchObject({ kind: 'BELOW_FLOOR', status: 'PENDING' });
    expect(planV2.order.currentPlan.version).toBe(2);
    const approvalRows = await pool.query(
      `SELECT id, status, approval_kind FROM order_price_approvals WHERE order_id = $1 ORDER BY requested_at, id`,
      [order.id]
    );
    expect(new Set(approvalRows.rows.map(row => row.status))).toEqual(new Set(['REJECTED', 'PENDING']));
    expect(approvalRows.rows.every(row => row.approval_kind === 'BELOW_FLOOR')).toBe(true);

    // v3: manual 9500 (>= floor) supersedes the pending BELOW_FLOOR request and
    // needs an ordinary PRICE_CHANGE approval instead.
    const planV3 = await savePlanOk(order.id, [{ skuId: item.skuId, quantity: 10, unitPriceCents: 9_500 }]);
    const approval3 = planV3.plan.priceApproval.id as string;
    expect(planV3.order.currentPlan.version).toBe(3);
    expect(planV3.plan.belowFloor).toBe(false);
    expect(planV3.plan.priceApproval).toMatchObject({ kind: 'PRICE_CHANGE', status: 'PENDING' });
    const superseded = await pool.query(
      'SELECT status, decision_note FROM order_price_approvals WHERE id = $1',
      [approval2]
    );
    expect(superseded.rows[0]).toMatchObject({ status: 'SUPERSEDED' });
    expect(String(superseded.rows[0]!.decision_note)).toMatch(/Superseded/);
    // The historical REJECTED request is preserved, never rewritten.
    expect((await pool.query('SELECT status FROM order_price_approvals WHERE id = $1', [approval1])).rows[0]!.status).toBe('REJECTED');

    // A superseded BELOW_FLOOR request can no longer be decided (and its
    // rolled-back step-up does not authorise anything).
    const staleParams = {
      operation: 'BELOW_FLOOR_DECISION',
      approvalId: approval2,
      decision: 'APPROVED',
      note: 'late approval',
      expectedPlanVersion: 2,
    };
    const staleToken = await issueStepUp(admin, ADMIN_EMAIL, 'FLOOR_EXCEPTION_APPROVE', `order:${order.id}`, staleParams);
    const staleDecision = await decidePriceApproval(admin, approval2, {
      decision: 'APPROVED',
      note: 'late approval',
      expectedPlanVersion: 2,
      stepUpToken: staleToken,
    });
    expect(staleDecision.status).toBe(409);
    expect(staleDecision.body.error.code).toBe('approval_already_decided');

    // Manager approves the replacement PRICE_CHANGE without step-up.
    const decided = await decidePriceApproval(manager, approval3, {
      decision: 'APPROVED',
      note: '9500 is acceptable',
      expectedPlanVersion: planV3.plan.version,
    });
    expect(decided.status, JSON.stringify(decided.body)).toBe(200);
    expect(decided.body.approval).toMatchObject({ kind: 'PRICE_CHANGE', status: 'APPROVED' });

    await acceptPlanOk(order.id);
    const confirmed = await confirmOrder(order.id, [{ skuId: item.skuId, quantity: 10 }]);
    expect(confirmed.status, JSON.stringify(confirmed.body)).toBe(200);
    // 9500 is at/above the current floor 9000 => no below-floor approval needed.
    expect(confirmed.body.order.confirmation.finalLines[0]).toMatchObject({
      unitPriceCents: 9_500,
      referenceUnitPriceCents: 10_800,
      baseUnitPriceCents: 12_000,
      priceSource: 'manual_override',
      manualOverride: true,
      belowFloor: false,
      floorPriceCents: 9_000,
      floorExceptionId: null,
    });
    expect((await pool.query('SELECT below_floor FROM order_confirmations WHERE order_id = $1', [order.id])).rows[0]!.below_floor).toBe(false);
  }, 240_000);

  it('revalidates a raised floor at acceptance and requires coverage of every currently below-floor SKU', async () => {
    // --- Acceptance revalidation: floor raised after plan save, before accept ---
    const itemE = await createPublishedProduct(12_000);
    await setFloor(itemE.skuId, 10_000);
    const addedE = await addToCart(itemE.skuId, 10);
    expect(addedE.status).toBe(200);
    const orderE = await submitOrder();
    // Silver 10% => 10800 >= floor 10000, no exception needed.
    expect(orderE.lines[0]).toMatchObject({
      referenceUnitPriceCents: 10_800,
      priceSource: 'tier_discount',
      tierDiscountBps: 1_000,
    });
    const planE = await savePlanOk(orderE.id, [{ skuId: itemE.skuId, quantity: 10, unitPriceCents: 10_800 }]);
    expect(planE.plan.belowFloor).toBe(false);
    expect(planE.plan.requiresPriceApproval).toBe(false);
    expect(planE.plan.priceApproval).toBeNull();

    await setFloor(itemE.skuId, 11_000, 'floor raised after plan');
    const acceptBlocked = await acceptPlan(orderE.id);
    expect(acceptBlocked.status, JSON.stringify(acceptBlocked.body)).toBe(409);
    expect(acceptBlocked.body.error.code).toBe('floor_price_reapproval_required');
    expect(acceptBlocked.body).toMatchObject({
      approvalKind: 'BELOW_FLOOR',
      belowFloorSkuIds: [itemE.skuId],
      uncoveredSkuIds: [itemE.skuId],
    });
    const planStillSubmittable = await salesOrder(orderE.id);
    expect(planStillSubmittable.currentPlan.status).toBe('SUBMITTED');
    expect(planStillSubmittable.currentPlan.acceptance).toBeNull();

    const exceptionE = await createException({
      skuId: itemE.skuId,
      companyId,
      allowedMinUnitPriceCents: 10_800,
      validFrom: iso(-5 * 60 * 1000),
      validUntil: iso(2 * HOUR),
      reason: 'cover raised floor for this tier price',
    });
    // Exception is unbound => any policy (tier) covers it.
    await acceptPlanOk(orderE.id);
    const confirmE = await confirmOrder(orderE.id, [{ skuId: itemE.skuId, quantity: 10 }]);
    expect(confirmE.status, JSON.stringify(confirmE.body)).toBe(200);
    expect(confirmE.body.order.confirmation.finalLines[0]).toMatchObject({
      unitPriceCents: 10_800,
      tierDiscountBps: 1_000,
      belowFloor: true,
      floorPriceCents: 11_000,
      floorExceptionId: exceptionE.id,
    });

    // --- BELOW_FLOOR approval coverage must cover every currently below-floor SKU ---
    const itemG = await createPublishedProduct(12_000);
    const itemH = await createPublishedProduct(12_000);
    await setFloor(itemG.skuId, 10_000);
    const addedG = await addToCart(itemG.skuId, 10);
    expect(addedG.status).toBe(200);
    const addedH = await addToCart(itemH.skuId, 10);
    expect(addedH.status).toBe(200);
    const orderGH = await submitOrder();
    expect(orderGH.referenceTotalCents).toBe(216_000);
    expect(orderGH.lines.every((line: { priceSource: string }) => line.priceSource === 'tier_discount')).toBe(true);

    // G manual 9500 (< floor 10000 => BELOW_FLOOR); H at reference 10800 (no floor).
    const planGH = await savePlanOk(orderGH.id, [
      { skuId: itemG.skuId, quantity: 10, unitPriceCents: 9_500 },
      { skuId: itemH.skuId, quantity: 10, unitPriceCents: 10_800 },
    ]);
    expect(planGH.plan.belowFloor).toBe(true);
    expect(planGH.plan.requiresPriceApproval).toBe(true);
    expect(planGH.plan.priceApproval).toMatchObject({
      status: 'PENDING',
      kind: 'BELOW_FLOOR',
      belowFloorSkuIds: [itemG.skuId],
    });
    const approvalId = planGH.plan.priceApproval.id as string;
    await decideBelowFloorOk(approvalId, planGH.plan.version, 'G one-off below floor');
    await acceptPlanOk(orderGH.id);

    // Raise H's floor above its accepted price: H becomes below floor too. The
    // existing approval only covers G, so neither line is covered by the
    // "approval covers all currently below-floor SKUs" rule.
    await setFloor(itemH.skuId, 11_000, 'H floor raised after approval');
    const confirmBlocked = await confirmOrder(orderGH.id, [
      { skuId: itemG.skuId, quantity: 10 },
      { skuId: itemH.skuId, quantity: 10 },
    ]);
    expect(confirmBlocked.status, JSON.stringify(confirmBlocked.body)).toBe(409);
    expect(confirmBlocked.body.error.code).toBe('floor_price_reapproval_required');
    expect(confirmBlocked.body.belowFloorSkuIds).toEqual([itemG.skuId, itemH.skuId].sort());
    expect(confirmBlocked.body.uncoveredSkuIds).toEqual([itemG.skuId, itemH.skuId].sort());
    expect(await reserveCount(orderGH.id)).toBe(0);
    expect(await finalLineCount(orderGH.id)).toBe(0);

    // Covering only H leaves G uncovered (approval no longer covers all).
    const exceptionH = await createException({
      skuId: itemH.skuId,
      companyId,
      allowedMinUnitPriceCents: 10_800,
      validFrom: iso(-5 * 60 * 1000),
      validUntil: iso(2 * HOUR),
      reason: 'cover raised H floor',
    });
    const stillBlocked = await confirmOrder(orderGH.id, [
      { skuId: itemG.skuId, quantity: 10 },
      { skuId: itemH.skuId, quantity: 10 },
    ]);
    expect(stillBlocked.status, JSON.stringify(stillBlocked.body)).toBe(409);
    expect(stillBlocked.body.error.code).toBe('floor_price_reapproval_required');
    expect(stillBlocked.body.uncoveredSkuIds).toEqual([itemG.skuId]);

    // Covering G as well (valid exception) makes every below-floor line pass.
    const exceptionG = await createException({
      skuId: itemG.skuId,
      companyId,
      allowedMinUnitPriceCents: 9_500,
      validFrom: iso(-5 * 60 * 1000),
      validUntil: iso(2 * HOUR),
      reason: 'cover G below-floor price',
    });
    const confirmed = await confirmOrder(orderGH.id, [
      { skuId: itemG.skuId, quantity: 10 },
      { skuId: itemH.skuId, quantity: 10 },
    ]);
    expect(confirmed.status, JSON.stringify(confirmed.body)).toBe(200);
    const finals = confirmed.body.order.confirmation.finalLines as Array<Record<string, any>>;
    const finalG = finals.find(line => line.skuId === itemG.skuId)!;
    const finalH = finals.find(line => line.skuId === itemH.skuId)!;
    expect(finalG).toMatchObject({
      unitPriceCents: 9_500,
      priceSource: 'manual_override',
      belowFloor: true,
      floorPriceCents: 10_000,
      floorExceptionId: exceptionG.id,
    });
    expect(finalH).toMatchObject({
      unitPriceCents: 10_800,
      priceSource: 'tier_discount',
      belowFloor: true,
      floorPriceCents: 11_000,
      floorExceptionId: exceptionH.id,
    });
    expect(confirmed.body.order.confirmation.finalLines[0].breakdown.floor.approvalCoveredAllBelowFloor).toBe(false);
  }, 300_000);
});
