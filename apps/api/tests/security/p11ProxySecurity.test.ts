import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assertSafeTestDatabase } from '../support/testDatabaseSafety.js';
import { TEST_SECURITY_KEY } from '../support/internalMfa.js';
import { createApp } from '../../src/app.js';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { checkReadiness } from '../../src/db/readiness.js';
import type { AuthConfig } from '../../src/auth/types.js';

const safeDatabase = process.env.TEST_DATABASE_URL
  ? assertSafeTestDatabase(process.env.TEST_DATABASE_URL)
  : null;
const describeDb = safeDatabase ? describe : describe.skip;
const databaseUrl = () => safeDatabase!.databaseUrl;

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

const ADMIN_ID = randomUUID();
const SALES_ID = randomUUID();
const COMPANY_ID = randomUUID();
const CUSTOMER_ID = randomUUID();
const ORDER_ID = randomUUID();
const ADMIN_TOKEN = randomBytes(32).toString('base64url');
const SALES_TOKEN = randomBytes(32).toString('base64url');
const ADMIN_SESSION = randomUUID();
const SALES_SESSION = randomUUID();
const EMAIL_SUFFIX = `${process.pid}.${Date.now()}`;
const MEDIA_ROOT = join(tmpdir(), `aoking-p11-proxy-media-${process.pid}`);

let pool: pg.Pool;
let app: ReturnType<typeof createApp>;
let csrfToken = '';

const hashToken = (raw: string) => createHash('sha256').update(raw, 'utf8').digest('hex');

async function insertInternal(id: string, email: string, role: string): Promise<void> {
  await pool.query(
    `INSERT INTO internal_users (id, name, email, password_hash, must_change_password, status)
     VALUES ($1, $2, $3, 'scrypt$not-used', false, 'active')`,
    [id, `${role} ${EMAIL_SUFFIX}`, email]
  );
  await pool.query('INSERT INTO internal_user_roles (internal_user_id, role_id) VALUES ($1, $2)', [id, role]);
  await pool.query(
    `INSERT INTO mfa_enrollments
       (id, user_type, internal_user_id, method, status, secret_ciphertext, secret_key_version, verified_at)
     VALUES ($1, 'internal', $2, 'TOTP', 'ACTIVE', 'v1.dummy.dummy', 1, now())`,
    [randomUUID(), id]
  );
}

async function insertSession(id: string, internalUserId: string, rawToken: string): Promise<void> {
  await pool.query(
    `INSERT INTO auth_sessions
       (id, token_hash, user_type, internal_user_id, idle_expires_at, absolute_expires_at,
        mfa_pending, mfa_verified_at)
     VALUES ($1, $2, 'internal', $3, now() + interval '30 minutes', now() + interval '12 hours', false, now())`,
    [id, hashToken(rawToken), internalUserId]
  );
}

async function insertFixtures(): Promise<void> {
  const adminEmail = `p11.admin.${EMAIL_SUFFIX}@example.test`;
  const salesEmail = `p11.sales.${EMAIL_SUFFIX}@example.test`;
  await insertInternal(ADMIN_ID, adminEmail, 'admin');
  await insertInternal(SALES_ID, salesEmail, 'sales');
  await insertSession(ADMIN_SESSION, ADMIN_ID, ADMIN_TOKEN);
  await insertSession(SALES_SESSION, SALES_ID, SALES_TOKEN);

  const companyCode = `C${String(randomInt(100000, 999999))}`;
  await pool.query(
    `INSERT INTO customer_companies
       (id, customer_code, short_name, country_alpha3, assigned_sales_user_id, status)
     VALUES ($1, $2, 'P11 Proxy Customer', 'USA', $3, 'active')`,
    [COMPANY_ID, companyCode, SALES_ID]
  );
  await pool.query(
    `INSERT INTO customer_users
       (id, company_id, username, account_letter, password_hash, must_change_password, status)
     VALUES ($1, $2, $3, 'A', 'scrypt$not-used', false, 'active')`,
    [CUSTOMER_ID, COMPANY_ID, `AK${String(randomInt(100000, 999999))}A`]
  );
  await pool.query(
    `INSERT INTO orders
       (id, order_no, company_id, submitted_by_user_id, status, revision, shipping_method,
        destination_country_alpha3, expected_ship_date, shipping_requirements, pricing_mode,
        pricing_version, is_reference_quote, reference_total_cents, customer_visible_note,
        current_plan_version, submitted_at, created_at, updated_at)
     VALUES ($1, $2, $3, $4, 'PENDING_CONFIRMATION', 1, 'Express', 'USA', CURRENT_DATE + 7, '',
             'base_reference', '4b04-base-price-v1', true, 100000, '', 1, now(), now(), now())`,
    [ORDER_ID, `OD-261216-${String(randomInt(1000, 9999))}`, COMPANY_ID, CUSTOMER_ID]
  );
}

function adminCookies(withCsrf = true): string {
  return withCsrf
    ? `aoking_session=${ADMIN_TOKEN}; aoking_csrf=${csrfToken}`
    : `aoking_session=${ADMIN_TOKEN}`;
}

function salesCookies(withCsrf = true): string {
  return withCsrf
    ? `aoking_session=${SALES_TOKEN}; aoking_csrf=${csrfToken}`
    : `aoking_session=${SALES_TOKEN}`;
}

function planBody(extra: Record<string, unknown> = {}) {
  return {
    reason: 'cover for absent salesperson (approved proxy)',
    expectedRevision: 1,
    expectedPlanVersion: 1,
    idempotencyKey: randomUUID(),
    lines: [{ skuId: randomUUID(), quantity: 10, unitPriceCents: 10000 }],
    ...extra,
  };
}

function proxyPost(path: string, cookie: string, body: Record<string, unknown>, headers: Record<string, string> = {}) {
  let req = request(app).post(path).set('Cookie', cookie).set('Content-Type', 'application/json');
  if (cookie.includes('aoking_csrf=')) req = req.set('X-CSRF-Token', csrfToken);
  for (const [key, value] of Object.entries(headers)) req = req.set(key, value);
  return req.send(body);
}

describeDb('P11 privileged administrator proxy (authorization, step-up, buyer-only boundary)', () => {
  beforeAll(async () => {
    if (!safeDatabase) return;
    await runMigrations(databaseUrl());
    pool = createPool(databaseUrl());
    await insertFixtures();
    app = createApp({
      checkReadiness: () => checkReadiness(pool),
      auth: { pool, config },
      mediaRoot: MEDIA_ROOT,
    });
    const csrfRes = await request(app).get('/api/auth/csrf');
    expect(csrfRes.status).toBe(200);
    csrfToken = csrfRes.body.csrfToken as string;
  }, 30_000);

  afterAll(async () => {
    if (!safeDatabase) return;
    await pool.query(`DELETE FROM audit_logs WHERE target_id = $1`, [ORDER_ID]).catch(() => {});
    await pool.query('DELETE FROM orders WHERE id = $1', [ORDER_ID]).catch(() => {});
    await pool.query('DELETE FROM customer_users WHERE id = $1', [CUSTOMER_ID]).catch(() => {});
    await pool.query('DELETE FROM customer_companies WHERE id = $1', [COMPANY_ID]).catch(() => {});
    await pool.query('DELETE FROM auth_sessions WHERE id = ANY($1::uuid[])', [[ADMIN_SESSION, SALES_SESSION]]).catch(() => {});
    await pool.query('DELETE FROM mfa_enrollments WHERE internal_user_id = ANY($1::uuid[])', [[ADMIN_ID, SALES_ID]]).catch(() => {});
    await pool.query('DELETE FROM internal_user_roles WHERE internal_user_id = ANY($1::uuid[])', [[ADMIN_ID, SALES_ID]]).catch(() => {});
    await pool.query('DELETE FROM internal_users WHERE id = ANY($1::uuid[])', [[ADMIN_ID, SALES_ID]]).catch(() => {});
    await pool?.end().catch(() => {});
  }, 30_000);

  it('denies unauthenticated/non-admin callers, CSRF-less calls and missing/blank reasons', async () => {
    const path = `/api/admin/orders/${ORDER_ID}/plans`;
    const anon = await request(app).post(path).set('Content-Type', 'application/json').send(planBody());
    expect(anon.status).toBe(401);

    // Salesperson (no orders.operate_on_behalf / read-all) cannot invoke the proxy.
    const sales = await proxyPost(path, salesCookies(), planBody());
    expect(sales.status).toBe(403);

    // A valid admin session still needs the CSRF token.
    const noCsrf = await request(app)
      .post(path)
      .set('Cookie', adminCookies(false))
      .set('Content-Type', 'application/json')
      .send(planBody());
    expect(noCsrf.status).toBe(403);
    expect(noCsrf.body.error.code).toBe('csrf_failed');

    for (const reason of [undefined, '', '   ', 'x'.repeat(501), 42]) {
      const body = planBody({ reason });
      if (reason === undefined) delete (body as Record<string, unknown>).reason;
      const res = await proxyPost(path, adminCookies(), body);
      expect(res.status, JSON.stringify(reason)).toBe(400);
      expect(res.body.error.code).toBe('reason_required');
    }
  });

  it('requires a one-time ORDER_OPERATE_ON_BEHALF step-up and consumes nothing on rejected/invalid tokens', async () => {
    const path = `/api/admin/orders/${ORDER_ID}/plans`;
    const noStepUp = await proxyPost(path, adminCookies(), planBody());
    expect(noStepUp.status, JSON.stringify(noStepUp.body)).toBe(403);
    expect(noStepUp.body.error.code).toBe('step_up_required');

    for (const token of ['v1.' + 'A'.repeat(43) + '.' + 'B'.repeat(43), 'not-a-token', '']) {
      const res = await proxyPost(path, adminCookies(), planBody(), token ? { 'X-Step-Up-Token': token } : {});
      expect(res.status, token).toBe(403);
      expect(res.body.error.code).toBe('step_up_required');
    }

    // Nothing was written: no proxy/plan audit rows, no consumed proxy challenge,
    // and the order remains PENDING_CONFIRMATION with revision 1.
    const audits = await pool.query(
      `SELECT action FROM audit_logs WHERE target_id = $1 AND action IN
        ('SAVE_ORDER_PLAN','PROXY_ORDER_OPERATED','PROXY_CUSTOMER_ACCEPTANCE_DENIED')`,
      [ORDER_ID]
    );
    expect(audits.rows).toEqual([]);
    const consumed = await pool.query(
      `SELECT COUNT(*)::int AS count FROM step_up_challenges WHERE consumed_action = 'ORDER_OPERATE_ON_BEHALF'`
    );
    expect(consumed.rows[0].count).toBe(0);
    const order = await pool.query<{ status: string; revision: string; current_plan_version: number }>(
      'SELECT status, revision, current_plan_version FROM orders WHERE id = $1',
      [ORDER_ID]
    );
    expect(order.rows[0]).toEqual({ status: 'PENDING_CONFIRMATION', revision: '1', current_plan_version: 1 });
  });

  it('forbids privileged proxy from accepting/rejecting a plan for the buyer and audits the attempt', async () => {
    for (const path of [`/api/admin/orders/${ORDER_ID}/plan-decision`, `/api/admin/orders/${ORDER_ID}/accept`]) {
      const res = await proxyPost(path, adminCookies(), {
        reason: 'proxy attempt to accept for buyer',
        expectedRevision: 1,
        expectedPlanVersion: 1,
        outcome: 'ACCEPTED',
        planDigest: 'x'.repeat(64),
      });
      expect(res.status, path).toBe(403);
      expect(res.body.error.code).toBe('customer_only_action');
    }
    const audits = await pool.query<{ action: string; details: { attempted?: string; reason?: string } }>(
      `SELECT action, details FROM audit_logs WHERE target_id = $1 AND action = 'PROXY_CUSTOMER_ACCEPTANCE_DENIED' ORDER BY created_at`,
      [ORDER_ID]
    );
    expect(audits.rows).toHaveLength(2);
    expect(audits.rows.map(row => row.details.attempted).sort()).toEqual(['/:id/accept', '/:id/plan-decision']);
    for (const row of audits.rows) expect(row.details.reason).toBe('proxy attempt to accept for buyer');
    // No acceptance or plan decision row was created for the order.
    const acceptances = await pool.query('SELECT COUNT(*)::int AS count FROM order_plan_acceptances WHERE order_id = $1', [ORDER_ID]);
    expect(acceptances.rows[0].count).toBe(0);
    const order = await pool.query<{ status: string; revision: string }>('SELECT status, revision FROM orders WHERE id = $1', [ORDER_ID]);
    expect(order.rows[0]).toEqual({ status: 'PENDING_CONFIRMATION', revision: '1' });
  });

  it('denies a salesperson the buyer-only endpoint as well (no path to accept on behalf)', async () => {
    const res = await proxyPost(`/api/admin/orders/${ORDER_ID}/accept`, salesCookies(), {
      reason: 'salesperson accepting for buyer',
    });
    expect(res.status).toBe(403);
  });
});
