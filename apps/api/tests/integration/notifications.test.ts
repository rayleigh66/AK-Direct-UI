/**
 * P16 integration tests against an isolated PostgreSQL database
 * (TEST_DATABASE_URL, e.g. port 55436). Destructive: drops/recreates the public
 * schema; gated by assertSafeTestDatabase (NODE_ENV=test +
 * TEST_DATABASE_DESTRUCTIVE=yes + exact test DB identity).
 *
 * Covers:
 *  - derived workbench/todos for sales (self), manager/admin (all + approvals)
 *  - outbox enqueue → worker materialisation → notification list/unread/read/
 *    read-all/detail re-auth, bilingual re-render, dedupe/idempotency
 *  - mandatory bypass of preferences, optional preference suppression, locked
 *    category rejection, mandatory zero-recipient dead-letter
 *  - customer in-app notifications (localised, dynamic locale, re-auth)
 *  - reassignment: old owner loses list/detail/read; pending event resolves to
 *    the new owner; transfer-out notice
 *  - legacy order_notifications drain into the new bell
 *  - external delivery rows + recomputeOutboxStatus (P33/P34 hook)
 */

import { randomUUID } from 'node:crypto';
import express, { type NextFunction, type Request, type Response } from 'express';
import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assertSafeTestDatabase, type SafeTestDatabase } from '../support/testDatabaseSafety.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createPool, type DbPool } from '../../src/db/pool.js';
import { withTransaction } from '../../src/db/transaction.js';
import { createSession } from '../../src/auth/session.js';
import type { AuthConfig } from '../../src/auth/types.js';
import { HttpError } from '../../src/http/errors.js';
import { createCustomerNotificationsRouter, createNotificationsRouter } from '../../src/notifications/routes.js';
import { enqueueOutbox } from '../../src/notifications/outbox.js';
import {
  drainLegacyOrderNotifications,
  recomputeOutboxStatus,
  runNotificationWorkerOnce,
} from '../../src/notifications/worker.js';
import { buildOutboxDedupeKey } from '../../src/notifications/outboxPolicy.js';
import {
  createAdminWorkbenchRouter,
  createSalesWorkbenchRouter,
} from '../../src/intelligence/workbenchRoutes.js';
import {
  createAlertAdminRouter,
  createNotificationAdminRouter,
} from '../../src/notifications/adminRoutes.js';
import {
  createAdminAnalyticsRouter,
  createAdminSalesTargetsRouter,
  createCrmRouter,
  createCustomerNotesRouter,
  createFollowupCompleteRouter,
  createSalesAnalyticsRouter,
  createSalesSalesTargetsRouter,
} from '../../src/analytics/routes.js';
import { createOpsAdminRouter } from '../../src/ops/routes.js';

const { Client } = pg;

const safeDatabase: SafeTestDatabase | null = process.env.TEST_DATABASE_URL
  ? assertSafeTestDatabase(process.env.TEST_DATABASE_URL)
  : null;
const describeDb = safeDatabase ? describe : describe.skip;
const databaseUrl = () => safeDatabase!.databaseUrl;

const ADMIN_ID = 'aaaaaaaa-0000-4000-8000-000000000001';
const MANAGER_ID = 'aaaaaaaa-0000-4000-8000-000000000002';
const SALES1_ID = 'aaaaaaaa-0000-4000-8000-000000000003';
const SALES2_ID = 'aaaaaaaa-0000-4000-8000-000000000004';
const CUSTOMER_ID = 'bbbbbbbb-0000-4000-8000-000000000001';
const COMPANY_ID = 'cccccccc-0000-4000-8000-000000000001';
const ORDER_PENDING = 'dddddddd-0000-4000-8000-000000000001';
const ORDER_PAYMENT = 'dddddddd-0000-4000-8000-000000000002';
const ORDER_DISPATCH = 'dddddddd-0000-4000-8000-000000000003';
const PLAN_ID = 'eeeeeeee-0000-4000-8000-000000000001';
const PRICE_APPROVAL_ID = 'eeeeeeee-0000-4000-8000-000000000002';
const FOLLOWUP_ID = 'ffffffff-0000-4000-8000-000000000001';
const DELETE_REQUEST_ID = 'ffffffff-0000-4000-8000-000000000002';
const ACCOUNT_REQUEST_ID = 'ffffffff-0000-4000-8000-000000000003';
const CORRECTION_ID = 'ffffffff-0000-4000-8000-000000000004';
const CSRF = 'test-csrf-token-0123456789abcdef0123456789abcdef';
const HEX64 = 'a'.repeat(64);

const config: AuthConfig = {
  cookieSecure: false,
  customerSessionIdleHours: 24,
  customerSessionAbsoluteDays: 30,
  internalSessionIdleHours: 2,
  internalSessionAbsoluteHours: 12,
  loginMaxAttempts: 5,
  loginWindowMinutes: 15,
  loginLockMinutes: 15,
  trustProxy: false,
  orderNumberTimeZone: 'UTC',
};

interface SessionTokens {
  admin: string;
  manager: string;
  sales1: string;
  sales2: string;
  customer: string;
}

let pool: DbPool;
let tokens: SessionTokens;

function cookieHeader(token?: string): string {
  const parts = [`aoking_csrf=${CSRF}`];
  if (token) parts.push(`aoking_session=${token}`);
  return parts.join('; ');
}

function createTestApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/notifications', createNotificationsRouter(pool, config));
  app.use('/api/customer/notifications', createCustomerNotificationsRouter(pool, config));
  app.use('/api/sales', createSalesWorkbenchRouter(pool, config));
  app.use('/api/admin', createAdminWorkbenchRouter(pool, config));
  app.use('/api/admin/notifications', createNotificationAdminRouter(pool, config, { nodeEnv: 'test' }));
  app.use('/api/admin/alerts', createAlertAdminRouter(pool, config));
  app.use('/api/admin/analytics', createAdminAnalyticsRouter(pool, config));
  app.use('/api/sales/analytics', createSalesAnalyticsRouter(pool, config));
  app.use('/api/admin/sales-targets', createAdminSalesTargetsRouter(pool, config));
  app.use('/api/sales/sales-targets', createSalesSalesTargetsRouter(pool, config));
  app.use('/api/admin/customers', createCrmRouter(pool, config, 'admin'));
  app.use('/api/sales/customers', createCrmRouter(pool, config, 'sales'));
  app.use('/api/admin/followups', createFollowupCompleteRouter(pool, config));
  app.use('/api/sales/followups', createFollowupCompleteRouter(pool, config));
  app.use('/api/customer/notes', createCustomerNotesRouter(pool, config));
  app.use('/api/admin/ops', createOpsAdminRouter(pool, config));
  app.use((_req: Request, res: Response) => {
    res.status(404).json({ error: { code: 'not_found', message: 'Route not found.' } });
  });
  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (error instanceof HttpError) {
      res.status(error.status).json({ error: { code: error.code, message: error.message } });
      return;
    }
    // eslint-disable-next-line no-console
    console.error('TEST APP ERROR:', error);
    res.status(500).json({ error: { code: 'internal_error', message: 'Unexpected error.' } });
  });
  return app;
}

async function seedBase(client: pg.Client): Promise<void> {
  await client.query(
    `INSERT INTO internal_users (id, name, email, password_hash, must_change_password, status) VALUES
      ($1, 'Admin One', 'admin@example.test', 'x', false, 'active'),
      ($2, 'Manager One', 'manager@example.test', 'x', false, 'active'),
      ($3, 'Sales One', 'sales1@example.test', 'x', false, 'active'),
      ($4, 'Sales Two', 'sales2@example.test', 'x', false, 'active')`,
    [ADMIN_ID, MANAGER_ID, SALES1_ID, SALES2_ID]
  );
  await client.query(
    `INSERT INTO internal_user_roles (internal_user_id, role_id) VALUES
      ($1, 'admin'), ($2, 'business_admin'), ($3, 'sales'), ($4, 'sales')`,
    [ADMIN_ID, MANAGER_ID, SALES1_ID, SALES2_ID]
  );
  for (const userId of [ADMIN_ID, MANAGER_ID, SALES1_ID, SALES2_ID]) {
    await client.query(
      `INSERT INTO mfa_enrollments
        (id, user_type, internal_user_id, method, status, secret_ciphertext, secret_key_version, verified_at)
       VALUES ($1, 'internal', $2, 'TOTP', 'ACTIVE', 'test-ciphertext', 1, now())`,
      [randomUUID(), userId]
    );
  }
  await client.query(
    `INSERT INTO customer_companies
      (id, customer_code, short_name, country_alpha3, assigned_sales_user_id, status)
     VALUES ($1, 'C000001', 'Acme Trading', 'USA', $2, 'active')`,
    [COMPANY_ID, SALES1_ID]
  );
  await client.query(
    `INSERT INTO customer_users
      (id, company_id, username, account_letter, password_hash, must_change_password, status, preferred_locale)
     VALUES ($1, $2, 'AK000001A', 'A', 'x', false, 'active', 'zh-CN')`,
    [CUSTOMER_ID, COMPANY_ID]
  );
  const orderSql = `INSERT INTO orders
    (id, order_no, company_id, submitted_by_user_id, assigned_sales_user_id, status, revision,
     shipping_method, destination_country_alpha3, expected_ship_date, pricing_mode, pricing_version,
     is_reference_quote, reference_total_cents, customer_visible_note,
     financial_state, risk_state, inventory_state, fulfillment_state, promised_ship_date)
    VALUES ($1, $2, $3, $4, $5, $6, 1, 'Express', 'USA', current_date + 7, 'base_reference', 'v1', true, 84000, '',
            $7, $8, $9, $10, $11)`;
  await client.query(orderSql, [
    ORDER_PENDING,
    'OD2026121501',
    COMPANY_ID,
    CUSTOMER_ID,
    SALES1_ID,
    'PENDING_CONFIRMATION',
    'UNPAID',
    'NORMAL',
    'NONE',
    'NOT_STARTED',
    null,
  ]);
  await client.query(orderSql, [
    ORDER_PAYMENT,
    'OD2026121502',
    COMPANY_ID,
    CUSTOMER_ID,
    SALES1_ID,
    'CONFIRMED',
    'UNPAID',
    'NORMAL',
    'RESERVED',
    'NOT_STARTED',
    null,
  ]);
  await client.query(orderSql, [
    ORDER_DISPATCH,
    'OD2026121503',
    COMPANY_ID,
    CUSTOMER_ID,
    SALES1_ID,
    'CONFIRMED',
    'SETTLED',
    'NORMAL',
    'FULFILLMENT_LOCKED',
    'READY',
    '2026-12-14',
  ]);
  // Active reservation expiring in 2h (within the 12h default window).
  await client.query(
    `INSERT INTO order_reservations
      (id, order_id, company_id, status, confirmed_at, expires_at, hard_deadline_at)
     VALUES ($1, $2, $3, 'ACTIVE', now() - interval '1 hour', now() + interval '2 hours',
             now() - interval '1 hour' + interval '312 hours')`,
    [randomUUID(), ORDER_PAYMENT, COMPANY_ID]
  );
  // Expired reservation on a confirmed order (overdue, stock still held).
  await client.query(
    `INSERT INTO order_reservations
      (id, order_id, company_id, status, confirmed_at, expires_at, hard_deadline_at)
     VALUES ($1, $2, $3, 'EXPIRED', now() - interval '10 hours', now() - interval '1 hour',
             now() - interval '10 hours' + interval '312 hours')`,
    [randomUUID(), ORDER_DISPATCH, COMPANY_ID]
  );
  // Pending price approval on the pending order.
  await client.query(
    `INSERT INTO order_plans
      (id, order_id, plan_version, status, created_by_user_id, created_by_label, plan_digest,
       price_fingerprint, price_epoch, requires_price_approval, quantity_total, total_cents)
     VALUES ($1, $2, 1, 'SUBMITTED', $3, 'sales.one', $4, $4, 0, true, 20, 84000)`,
    [PLAN_ID, ORDER_PENDING, SALES1_ID, HEX64]
  );
  await client.query(
    `INSERT INTO order_price_approvals
      (id, order_id, requested_plan_id, requested_plan_version, price_fingerprint, price_epoch,
       status, requested_by_user_id, requested_by_label, requested_at)
     VALUES ($1, $2, $3, 1, $4, 0, 'PENDING', $5, 'sales.one', now())`,
    [PRICE_APPROVAL_ID, ORDER_PENDING, PLAN_ID, HEX64, SALES1_ID]
  );
  // Due follow-up and pending approval queues.
  await client.query(
    `INSERT INTO customer_followups
      (id, company_id, sales_user_id, followup_type, content, next_contact_at, status,
       created_by_user_id, created_by_label)
     VALUES ($1, $2, $3, 'CALL', 'Call the buyer', now() - interval '1 hour', 'OPEN', $3, 'sales.one')`,
    [FOLLOWUP_ID, COMPANY_ID, SALES1_ID]
  );
  await client.query(
    `INSERT INTO order_delete_requests
      (id, order_id, company_id, request_kind, reason, order_status_snapshot, status,
       requested_by_user_id, requested_by_label)
     VALUES ($1, $2, $3, 'DELETE', 'Duplicate order', 'PENDING_CONFIRMATION', 'PENDING', $4, 'sales.one')`,
    [DELETE_REQUEST_ID, ORDER_PENDING, COMPANY_ID, SALES1_ID]
  );
  await client.query(
    `INSERT INTO customer_account_requests
      (id, company_id, account_letter, note, status, requested_by_user_id, requested_by_label)
     VALUES ($1, $2, 'B', 'Second buyer', 'PENDING', $3, 'sales.one')`,
    [ACCOUNT_REQUEST_ID, COMPANY_ID, SALES1_ID]
  );
  await client.query(
    `INSERT INTO inventory_correction_requests
      (id, request_type, order_id, company_id, reason, status, requested_by_user_id, requested_by_label)
     VALUES ($1, 'OTHER', $2, $3, 'Stock fix', 'PENDING', $4, 'sales.one')`,
    [CORRECTION_ID, ORDER_DISPATCH, COMPANY_ID, SALES1_ID]
  );
}

async function sessionToken(input: {
  userType: 'internal' | 'customer';
  internalUserId?: string;
  customerUserId?: string;
  companyId?: string;
}): Promise<string> {
  const created = await createSession(pool, config, {
    ...input,
    mfaVerifiedAt: input.userType === 'internal' ? new Date() : null,
  });
  return created.token;
}

/** Enqueue in a transaction (mirrors how business services call the helper). */
async function enqueue(input: Parameters<typeof enqueueOutbox>[1]) {
  return withTransaction(pool, client => enqueueOutbox(client, input));
}

describeDb('P16 notifications, outbox worker and workbench (PostgreSQL)', () => {
  let app: ReturnType<typeof createTestApp>;

  beforeAll(async () => {
    // Explicit test-only encryption key for channel credential storage.
    process.env.SECURITY_ENCRYPTION_KEY = '0123456789abcdef'.repeat(4);
    const admin = new Client({ connectionString: databaseUrl() });
    await admin.connect();
    await admin.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await admin.end();
    const migrations = await runMigrations(databaseUrl());
    expect(migrations.applied).toContain('014_v1_intelligence_ops.sql');
    pool = createPool(databaseUrl());
    app = createTestApp();
    const seed = new Client({ connectionString: databaseUrl() });
    await seed.connect();
    await seedBase(seed);
    await seed.end();
    tokens = {
      admin: await sessionToken({ userType: 'internal', internalUserId: ADMIN_ID }),
      manager: await sessionToken({ userType: 'internal', internalUserId: MANAGER_ID }),
      sales1: await sessionToken({ userType: 'internal', internalUserId: SALES1_ID }),
      sales2: await sessionToken({ userType: 'internal', internalUserId: SALES2_ID }),
      customer: await sessionToken({
        userType: 'customer',
        customerUserId: CUSTOMER_ID,
        companyId: COMPANY_ID,
      }),
    };
  }, 60_000);

  afterAll(async () => {
    await pool?.end().catch(() => {});
  });

  it('derives workbench counts and items from real business state', async () => {
    // Salesperson (self scope): pending confirmation, price approval, pending
    // payment, expiring reservation, overdue reservation, pending dispatch,
    // overdue dispatch (subset) and due follow-up.
    const sales = await request(app)
      .get('/api/sales/todos')
      .set('Cookie', cookieHeader(tokens.sales1));
    expect(sales.status).toBe(200);
    expect(sales.body.scope).toBe('self');
    expect(sales.body.counts).toMatchObject({
      pending_confirmation: 1,
      price_approval: 1,
      pending_payment: 1,
      reservation_expiring: 1,
      reservation_overdue: 1,
      pending_dispatch: 1,
      dispatch_overdue: 1,
      customer_followup: 1,
      order_delete_approval: 0,
      customer_account_approval: 0,
      inventory_correction_approval: 0,
      total: 7,
    });
    expect(sales.body.items.length).toBe(8); // includes the overdue subset item
    const kinds = sales.body.items.map((item: { kind: string }) => item.kind);
    expect(kinds).toEqual(
      expect.arrayContaining([
        'pending_confirmation',
        'price_approval',
        'pending_payment',
        'reservation_expiring',
        'reservation_overdue',
        'pending_dispatch',
        'dispatch_overdue',
        'customer_followup',
      ])
    );
    for (const item of sales.body.items) {
      expect(item.id).toMatch(/^[a-z_]+:[0-9a-f-]{36}$/);
      expect(item.title.length).toBeGreaterThan(0);
      expect(item.titleZh.length).toBeGreaterThan(0);
      if (item.kind !== 'customer_followup') {
        expect(item.link).toMatch(/^\/\?tab=orders&order=[0-9a-f-]{36}$/);
      } else {
        expect(item.link).toBe('/?tab=followups');
      }
    }
    const dispatchOverdue = sales.body.items.find(
      (item: { kind: string }) => item.kind === 'dispatch_overdue'
    );
    expect(dispatchOverdue.urgency).toBe('overdue');
    expect(dispatchOverdue.orderId).toBe(ORDER_DISPATCH);
    expect(dispatchOverdue.dueAt).toBe('2026-12-14');
    expect(sales.body.hasMore).toBe(false); // 8 items == raw total (7 + overdue subset)

    // Another salesperson (self scope) sees nothing.
    const sales2 = await request(app)
      .get('/api/sales/workbench')
      .set('Cookie', cookieHeader(tokens.sales2));
    expect(sales2.status).toBe(200);
    expect(sales2.body.scope).toBe('self');
    expect(sales2.body.counts.total).toBe(0);
    expect(sales2.body.items).toEqual([]);
    expect(sales2.body.hasMore).toBe(false);

    // Manager (read-all) gets the all scope on the sales endpoint.
    const manager = await request(app)
      .get('/api/sales/todos')
      .set('Cookie', cookieHeader(tokens.manager));
    expect(manager.status).toBe(200);
    expect(manager.body.scope).toBe('all');
    expect(manager.body.counts.total).toBe(7);

    // Admin endpoint adds approval queues and requires read-all.
    const admin = await request(app)
      .get('/api/admin/todos')
      .set('Cookie', cookieHeader(tokens.admin));
    expect(admin.status).toBe(200);
    expect(admin.body.scope).toBe('all');
    expect(admin.body.counts).toMatchObject({
      pending_confirmation: 1,
      customer_followup: 1,
      order_delete_approval: 1,
      customer_account_approval: 1,
      inventory_correction_approval: 1,
      total: 10,
    });
    expect(
      admin.body.items.find(
        (item: { kind: string }) => item.kind === 'order_delete_approval'
      ).link
    ).toBe(`/?tab=approvals&order=${ORDER_PENDING}`);
    expect(
      admin.body.items.find((item: { kind: string }) => item.kind === 'customer_followup').link
    ).toBe('/?tab=followups');

    const salesAdmin = await request(app)
      .get('/api/admin/todos')
      .set('Cookie', cookieHeader(tokens.sales1));
    expect(salesAdmin.status).toBe(403);
    expect(salesAdmin.body.error.code).toBe('forbidden');

    // kind filter + limit truncation.
    const filtered = await request(app)
      .get('/api/sales/todos?kind=reservation_overdue,customer_followup')
      .set('Cookie', cookieHeader(tokens.sales1));
    expect(filtered.status).toBe(200);
    expect(filtered.body.items.map((item: { kind: string }) => item.kind).sort()).toEqual([
      'customer_followup',
      'reservation_overdue',
    ]);
    expect(filtered.body.counts.total).toBe(7); // counts remain complete

    const limited = await request(app)
      .get('/api/sales/todos?limit=2')
      .set('Cookie', cookieHeader(tokens.sales1));
    expect(limited.status).toBe(200);
    expect(limited.body.items).toHaveLength(2);
    expect(limited.body.hasMore).toBe(true);

    const badKind = await request(app)
      .get('/api/sales/todos?kind=order_delete_approval')
      .set('Cookie', cookieHeader(tokens.sales1));
    expect(badKind.status).toBe(400);
    expect(badKind.body.error.code).toBe('invalid_kind');
  });

  it('requires authentication and CSRF on notification routes', async () => {
    const anonymous = await request(app).get('/api/notifications');
    expect(anonymous.status).toBe(401);
    expect(anonymous.body.error.code).toBe('authentication_required');

    const missingCsrf = await request(app)
      .post('/api/notifications/read-all')
      .set('Cookie', cookieHeader(tokens.sales1))
      .send({});
    expect(missingCsrf.status).toBe(403);
    expect(missingCsrf.body.error.code).toBe('csrf_failed');

    const customerOnInternal = await request(app)
      .get('/api/notifications')
      .set('Cookie', cookieHeader(tokens.customer));
    expect(customerOnInternal.status).toBe(403);

    const internalOnCustomer = await request(app)
      .get('/api/customer/notifications')
      .set('Cookie', cookieHeader(tokens.sales1));
    expect(internalOnCustomer.status).toBe(403);
  });

  it('enqueues outbox events, materialises in-app notifications and dedupes replays', async () => {
    // ORDER_SUBMITTED → default recipients = current salesperson (sales1).
    const submitted = await enqueue({
      eventType: 'ORDER_SUBMITTED',
      aggregateType: 'order',
      aggregateId: ORDER_PENDING,
      orderId: ORDER_PENDING,
      companyId: COMPANY_ID,
      data: { orderId: ORDER_PENDING, orderNo: 'OD2026121501' },
      dedupeSeed: 'order-submitted:OD2026121501',
    });
    expect(submitted.inserted).toBe(true);

    // ORDER_SETTLED → mandatory admins + current salesperson.
    const settled = await enqueue({
      eventType: 'ORDER_SETTLED',
      aggregateType: 'order',
      aggregateId: ORDER_PAYMENT,
      orderId: ORDER_PAYMENT,
      companyId: COMPANY_ID,
      data: { orderId: ORDER_PAYMENT, orderNo: 'OD2026121502' },
      dedupeSeed: 'settle:OD2026121502:1',
    });
    expect(settled.inserted).toBe(true);

    const firstRun = await runNotificationWorkerOnce(pool, { followupReminders: false, alertProducers: false });
    expect(firstRun.outbox).toMatchObject({
      scanned: 2,
      delivered: 2,
      cancelled: 0,
      deadLettered: 0,
      failed: 0,
    });
    expect(firstRun.legacy.scanned).toBe(0);

    // Idempotent replay: same seed → same event, no duplicate outbox row.
    const replay = await enqueue({
      eventType: 'ORDER_SUBMITTED',
      aggregateType: 'order',
      aggregateId: ORDER_PENDING,
      orderId: ORDER_PENDING,
      companyId: COMPANY_ID,
      data: { orderId: ORDER_PENDING, orderNo: 'OD2026121501' },
      dedupeSeed: 'order-submitted:OD2026121501',
    });
    expect(replay.inserted).toBe(false);
    expect(replay.id).toBe(submitted.id);
    const secondRun = await runNotificationWorkerOnce(pool, { followupReminders: false, alertProducers: false });
    expect(secondRun.outbox.scanned).toBe(0);

    // Sales1: ORDER_SUBMITTED + ORDER_SETTLED, newest first.
    const list = await request(app)
      .get('/api/notifications')
      .set('Cookie', cookieHeader(tokens.sales1));
    expect(list.status).toBe(200);
    expect(list.body.unreadCount).toBe(2);
    expect(list.body.total).toBe(2);
    expect(list.body.categoryUnreadCounts).toMatchObject({ order: 1, finance: 1 });
    expect(list.body.categoryUnreadCounts.security).toBe(0);
    expect(list.body.items).toHaveLength(2);
    expect(list.body.hasMore).toBe(false);
    expect(list.body.nextCursor).toBeNull();
    for (const item of list.body.items) {
      expect(item).toMatchObject({ readAt: null, isRead: false, orderId: expect.any(String) });
      expect(item.createdAt).toMatch(/Z$/);
      expect(item.deepLink).toMatch(/^\/\?tab=(orders|finance)&order=/);
    }

    // Bilingual re-render on read (stored English, requested zh-CN).
    const zhList = await request(app)
      .get('/api/notifications?locale=zh-CN&category=order')
      .set('Cookie', cookieHeader(tokens.sales1));
    expect(zhList.status).toBe(200);
    expect(zhList.body.total).toBe(1);
    expect(zhList.body.items[0]).toMatchObject({
      eventType: 'ORDER_SUBMITTED',
      category: 'order',
      mandatory: false,
      title: '新订单待确认',
      body: '订单 OD2026121501 已提交，等待业务员确认。',
    });
    const zhSettled = await request(app)
      .get('/api/notifications?locale=zh-CN&category=finance')
      .set('Cookie', cookieHeader(tokens.sales1));
    expect(zhSettled.body.items[0]).toMatchObject({
      eventType: 'ORDER_SETTLED',
      title: '订单已核销结清',
      deepLink: `/?tab=finance&order=${ORDER_PAYMENT}`,
      mandatory: true,
    });

    // Admin gets the mandatory settlement notification (not the sales-only order).
    const adminList = await request(app)
      .get('/api/notifications')
      .set('Cookie', cookieHeader(tokens.admin));
    expect(adminList.status).toBe(200);
    expect(adminList.body.unreadCount).toBe(1);
    expect(adminList.body.items).toHaveLength(1);
    expect(adminList.body.items[0]).toMatchObject({
      eventType: 'ORDER_SETTLED',
      category: 'finance',
      mandatory: true,
      title: 'Order settled',
      deepLink: `/?tab=finance&order=${ORDER_PAYMENT}`,
    });

    // Unread-count + categories endpoints agree with the list.
    const unread = await request(app)
      .get('/api/notifications/unread-count')
      .set('Cookie', cookieHeader(tokens.sales1));
    expect(unread.status).toBe(200);
    expect(unread.body.unreadCount).toBe(2);
    expect(unread.body.categoryUnreadCounts).toMatchObject({ order: 1, finance: 1 });
    const categories = await request(app)
      .get('/api/notifications/categories')
      .set('Cookie', cookieHeader(tokens.sales1));
    expect(categories.status).toBe(200);
    expect(categories.body.categories).toHaveLength(6);
    expect(
      categories.body.categories.find((entry: { id: string }) => entry.id === 'order')
    ).toMatchObject({ labelEn: 'Orders', labelZh: '订单', unreadCount: 1 });

    // Newest-first cursor pagination (limit 1) without gaps/duplicates.
    const page1 = await request(app)
      .get('/api/notifications?limit=1')
      .set('Cookie', cookieHeader(tokens.sales1));
    expect(page1.body.items).toHaveLength(1);
    expect(page1.body.hasMore).toBe(true);
    expect(page1.body.nextCursor).toEqual(expect.any(String));
    const page2 = await request(app)
      .get(`/api/notifications?limit=1&cursor=${encodeURIComponent(page1.body.nextCursor)}`)
      .set('Cookie', cookieHeader(tokens.sales1));
    expect(page2.status).toBe(200);
    expect(page2.body.items).toHaveLength(1);
    expect(page2.body.items[0].id).not.toBe(page1.body.items[0].id);
    expect(page2.body.hasMore).toBe(false);
    expect(page2.body.nextCursor).toBeNull();
    const badCursor = await request(app)
      .get('/api/notifications?cursor=not-a-cursor')
      .set('Cookie', cookieHeader(tokens.sales1));
    expect(badCursor.status).toBe(400);
    expect(badCursor.body.error.code).toBe('invalid_cursor');

    // Detail + cross-user isolation.
    const submittedItem = list.body.items.find(
      (item: { eventType: string }) => item.eventType === 'ORDER_SUBMITTED'
    );
    const detail = await request(app)
      .get(`/api/notifications/${submittedItem.id}`)
      .set('Cookie', cookieHeader(tokens.sales1));
    expect(detail.status).toBe(200);
    expect(detail.body.notification.id).toBe(submittedItem.id);
    expect(detail.body.unreadCount).toBe(2);
    const foreignDetail = await request(app)
      .get(`/api/notifications/${submittedItem.id}`)
      .set('Cookie', cookieHeader(tokens.sales2));
    expect(foreignDetail.status).toBe(404);
    expect(foreignDetail.body.error.code).toBe('notification_not_found');
    const foreignRead = await request(app)
      .post(`/api/notifications/${submittedItem.id}/read`)
      .set('Cookie', cookieHeader(tokens.sales2))
      .set('x-csrf-token', CSRF)
      .send({});
    expect(foreignRead.status).toBe(404);
    expect(foreignRead.body.error.code).toBe('notification_not_found');

    // Mark one read (idempotent), then read-all.
    const read1 = await request(app)
      .post(`/api/notifications/${submittedItem.id}/read`)
      .set('Cookie', cookieHeader(tokens.sales1))
      .set('x-csrf-token', CSRF)
      .send({});
    expect(read1.status).toBe(200);
    expect(read1.body.alreadyRead).toBe(false);
    expect(read1.body.unreadCount).toBe(1);
    expect(read1.body.notification.isRead).toBe(true);
    expect(read1.body.notification.readAt).toEqual(expect.any(String));
    const readAgain = await request(app)
      .post(`/api/notifications/${submittedItem.id}/read`)
      .set('Cookie', cookieHeader(tokens.sales1))
      .set('x-csrf-token', CSRF)
      .send({});
    expect(readAgain.status).toBe(200);
    expect(readAgain.body.alreadyRead).toBe(true);
    expect(readAgain.body.unreadCount).toBe(1);

    const unreadOnly = await request(app)
      .get('/api/notifications?unread=1')
      .set('Cookie', cookieHeader(tokens.sales1));
    expect(unreadOnly.body.items).toHaveLength(1);
    expect(unreadOnly.body.items[0].eventType).toBe('ORDER_SETTLED');

    const readAll = await request(app)
      .post('/api/notifications/read-all')
      .set('Cookie', cookieHeader(tokens.sales1))
      .set('x-csrf-token', CSRF)
      .send({});
    expect(readAll.status).toBe(200);
    expect(readAll.body).toMatchObject({ markedCount: 1, unreadCount: 0 });
    const readAllAgain = await request(app)
      .post('/api/notifications/read-all')
      .set('Cookie', cookieHeader(tokens.sales1))
      .set('x-csrf-token', CSRF)
      .send({});
    expect(readAllAgain.body).toMatchObject({ markedCount: 0, unreadCount: 0 });

    // Reading notifications never completes derived to-dos.
    const workbenchAfterRead = await request(app)
      .get('/api/sales/todos')
      .set('Cookie', cookieHeader(tokens.sales1));
    expect(workbenchAfterRead.body.counts.total).toBe(7);
  });

  it('respects preferences for optional events but never mutes mandatory ones', async () => {
    const initial = await request(app)
      .get('/api/notifications/preferences')
      .set('Cookie', cookieHeader(tokens.admin));
    expect(initial.status).toBe(200);
    expect(initial.body.preferences).toHaveLength(6);
    expect(initial.body.mandatoryEvents).toEqual(
      expect.arrayContaining([
        'ORDER_SETTLED',
        'PERMISSION_CHANGED',
        'PRICE_FLOOR_CHANGED',
        'INVENTORY_CORRECTION_EXECUTED',
      ])
    );
    expect(
      initial.body.preferences.find((entry: { category: string }) => entry.category === 'security')
    ).toMatchObject({ locked: true, inAppEnabled: true });
    expect(
      initial.body.preferences.find((entry: { category: string }) => entry.category === 'order')
    ).toMatchObject({ locked: false, hasMandatoryEvents: true });

    // Locked category cannot be disabled.
    const locked = await request(app)
      .put('/api/notifications/preferences')
      .set('Cookie', cookieHeader(tokens.admin))
      .set('x-csrf-token', CSRF)
      .send({ preferences: [{ category: 'security', inAppEnabled: false }] });
    expect(locked.status).toBe(400);
    expect(locked.body.error.code).toBe('mandatory_category_locked');

    // Admin mutes the finance category; mandatory ORDER_SETTLED still arrives.
    const mutedFinance = await request(app)
      .put('/api/notifications/preferences')
      .set('Cookie', cookieHeader(tokens.admin))
      .set('x-csrf-token', CSRF)
      .send({ preferences: [{ category: 'finance', inAppEnabled: false }] });
    expect(mutedFinance.status).toBe(200);
    expect(
      mutedFinance.body.preferences.find((entry: { category: string }) => entry.category === 'finance')
    ).toMatchObject({ inAppEnabled: false });

    const settled2 = await enqueue({
      eventType: 'ORDER_SETTLED',
      aggregateType: 'order',
      aggregateId: ORDER_PAYMENT,
      orderId: ORDER_PAYMENT,
      companyId: COMPANY_ID,
      data: { orderId: ORDER_PAYMENT, orderNo: 'OD2026121502' },
      dedupeSeed: 'settle:OD2026121502:2',
    });
    expect(settled2.inserted).toBe(true);

    // Sales1 mutes optional order events; mandatory settlement still arrives.
    const mutedOrder = await request(app)
      .put('/api/notifications/preferences')
      .set('Cookie', cookieHeader(tokens.sales1))
      .set('x-csrf-token', CSRF)
      .send({ preferences: [{ category: 'order', inAppEnabled: false }] });
    expect(mutedOrder.status).toBe(200);
    const modified = await enqueue({
      eventType: 'ORDER_MODIFIED',
      aggregateType: 'order',
      aggregateId: ORDER_PENDING,
      orderId: ORDER_PENDING,
      companyId: COMPANY_ID,
      data: { orderId: ORDER_PENDING, orderNo: 'OD2026121501' },
      dedupeSeed: 'order-modified:OD2026121501:1',
    });

    const run = await runNotificationWorkerOnce(pool, { followupReminders: false, alertProducers: false });
    expect(run.outbox.scanned).toBe(2);
    // ORDER_SETTLED delivered (admin + sales1); ORDER_MODIFIED suppressed for
    // its only recipient (sales1) → non-mandatory event cancelled, not dead-lettered.
    expect(run.outbox).toMatchObject({ delivered: 1, cancelled: 1, deadLettered: 0, failed: 0 });
    // sales1: ORDER_MODIFIED suppressed (preference), ORDER_SETTLED delivered (mandatory).
    const salesList = await request(app)
      .get('/api/notifications')
      .set('Cookie', cookieHeader(tokens.sales1));
    const events = salesList.body.items.map((item: { eventType: string }) => item.eventType);
    expect(events.filter((event: string) => event === 'ORDER_SETTLED')).toHaveLength(2);
    expect(events).not.toContain('ORDER_MODIFIED');
    // admin: finance muted but mandatory ORDER_SETTLED still delivered.
    const adminList = await request(app)
      .get('/api/notifications')
      .set('Cookie', cookieHeader(tokens.admin));
    expect(
      adminList.body.items.filter(
        (item: { eventType: string; mandatory: boolean }) =>
          item.eventType === 'ORDER_SETTLED' && item.mandatory
      ).length
    ).toBeGreaterThanOrEqual(2);

    // Non-mandatory event with all recipients muted → outbox cancelled, not dead_letter.
    const onlySuppressed = await enqueue({
      eventType: 'ORDER_CANCELLED',
      aggregateType: 'order',
      aggregateId: ORDER_PENDING,
      orderId: ORDER_PENDING,
      companyId: COMPANY_ID,
      data: { orderId: ORDER_PENDING, orderNo: 'OD2026121501' },
      dedupeSeed: 'order-cancelled:OD2026121501:1',
    });
    await runNotificationWorkerOnce(pool, { followupReminders: false, alertProducers: false });
    const cancelled = await pool.query<{ status: string; last_error_code: string }>(
      'SELECT status, last_error_code FROM domain_outbox WHERE id = $1',
      [onlySuppressed.id]
    );
    expect(cancelled.rows[0]).toMatchObject({ status: 'cancelled', last_error_code: 'cancelled' });

    // Restore preferences for the following tests.
    await request(app)
      .put('/api/notifications/preferences')
      .set('Cookie', cookieHeader(tokens.sales1))
      .set('x-csrf-token', CSRF)
      .send({ preferences: [{ category: 'order', inAppEnabled: true }] });
    await request(app)
      .put('/api/notifications/preferences')
      .set('Cookie', cookieHeader(tokens.admin))
      .set('x-csrf-token', CSRF)
      .send({ preferences: [{ category: 'finance', inAppEnabled: true }] });
    void modified;
  });

  it('dead-letters config problems for mandatory events instead of dropping them', async () => {
    const zeroRecipients = await enqueue({
      eventType: 'SECURITY_2FA_RESET',
      aggregateType: 'internal_user',
      aggregateId: SALES2_ID,
      data: { targetName: 'Sales Two', actorName: 'Admin One' },
      recipients: { permissionKeys: ['no.such.permission'] },
      dedupeSeed: 'security-reset:zero:1',
    });
    // Raw-SQL unknown event (bypasses the helper) must dead-letter, not vanish.
    const unknownId = randomUUID();
    await pool.query(
      `INSERT INTO domain_outbox
        (id, event_type, category_id, aggregate_type, aggregate_id, payload, dedupe_key,
         mandatory, status, attempts, max_attempts, next_attempt_at)
       VALUES ($1, 'UNKNOWN_EVENT_FOR_TEST', 'system', 'order', $2, '{}'::jsonb, $3, true, 'pending', 0, 8, now())`,
      [unknownId, ORDER_PENDING, `outbox:v1:${unknownId}:event:domain:outbox`]
    );

    const run = await runNotificationWorkerOnce(pool, { followupReminders: false, alertProducers: false });
    expect(run.outbox).toMatchObject({ scanned: 2, deadLettered: 2, delivered: 0, failed: 0 });
    const rows = await pool.query<{ id: string; status: string; last_error_code: string; completed_at: Date | null }>(
      'SELECT id, status, last_error_code, completed_at FROM domain_outbox WHERE id = ANY($1::uuid[]) ORDER BY id',
      [[zeroRecipients.id, unknownId]]
    );
    for (const row of rows.rows) {
      expect(row.status).toBe('dead_letter');
      expect(row.last_error_code).toBe('config_error');
      expect(row.completed_at).not.toBeNull();
    }
    const notifications = await pool.query<{ count: number }>(
      `SELECT COUNT(*)::int AS count FROM notifications WHERE outbox_id = ANY($1::uuid[])`,
      [[zeroRecipients.id, unknownId]]
    );
    expect(notifications.rows[0].count).toBe(0);
  });

  it('delivers customer in-app notifications in the account language and re-renders on locale change', async () => {
    const confirmed = await enqueue({
      eventType: 'ORDER_CONFIRMED',
      aggregateType: 'order',
      aggregateId: ORDER_PAYMENT,
      orderId: ORDER_PAYMENT,
      companyId: COMPANY_ID,
      data: {
        orderId: ORDER_PAYMENT,
        orderNo: 'OD2026121502',
        expiresAt: 'Dec 18, 2026, 08:00 UTC',
      },
      recipients: { customerCompany: true },
      customer: { inApp: true },
      dedupeSeed: 'customer-confirmed:OD2026121502:1',
    });
    expect(confirmed.inserted).toBe(true);
    const run = await runNotificationWorkerOnce(pool, { followupReminders: false, alertProducers: false });
    expect(run.outbox).toMatchObject({ scanned: 1, delivered: 1 });

    const list = await request(app)
      .get('/api/customer/notifications')
      .set('Cookie', cookieHeader(tokens.customer));
    expect(list.status).toBe(200);
    expect(list.body.unreadCount).toBe(1);
    expect(list.body.items).toHaveLength(1);
    expect(list.body.items[0]).toMatchObject({
      eventType: 'ORDER_CONFIRMED',
      category: 'order',
      title: '订单已确认',
      mandatory: false,
      isRead: false,
      deepLink: `/?tab=orders&order=${ORDER_PAYMENT}`,
      orderId: ORDER_PAYMENT,
    });
    expect(list.body.items[0].body).toContain('您的订单 OD2026121502 已确认。');
    expect(list.body.items[0].body).toContain('库存已为您预留至 Dec 18, 2026, 08:00 UTC。');
    expect(list.body.items[0].body).not.toContain('{');

    // Change account language → reads re-render in the current locale.
    await pool.query(`UPDATE customer_users SET preferred_locale = 'fr' WHERE id = $1`, [CUSTOMER_ID]);
    const frList = await request(app)
      .get('/api/customer/notifications')
      .set('Cookie', cookieHeader(tokens.customer));
    expect(frList.body.items[0].title).toBe('Commande confirmée');
    expect(frList.body.items[0].body).toContain('Votre commande OD2026121502 a été confirmée.');
    await pool.query(`UPDATE customer_users SET preferred_locale = 'en' WHERE id = $1`, [CUSTOMER_ID]);
    const enList = await request(app)
      .get('/api/customer/notifications')
      .set('Cookie', cookieHeader(tokens.customer));
    expect(enList.body.items[0].title).toBe('Order confirmed');

    const itemId = list.body.items[0].id;
    const detail = await request(app)
      .get(`/api/customer/notifications/${itemId}`)
      .set('Cookie', cookieHeader(tokens.customer));
    expect(detail.status).toBe(200);
    expect(detail.body.notification.id).toBe(itemId);
    const unread = await request(app)
      .get('/api/customer/notifications/unread-count')
      .set('Cookie', cookieHeader(tokens.customer));
    expect(unread.body.unreadCount).toBe(1);

    // Another customer cannot see this notification (internal user is rejected too).
    const foreign = await request(app)
      .get(`/api/customer/notifications/${itemId}`)
      .set('Cookie', cookieHeader(tokens.sales1));
    expect(foreign.status).toBe(403);

    const read = await request(app)
      .post(`/api/customer/notifications/${itemId}/read`)
      .set('Cookie', cookieHeader(tokens.customer))
      .set('x-csrf-token', CSRF)
      .send({});
    expect(read.status).toBe(200);
    expect(read.body).toMatchObject({ alreadyRead: false, unreadCount: 0 });
    const readAll = await request(app)
      .post('/api/customer/notifications/read-all')
      .set('Cookie', cookieHeader(tokens.customer))
      .set('x-csrf-token', CSRF)
      .send({});
    expect(readAll.body).toMatchObject({ markedCount: 0, unreadCount: 0 });

    // Internal route cannot be used by the customer and vice versa.
    const internalAsCustomer = await request(app)
      .get('/api/notifications')
      .set('Cookie', cookieHeader(tokens.customer));
    expect(internalAsCustomer.status).toBe(403);
  });

  it('drains legacy order_notifications into the new bell without duplicates', async () => {
    const legacySalesId = randomUUID();
    const legacyCustomerId = randomUUID();
    await pool.query(
      `INSERT INTO order_notifications
        (id, order_id, company_id, audience, internal_user_id, event_type, title, message, status)
       VALUES
        ($1, $2, $3, 'sales', $4, 'ORDER_MODIFIED', 'Order OD2026121501', 'Legacy sales message.', 'pending'),
        ($5, $6, $3, 'customer', NULL, 'ORDER_CONFIRMED', 'Order OD2026121502', 'Legacy customer message.', 'pending')`,
      [legacySalesId, ORDER_PENDING, COMPANY_ID, SALES1_ID, legacyCustomerId, ORDER_PAYMENT]
    );

    const run = await runNotificationWorkerOnce(pool, { followupReminders: false, alertProducers: false });
    expect(run.legacy).toMatchObject({ scanned: 2, sent: 2, cancelled: 0, failed: 0 });
    expect(run.legacy.notificationsCreated).toBe(2);

    const legacy = await pool.query<{ id: string; status: string }>(
      'SELECT id, status FROM order_notifications WHERE id = ANY($1::uuid[])',
      [[legacySalesId, legacyCustomerId]]
    );
    expect(legacy.rows.every(row => row.status === 'sent')).toBe(true);

    const salesList = await request(app)
      .get('/api/notifications?locale=en')
      .set('Cookie', cookieHeader(tokens.sales1));
    const legacySalesItem = salesList.body.items.find(
      (item: { eventType: string; body: string }) =>
        item.eventType === 'ORDER_MODIFIED' && item.body === 'Legacy sales message.'
    );
    expect(legacySalesItem).toMatchObject({
      title: 'Order OD2026121501',
      deepLink: `/?tab=orders&order=${ORDER_PENDING}`,
      category: 'order',
    });
    const customerList = await request(app)
      .get('/api/customer/notifications')
      .set('Cookie', cookieHeader(tokens.customer));
    expect(
      customerList.body.items.some(
        (item: { eventType: string; body: string; title: string }) =>
          item.eventType === 'ORDER_CONFIRMED' &&
          item.title === 'Order OD2026121502' &&
          item.body === 'Legacy customer message.'
      )
    ).toBe(true);

    // Replay: nothing pending → no duplicate notifications.
    const again = await runNotificationWorkerOnce(pool, { followupReminders: false, alertProducers: false });
    expect(again.legacy.scanned).toBe(0);
    const count = await pool.query<{ count: number }>(
      `SELECT COUNT(*)::int AS count FROM notifications WHERE outbox_id IS NULL`
    );
    expect(count.rows[0].count).toBe(2);
  });

  it('reassignment hides old notifications and re-resolves pending outbox to the new owner', async () => {
    // Capture notification ids before reassignment.
    const before = await request(app)
      .get('/api/notifications?locale=en&limit=50')
      .set('Cookie', cookieHeader(tokens.sales1));
    const oldOrderNotification = before.body.items.find(
      (item: { eventType: string; orderId: string | null }) =>
        item.eventType === 'ORDER_SUBMITTED' && item.orderId === ORDER_PENDING
    );
    expect(oldOrderNotification).toBeTruthy();
    const oldSettled = before.body.items.find(
      (item: { eventType: string; orderId: string | null }) =>
        item.eventType === 'ORDER_SETTLED' && item.orderId === ORDER_PAYMENT
    );
    expect(oldSettled).toBeTruthy();

    // Pending event enqueued BEFORE the transfer must resolve to the CURRENT
    // owner at delivery time (sales2), not the former owner.
    const pendingModified = await enqueue({
      eventType: 'ORDER_MODIFIED',
      aggregateType: 'order',
      aggregateId: ORDER_PENDING,
      orderId: ORDER_PENDING,
      companyId: COMPANY_ID,
      data: { orderId: ORDER_PENDING, orderNo: 'OD2026121501' },
      dedupeSeed: 'order-modified:after-transfer:1',
    });
    const transferOut = await enqueue({
      eventType: 'CUSTOMER_TRANSFERRED_OUT',
      aggregateType: 'customer_company',
      aggregateId: COMPANY_ID,
      companyId: COMPANY_ID,
      data: { customerName: 'Acme Trading' },
      recipients: { internalUserIds: [SALES1_ID] },
      dedupeSeed: `transfer-out:${COMPANY_ID}:1`,
    });

    await pool.query('UPDATE customer_companies SET assigned_sales_user_id = $1 WHERE id = $2', [
      SALES2_ID,
      COMPANY_ID,
    ]);

    const run = await runNotificationWorkerOnce(pool, { followupReminders: false, alertProducers: false });
    expect(run.outbox).toMatchObject({ scanned: 2, delivered: 2, failed: 0 });

    // Old owner: all order-linked notifications are hidden from list/unread;
    // detail/read return 404. The non-order transfer-out notice is still visible.
    const oldOwnerList = await request(app)
      .get('/api/notifications?locale=en&limit=50')
      .set('Cookie', cookieHeader(tokens.sales1));
    expect(oldOwnerList.status).toBe(200);
    expect(
      oldOwnerList.body.items.every((item: { orderId: string | null }) => item.orderId === null)
    ).toBe(true);
    expect(
      oldOwnerList.body.items.some(
        (item: { eventType: string }) => item.eventType === 'CUSTOMER_TRANSFERRED_OUT'
      )
    ).toBe(true);
    expect(oldOwnerList.body.unreadCount).toBe(1);
    expect(oldOwnerList.body.categoryUnreadCounts.order).toBe(1);
    const oldOwnerSettled = oldOwnerList.body.items.find(
      (item: { eventType: string }) => item.eventType === 'ORDER_SETTLED'
    );
    expect(oldOwnerSettled).toBeUndefined();

    const staleDetail = await request(app)
      .get(`/api/notifications/${oldOrderNotification.id}`)
      .set('Cookie', cookieHeader(tokens.sales1));
    expect(staleDetail.status).toBe(404);
    expect(staleDetail.body.error.code).toBe('notification_not_found');
    const staleSettled = await request(app)
      .get(`/api/notifications/${oldSettled.id}`)
      .set('Cookie', cookieHeader(tokens.sales1));
    expect(staleSettled.status).toBe(404);
    const staleRead = await request(app)
      .post(`/api/notifications/${oldOrderNotification.id}/read`)
      .set('Cookie', cookieHeader(tokens.sales1))
      .set('x-csrf-token', CSRF)
      .send({});
    expect(staleRead.status).toBe(404);

    // New owner receives the pending event, can open it and sees the order link.
    const newOwnerList = await request(app)
      .get('/api/notifications?locale=en')
      .set('Cookie', cookieHeader(tokens.sales2));
    expect(newOwnerList.status).toBe(200);
    expect(newOwnerList.body.unreadCount).toBe(1);
    expect(newOwnerList.body.items[0]).toMatchObject({
      eventType: 'ORDER_MODIFIED',
      orderId: ORDER_PENDING,
      title: 'Order updated',
      deepLink: `/?tab=orders&order=${ORDER_PENDING}`,
    });
    const newOwnerDetail = await request(app)
      .get(`/api/notifications/${newOwnerList.body.items[0].id}`)
      .set('Cookie', cookieHeader(tokens.sales2));
    expect(newOwnerDetail.status).toBe(200);

    // Read-all permits managers/admins to open their OWN order notifications
    // after reassignment; another user's notification is still never readable
    // (notifications are per-recipient).
    const adminListAfter = await request(app)
      .get('/api/notifications?locale=en&limit=50')
      .set('Cookie', cookieHeader(tokens.admin));
    const adminOwnSettled = adminListAfter.body.items.find(
      (item: { eventType: string; orderId: string | null }) =>
        item.eventType === 'ORDER_SETTLED' && item.orderId === ORDER_PAYMENT
    );
    expect(adminOwnSettled).toBeTruthy();
    const adminDetail = await request(app)
      .get(`/api/notifications/${adminOwnSettled.id}`)
      .set('Cookie', cookieHeader(tokens.admin));
    expect(adminDetail.status).toBe(200);
    const adminReadingSalesNotification = await request(app)
      .get(`/api/notifications/${oldSettled.id}`)
      .set('Cookie', cookieHeader(tokens.admin));
    expect(adminReadingSalesNotification.status).toBe(404);

    // Workbench scope follows current assignment immediately.
    const oldOwnerWorkbench = await request(app)
      .get('/api/sales/todos')
      .set('Cookie', cookieHeader(tokens.sales1));
    expect(oldOwnerWorkbench.body.counts.total).toBe(0);
    const newOwnerWorkbench = await request(app)
      .get('/api/sales/todos')
      .set('Cookie', cookieHeader(tokens.sales2));
    expect(newOwnerWorkbench.body.counts).toMatchObject({
      pending_confirmation: 1,
      price_approval: 1,
      pending_payment: 1,
      reservation_expiring: 1,
      reservation_overdue: 1,
      pending_dispatch: 1,
      dispatch_overdue: 1,
      customer_followup: 1,
      total: 7,
    });
    void pendingModified;
    void transferOut;
  });

  it('aggregates outbox status from external delivery rows (P33/P34 hook)', async () => {
    const adminList = await request(app)
      .get('/api/notifications?locale=en&limit=50')
      .set('Cookie', cookieHeader(tokens.admin));
    const settledItem = adminList.body.items.find(
      (item: { eventType: string }) => item.eventType === 'ORDER_SETTLED'
    );
    const outboxRow = await pool.query<{ outbox_id: string }>(
      'SELECT outbox_id FROM notifications WHERE id = $1',
      [settledItem.id]
    );
    const outboxId = outboxRow.rows[0].outbox_id;
    // Add a pending email delivery (as P33 will) to the already-delivered event.
    const deliveryId = randomUUID();
    await pool.query(
      `INSERT INTO notification_deliveries
        (id, outbox_id, notification_id, channel, recipient_type, recipient_id, internal_user_id,
         destination, dedupe_key, status, attempts, max_attempts, next_attempt_at)
       VALUES ($1, $2, NULL, 'email', 'internal', $3, $3, 'admin@example.test', $4,
               'pending', 0, 6, now() + interval '30 seconds')`,
      [
        deliveryId,
        outboxId,
        ADMIN_ID,
        buildOutboxDedupeKey({
          eventId: outboxId,
          recipientType: 'internal',
          recipientId: ADMIN_ID,
          channel: 'email',
        }),
      ]
    );
    await withTransaction(pool, client => recomputeOutboxStatus(client, outboxId));
    let status = await pool.query<{ status: string; delivered_at: Date | null }>(
      'SELECT status, delivered_at FROM domain_outbox WHERE id = $1',
      [outboxId]
    );
    expect(status.rows[0].status).toBe('pending');
    // Simulate the external worker delivering the email.
    await pool.query(
      `UPDATE notification_deliveries SET status = 'delivered', delivered_at = now(), attempts = 1, last_attempt_at = now() WHERE id = $1`,
      [deliveryId]
    );
    await withTransaction(pool, client => recomputeOutboxStatus(client, outboxId));
    status = await pool.query<{ status: string; delivered_at: Date | null }>(
      'SELECT status, delivered_at FROM domain_outbox WHERE id = $1',
      [outboxId]
    );
    expect(status.rows[0].status).toBe('delivered');
    expect(status.rows[0].delivered_at).not.toBeNull();
    // An uncertain external delivery marks the aggregate uncertain, not delivered.
    await pool.query(
      `UPDATE notification_deliveries SET status = 'uncertain', last_error_code = 'timeout_ambiguous' WHERE id = $1`,
      [deliveryId]
    );
    await withTransaction(pool, client => recomputeOutboxStatus(client, outboxId));
    const uncertain = await pool.query<{ status: string; last_error_code: string }>(
      'SELECT status, last_error_code FROM domain_outbox WHERE id = $1',
      [outboxId]
    );
    expect(uncertain.rows[0]).toMatchObject({ status: 'uncertain', last_error_code: 'timeout_ambiguous' });
  });

  it('keeps the legacy drain safe under an empty or suspended company state', async () => {
    // Suspended company: no new customer notification; legacy customer row is
    // consumed rather than stuck pending.
    await pool.query(`UPDATE customer_companies SET status = 'suspended' WHERE id = $1`, [COMPANY_ID]);
    const legacyId = randomUUID();
    await pool.query(
      `INSERT INTO order_notifications
        (id, order_id, company_id, audience, internal_user_id, event_type, title, message, status)
       VALUES ($1, $2, $3, 'customer', NULL, 'ORDER_CONFIRMED', 'Order OD2026121502', 'Suspended test.', 'pending')`,
      [legacyId, ORDER_PAYMENT, COMPANY_ID]
    );
    const result = await drainLegacyOrderNotifications(pool);
    expect(result).toMatchObject({ scanned: 1, sent: 1, failed: 0 });
    const row = await pool.query<{ status: string }>(
      'SELECT status FROM order_notifications WHERE id = $1',
      [legacyId]
    );
    expect(row.rows[0].status).toBe('sent');
    await pool.query(`UPDATE customer_companies SET status = 'active' WHERE id = $1`, [COMPANY_ID]);
  });

  it('configures P33 channels/mappings/templates safely and replays only dead/uncertain deliveries', async () => {
    const adminCookie = cookieHeader(tokens.admin);
    const managerCookie = cookieHeader(tokens.manager);

    // Manager lacks notifications.config.manage (admin-only).
    const forbidden = await request(app)
      .get('/api/admin/notifications/channels')
      .set('Cookie', managerCookie);
    expect(forbidden.status).toBe(403);

    const initial = await request(app)
      .get('/api/admin/notifications/channels')
      .set('Cookie', adminCookie);
    expect(initial.status).toBe(200);
    expect(initial.body.channels).toEqual([]);

    const webhookUrl = 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=SUPER-SECRET-WEBHOOK-KEY';
    const baseChannel = {
      channelType: 'wecom_group_webhook',
      name: 'Sales group robot',
      config: { groupName: 'Sales group', mentionPolicy: 'current_sales_only', transport: 'stub' },
      credentials: { webhookUrl },
      allowedHosts: ['qyapi.weixin.qq.com'],
      eventTypes: ['ORDER_PENDING_CONFIRMATION'],
    };

    // SSRF / allowlist / secret-in-config rejections.
    const privateUrl = await request(app)
      .post('/api/admin/notifications/channels')
      .set('Cookie', adminCookie)
      .set('x-csrf-token', CSRF)
      .send({
        ...baseChannel,
        credentials: { webhookUrl: 'https://169.254.169.254/latest/meta-data/' },
        allowedHosts: ['qyapi.weixin.qq.com'],
      });
    expect(privateUrl.status).toBe(400);
    expect(privateUrl.body.error.code).toBe('invalid_webhook_url');
    const wrongHost = await request(app)
      .post('/api/admin/notifications/channels')
      .set('Cookie', adminCookie)
      .set('x-csrf-token', CSRF)
      .send({ ...baseChannel, allowedHosts: ['hooks.example.com'] });
    expect(wrongHost.status).toBe(400);
    expect(wrongHost.body.error.code).toBe('invalid_webhook_url');
    const secretInConfig = await request(app)
      .post('/api/admin/notifications/channels')
      .set('Cookie', adminCookie)
      .set('x-csrf-token', CSRF)
      .send({ ...baseChannel, config: { webhookUrl } });
    expect(secretInConfig.status).toBe(400);
    expect(secretInConfig.body.error.code).toBe('secret_in_config');
    const badEvent = await request(app)
      .post('/api/admin/notifications/channels')
      .set('Cookie', adminCookie)
      .set('x-csrf-token', CSRF)
      .send({ ...baseChannel, eventTypes: ['ORDER_SETTLED'] });
    expect(badEvent.status).toBe(400);
    expect(badEvent.body.error.code).toBe('invalid_event_types');

    // Create disabled channel: URL/key never leave the API; ciphertext at rest.
    const created = await request(app)
      .post('/api/admin/notifications/channels')
      .set('Cookie', adminCookie)
      .set('x-csrf-token', CSRF)
      .send(baseChannel);
    expect(created.status).toBe(201);
    expect(created.body.channel).toMatchObject({
      channelType: 'wecom_group_webhook',
      name: 'Sales group robot',
      status: 'disabled',
      credentialsConfigured: true,
      deliveryMode: 'stub',
      hostSummary: 'https://qyapi.weixin.qq.com/…',
      allowedHosts: ['qyapi.weixin.qq.com'],
      eventTypes: ['ORDER_PENDING_CONFIRMATION'],
    });
    expect(JSON.stringify(created.body)).not.toContain('SUPER-SECRET-WEBHOOK-KEY');
    expect(JSON.stringify(created.body)).not.toContain('cgi-bin');
    const stored = await pool.query<{ credentials_ciphertext: string; credentials_key_version: number }>(
      'SELECT credentials_ciphertext, credentials_key_version FROM notification_channels WHERE id = $1',
      [created.body.channel.id]
    );
    expect(stored.rows[0].credentials_ciphertext).not.toContain('SUPER-SECRET-WEBHOOK-KEY');
    expect(stored.rows[0].credentials_ciphertext).toMatch(/^v1\./);
    expect(stored.rows[0].credentials_key_version).toBe(1);

    // Enable in non-production (stub mode) is allowed; auditing recorded without secrets.
    const enabled = await request(app)
      .patch(`/api/admin/notifications/channels/${created.body.channel.id}`)
      .set('Cookie', adminCookie)
      .set('x-csrf-token', CSRF)
      .send({ status: 'enabled' });
    expect(enabled.status).toBe(200);
    expect(enabled.body.channel.status).toBe('enabled');
    const auditRows = await pool.query<{ action: string; details: unknown }>(
      `SELECT action, details FROM audit_logs WHERE target_id = $1 ORDER BY created_at`,
      [created.body.channel.id]
    );
    expect(auditRows.rows.map(row => row.action)).toEqual([
      'NOTIFICATION_CHANNEL_CREATED',
      'NOTIFICATION_CHANNEL_UPDATED',
    ]);
    expect(JSON.stringify(auditRows.rows)).not.toContain('SUPER-SECRET-WEBHOOK-KEY');

    // Production gate: external channels must stay disabled (fail closed).
    const prodApp = express();
    prodApp.use(express.json());
    prodApp.use(
      '/api/admin/notifications',
      createNotificationAdminRouter(pool, config, { nodeEnv: 'production' })
    );
    prodApp.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
      if (error instanceof HttpError) {
        res.status(error.status).json({ error: { code: error.code, message: error.message } });
        return;
      }
      res.status(500).json({ error: { code: 'internal_error' } });
    });
    const prodAttempt = await request(prodApp)
      .patch(`/api/admin/notifications/channels/${created.body.channel.id}`)
      .set('Cookie', adminCookie)
      .set('x-csrf-token', CSRF)
      .send({ status: 'enabled' });
    expect(prodAttempt.status).toBe(409);
    expect(prodAttempt.body.error.code).toBe('external_delivery_gate_pending');

    // WeCom mappings: valid save, @all rejected, duplicate active userid rejected.
    const mapped = await request(app)
      .put('/api/admin/notifications/wecom-mappings')
      .set('Cookie', adminCookie)
      .set('x-csrf-token', CSRF)
      .send({ mappings: [{ internalUserId: SALES1_ID, wecomUserId: 'zhang.san', active: true }] });
    expect(mapped.status).toBe(200);
    expect(mapped.body.mappings).toEqual([
      expect.objectContaining({ internalUserId: SALES1_ID, wecomUserId: 'zhang.san', active: true }),
    ]);
    const atAll = await request(app)
      .put('/api/admin/notifications/wecom-mappings')
      .set('Cookie', adminCookie)
      .set('x-csrf-token', CSRF)
      .send({ mappings: [{ internalUserId: SALES2_ID, wecomUserId: '@all', active: true }] });
    expect(atAll.status).toBe(400);
    expect(atAll.body.error.code).toBe('invalid_wecom_userid');
    const duplicate = await request(app)
      .put('/api/admin/notifications/wecom-mappings')
      .set('Cookie', adminCookie)
      .set('x-csrf-token', CSRF)
      .send({ mappings: [{ internalUserId: SALES2_ID, wecomUserId: 'zhang.san', active: true }] });
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.error.code).toBe('wecom_userid_conflict');

    // Templates: immutable versions; activation flips exactly one active row.
    const tpl1 = await request(app)
      .post('/api/admin/notifications/templates')
      .set('Cookie', adminCookie)
      .set('x-csrf-token', CSRF)
      .send({
        templateKey: 'wecom_group.order_pending_confirmation',
        channel: 'wecom_group_webhook',
        locale: 'zh-CN',
        bodyTemplate: '你有新的待确认订单，请进入系统处理。',
      });
    expect(tpl1.status).toBe(201);
    expect(tpl1.body.template).toMatchObject({ version: 1, active: false });
    const tpl2 = await request(app)
      .post('/api/admin/notifications/templates')
      .set('Cookie', adminCookie)
      .set('x-csrf-token', CSRF)
      .send({
        templateKey: 'wecom_group.order_pending_confirmation',
        channel: 'wecom_group_webhook',
        locale: 'zh-CN',
        bodyTemplate: '你有新的待确认订单，请及时处理。',
      });
    expect(tpl2.status).toBe(201);
    expect(tpl2.body.template.version).toBe(2);
    const badKey = await request(app)
      .post('/api/admin/notifications/templates')
      .set('Cookie', adminCookie)
      .set('x-csrf-token', CSRF)
      .send({ templateKey: 'Bad Key!', channel: 'in_app', locale: 'en', bodyTemplate: 'x' });
    expect(badKey.status).toBe(400);
    expect(badKey.body.error.code).toBe('invalid_template_key');
    const activated = await request(app)
      .post(`/api/admin/notifications/templates/${tpl2.body.template.id}/activate`)
      .set('Cookie', adminCookie)
      .set('x-csrf-token', CSRF)
      .send({});
    expect(activated.status).toBe(200);
    expect(activated.body.template.active).toBe(true);
    const tplList = await request(app)
      .get('/api/admin/notifications/templates?channel=wecom_group_webhook&locale=zh-CN')
      .set('Cookie', adminCookie);
    expect(tplList.status).toBe(200);
    expect(tplList.body.templates).toHaveLength(2);
    expect(tplList.body.templates.filter((t: { active: boolean }) => t.active)).toHaveLength(1);
    expect(tplList.body.templates.find((t: { active: boolean }) => t.active).version).toBe(2);

    // Delivery ledger: masked destinations; replay only dead_letter/uncertain.
    const uncertainRow = await pool.query<{ id: string }>(
      `SELECT id FROM notification_deliveries WHERE status = 'uncertain' ORDER BY created_at DESC LIMIT 1`
    );
    expect(uncertainRow.rows[0]).toBeTruthy();
    const uncertainId = uncertainRow.rows[0].id;
    const deliveries = await request(app)
      .get('/api/admin/notifications/deliveries?status=uncertain')
      .set('Cookie', adminCookie);
    expect(deliveries.status).toBe(200);
    expect(deliveries.body.items).toHaveLength(1);
    expect(deliveries.body.items[0]).toMatchObject({
      id: uncertainId,
      channel: 'email',
      status: 'uncertain',
      destinationMasked: 'a***@example.test',
      lastErrorCode: 'timeout_ambiguous',
    });
    expect(JSON.stringify(deliveries.body)).not.toContain('admin@example.test');

    const replay = await request(app)
      .post(`/api/admin/notifications/deliveries/${uncertainId}/retry`)
      .set('Cookie', adminCookie)
      .set('x-csrf-token', CSRF)
      .send({});
    expect(replay.status).toBe(200);
    expect(replay.body.delivery).toMatchObject({ status: 'pending', attempts: 0, replayCount: 1 });
    expect(replay.body.outboxStatus).toBe('pending');
    const replayAgain = await request(app)
      .post(`/api/admin/notifications/deliveries/${uncertainId}/retry`)
      .set('Cookie', adminCookie)
      .set('x-csrf-token', CSRF)
      .send({});
    expect(replayAgain.status).toBe(409);
    expect(replayAgain.body.error.code).toBe('delivery_not_replayable');
    const replayAudit = await pool.query<{ count: number }>(
      `SELECT COUNT(*)::int AS count FROM audit_logs WHERE action = 'NOTIFICATION_DELIVERY_REPLAYED' AND target_id = $1`,
      [uncertainId]
    );
    expect(replayAudit.rows[0].count).toBe(1);
  });

  it('lists, acknowledges and resolves P34 alert incidents with masked details and audit trails', async () => {
    const incidentId = randomUUID();
    const incidentId2 = randomUUID();
    await pool.query(
      `INSERT INTO alert_incidents
        (id, incident_key, category, severity, title, summary, status, source, details, detected_at)
       VALUES
        ($1, 'ops:outbox_lag:2026-12-15T10', 'outbox', 'critical', 'Outbox lag high',
         'Oldest due outbox row is 40 minutes late.', 'open', 'outbox-monitor',
         '{"email":"ops@example.test","bankAccount":"1234 5678 9012 3456","note":"safe"}'::jsonb, now()),
        ($2, 'backup:age:2026-12-15', 'backup', 'warning', 'Backup age high',
         'Last successful full backup is older than 26 hours.', 'open', 'backup-monitor',
         '{}'::jsonb, now() - interval '1 hour')`,
      [incidentId, incidentId2]
    );

    const managerForbidden = await request(app)
      .get('/api/admin/alerts/incidents')
      .set('Cookie', cookieHeader(tokens.manager));
    expect(managerForbidden.status).toBe(403);

    const list = await request(app)
      .get('/api/admin/alerts/incidents')
      .set('Cookie', cookieHeader(tokens.admin));
    expect(list.status).toBe(200);
    expect(list.body.items).toHaveLength(2);
    expect(list.body.items[0]).toMatchObject({
      id: incidentId,
      incidentKey: 'ops:outbox_lag:2026-12-15T10',
      category: 'outbox',
      severity: 'critical',
      status: 'open',
    });
    expect(list.body.items[0].details).toEqual({
      email: 'o***@example.test',
      bankAccount: '****3456',
      note: 'safe',
    });
    expect(JSON.stringify(list.body)).not.toContain('ops@example.test');
    expect(JSON.stringify(list.body)).not.toContain('1234 5678 9012 3456');

    const filtered = await request(app)
      .get('/api/admin/alerts/incidents?category=backup&severity=warning')
      .set('Cookie', cookieHeader(tokens.admin));
    expect(filtered.body.items).toHaveLength(1);
    expect(filtered.body.items[0].id).toBe(incidentId2);
    const badFilter = await request(app)
      .get('/api/admin/alerts/incidents?category=nope')
      .set('Cookie', cookieHeader(tokens.admin));
    expect(badFilter.status).toBe(400);
    expect(badFilter.body.error.code).toBe('invalid_filter');

    const ack = await request(app)
      .post(`/api/admin/alerts/incidents/${incidentId}/ack`)
      .set('Cookie', cookieHeader(tokens.admin))
      .set('x-csrf-token', CSRF)
      .send({});
    expect(ack.status).toBe(200);
    expect(ack.body.incident).toMatchObject({
      id: incidentId,
      status: 'acknowledged',
      acknowledgedByUserId: ADMIN_ID,
    });
    expect(ack.body.incident.acknowledgedAt).toEqual(expect.any(String));
    const ackAgain = await request(app)
      .post(`/api/admin/alerts/incidents/${incidentId}/ack`)
      .set('Cookie', cookieHeader(tokens.admin))
      .set('x-csrf-token', CSRF)
      .send({});
    expect(ackAgain.status).toBe(200);
    expect(ackAgain.body.incident.acknowledgedAt).toBe(ack.body.incident.acknowledgedAt);

    const missingNote = await request(app)
      .post(`/api/admin/alerts/incidents/${incidentId}/resolve`)
      .set('Cookie', cookieHeader(tokens.admin))
      .set('x-csrf-token', CSRF)
      .send({});
    expect(missingNote.status).toBe(400);
    expect(missingNote.body.error.code).toBe('invalid_resolution_note');

    const resolved = await request(app)
      .post(`/api/admin/alerts/incidents/${incidentId}/resolve`)
      .set('Cookie', cookieHeader(tokens.admin))
      .set('x-csrf-token', CSRF)
      .send({ resolutionNote: 'Worker backlog drained; lag back to normal.' });
    expect(resolved.status).toBe(200);
    expect(resolved.body.incident).toMatchObject({
      id: incidentId,
      status: 'resolved',
      resolvedByUserId: ADMIN_ID,
      resolutionNote: 'Worker backlog drained; lag back to normal.',
    });
    expect(resolved.body.incident.resolvedAt).toEqual(expect.any(String));

    const reopen = await request(app)
      .post(`/api/admin/alerts/incidents/${incidentId}/ack`)
      .set('Cookie', cookieHeader(tokens.admin))
      .set('x-csrf-token', CSRF)
      .send({});
    expect(reopen.status).toBe(409);
    expect(reopen.body.error.code).toBe('incident_already_resolved');
    const resolveAgain = await request(app)
      .post(`/api/admin/alerts/incidents/${incidentId}/resolve`)
      .set('Cookie', cookieHeader(tokens.admin))
      .set('x-csrf-token', CSRF)
      .send({ resolutionNote: 'duplicate' });
    expect(resolveAgain.status).toBe(409);
    expect(resolveAgain.body.error.code).toBe('incident_already_resolved');

    const audit = await pool.query<{ action: string }>(
      `SELECT action FROM audit_logs WHERE target_id = $1 ORDER BY created_at`,
      [incidentId]
    );
    expect(audit.rows.map(row => row.action)).toEqual([
      'ALERT_INCIDENT_ACKNOWLEDGED',
      'ALERT_INCIDENT_RESOLVED',
    ]);
  });

  it('aggregates P30/P31 analytics, targets, follow-ups/notes and P35/P36 ops metadata from real data', async () => {
    const adminCookie = cookieHeader(tokens.admin);
    const sales2Cookie = cookieHeader(tokens.sales2);
    const sales1Cookie = cookieHeader(tokens.sales1);

    // Real ledger rows: net +1000.00 order receipt and -200.00 refund for sales1.
    const receiptEntry = randomUUID();
    await pool.query(
      `INSERT INTO sales_performance_ledger
        (id, sales_user_id, company_id, order_id, entry_kind, amount_cents, effective_at, source_type, source_id)
       VALUES ($1, $2, $3, $4, 'ORDER_NET_RECEIPT', 100000, now(), 'test_receipt', $5)`,
      [receiptEntry, SALES1_ID, COMPANY_ID, ORDER_PAYMENT, randomUUID()]
    );
    await pool.query(
      `INSERT INTO sales_performance_ledger
        (id, sales_user_id, company_id, order_id, entry_kind, amount_cents, effective_at, source_type, source_id, original_entry_id)
       VALUES ($1, $2, $3, $4, 'ORDER_REFUND', -20000, now(), 'test_refund', $5, $6)`,
      [randomUUID(), SALES1_ID, COMPANY_ID, ORDER_PAYMENT, randomUUID(), receiptEntry]
    );

    // P30 overview (admin all-scope; real order counts + ledger amounts).
    const overview = await request(app).get('/api/admin/analytics/overview').set('Cookie', adminCookie);
    expect(overview.status).toBe(200);
    expect(overview.body.scope).toBe('all');
    expect(overview.body.orders).toMatchObject({
      total: 3,
      pendingConfirmation: 1,
      confirmed: 2,
      shipped: 0,
      completed: 0,
      cancelled: 0,
    });
    expect(overview.body.finance).toMatchObject({
      netPerformanceCents: 80000,
      orderNetReceiptCents: 100000,
      offlinePurchaseCents: 0,
      refundReversalCents: -20000,
      receiptsRecordedCents: 0,
    });
    expect(overview.body.notes.join(' ')).toContain('not accounting revenue');

    // Performance: admin sees all; sales sees own row + team ranking only.
    const adminPerf = await request(app)
      .get('/api/admin/analytics/performance')
      .set('Cookie', adminCookie);
    expect(adminPerf.status).toBe(200);
    expect(adminPerf.body.scope).toBe('all');
    expect(adminPerf.body.rows).toEqual([
      expect.objectContaining({
        salesUserId: SALES1_ID,
        netPerformanceCents: 80000,
        orderNetReceiptCents: 100000,
        refundReversalCents: -20000,
        rank: 1,
      }),
    ]);
    const salesPerf = await request(app)
      .get('/api/sales/analytics/performance')
      .set('Cookie', sales2Cookie);
    expect(salesPerf.status).toBe(200);
    expect(salesPerf.body.scope).toBe('self');
    expect(salesPerf.body.rows).toEqual([]);
    expect(salesPerf.body.teamRanking).toEqual([
      { rank: 1, salesName: 'Sales One', netPerformanceCents: 80000, isSelf: false },
    ]);
    // No customer/order detail leaks in the sales team ranking.
    expect(JSON.stringify(salesPerf.body.teamRanking)).not.toContain(COMPANY_ID);
    expect(JSON.stringify(salesPerf.body.teamRanking)).not.toContain('OD2026');
    const managerForbidden = await request(app)
      .get('/api/sales/analytics/overview')
      .set('Cookie', cookieHeader(tokens.manager));
    expect(managerForbidden.body.scope).toBe('all'); // manager has sales.read_all

    // P31 targets: admin sets a December 2026 target of $2,000 for sales1.
    const targetPayload = {
      salesUserId: SALES1_ID,
      periodType: 'MONTH',
      periodStart: '2026-12-01',
      targetAmountCents: 200000,
      note: 'December target',
    };
    const setTarget = await request(app)
      .put('/api/admin/sales-targets')
      .set('Cookie', adminCookie)
      .set('x-csrf-token', CSRF)
      .send(targetPayload);
    expect(setTarget.status).toBe(200);
    expect(setTarget.body.target).toMatchObject({
      salesUserId: SALES1_ID,
      periodType: 'MONTH',
      periodStart: '2026-12-01',
      periodEnd: '2026-12-31',
      targetAmountCents: 200000,
      netPerformanceCents: 80000,
      achievementPercent: 40,
      remainingCents: 120000,
    });
    const upsertAgain = await request(app)
      .put('/api/admin/sales-targets')
      .set('Cookie', adminCookie)
      .set('x-csrf-token', CSRF)
      .send({ ...targetPayload, targetAmountCents: 160000 });
    expect(upsertAgain.status).toBe(200);
    expect(upsertAgain.body.target.achievementPercent).toBe(50);
    expect(upsertAgain.body.target.id).toBe(setTarget.body.target.id);
    const salesTargets = await request(app).get('/api/sales/sales-targets').set('Cookie', sales1Cookie);
    expect(salesTargets.status).toBe(200);
    expect(salesTargets.body.targets).toHaveLength(1);
    const sales2Targets = await request(app).get('/api/sales/sales-targets').set('Cookie', sales2Cookie);
    expect(sales2Targets.body.targets).toEqual([]);
    const salesForbidden = await request(app)
      .put('/api/admin/sales-targets')
      .set('Cookie', sales1Cookie)
      .set('x-csrf-token', CSRF)
      .send(targetPayload);
    expect(salesForbidden.status).toBe(403);
    const badTarget = await request(app)
      .put('/api/admin/sales-targets')
      .set('Cookie', adminCookie)
      .set('x-csrf-token', CSRF)
      .send({ ...targetPayload, periodType: 'QUARTER', periodStart: '2026-12-01' });
    expect(badTarget.status).toBe(400);
    expect(badTarget.body.error.code).toBe('invalid_period');

    // P31 follow-ups: current owner (sales2 after earlier reassignment) + admin.
    const createdFollowup = await request(app)
      .post(`/api/sales/customers/${COMPANY_ID}/followups`)
      .set('Cookie', sales2Cookie)
      .set('x-csrf-token', CSRF)
      .send({ followupType: 'CALL', content: 'Confirm shipment windows', nextContactAt: '2026-12-20T09:00:00.000Z' });
    expect(createdFollowup.status).toBe(201);
    expect(createdFollowup.body.followup).toMatchObject({
      companyId: COMPANY_ID,
      salesUserId: SALES2_ID,
      status: 'OPEN',
      content: 'Confirm shipment windows',
    });
    const followupId = createdFollowup.body.followup.id;
    // Old owner (sales1) cannot list or complete the new owner's follow-up.
    const oldOwnerFollowups = await request(app)
      .get(`/api/sales/customers/${COMPANY_ID}/followups`)
      .set('Cookie', sales1Cookie);
    expect(oldOwnerFollowups.status).toBe(404);
    const oldOwnerComplete = await request(app)
      .post(`/api/sales/followups/${followupId}/complete`)
      .set('Cookie', sales1Cookie)
      .set('x-csrf-token', CSRF)
      .send({});
    expect(oldOwnerComplete.status).toBe(404);
    const patchedFollowup = await request(app)
      .patch(`/api/sales/customers/${COMPANY_ID}/followups/${followupId}`)
      .set('Cookie', sales2Cookie)
      .set('x-csrf-token', CSRF)
      .send({ content: 'Confirm shipment windows and documents', nextContactAt: null });
    expect(patchedFollowup.status).toBe(200);
    expect(patchedFollowup.body.followup).toMatchObject({
      content: 'Confirm shipment windows and documents',
      nextContactAt: null,
    });
    const completedFollowup = await request(app)
      .post(`/api/sales/followups/${followupId}/complete`)
      .set('Cookie', sales2Cookie)
      .set('x-csrf-token', CSRF)
      .send({});
    expect(completedFollowup.status, JSON.stringify(completedFollowup.body)).toBe(200);
    expect(completedFollowup.body.followup.status).toBe('DONE');
    expect(completedFollowup.body.followup.completedAt).toEqual(expect.any(String));
    const completeAgain = await request(app)
      .post(`/api/admin/followups/${followupId}/complete`)
      .set('Cookie', adminCookie)
      .set('x-csrf-token', CSRF)
      .send({});
    expect(completeAgain.status).toBe(200);

    // P31 notes: versions + visibility; customer sees CUSTOMER notes only.
    const internalNote = await request(app)
      .post(`/api/admin/customers/${COMPANY_ID}/notes`)
      .set('Cookie', adminCookie)
      .set('x-csrf-token', CSRF)
      .send({ visibility: 'INTERNAL', content: 'Internal collection note', orderId: ORDER_PAYMENT });
    expect(internalNote.status).toBe(201);
    expect(internalNote.body.note).toMatchObject({ visibility: 'INTERNAL', version: 1 });
    const updatedNote = await request(app)
      .patch(`/api/admin/customers/${COMPANY_ID}/notes/${internalNote.body.note.id}`)
      .set('Cookie', adminCookie)
      .set('x-csrf-token', CSRF)
      .send({ content: 'Internal collection note (revised)', changeNote: 'typo fix' });
    expect(updatedNote.status).toBe(200);
    expect(updatedNote.body.note).toMatchObject({ version: 2, content: 'Internal collection note (revised)' });
    const versions = await request(app)
      .get(`/api/admin/customers/${COMPANY_ID}/notes/${internalNote.body.note.id}/versions`)
      .set('Cookie', adminCookie);
    expect(versions.status).toBe(200);
    expect(versions.body.versions.map((v: { version: number }) => v.version)).toEqual([2, 1]);
    const customerNote = await request(app)
      .post(`/api/admin/customers/${COMPANY_ID}/notes`)
      .set('Cookie', adminCookie)
      .set('x-csrf-token', CSRF)
      .send({ visibility: 'CUSTOMER', content: 'Your order is being prepared.' });
    expect(customerNote.status).toBe(201);
    const customerNotes = await request(app)
      .get('/api/customer/notes')
      .set('Cookie', cookieHeader(tokens.customer));
    expect(customerNotes.status).toBe(200);
    expect(customerNotes.body.notes).toHaveLength(1);
    expect(customerNotes.body.notes[0].content).toBe('Your order is being prepared.');
    expect(JSON.stringify(customerNotes.body)).not.toContain('Internal collection note');

    // P35/P36 ops metadata: backups, restore drills, archive request, thresholds.
    const managerBackups = await request(app).get('/api/admin/ops/backups').set('Cookie', cookieHeader(tokens.manager));
    expect(managerBackups.status).toBe(403);
    const badBackup = await request(app)
      .post('/api/admin/ops/backups')
      .set('Cookie', adminCookie)
      .set('x-csrf-token', CSRF)
      .send({ backupType: 'daily_full', status: 'completed' });
    expect(badBackup.status).toBe(400);
    expect(badBackup.body.error.code).toBe('invalid_request');
    const backup = await request(app)
      .post('/api/admin/ops/backups')
      .set('Cookie', adminCookie)
      .set('x-csrf-token', CSRF)
      .send({
        backupType: 'daily_full',
        status: 'verified',
        sizeBytes: 1048576,
        checksumSha256: HEX64,
        storageLocationRef: 's3://offsite-test/daily/2026-12-15.dump.enc',
        rpoMinutes: 45,
        notes: 'Isolated drill metadata only',
      });
    expect(backup.status).toBe(201);
    expect(backup.body.backup).toMatchObject({
      backupType: 'daily_full',
      status: 'verified',
      sizeBytes: 1048576,
      rpoMinutes: 45,
    });
    expect(backup.body.backup.completedAt).toEqual(expect.any(String));
    const drill = await request(app)
      .post('/api/admin/ops/restore-drills')
      .set('Cookie', adminCookie)
      .set('x-csrf-token', CSRF)
      .send({
        backupRunId: backup.body.backup.id,
        status: 'passed',
        durationSeconds: 3120,
        rpoMinutes: 45,
        rtoMinutes: 52,
        verifiedChecks: { orders: 'ok', inventory: 'ok', attachments: 'ok' },
        notes: 'Isolated restore drill; not production',
      });
    expect(drill.status).toBe(201);
    expect(drill.body.drill).toMatchObject({ status: 'passed', durationSeconds: 3120, rtoMinutes: 52 });
    const backups = await request(app).get('/api/admin/ops/backups').set('Cookie', adminCookie);
    expect(backups.body.backups).toHaveLength(1);
    const archiveRun = await request(app)
      .post('/api/admin/ops/audit-archives')
      .set('Cookie', adminCookie)
      .set('x-csrf-token', CSRF)
      .send({ category: 'STANDARD', periodStart: '2025-12-01T00:00:00.000Z', periodEnd: '2025-12-31T23:59:59.000Z' });
    expect(archiveRun.status).toBe(201);
    expect(archiveRun.body.run).toMatchObject({ category: 'STANDARD', status: 'pending' });
    const badArchive = await request(app)
      .post('/api/admin/ops/audit-archives')
      .set('Cookie', adminCookie)
      .set('x-csrf-token', CSRF)
      .send({ category: 'NOPE', periodStart: '2025-12-01T00:00:00.000Z', periodEnd: '2025-12-31T23:59:59.000Z' });
    expect(badArchive.status).toBe(400);
    expect(badArchive.body.error.code).toBe('invalid_category');
    const thresholds = await request(app).get('/api/admin/ops/thresholds').set('Cookie', cookieHeader(tokens.manager));
    expect(thresholds.status).toBe(200);
    expect(thresholds.body.thresholds.length).toBeGreaterThan(5);
    const patchedThreshold = await request(app)
      .patch('/api/admin/ops/thresholds')
      .set('Cookie', adminCookie)
      .set('x-csrf-token', CSRF)
      .send({ updates: [{ category: 'CUSTOMER', thresholdKey: 'active_days', value: 45 }] });
    expect(patchedThreshold.status).toBe(200);
    expect(patchedThreshold.body.updated).toEqual([{ category: 'CUSTOMER', thresholdKey: 'active_days' }]);
    // Admin-only threshold categories require step-up (action SECURITY_POLICY_CHANGE,
    // target thresholds:policy, params {updates}); missing token → 403 step_up_required.
    const stepUpRequired = await request(app)
      .patch('/api/admin/ops/thresholds')
      .set('Cookie', adminCookie)
      .set('x-csrf-token', CSRF)
      .send({ updates: [{ category: 'OPS', thresholdKey: 'backup_age_alert_hours', value: 26 }] });
    expect(stepUpRequired.status).toBe(403);
    expect(stepUpRequired.body.error.code).toBe('step_up_required');
    // Business managers cannot touch admin-only categories at all.
    const managerAdminCategory = await request(app)
      .patch('/api/admin/ops/thresholds')
      .set('Cookie', cookieHeader(tokens.manager))
      .set('x-csrf-token', CSRF)
      .send({ updates: [{ category: 'OPS', thresholdKey: 'backup_age_alert_hours', value: 26 }] });
    expect(managerAdminCategory.status).toBe(403);
    expect(managerAdminCategory.body.error.code).toBe('forbidden');
    const opsAudit = await pool.query<{ count: number }>(
      `SELECT COUNT(*)::int AS count FROM audit_logs WHERE action IN
        ('SALES_TARGET_SET','CUSTOMER_FOLLOWUP_CREATED','CUSTOMER_FOLLOWUP_COMPLETED','CUSTOMER_NOTE_CREATED',
         'CUSTOMER_NOTE_UPDATED','OPS_BACKUP_RUN_RECORDED','OPS_RESTORE_DRILL_RECORDED','AUDIT_ARCHIVE_REQUESTED','THRESHOLD_UPDATED')`
    );
    expect(opsAudit.rows[0].count).toBeGreaterThanOrEqual(9);
  });
});
