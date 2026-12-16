import { createHash, randomBytes, randomUUID } from 'node:crypto';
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
const SESSION_RAW = randomBytes(32).toString('base64url');
const SESSION_HASH = createHash('sha256').update(SESSION_RAW, 'utf8').digest('hex');
const SESSION_ID = randomUUID();
const CHALLENGE_ID = randomUUID();
const WINDOW_ID = randomUUID();
const EMAIL = `maint.admin.${process.pid}.${Date.now()}@example.test`;
const MEDIA_ROOT = join(tmpdir(), `aoking-maint-media-${process.pid}`);

let pool: pg.Pool;
let app: ReturnType<typeof createApp>;
let csrfToken = '';
let active = true;

async function insertFixtures(): Promise<void> {
  const hex = () => randomBytes(32).toString('hex');
  await pool.query(
    `INSERT INTO internal_users (id, name, email, password_hash, must_change_password, status)
     VALUES ($1, 'Maintenance Admin', $2, 'scrypt$not-used', false, 'active')`,
    [ADMIN_ID, EMAIL]
  );
  await pool.query(
    `INSERT INTO internal_user_roles (internal_user_id, role_id) VALUES ($1, 'admin')`,
    [ADMIN_ID]
  );
  await pool.query(
    `INSERT INTO mfa_enrollments
       (id, user_type, internal_user_id, method, status, secret_ciphertext, secret_key_version, verified_at)
     VALUES ($1, 'internal', $2, 'TOTP', 'ACTIVE', 'v1.dummy.dummy', 1, now())`,
    [randomUUID(), ADMIN_ID]
  );
  await pool.query(
    `INSERT INTO auth_sessions
       (id, token_hash, user_type, internal_user_id, idle_expires_at, absolute_expires_at,
        mfa_pending, mfa_verified_at)
     VALUES ($1, $2, 'internal', $3, now() + interval '30 minutes', now() + interval '12 hours', false, now())`,
    [SESSION_ID, SESSION_HASH, ADMIN_ID]
  );
  await pool.query(
    `INSERT INTO step_up_challenges
       (id, auth_session_id, internal_user_id, purpose, action_digest, token_hash, status,
        verified_at, expires_at, consumed_at, consumed_action)
     VALUES ($1, $2, $3, 'MAINTENANCE_APPROVE', $4, $5, 'CONSUMED',
             now() - interval '1 minute', now() + interval '5 minutes', now(), 'MAINTENANCE_APPROVE')`,
    [CHALLENGE_ID, SESSION_ID, ADMIN_ID, hex(), hex()]
  );
  await pool.query(
    `INSERT INTO maintenance_windows
       (id, mode, status, reason, requested_by_user_id, requested_by_label,
        approved_by_user_id, approved_by_label, approved_at, step_up_challenge_id, started_at)
     VALUES ($1, 'MAINTENANCE', 'ACTIVE', 'security guard test', $2, 'Maintenance Admin',
             $2, 'Maintenance Admin', now(), $3, now())`,
    [WINDOW_ID, ADMIN_ID, CHALLENGE_ID]
  );
}

function adminCookie(withCsrf = false): string {
  return withCsrf
    ? `aoking_session=${SESSION_RAW}; aoking_csrf=${csrfToken}`
    : `aoking_session=${SESSION_RAW}`;
}

describeDb('maintenance mode write guard (P35/P36, R08-Q08)', () => {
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
    await pool.query('DELETE FROM maintenance_windows WHERE id = $1', [WINDOW_ID]).catch(() => {});
    await pool.query('DELETE FROM step_up_challenges WHERE id = $1', [CHALLENGE_ID]).catch(() => {});
    await pool.query('DELETE FROM auth_sessions WHERE id = $1', [SESSION_ID]).catch(() => {});
    await pool.query('DELETE FROM mfa_enrollments WHERE internal_user_id = $1', [ADMIN_ID]).catch(() => {});
    await pool.query('DELETE FROM internal_user_roles WHERE internal_user_id = $1', [ADMIN_ID]).catch(() => {});
    await pool.query('DELETE FROM internal_users WHERE id = $1', [ADMIN_ID]).catch(() => {});
    await pool?.end().catch(() => {});
  }, 30_000);

  it('while ACTIVE: blocks business writes with 503 maintenance_mode (guard runs before auth/CSRF)', async () => {
    const order = await request(app).post('/api/orders').send({});
    expect(order.status).toBe(503);
    expect(order.body.error.code).toBe('maintenance_mode');
    expect(order.body.maintenance).toMatchObject({ id: WINDOW_ID, mode: 'MAINTENANCE' });
    expect(order.headers['retry-after']).toBe('60');
    expect(order.headers['cache-control']).toBe('no-store');
    expect(JSON.stringify(order.body)).not.toContain(SESSION_RAW);

    for (const [method, path] of [
      ['post', `/api/cart/items/${randomUUID()}`],
      ['put', `/api/cart/items/${randomUUID()}`],
      ['delete', '/api/cart/items'],
      ['post', `/api/orders/${randomUUID()}/cancel`],
      ['post', `/api/admin/orders/${randomUUID()}/delete`],
      ['post', `/api/admin/orders/${randomUUID()}/plans`],
      ['post', '/api/admin/finance/refunds'],
      ['post', '/api/admin/finance/receipts'],
      ['post', '/api/admin/catalog/products'],
      ['post', `/api/sales/orders/${randomUUID()}/plans`],
    ] as const) {
      const res = await (request(app) as unknown as Record<string, (p: string) => request.Test>)[method](path).send({});
      expect(res.status, `${method} ${path}`).toBe(503);
      expect(res.body.error.code, `${method} ${path}`).toBe('maintenance_mode');
    }
  });

  it('while ACTIVE: reads, health/ready, auth flow and ops endpoints stay available', async () => {
    const health = await request(app).get('/api/health');
    expect(health.status).toBe(200);
    const ready = await request(app).get('/api/ready');
    expect(ready.status, JSON.stringify(ready.body)).toBe(200);
    // Business reads are not blocked by the guard (auth still applies).
    const catalog = await request(app).get('/api/catalog/products');
    expect(catalog.status).not.toBe(503);
    expect([401, 403]).toContain(catalog.status);
    // Auth flow: session, CSRF and login are exempt.
    const session = await request(app).get('/api/auth/session').set('Cookie', adminCookie());
    expect(session.status).toBe(200);
    expect(session.body.user.username).toBe(EMAIL);
    const csrf = await request(app).get('/api/auth/csrf');
    expect(csrf.status).toBe(200);
    const badLogin = await request(app)
      .post('/api/auth/login')
      .set('Cookie', `aoking_csrf=${csrfToken}`)
      .set('X-CSRF-Token', csrfToken)
      .send({ username: 'nobody@example.test', password: 'wrong-password-value' });
    expect(badLogin.status).toBe(401);
    expect(badLogin.body.error.code).toBe('invalid_credentials');
    // Ops metadata endpoints (exempt prefix) work both for reads and unsafe writes.
    const backups = await request(app).get('/api/admin/ops/backups').set('Cookie', adminCookie());
    expect(backups.status, JSON.stringify(backups.body)).toBe(200);
    const windows = await request(app).get('/api/admin/ops/maintenance-windows').set('Cookie', adminCookie());
    expect(windows.status).toBe(200);
    expect(windows.body.windows.some((w: { id: string; status: string }) => w.id === WINDOW_ID && w.status === 'ACTIVE')).toBe(true);
    const invalidBackup = await request(app)
      .post('/api/admin/ops/backups')
      .set('Cookie', adminCookie(true))
      .set('X-CSRF-Token', csrfToken)
      .send({});
    expect(invalidBackup.status).toBe(400);
    expect(invalidBackup.body.error.code).toBe('invalid_backup_type');
    // Security/alerts prefix is also exempt (auth required, never 503).
    const alerts = await request(app).get('/api/admin/alerts/incidents').set('Cookie', adminCookie());
    expect(alerts.status).not.toBe(503);
  });

  it('after the window is COMPLETED: business writes resume (auth/CSRF apply again, no 503)', async () => {
    await pool.query(
      `UPDATE maintenance_windows SET status = 'COMPLETED', ended_at = now(), updated_at = now() WHERE id = $1`,
      [WINDOW_ID]
    );
    active = false;
    const order = await request(app).post('/api/orders').send({});
    expect(order.status).toBe(401);
    expect(order.body.error.code).toBe('authentication_required');
    const cart = await request(app).put(`/api/cart/items/${randomUUID()}`).send({});
    expect(cart.status).toBe(401);
    const deleteReq = await request(app).post(`/api/admin/orders/${randomUUID()}/delete`).send({});
    expect(deleteReq.status).toBe(401);
    const opsWrite = await request(app)
      .post('/api/admin/ops/backups')
      .set('Cookie', adminCookie(true))
      .set('X-CSRF-Token', csrfToken)
      .send({});
    expect(opsWrite.status).toBe(400);
    // Window now visible as COMPLETED via the ops read endpoint.
    const windows = await request(app).get('/api/admin/ops/maintenance-windows').set('Cookie', adminCookie());
    expect(windows.status).toBe(200);
    expect(windows.body.windows.some((w: { id: string; status: string }) => w.id === WINDOW_ID && w.status === 'COMPLETED')).toBe(true);
  });

  it('fails open when the maintenance probe DB query errors (operators can still end maintenance)', async () => {
    expect(active).toBe(false);
    const brokenPool = {
      query: async () => {
        throw new Error('database temporarily unavailable');
      },
      connect: async () => {
        throw new Error('database temporarily unavailable');
      },
      end: async () => {},
      on: () => brokenPool,
    } as unknown as pg.Pool;
    const brokenApp = createApp({
      checkReadiness: async () => ({ ok: false, checks: { database: 'unavailable' }, error: 'database_unavailable' }),
      auth: { pool: brokenPool, config },
      mediaRoot: MEDIA_ROOT,
    });
    const health = await request(brokenApp).get('/api/health');
    expect(health.status).toBe(200);
    // Guard query fails -> fail open -> request reaches auth (401) instead of 503.
    const order = await request(brokenApp).post('/api/orders').send({});
    expect(order.status).toBe(401);
    expect(order.body.error.code).toBe('authentication_required');
    // Auth endpoints also still reachable (not 503) when the DB probe is down.
    const login = await request(brokenApp).get('/api/auth/csrf');
    expect(login.status).toBe(200);
  });
});
