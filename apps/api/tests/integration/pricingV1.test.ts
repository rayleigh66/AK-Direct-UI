import { randomUUID } from 'node:crypto';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { createAuthRouter } from '../../src/auth/routes.js';
import type { AuthConfig } from '../../src/auth/types.js';
import { hashPassword } from '../../src/auth/password.js';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { checkReadiness } from '../../src/db/readiness.js';
import { HttpError } from '../../src/http/errors.js';
import { createAdminPricingRouter } from '../../src/pricing/routes.js';
import { runNotificationWorkerOnce } from '../../src/notifications/worker.js';
import { STEP_UP_HEADER } from '../../src/security/stepUp.js';
import { assertSafeTestDatabase } from '../support/testDatabaseSafety.js';
import {
  TEST_SECURITY_KEY,
  ensureInternalMfaEnrollment,
  prepareInternalSecondFactor,
} from '../support/internalMfa.js';

/**
 * P12–P15 pricing configuration integration: base/floor price changes with
 * step-up/history/outbox, tier configuration + migration, promotions with
 * overlap/policy/base validation, admin-scoped floor exceptions and the engine
 * quote preview. Mounted on a test-only express app with the real auth router
 * and the pricing router (production mount is `/api/admin/pricing` in app.ts).
 */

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
interface LoggedIn {
  agent: TestAgent;
  csrf: string;
}

let pool: Pool;
let app: Express;
let adminId = '';
let managerId = '';
let salesId = '';
let sku1: { skuId: string; productId: string; skuCode: string };
let sku2: { skuId: string; productId: string; skuCode: string };
let companyAId = '';
let companyBId = '';
let admin: LoggedIn;
let manager: LoggedIn;
let sales: LoggedIn;

const EMAILS = {
  admin: 'pricing.admin@example.test',
  manager: 'pricing.manager@example.test',
  sales: 'pricing.sales@example.test',
};

function post(actor: LoggedIn, pathName: string, body: unknown, headers: Record<string, string> = {}) {
  let req = actor.agent.post(pathName).set('X-CSRF-Token', actor.csrf);
  for (const [key, value] of Object.entries(headers)) req = req.set(key, value);
  return req.send(body as object);
}
function patch(actor: LoggedIn, pathName: string, body: unknown) {
  return actor.agent.patch(pathName).set('X-CSRF-Token', actor.csrf).send(body as object);
}
function put(actor: LoggedIn, pathName: string, body: unknown, headers: Record<string, string> = {}) {
  let req = actor.agent.put(pathName).set('X-CSRF-Token', actor.csrf);
  for (const [key, value] of Object.entries(headers)) req = req.set(key, value);
  return req.send(body as object);
}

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

async function loginOn(targetApp: Express, username: string): Promise<LoggedIn> {
  const agent = request.agent(targetApp);
  const csrf = await agent.get('/api/auth/csrf');
  expect(csrf.status).toBe(200);
  const totpCode = await prepareInternalSecondFactor(pool, username);
  const response = await agent
    .post('/api/auth/login')
    .set('X-CSRF-Token', csrf.body.csrfToken)
    .send({ username, password: PASSWORD, totpCode });
  expect(response.status).toBe(200);
  return { agent, csrf: csrf.body.csrfToken };
}

async function login(username: string): Promise<LoggedIn> {
  const agent = request.agent(app);
  const csrf = await agent.get('/api/auth/csrf');
  expect(csrf.status).toBe(200);
  const totpCode = await prepareInternalSecondFactor(pool, username);
  const response = await agent
    .post('/api/auth/login')
    .set('X-CSRF-Token', csrf.body.csrfToken)
    .send({ username, password: PASSWORD, totpCode });
  expect(response.status).toBe(200);
  return { agent, csrf: csrf.body.csrfToken };
}

async function issueStepUp(
  actor: LoggedIn,
  username: string,
  action: string,
  target: string,
  params: unknown
): Promise<string> {
  const totpCode = await prepareInternalSecondFactor(pool, username);
  const response = await post(
    actor,
    '/api/auth/step-up',
    { action, target, params, password: PASSWORD, totpCode },
    {}
  );
  expect(response.status).toBe(200);
  return response.body.stepUpToken as string;
}

async function insertSku(productCode: string, skuCode: string, basePriceCents: number): Promise<{ skuId: string; productId: string; skuCode: string }> {
  const productId = randomUUID();
  const skuId = randomUUID();
  await pool.query(
    `INSERT INTO products (id, brand_id, product_code, title, title_en, category, published)
     VALUES ($1, 'brand-aoking', $2, $3, $4, 'Business Backpacks', true)`,
    [productId, productCode, `定价商品 ${productCode}`, `Pricing Product ${productCode}`]
  );
  await pool.query(
    `INSERT INTO product_skus
      (id, product_id, sku_code, color_name, color_name_en, color_hex, base_price_cents, sellable_status)
     VALUES ($1, $2, $3, '黑', 'Black', '#111111', $4, 'active')`,
    [skuId, productId, skuCode, basePriceCents]
  );
  return { skuId, productId, skuCode };
}

async function insertCompany(code: string): Promise<string> {
  const id = randomUUID();
  await pool.query(
    `INSERT INTO customer_companies
      (id, customer_code, short_name, country_alpha3, status, created_at, updated_at)
     VALUES ($1, $2, $3, 'USA', 'active', now(), now())`,
    [id, code, `Pricing Customer ${code}`]
  );
  return id;
}

describeDb('V1 pricing P12–P15 configuration, step-up, promotions, exceptions and engine quote', () => {
  beforeAll(async () => {
    if (!safeDatabase) return;
    await resetSchema();
    await runMigrations(databaseUrl());
    pool = createPool(databaseUrl());
    app = express();
    app.use(express.json({ limit: '1mb' }));
    app.use('/api/auth', createAuthRouter(pool, config));
    app.use('/api/admin/pricing', createAdminPricingRouter(pool, config));
    app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
      if (error instanceof HttpError) {
        res.status(error.status).json({ error: { code: error.code, message: error.message }, ...(error.details ?? {}) });
        return;
      }
      res.status(500).json({ error: { code: 'internal_error', message: 'Unexpected server error.' } });
    });

    adminId = await createInternal('Pricing Admin', EMAILS.admin, ['admin']);
    managerId = await createInternal('Pricing Manager', EMAILS.manager, ['business_admin']);
    salesId = await createInternal('Pricing Sales', EMAILS.sales, ['sales']);
    admin = await login(EMAILS.admin);
    manager = await login(EMAILS.manager);
    sales = await login(EMAILS.sales);

    sku1 = await insertSku('PRC-001', 'PRC-001-BLK', 12_000);
    sku2 = await insertSku('PRC-002', 'PRC-002-BLK', 20_000);
    companyAId = await insertCompany('C000911');
    companyBId = await insertCompany('C000912');
  }, 120_000);

  afterAll(async () => {
    if (!safeDatabase) return;
    await pool.end();
    await resetSchema();
  }, 30_000);

  it('P12: base/floor price permissions, step-up binding, history, audit and mandatory admin outbox', async () => {
    // Base price: pricing.base.write (manager has it, sales does not).
    const salesBase = await put(sales, `/api/admin/pricing/skus/${sku1.skuId}/base-price`, {
      basePriceCents: 13_000,
      reason: 'sales attempt',
    });
    expect(salesBase.status).toBe(403);
    const managerBase = await put(manager, `/api/admin/pricing/skus/${sku1.skuId}/base-price`, {
      basePriceCents: 12_000,
      reason: 'cost update',
    });
    expect(managerBase.status).toBe(200);
    expect(managerBase.body).toMatchObject({
      skuId: sku1.skuId,
      basePriceCents: 12_000,
      floorPriceCents: null,
      priceHistoryId: '',
    });
    // Same value is an idempotent no-op: still 200, no history row is written.
    expect((await pool.query('SELECT count(*)::int AS count FROM sku_price_history WHERE sku_id = $1', [sku1.skuId])).rows[0].count).toBe(0);

    const changedBase = await put(manager, `/api/admin/pricing/skus/${sku1.skuId}/base-price`, {
      basePriceCents: 12_500,
      reason: 'cost update',
    });
    expect(changedBase.status).toBe(200);
    expect(changedBase.body.priceHistoryId).toBeTruthy();
    expect(
      (await pool.query('SELECT old_base_price_cents, new_base_price_cents, reason FROM sku_price_history WHERE sku_id = $1', [sku1.skuId])).rows
    ).toEqual([{ old_base_price_cents: 12_000, new_base_price_cents: 12_500, reason: 'cost update' }]);
    expect(
      (await pool.query("SELECT version FROM pricing_policy_versions WHERE policy_type = 'BASE_PRICE' AND policy_id = $1 ORDER BY version", [sku1.skuId])).rows
    ).toEqual([{ version: 1 }]);

    // Floor price change requires step-up bound to action/target/params.
    const noStepUp = await put(manager, `/api/admin/pricing/skus/${sku1.skuId}/floor-price`, {
      floorPriceCents: 11_000,
      reason: 'margin floor',
    });
    expect(noStepUp.status).toBe(403);
    expect(noStepUp.body.error.code).toBe('step_up_required');

    // A token bound to different params cannot be reused for another amount.
    const wrongParamsToken = await issueStepUp(
      manager,
      EMAILS.manager,
      'FLOOR_PRICE_CHANGE',
      `sku:${sku1.skuId}`,
      { floorPriceCents: 11_001 }
    );
    const mismatched = await put(
      manager,
      `/api/admin/pricing/skus/${sku1.skuId}/floor-price`,
      { floorPriceCents: 11_000, reason: 'margin floor' },
      { [STEP_UP_HEADER]: wrongParamsToken }
    );
    expect(mismatched.status).toBe(403);
    expect(mismatched.body.error.code).toBe('step_up_required');

    const token = await issueStepUp(manager, EMAILS.manager, 'FLOOR_PRICE_CHANGE', `sku:${sku1.skuId}`, {
      floorPriceCents: 11_000,
    });
    const floorSet = await put(
      manager,
      `/api/admin/pricing/skus/${sku1.skuId}/floor-price`,
      { floorPriceCents: 11_000, reason: 'margin floor' },
      { [STEP_UP_HEADER]: token }
    );
    expect(floorSet.status).toBe(200);
    expect(floorSet.body).toMatchObject({
      skuId: sku1.skuId,
      basePriceCents: 12_500,
      floorPriceCents: 11_000,
      historyId: expect.any(String),
      stepUpChallengeId: expect.any(String),
    });
    const floorHistory = await pool.query(
      'SELECT old_floor_price_cents, new_floor_price_cents, reason, step_up_challenge_id FROM sku_floor_price_history WHERE sku_id = $1',
      [sku1.skuId]
    );
    expect(floorHistory.rows).toEqual([
      {
        old_floor_price_cents: null,
        new_floor_price_cents: 11_000,
        reason: 'margin floor',
        step_up_challenge_id: floorSet.body.stepUpChallengeId,
      },
    ]);
    // Mandatory admin outbox notification is enqueued in the same transaction.
    const outbox = await pool.query(
      "SELECT event_type, category_id, mandatory, payload FROM domain_outbox WHERE event_type = 'PRICE_FLOOR_CHANGED'"
    );
    expect(outbox.rows).toHaveLength(1);
    expect(outbox.rows[0]).toMatchObject({ event_type: 'PRICE_FLOOR_CHANGED', category_id: 'approval', mandatory: true });
    expect(outbox.rows[0].payload).toMatchObject({
      skuId: sku1.skuId,
      skuCode: sku1.skuCode,
      oldFloorPriceCents: null,
      newFloorPriceCents: 11_000,
      actorName: expect.any(String),
      oldPriceUsd: '—',
      newPriceUsd: '$110.00',
    });
    // The mandatory admin notification must be deliverable end-to-end: the
    // worker renders the PRICE_FLOOR_CHANGED template with this payload (a
    // missing field used to dead-letter the event as config_error).
    const floorOutbox = await pool.query(
      "SELECT id FROM domain_outbox WHERE event_type = 'PRICE_FLOOR_CHANGED'"
    );
    await runNotificationWorkerOnce(pool, { followupReminders: false, alertProducers: false });
    const delivered = await pool.query(
      'SELECT status, last_error_code, last_error_summary FROM domain_outbox WHERE id = $1',
      [floorOutbox.rows[0].id]
    );
    expect(delivered.rows[0]).toMatchObject({ status: 'delivered', last_error_code: null, last_error_summary: null });
    const floorNotifications = await pool.query(
      "SELECT count(*)::int AS count FROM notifications WHERE event_type = 'PRICE_FLOOR_CHANGED'"
    );
    expect(floorNotifications.rows[0].count).toBeGreaterThan(0);
    // Audit row records old/new values and the step-up challenge.
    const audit = await pool.query(
      "SELECT details FROM audit_logs WHERE action = 'UPDATE_FLOOR_PRICE' AND target_id = $1",
      [sku1.skuId]
    );
    expect(audit.rows[0].details).toMatchObject({
      oldFloorPriceCents: null,
      newFloorPriceCents: 11_000,
      stepUpChallengeId: floorSet.body.stepUpChallengeId,
    });
    expect(
      (await pool.query("SELECT version FROM pricing_policy_versions WHERE policy_type = 'FLOOR_PRICE' AND policy_id = $1", [sku1.skuId])).rows
    ).toEqual([{ version: 1 }]);

    // A consumed step-up token cannot be replayed.
    const replay = await put(
      manager,
      `/api/admin/pricing/skus/${sku1.skuId}/floor-price`,
      { floorPriceCents: 11_000, reason: 'replay' },
      { [STEP_UP_HEADER]: token }
    );
    expect(replay.status).toBe(403);
    expect(replay.body.error.code).toBe('step_up_required');

    // Base price below the floor is rejected (floor is never auto-adjusted).
    const belowFloor = await put(manager, `/api/admin/pricing/skus/${sku1.skuId}/base-price`, {
      basePriceCents: 10_000,
      reason: 'too low',
    });
    expect(belowFloor.status).toBe(409);
    expect(belowFloor.body.error.code).toBe('floor_exceeds_base_price');
    expect((await pool.query('SELECT base_price_cents, floor_price_cents FROM product_skus WHERE id = $1', [sku1.skuId])).rows[0]).toEqual({
      base_price_cents: 12_500,
      floor_price_cents: 11_000,
    });

    // A floor above the base price is rejected.
    const aboveBaseToken = await issueStepUp(manager, EMAILS.manager, 'FLOOR_PRICE_CHANGE', `sku:${sku1.skuId}`, {
      floorPriceCents: 13_000,
    });
    const aboveBase = await put(
      manager,
      `/api/admin/pricing/skus/${sku1.skuId}/floor-price`,
      { floorPriceCents: 13_000, reason: 'above base' },
      { [STEP_UP_HEADER]: aboveBaseToken }
    );
    expect(aboveBase.status).toBe(409);
    expect(aboveBase.body.error.code).toBe('floor_exceeds_base_price');

    // Clearing the floor (null) is allowed with a fresh step-up and keeps history.
    const clearToken = await issueStepUp(manager, EMAILS.manager, 'FLOOR_PRICE_CHANGE', `sku:${sku1.skuId}`, {
      floorPriceCents: null,
    });
    const cleared = await put(
      manager,
      `/api/admin/pricing/skus/${sku1.skuId}/floor-price`,
      { floorPriceCents: null, reason: 'temporary removal' },
      { [STEP_UP_HEADER]: clearToken }
    );
    expect(cleared.status).toBe(200);
    expect(cleared.body.floorPriceCents).toBeNull();

    // Restore the floor for the following pricing tests.
    const restoreToken = await issueStepUp(manager, EMAILS.manager, 'FLOOR_PRICE_CHANGE', `sku:${sku1.skuId}`, {
      floorPriceCents: 9_000,
    });
    const restored = await put(
      manager,
      `/api/admin/pricing/skus/${sku1.skuId}/floor-price`,
      { floorPriceCents: 9_000, reason: 'restore floor' },
      { [STEP_UP_HEADER]: restoreToken }
    );
    expect(restored.status).toBe(200);

    // History endpoints.
    const skuHistory = await manager.agent.get(`/api/admin/pricing/skus/${sku1.skuId}/floor-price/history`);
    expect(skuHistory.status).toBe(200);
    expect(skuHistory.body.floorPriceHistory).toHaveLength(3);
    expect(skuHistory.body.floorPriceHistory.map((row: { newFloorPriceCents: number | null }) => row.newFloorPriceCents)).toEqual([
      9_000,
      null,
      11_000,
    ]);
    expect(skuHistory.body.basePriceHistory).toHaveLength(1);
    const allHistory = await admin.agent.get('/api/admin/pricing/history');
    expect(allHistory.status).toBe(200);
    expect(allHistory.body.floorPriceHistory.length).toBeGreaterThanOrEqual(3);

    // Leave no floor configured so the promotion/exception test sets its own.
    const cleanToken = await issueStepUp(manager, EMAILS.manager, 'FLOOR_PRICE_CHANGE', `sku:${sku1.skuId}`, {
      floorPriceCents: null,
    });
    const cleaned = await put(
      manager,
      `/api/admin/pricing/skus/${sku1.skuId}/floor-price`,
      { floorPriceCents: null, reason: 'cleanup for next test' },
      { [STEP_UP_HEADER]: cleanToken }
    );
    expect(cleaned.status).toBe(200);
    expect(cleaned.body.floorPriceCents).toBeNull();
    void salesId;
  }, 120_000);

  it('P14: promotions, tiers, scoped floor exceptions and engine quote', async () => {
    const now = Date.now();
    const iso = (offsetMs: number) => new Date(now + offsetMs).toISOString();
    const hour = 60 * 60 * 1000;

    // --- Promotions ---------------------------------------------------------
    const p1 = await post(manager, '/api/admin/pricing/promotions', {
      name: 'Launch fixed price',
      discountType: 'FIXED_UNIT_PRICE',
      fixedUnitPriceCents: 8_000,
      startsAt: iso(-hour),
      endsAt: iso(hour),
      status: 'DRAFT',
      skuIds: [sku1.skuId],
    });
    expect(p1.status).toBe(201);
    expect(p1.body).toMatchObject({
      name: 'Launch fixed price',
      discountType: 'FIXED_UNIT_PRICE',
      fixedUnitPriceCents: 8_000,
      status: 'DRAFT',
      tierStackable: false,
      skuIds: [sku1.skuId],
    });
    expect((await patch(manager, `/api/admin/pricing/promotions/${p1.body.id}`, { name: 'Launch fixed price' })).body.status).toBe('DRAFT');
    const activated = await post(manager, `/api/admin/pricing/promotions/${p1.body.id}/status`, { status: 'ACTIVE' });
    expect(activated.status).toBe(200);
    expect(activated.body.status).toBe('ACTIVE');

    // Overlapping active promotion is rejected.
    const p2 = await post(manager, '/api/admin/pricing/promotions', {
      name: 'Overlapping promo',
      discountType: 'PERCENTAGE',
      discountBp: 1_000,
      startsAt: iso(30 * 60 * 1000),
      endsAt: iso(2 * hour),
      status: 'DRAFT',
      skuIds: [sku1.skuId],
    });
    expect(p2.status).toBe(201);
    const overlap = await post(manager, `/api/admin/pricing/promotions/${p2.body.id}/status`, { status: 'ACTIVE' });
    expect(overlap.status).toBe(409);
    expect(overlap.body.error.code).toBe('promotion_overlap');
    // Making the window adjacent (starts exactly when p1 ends) is accepted.
    const adjacent = await patch(manager, `/api/admin/pricing/promotions/${p2.body.id}`, {
      startsAt: iso(hour),
      endsAt: iso(2 * hour),
    });
    expect(adjacent.status).toBe(200);
    expect((await post(manager, `/api/admin/pricing/promotions/${p2.body.id}/status`, { status: 'ACTIVE' })).status).toBe(200);

    // Fixed price above base and percentage above the policy cap are rejected.
    const aboveBase = await post(manager, '/api/admin/pricing/promotions', {
      name: 'Above base',
      discountType: 'FIXED_UNIT_PRICE',
      fixedUnitPriceCents: 25_000,
      startsAt: iso(-hour),
      endsAt: iso(hour),
      skuIds: [sku2.skuId],
    });
    expect(aboveBase.status).toBe(422);
    expect(aboveBase.body.error.code).toBe('promotion_above_base_price');
    const overCap = await post(manager, '/api/admin/pricing/promotions', {
      name: 'Over cap',
      discountType: 'PERCENTAGE',
      discountBp: 6_000,
      startsAt: iso(-hour),
      endsAt: iso(hour),
      skuIds: [sku2.skuId],
    });
    expect(overCap.status).toBe(422);
    expect(overCap.body.error.code).toBe('promotion_discount_exceeds_policy');
    const badWindow = await post(manager, '/api/admin/pricing/promotions', {
      name: 'Bad window',
      discountType: 'PERCENTAGE',
      discountBp: 1_000,
      startsAt: iso(hour),
      endsAt: iso(hour),
      skuIds: [sku2.skuId],
    });
    expect(badWindow.status).toBe(400);

    // --- Engine quote: promotions + tiers ------------------------------------
    const quote = async (companyId: string, skuIds: string[]) => {
      const response = await manager.agent.get(
        `/api/admin/pricing/quote?companyId=${companyId}&skuIds=${skuIds.join(',')}`
      );
      expect(response.status).toBe(200);
      return response.body as {
        policy: { tierMaxDiscountBps: number; promotionMaxDiscountBps: number; roundingMode: string };
        quotes: Array<{ skuId: string; skuCode: string; quote: Record<string, any> }>;
      };
    };
    const firstQuote = await quote(companyAId, [sku1.skuId, sku2.skuId]);
    expect(firstQuote.policy).toMatchObject({ tierMaxDiscountBps: 5_000, promotionMaxDiscountBps: 5_000, roundingMode: 'HALF_UP' });
    const q1 = firstQuote.quotes.find(entry => entry.skuId === sku1.skuId)!.quote;
    expect(q1).toMatchObject({
      status: 'ok',
      unitPriceCents: 8_000,
      priceSource: 'promotion',
      promotion: { id: p1.body.id, fixedUnitPriceCents: 8_000 },
      tierApplied: false,
    });
    expect(firstQuote.quotes.find(entry => entry.skuId === sku2.skuId)!.quote).toMatchObject({
      status: 'ok',
      unitPriceCents: 20_000,
      priceSource: 'base',
    });

    // Tiers: create basic + silver; cap and duplicate validations.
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
      name: '银牌',
      nameEn: 'Silver',
      discountBp: 1_000,
      minPurchaseCents: 100_000,
      sortOrder: 2,
    });
    expect(silver.status).toBe(201);
    const overCapTier = await post(manager, '/api/admin/pricing/tiers', {
      code: 'tier-over',
      name: '超限',
      nameEn: 'Over cap',
      discountBp: 6_000,
      minPurchaseCents: 200_000,
    });
    expect(overCapTier.status).toBe(422);
    expect(overCapTier.body.error.code).toBe('tier_discount_exceeds_policy');
    const duplicateTier = await post(manager, '/api/admin/pricing/tiers', {
      code: 'tier-dup',
      name: '重复门槛',
      nameEn: 'Duplicate threshold',
      discountBp: 500,
      minPurchaseCents: 100_000,
    });
    expect(duplicateTier.status).toBe(409);

    // Assign company A to silver: non-stacked promo replaces the tier price.
    await pool.query('UPDATE customer_companies SET tier_id = $2 WHERE id = $1', [companyAId, silver.body.id]);
    const stackedOff = await quote(companyAId, [sku1.skuId]);
    expect(stackedOff.quotes[0]!.quote).toMatchObject({ status: 'ok', unitPriceCents: 8_000, priceSource: 'promotion', tierApplied: false, tier: { tierId: silver.body.id, discountBps: 1_000 } });

    // Enabling tierStackable stacks the tier on the fixed promo price: 8000 * 0.9 = 7200.
    const stackPatch = await patch(manager, `/api/admin/pricing/promotions/${p1.body.id}`, { tierStackable: true });
    expect(stackPatch.status).toBe(200);
    expect(stackPatch.body.tierStackable).toBe(true);
    const stacked = await quote(companyAId, [sku1.skuId]);
    expect(stacked.quotes[0]!.quote).toMatchObject({
      status: 'ok',
      unitPriceCents: 7_200,
      priceSource: 'promotion_stacked',
      tierApplied: true,
      discountCents: 5_300,
    });
    expect((await patch(manager, `/api/admin/pricing/promotions/${p1.body.id}`, { tierStackable: false })).status).toBe(200);

    // --- Floor price + exception gating -------------------------------------
    const setFloor = async (skuId: string, floorPriceCents: number | null) => {
      const token = await issueStepUp(manager, EMAILS.manager, 'FLOOR_PRICE_CHANGE', `sku:${skuId}`, { floorPriceCents });
      const response = await put(
        manager,
        `/api/admin/pricing/skus/${skuId}/floor-price`,
        { floorPriceCents, reason: 'pricing test floor' },
        { [STEP_UP_HEADER]: token }
      );
      expect(response.status).toBe(200);
    };
    await setFloor(sku1.skuId, 9_000);
    await setFloor(sku2.skuId, 15_000);

    const blocked = await quote(companyAId, [sku1.skuId, sku2.skuId]);
    const blocked1 = blocked.quotes.find(entry => entry.skuId === sku1.skuId)!.quote;
    expect(blocked1).toMatchObject({
      status: 'blocked',
      unitPriceCents: null,
      computedUnitPriceCents: 8_000,
      floorPriceCents: 9_000,
      floorRequiredException: true,
      blockers: [{ code: 'below_floor_price', floorPriceCents: 9_000, candidateUnitPriceCents: 8_000 }],
    });
    // sku2: silver tier 10% on 20000 = 18000 >= floor 15000.
    expect(blocked.quotes.find(entry => entry.skuId === sku2.skuId)!.quote).toMatchObject({
      status: 'ok',
      unitPriceCents: 18_000,
      priceSource: 'tier',
      floorRequiredException: false,
    });

    // Only the highest administrator may create floor exceptions.
    const managerException = await post(manager, '/api/admin/pricing/floor-exceptions', {
      skuId: sku1.skuId,
      allowedMinUnitPriceCents: 8_000,
      validFrom: iso(-10 * 60 * 1000),
      validUntil: iso(2 * hour),
      reason: 'launch support',
    });
    expect(managerException.status).toBe(403);

    const createException = async (
      input: {
        skuId: string;
        companyId?: string | null;
        tierId?: string | null;
        promotionId?: string | null;
        allowedMinUnitPriceCents: number;
        validFrom: string;
        validUntil: string;
        reason: string;
      }
    ) => {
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
      const token = await issueStepUp(admin, EMAILS.admin, 'FLOOR_EXCEPTION_CHANGE', `sku:${input.skuId}`, params);
      return post(admin, '/api/admin/pricing/floor-exceptions', params, { [STEP_UP_HEADER]: token });
    };

    // A bound (min >= floor) exception is rejected at creation.
    const notBelowFloor = await createException({
      skuId: sku1.skuId,
      allowedMinUnitPriceCents: 9_000,
      validFrom: iso(-10 * 60 * 1000),
      validUntil: iso(2 * hour),
      reason: 'does not relax the floor',
    });
    expect(notBelowFloor.status).toBe(422);
    expect(notBelowFloor.body.error.code).toBe('exception_not_below_floor');

    const e1 = await createException({
      skuId: sku1.skuId,
      promotionId: p1.body.id,
      allowedMinUnitPriceCents: 8_000,
      validFrom: iso(-10 * 60 * 1000),
      validUntil: iso(2 * hour),
      reason: 'launch support',
    });
    expect(e1.status).toBe(201);
    expect(e1.body).toMatchObject({
      skuId: sku1.skuId,
      promotionId: p1.body.id,
      allowedMinUnitPriceCents: 8_000,
      status: 'ACTIVE',
      approverIsAdmin: true,
    });
    const withException = await quote(companyAId, [sku1.skuId]);
    expect(withException.quotes[0]!.quote).toMatchObject({
      status: 'ok',
      unitPriceCents: 8_000,
      floorRequiredException: true,
      matchedExceptionId: e1.body.id,
    });

    // A company-scoped exception for company B does not leak to company A.
    const e3 = await createException({
      skuId: sku1.skuId,
      companyId: companyBId,
      allowedMinUnitPriceCents: 8_000,
      validFrom: iso(-10 * 60 * 1000),
      validUntil: iso(30 * 60 * 1000),
      reason: 'company B launch',
    });
    expect(e3.status).toBe(201);
    const companyBQuote = await quote(companyBId, [sku1.skuId]);
    expect(companyBQuote.quotes[0]!.quote).toMatchObject({ status: 'ok', unitPriceCents: 8_000, matchedExceptionId: e3.body.id });

    // Revoking E1 leaves company A blocked; company B is still covered by E3.
    const revokeToken = await issueStepUp(admin, EMAILS.admin, 'FLOOR_EXCEPTION_CHANGE', `floor_exception:${e1.body.id}`, {
      operation: 'REVOKE',
      reason: 'promotion ended early',
    });
    const revoked = await post(
      admin,
      `/api/admin/pricing/floor-exceptions/${e1.body.id}/revoke`,
      { reason: 'promotion ended early' },
      { [STEP_UP_HEADER]: revokeToken }
    );
    expect(revoked.status).toBe(200);
    expect(revoked.body.status).toBe('REVOKED');
    const afterRevokeA = await quote(companyAId, [sku1.skuId]);
    expect(afterRevokeA.quotes[0]!.quote).toMatchObject({ status: 'blocked', unitPriceCents: null });
    const e3Eval = afterRevokeA.quotes[0]!.quote.exceptionEvaluations.find(
      (entry: { exceptionId: string }) => entry.exceptionId === e3.body.id
    );
    expect(e3Eval).toMatchObject({
      eligible: false,
      reasons: expect.arrayContaining(['company_not_in_scope']),
    });
    const afterRevokeB = await quote(companyBId, [sku1.skuId]);
    expect(afterRevokeB.quotes[0]!.quote).toMatchObject({ status: 'ok', unitPriceCents: 8_000, matchedExceptionId: e3.body.id });

    // An exception that is already expired at approval time cannot be created
    // (no retroactive approval); one approved just before its window ends stops
    // matching once the window has passed.
    const alreadyExpired = await createException({
      skuId: sku1.skuId,
      allowedMinUnitPriceCents: 8_000,
      validFrom: iso(-2 * hour),
      validUntil: iso(-hour),
      reason: 'retroactive window',
    });
    expect(alreadyExpired.status).toBe(422);
    expect(alreadyExpired.body.error.code).toBe('exception_approved_after_window');
    const e4 = await createException({
      skuId: sku1.skuId,
      allowedMinUnitPriceCents: 8_000,
      validFrom: iso(-10 * 60 * 1000),
      validUntil: iso(4_000),
      reason: 'short window',
    });
    expect(e4.status).toBe(201);
    await new Promise(resolve => setTimeout(resolve, 4_500));
    const afterExpired = await quote(companyAId, [sku1.skuId]);
    expect(afterExpired.quotes[0]!.quote).toMatchObject({ status: 'blocked' });
    const e4Eval = afterExpired.quotes[0]!.quote.exceptionEvaluations.find(
      (entry: { exceptionId: string }) => entry.exceptionId === e4.body.id
    );
    expect(e4Eval).toMatchObject({ eligible: false, reasons: expect.arrayContaining(['expired']) });

    // Active exception list (admin only).
    const list = await admin.agent.get('/api/admin/pricing/floor-exceptions?status=ACTIVE');
    expect(list.status).toBe(200);
    expect(list.body.exceptions.map((row: { id: string }) => row.id)).toEqual(expect.arrayContaining([e3.body.id, e4.body.id]));
    const salesList = await sales.agent.get('/api/admin/pricing/floor-exceptions');
    expect(salesList.status).toBe(403);

    // Disabling the promotion lets the tier price (10800 >= 9000) through.
    const disabled = await post(manager, `/api/admin/pricing/promotions/${p1.body.id}/status`, { status: 'DISABLED' });
    expect(disabled.status).toBe(200);
    expect(disabled.body.status).toBe('DISABLED');
    const tierPrice = await quote(companyAId, [sku1.skuId, sku2.skuId]);
    expect(tierPrice.quotes.find(entry => entry.skuId === sku1.skuId)!.quote).toMatchObject({
      status: 'ok',
      unitPriceCents: 11_250,
      priceSource: 'tier',
    });

    // --- Tier deactivation migration ----------------------------------------
    const gold = await post(manager, '/api/admin/pricing/tiers', {
      code: 'tier-gold',
      name: '金牌',
      nameEn: 'Gold',
      discountBp: 2_000,
      minPurchaseCents: 200_000,
      sortOrder: 3,
    });
    expect(gold.status).toBe(201);
    const deactivated = await post(manager, `/api/admin/pricing/tiers/${silver.body.id}/deactivate`, {
      replacementTierId: gold.body.id,
      reason: 'tier restructure',
    });
    expect(deactivated.status).toBe(200);
    expect(deactivated.body.tier).toMatchObject({ active: false, replacedByTierId: gold.body.id });
    expect(deactivated.body.migration).toMatchObject({
      fromTierId: silver.body.id,
      toTierId: gold.body.id,
      affectedCompanyCount: 1,
      reason: 'tier restructure',
    });
    expect((await pool.query('SELECT tier_id FROM customer_companies WHERE id = $1', [companyAId])).rows[0].tier_id).toBe(gold.body.id);
    const migrationHistory = await pool.query(
      "SELECT previous_tier_id, new_tier_id, change_reason, migration_batch_id FROM customer_tier_history WHERE company_id = $1",
      [companyAId]
    );
    expect(migrationHistory.rows).toEqual([
      {
        previous_tier_id: silver.body.id,
        new_tier_id: gold.body.id,
        change_reason: 'TIER_DISABLED_MIGRATION',
        migration_batch_id: deactivated.body.migration.batchId,
      },
    ]);
    // Gold tier (20%) now applies: 12500 * 0.8 = 10000 >= floor 9000.
    const goldQuote = await quote(companyAId, [sku1.skuId, sku2.skuId]);
    expect(goldQuote.quotes.find(entry => entry.skuId === sku1.skuId)!.quote).toMatchObject({
      status: 'ok',
      unitPriceCents: 10_000,
      priceSource: 'tier',
    });
    expect(goldQuote.quotes.find(entry => entry.skuId === sku2.skuId)!.quote).toMatchObject({
      status: 'ok',
      unitPriceCents: 16_000,
      priceSource: 'tier',
    });

    // Permissions: sales cannot manage promotions/tiers, but may read the quote.
    expect((await sales.agent.get('/api/admin/pricing/promotions')).status).toBe(403);
    expect((await sales.agent.get('/api/admin/pricing/tiers')).status).toBe(403);
    expect((await sales.agent.get(`/api/admin/pricing/quote?companyId=${companyAId}&skuIds=${sku1.skuId}`)).status).toBe(200);
    expect((await post(sales, '/api/admin/pricing/tiers', { code: 'x-tier', name: 'x', nameEn: 'x', discountBp: 0, minPurchaseCents: 1 })).status).toBe(403);

    // Policy versions + quotation metadata.
    const versions = await admin.agent.get('/api/admin/pricing/policy-versions?policyType=PROMOTION');
    expect(versions.status).toBe(200);
    expect(versions.body.versions.length).toBeGreaterThanOrEqual(4);
    const allVersions = await admin.agent.get('/api/admin/pricing/policy-versions');
    expect(allVersions.body.versions.some((row: { policyType: string }) => row.policyType === 'TIER')).toBe(true);
    const badQuote = await manager.agent.get('/api/admin/pricing/quote?skuIds=' + sku1.skuId);
    expect(badQuote.status).toBe(400);
  }, 180_000);

  it('is mounted at /api/admin/pricing in the real app and enforces step-up there', async () => {
    const realApp = createApp({ checkReadiness: () => checkReadiness(pool), auth: { pool, config } });
    const realAdmin = await loginOn(realApp, EMAILS.manager);
    const tiers = await realAdmin.agent.get('/api/admin/pricing/tiers');
    expect(tiers.status).toBe(200);
    expect(tiers.body.tiers.length).toBeGreaterThanOrEqual(3);
    const quote = await realAdmin.agent.get(
      `/api/admin/pricing/quote?companyId=${companyAId}&skuIds=${sku1.skuId}`
    );
    expect(quote.status).toBe(200);
    expect(quote.body.quotes[0].quote).toMatchObject({ status: 'ok', unitPriceCents: 10_000, priceSource: 'tier' });
    // Step-up is still enforced through the real app stack.
    const noStepUp = await realAdmin.agent
      .put(`/api/admin/pricing/skus/${sku1.skuId}/floor-price`)
      .set('X-CSRF-Token', realAdmin.csrf)
      .send({ floorPriceCents: 9_500, reason: 'no step-up' });
    expect(noStepUp.status).toBe(403);
    expect(noStepUp.body.error.code).toBe('step_up_required');
    // The mounted route is covered by the shared error handler (top-level details).
    const missing = await realAdmin.agent.get('/api/admin/pricing/skus/not-a-uuid/floor-price/history');
    expect(missing.status).toBe(400);
  }, 120_000);
});
