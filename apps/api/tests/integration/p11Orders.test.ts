import { randomUUID } from 'node:crypto';
import type { Express } from 'express';
import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { hashPassword } from '../../src/auth/password.js';
import type { AuthConfig } from '../../src/auth/types.js';
import { createPool } from '../../src/db/pool.js';
import { checkReadiness } from '../../src/db/readiness.js';
import { runMigrations } from '../../src/db/migrate.js';
import { generateRecoveryCodes, hashRecoveryCodes } from '../../src/security/recoveryCodes.js';
import { generateTotp } from '../../src/security/totp.js';
import { assertSafeTestDatabase } from '../support/testDatabaseSafety.js';
import {
  TEST_SECURITY_KEY,
  ensureInternalMfaEnrollment,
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
let counter = 0;
let orderSeq = 0;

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
  const email = `p11.user.${counter}@example.test`;
  await pool.query(
    `INSERT INTO internal_users
      (id, name, email, password_hash, must_change_password, status, created_at, updated_at)
     VALUES ($1, $2, $3, $4, false, 'active', now(), now())`,
    [id, `P11 User ${counter}`, email, await hashPassword(PASSWORD)]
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

async function stepUp(
  actor: Actor,
  action: string,
  target: string,
  params: Record<string, unknown>
): Promise<string> {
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

async function createCustomerCompany(
  assignedSalesUserId: string
): Promise<{ companyId: string; customerUserId: string; customerUsername: string }> {
  counter += 1;
  const companyId = randomUUID();
  const customerUserId = randomUUID();
  const customerUsername = `AK${String(800000 + counter).padStart(6, '0')}A`;
  await pool.query(
    `INSERT INTO customer_companies
      (id, customer_code, short_name, country_alpha3, assigned_sales_user_id, status)
     VALUES ($1, $2, 'P11 Customer', 'USA', $3, 'active')`,
    [companyId, `C${String(800000 + counter).padStart(6, '0')}`, assignedSalesUserId]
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

interface OrderFixture {
  id: string;
  orderNo: string;
  companyId: string;
  customerUserId: string;
  salesUserId: string;
}

async function insertOrder(input: {
  companyId: string;
  customerUserId: string;
  salesUserId: string;
  status: string;
  financialState?: string;
}): Promise<OrderFixture> {
  orderSeq += 1;
  const id = randomUUID();
  const orderNo = `OD-261215-${String(orderSeq).padStart(4, '0')}`;
  await pool.query(
    `INSERT INTO orders
      (id, order_no, company_id, submitted_by_user_id, assigned_sales_user_id, status,
       revision, shipping_method, destination_country_alpha3, expected_ship_date,
       pricing_mode, pricing_version, is_reference_quote, reference_total_cents,
       submitted_at, created_at, updated_at, cancelled_at, cancel_reason, financial_state)
     VALUES ($1, $2, $3, $4, $5, $6, 1, 'Air', 'USA', current_date + 7,
             'base_reference', 'v1', true, 100000, now(), now(), now(),
             CASE WHEN $6 = 'CANCELLED' THEN now() ELSE NULL END,
             CASE WHEN $6 = 'CANCELLED' THEN 'test cancellation' ELSE NULL END,
             $7)`,
    [
      id,
      orderNo,
      input.companyId,
      input.customerUserId,
      input.salesUserId,
      input.status,
      input.financialState ?? 'UNPAID',
    ]
  );
  return { id, orderNo, companyId: input.companyId, customerUserId: input.customerUserId, salesUserId: input.salesUserId };
}

describeDb('P11 order logical delete/archive and buyer confirmation authority', () => {
  beforeAll(async () => {
    if (!safeDatabase) return;
    await resetSchema();
    await runMigrations(databaseUrl());
    pool = createPool(databaseUrl());
    app = createApp({ checkReadiness: () => checkReadiness(pool), auth: { pool, config } });
  }, 60_000);

  afterAll(async () => {
    if (!safeDatabase) return;
    await pool.end();
    await resetSchema();
  }, 60_000);

  it('requests, approves and executes logical delete/archive while preserving order facts and history scoping', async () => {
    const adminUser = await createInternal(['admin']);
    const managerUser = await createInternal(['business_admin']);
    const salesUser = await createInternal(['sales']);
    const admin = await signIn(adminUser);
    const manager = await signIn(managerUser);
    const sales = await signIn(salesUser);
    const { companyId, customerUserId, customerUsername } = await createCustomerCompany(sales.id);

    // --- CANCELLED + clean: sales requests DELETE, manager approves. ---------
    const clean = await insertOrder({ companyId, customerUserId, salesUserId: sales.id, status: 'CANCELLED' });
    const requested = await post(
      sales.agent,
      `/api/sales/orders/${clean.id}/delete-requests`,
      { kind: 'DELETE', reason: 'cancelled order cleanup' },
      sales.csrf
    );
    expect(requested.status, JSON.stringify(requested.body)).toBe(201);
    expect(requested.body.request).toMatchObject({ orderId: clean.id, requestKind: 'DELETE', status: 'PENDING' });
    expect(requested.body.eligibility).toMatchObject({ deletable: true, archivable: true, suggestedKind: 'DELETE' });
    const requestId = requested.body.request.id as string;
    // Duplicate open request rejected.
    const duplicate = await post(
      sales.agent,
      `/api/sales/orders/${clean.id}/delete-requests`,
      { kind: 'DELETE', reason: 'again' },
      sales.csrf
    );
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.error.code).toBe('delete_request_exists');

    // The requester cannot approve their own request even with step-up.
    const selfRequest = await post(
      manager.agent,
      `/api/admin/orders/${clean.id}/delete-requests`,
      { kind: 'ARCHIVE', reason: 'manager request' },
      manager.csrf
    );
    expect(selfRequest.status).toBe(409); // open request already exists for this order
    // Approval requires step-up.
    const noStep = await post(
      manager.agent,
      `/api/admin/order-delete-requests/${requestId}/decision`,
      { decision: 'approve' },
      manager.csrf
    );
    expect(noStep.status).toBe(403);
    expect(noStep.body.error.code).toBe('step_up_required');
    const approveToken = await stepUp(manager, 'ORDER_DELETE', `order_delete_request:${requestId}`, {
      decision: 'approve',
    });
    const approved = await manager.agent
      .post(`/api/admin/order-delete-requests/${requestId}/decision`)
      .set('X-CSRF-Token', manager.csrf)
      .set('X-Step-Up-Token', approveToken)
      .send({ decision: 'approve', note: 'verified cancelled and unpaid' });
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    expect(approved.body.request).toMatchObject({ status: 'EXECUTED', requestKind: 'DELETE' });
    const orderRow = await pool.query<{
      soft_deleted_at: Date | null;
      soft_deleted_by_user_id: string | null;
      soft_delete_reason: string | null;
      soft_delete_request_id: string | null;
      order_no: string;
    }>('SELECT soft_deleted_at, soft_deleted_by_user_id, soft_delete_reason, soft_delete_request_id, order_no FROM orders WHERE id = $1', [clean.id]);
    expect(orderRow.rows[0].soft_deleted_at).not.toBeNull();
    expect(orderRow.rows[0].soft_deleted_by_user_id).toBe(manager.id);
    expect(orderRow.rows[0].soft_delete_reason).toBe('cancelled order cleanup');
    expect(orderRow.rows[0].soft_delete_request_id).toBe(requestId);
    expect(orderRow.rows[0].order_no).toBe(clean.orderNo);
    // Immutable facts preserved (no physical delete).
    const historyRow = await pool.query<{ event_type: string; to_status: string; actor_type: string }>(
      "SELECT event_type, to_status, actor_type FROM order_status_history WHERE order_id = $1 AND event_type = 'SOFT_DELETED'",
      [clean.id]
    );
    expect(historyRow.rows[0]).toMatchObject({ event_type: 'SOFT_DELETED', to_status: 'CANCELLED', actor_type: 'internal' });
    const audit = await pool.query<{ step_up_challenge_id: string | null; privileged: boolean; reason: string | null }>(
      "SELECT step_up_challenge_id, privileged, reason FROM audit_logs WHERE action = 'ORDER_SOFT_DELETED' AND target_id = $1",
      [clean.id]
    );
    expect(audit.rows[0].step_up_challenge_id).not.toBeNull();
    expect(audit.rows[0].privileged).toBe(false);
    expect(audit.rows[0].reason).toBe('cancelled order cleanup');
    const outbox = await pool.query<{ event_type: string }>(
      "SELECT event_type FROM domain_outbox WHERE order_id = $1 AND event_type IN ('ORDER_SOFT_DELETED','ORDER_DELETION_APPROVED','ORDER_DELEGATION') ORDER BY event_type",
      [clean.id]
    );
    expect(outbox.rows.map(r => r.event_type)).toEqual(expect.arrayContaining(['ORDER_SOFT_DELETED', 'ORDER_DELETION_APPROVED']));
    // Default lists hide the deleted order; opt-in history is permission-gated.
    const adminDefault = await admin.agent.get('/api/admin/orders');
    expect(adminDefault.status).toBe(200);
    expect((adminDefault.body.orders as Array<{ id: string }>).map(o => o.id)).not.toContain(clean.id);
    const adminHistory = await admin.agent.get('/api/admin/orders?includeDeleted=true');
    expect(adminHistory.status).toBe(200);
    const deletedDto = (adminHistory.body.orders as Array<{ id: string; softDeletedAt: string | null; softDeleteReason: string | null }>).find(o => o.id === clean.id);
    expect(deletedDto).toBeTruthy();
    expect(deletedDto!.softDeletedAt).not.toBeNull();
    expect(deletedDto!.softDeleteReason).toBe('cancelled order cleanup');
    const adminDetail = await admin.agent.get(`/api/admin/orders/${clean.id}`);
    expect(adminDetail.status).toBe(200);
    expect(adminDetail.body.order.softDeletedAt).not.toBeNull();
    // Customer never sees the deleted order.
    const customerAgent = request.agent(app);
    const customerCsrf = await csrf(customerAgent);
    const customerLogin = await post(
      customerAgent,
      '/api/auth/login',
      { username: customerUsername, password: PASSWORD },
      customerCsrf
    );
    expect(customerLogin.status).toBe(200);
    const customerList = await customerAgent.get('/api/orders');
    expect(customerList.status).toBe(200);
    expect((customerList.body.orders as Array<{ id: string }>).map(o => o.id)).not.toContain(clean.id);
    expect((await customerAgent.get(`/api/orders/${clean.id}`)).status).toBe(404);
    const salesDefault = await sales.agent.get('/api/sales/orders');
    expect(salesDefault.status).toBe(200);
    expect((salesDefault.body.orders as Array<{ id: string }>).map(o => o.id)).not.toContain(clean.id);
    // Sales cannot opt into deleted history (lacks orders.read_all / delete.approve).
    expect((await sales.agent.get('/api/sales/orders?includeDeleted=true')).status).toBe(403);
    // Sales may still read the individual historical order by id.
    expect((await sales.agent.get(`/api/sales/orders/${clean.id}`)).status).toBe(200);

    // --- Dispatched/shipped order: DELETE refused, ARCHIVE allowed. ----------
    const shipped = await insertOrder({ companyId, customerUserId, salesUserId: sales.id, status: 'SHIPPED' });
    const badDelete = await post(
      sales.agent,
      `/api/sales/orders/${shipped.id}/delete-requests`,
      { kind: 'DELETE', reason: 'cleanup shipped' },
      sales.csrf
    );
    expect(badDelete.status).toBe(409);
    expect(badDelete.body.error.code).toBe('order_not_deletable');
    expect(badDelete.body.blockers).toEqual(expect.arrayContaining(['archive_only']));
    const archiveReq = await post(
      sales.agent,
      `/api/sales/orders/${shipped.id}/delete-requests`,
      { reason: 'shipped order archive' }, // kind omitted -> suggested ARCHIVE
      sales.csrf
    );
    expect(archiveReq.status).toBe(201);
    expect(archiveReq.body.request.requestKind).toBe('ARCHIVE');
    const archiveId = archiveReq.body.request.id as string;
    const archiveToken = await stepUp(manager, 'ORDER_DELETE', `order_delete_request:${archiveId}`, {
      decision: 'approve',
    });
    const archived = await manager.agent
      .post(`/api/admin/order-delete-requests/${archiveId}/decision`)
      .set('X-CSRF-Token', manager.csrf)
      .set('X-Step-Up-Token', archiveToken)
      .send({ decision: 'approve' });
    expect(archived.status).toBe(200);
    expect(archived.body.request.status).toBe('EXECUTED');
    const shippedRow = await pool.query<{ archived_at: Date | null; soft_deleted_at: Date | null; archive_reason: string | null }>(
      'SELECT archived_at, soft_deleted_at, archive_reason FROM orders WHERE id = $1',
      [shipped.id]
    );
    expect(shippedRow.rows[0].archived_at).not.toBeNull();
    expect(shippedRow.rows[0].soft_deleted_at).toBeNull();
    expect(shippedRow.rows[0].archive_reason).toBe('shipped order archive');
    const archiveHistory = await pool.query<{ event_type: string }>(
      "SELECT event_type FROM order_status_history WHERE order_id = $1 AND event_type = 'ARCHIVED'",
      [shipped.id]
    );
    expect(archiveHistory.rows).toHaveLength(1);
    const archivedList = await admin.agent.get('/api/admin/orders?includeArchived=true');
    expect((archivedList.body.orders as Array<{ id: string }>).map(o => o.id)).toContain(shipped.id);
    const defaultList = await admin.agent.get('/api/admin/orders');
    expect((defaultList.body.orders as Array<{ id: string }>).map(o => o.id)).not.toContain(shipped.id);

    // --- Reservation/funds/state blockers are re-evaluated. ------------------
    const reserved = await insertOrder({ companyId, customerUserId, salesUserId: sales.id, status: 'CANCELLED' });
    await pool.query(
      `INSERT INTO order_reservations
        (id, order_id, company_id, status, confirmed_at, expires_at, hard_deadline_at)
       VALUES ($1, $2, $3, 'ACTIVE', now(), now() + interval '72 hours', now() + interval '312 hours')`,
      [randomUUID(), reserved.id, companyId]
    );
    const reservedAttempt = await post(
      sales.agent,
      `/api/sales/orders/${reserved.id}/delete-requests`,
      { kind: 'DELETE', reason: 'should block' },
      sales.csrf
    );
    expect(reservedAttempt.status).toBe(409);
    expect(reservedAttempt.body.blockers).toContain('reservation_not_released');
    await pool.query(
      "UPDATE order_reservations SET status = 'RELEASED', released_at = now() WHERE order_id = $1",
      [reserved.id]
    );
    const reservedOk = await post(
      sales.agent,
      `/api/sales/orders/${reserved.id}/delete-requests`,
      { kind: 'DELETE', reason: 'released now' },
      sales.csrf
    );
    expect(reservedOk.status).toBe(201);

    const paid = await insertOrder({
      companyId,
      customerUserId,
      salesUserId: sales.id,
      status: 'CANCELLED',
      financialState: 'PARTIALLY_PAID',
    });
    const paidAttempt = await post(
      sales.agent,
      `/api/sales/orders/${paid.id}/delete-requests`,
      { kind: 'DELETE', reason: 'paid' },
      sales.csrf
    );
    expect(paidAttempt.status).toBe(409);
    expect(paidAttempt.body.blockers).toContain('funds_retained');
    // A paid cancelled order cannot be archived either until refund resolves.
    const paidArchive = await post(
      sales.agent,
      `/api/sales/orders/${paid.id}/delete-requests`,
      { kind: 'ARCHIVE', reason: 'paid archive' },
      sales.csrf
    );
    expect(paidArchive.status).toBe(409);

    const activeOrder = await insertOrder({ companyId, customerUserId, salesUserId: sales.id, status: 'CONFIRMED' });
    const activeAttempt = await post(
      sales.agent,
      `/api/sales/orders/${activeOrder.id}/delete-requests`,
      { kind: 'DELETE', reason: 'active' },
      sales.csrf
    );
    expect(activeAttempt.status).toBe(409);
    expect(activeAttempt.body.blockers).toContain('not_terminal');

    // --- Highest-admin direct execution (no ordinary approval, still step-up) --
    const direct = await insertOrder({ companyId, customerUserId, salesUserId: sales.id, status: 'CANCELLED' });
    const noToken = await post(admin.agent, `/api/admin/orders/${direct.id}/delete`, { kind: 'DELETE', reason: 'admin direct' }, admin.csrf);
    expect(noToken.status).toBe(403);
    expect(noToken.body.error.code).toBe('step_up_required');
    const directToken = await stepUp(admin, 'ORDER_DELETE', `order:${direct.id}`, { kind: 'DELETE' });
    const executed = await admin.agent
      .post(`/api/admin/orders/${direct.id}/delete`)
      .set('X-CSRF-Token', admin.csrf)
      .set('X-Step-Up-Token', directToken)
      .send({ kind: 'DELETE', reason: 'admin direct delete' });
    expect(executed.status, JSON.stringify(executed.body)).toBe(200);
    expect(executed.body.request).toMatchObject({ status: 'EXECUTED', privilegedDirect: true, requestKind: 'DELETE' });
    expect(executed.body.order.softDeletedAt).not.toBeNull();
    const directRequest = await pool.query<{ privileged_direct: boolean; step_up_challenge_id: string | null; decided_by_user_id: string }>(
      'SELECT privileged_direct, step_up_challenge_id, decided_by_user_id FROM order_delete_requests WHERE order_id = $1',
      [direct.id]
    );
    expect(directRequest.rows[0]).toMatchObject({ privileged_direct: true, decided_by_user_id: admin.id });
    expect(directRequest.rows[0].step_up_challenge_id).not.toBeNull();
    const directAudit = await pool.query<{ privileged: boolean; step_up_challenge_id: string | null }>(
      "SELECT privileged, step_up_challenge_id FROM audit_logs WHERE action = 'ORDER_SOFT_DELETED' AND target_id = $1",
      [direct.id]
    );
    expect(directAudit.rows[0].privileged).toBe(true);
    expect(directAudit.rows[0].step_up_challenge_id).not.toBeNull();

    // A business_admin cannot use the admin direct path.
    const managerDirectToken = await stepUp(manager, 'ORDER_DELETE', `order:${reserved.id}`, { kind: 'DELETE' });
    const managerDirect = await manager.agent
      .post(`/api/admin/orders/${reserved.id}/delete`)
      .set('X-CSRF-Token', manager.csrf)
      .set('X-Step-Up-Token', managerDirectToken)
      .send({ kind: 'DELETE', reason: 'manager direct' });
    expect(managerDirect.status).toBe(403);
    // Admin direct DELETE on a shipped (not yet archived) order is blocked (only archive).
    const shippedTarget = await insertOrder({ companyId, customerUserId, salesUserId: sales.id, status: 'SHIPPED' });
    const shippedDirectToken = await stepUp(admin, 'ORDER_DELETE', `order:${shippedTarget.id}`, { kind: 'DELETE' });
    const shippedDirect = await admin.agent
      .post(`/api/admin/orders/${shippedTarget.id}/delete`)
      .set('X-CSRF-Token', admin.csrf)
      .set('X-Step-Up-Token', shippedDirectToken)
      .send({ kind: 'DELETE', reason: 'nope' });
    expect(shippedDirect.status).toBe(409);
    expect(shippedDirect.body.error.code).toBe('order_not_deletable');
    expect(shippedDirect.body.blockers).toEqual(expect.arrayContaining(['archive_only']));
    // The failed direct delete rolled back its step-up consumption.
    const shippedRollback = await pool.query<{ status: string }>(
      "SELECT status FROM step_up_challenges WHERE purpose = 'ORDER_DELETE' ORDER BY created_at DESC LIMIT 1"
    );
    expect(shippedRollback.rows[0].status).toBe('ACTIVE');

    // Step-up params binding regression: a token issued for kind=DELETE cannot
    // be consumed for kind=ARCHIVE (or vice versa); the failed consume rolls
    // back and the same token remains usable for its bound params.
    const paramOrder = await insertOrder({ companyId, customerUserId, salesUserId: sales.id, status: 'CANCELLED' });
    const deleteParamToken = await stepUp(admin, 'ORDER_DELETE', `order:${paramOrder.id}`, { kind: 'DELETE' });
    const wrongKind = await admin.agent
      .post(`/api/admin/orders/${paramOrder.id}/delete`)
      .set('X-CSRF-Token', admin.csrf)
      .set('X-Step-Up-Token', deleteParamToken)
      .send({ kind: 'ARCHIVE', reason: 'param substitution' });
    expect(wrongKind.status).toBe(403);
    expect(wrongKind.body.error.code).toBe('step_up_required');
    const untouched = await pool.query<{ soft_deleted_at: Date | null; archived_at: Date | null }>(
      'SELECT soft_deleted_at, archived_at FROM orders WHERE id = $1',
      [paramOrder.id]
    );
    expect(untouched.rows[0]).toMatchObject({ soft_deleted_at: null, archived_at: null });
    const rightKind = await admin.agent
      .post(`/api/admin/orders/${paramOrder.id}/delete`)
      .set('X-CSRF-Token', admin.csrf)
      .set('X-Step-Up-Token', deleteParamToken)
      .send({ kind: 'DELETE', reason: 'bound params match' });
    expect(rightKind.status, JSON.stringify(rightKind.body)).toBe(200);
    expect(rightKind.body.order.softDeletedAt).not.toBeNull();

    // Admin queue/decisions (reject) and self-approval protection.
    const rejectOrder = await insertOrder({ companyId, customerUserId, salesUserId: sales.id, status: 'CANCELLED' });
    const mgrReq = await post(
      manager.agent,
      `/api/admin/orders/${rejectOrder.id}/delete-requests`,
      { kind: 'DELETE', reason: 'manager wants delete' },
      manager.csrf
    );
    expect(mgrReq.status).toBe(201);
    const mgrReqId = mgrReq.body.request.id as string;
    const selfApproveToken = await stepUp(manager, 'ORDER_DELETE', `order_delete_request:${mgrReqId}`, {
      decision: 'approve',
    });
    const selfApprove = await manager.agent
      .post(`/api/admin/order-delete-requests/${mgrReqId}/decision`)
      .set('X-CSRF-Token', manager.csrf)
      .set('X-Step-Up-Token', selfApproveToken)
      .send({ decision: 'approve' });
    expect(selfApprove.status).toBe(409);
    expect(selfApprove.body.error.code).toBe('self_approval_forbidden');
    const rejectNoNote = await post(
      admin.agent,
      `/api/admin/order-delete-requests/${mgrReqId}/decision`,
      { decision: 'reject' },
      admin.csrf
    );
    expect(rejectNoNote.status).toBe(400);
    const rejected = await post(
      admin.agent,
      `/api/admin/order-delete-requests/${mgrReqId}/decision`,
      { decision: 'reject', note: 'keep for audit' },
      admin.csrf
    );
    expect(rejected.status).toBe(200);
    expect(rejected.body.request.status).toBe('REJECTED');
    // The rejected request did not remove the order.
    const stillPresent = await pool.query<{ soft_deleted_at: Date | null }>('SELECT soft_deleted_at FROM orders WHERE id = $1', [rejectOrder.id]);
    expect(stillPresent.rows[0].soft_deleted_at).toBeNull();
    const queue = await admin.agent.get('/api/admin/order-delete-requests?status=ALL');
    expect(queue.status).toBe(200);
    expect((queue.body.requests as Array<{ id: string }>).map(r => r.id)).toEqual(expect.arrayContaining([requestId, archiveId, mgrReqId]));
  });

  it('supports multiple independent buyer-confirmation accounts, revocation and re-grant', async () => {
    const adminUser = await createInternal(['admin']);
    const admin = await signIn(adminUser);
    const salesUser = await createInternal(['sales']);
    const sales = await signIn(salesUser);
    const { companyId, customerUserId: firstUserId } = await createCustomerCompany(sales.id);
    // A second account (B) in the same company.
    const secondUserId = randomUUID();
    const secondUsername = 'AK800002B';
    await pool.query(
      `INSERT INTO customer_users
        (id, company_id, username, account_letter, password_hash, must_change_password, status)
       VALUES ($1, $2, $3, 'B', $4, false, 'active')`,
      [secondUserId, companyId, secondUsername, await hashPassword(PASSWORD)]
    );

    const grant = (customerUserId: string) =>
      admin.agent
        .post(`/api/admin/companies/${companyId}/buyer-authorizations`)
        .set('X-CSRF-Token', admin.csrf)
        .send({ customerUserId, idempotencyKey: randomUUID() });
    const first = await grant(firstUserId);
    expect(first.status).toBe(201);
    const second = await grant(secondUserId);
    expect(second.status).toBe(201);
    expect(first.body.authorization.customerUserId).toBe(firstUserId);
    expect(second.body.authorization.customerUserId).toBe(secondUserId);
    const list = await admin.agent.get(`/api/admin/companies/${companyId}/buyer-authorizations`);
    expect(list.status).toBe(200);
    const active = (list.body.authorizations as Array<{ customerUserId: string; status: string }>).filter(a => a.status === 'active');
    expect(active.map(a => a.customerUserId).sort()).toEqual([firstUserId, secondUserId].sort());

    // Revoking one account leaves the other's authority intact.
    const revoked = await admin.agent
      .post(`/api/admin/buyer-authorizations/${first.body.authorization.id}/revoke`)
      .set('X-CSRF-Token', admin.csrf)
      .send({ reason: 'buyer left', idempotencyKey: randomUUID() });
    expect(revoked.status).toBe(200);
    const afterRevoke = await admin.agent.get(`/api/admin/companies/${companyId}/buyer-authorizations`);
    const stillActive = (afterRevoke.body.authorizations as Array<{ customerUserId: string; status: string }>).filter(a => a.status === 'active');
    expect(stillActive.map(a => a.customerUserId)).toEqual([secondUserId]);

    // Re-granting the first account creates a new independent authorization.
    const regrant = await grant(firstUserId);
    expect(regrant.status).toBe(201);
    expect(regrant.body.authorization.id).not.toBe(first.body.authorization.id);
    const finalList = await admin.agent.get(`/api/admin/companies/${companyId}/buyer-authorizations`);
    const finalActive = (finalList.body.authorizations as Array<{ customerUserId: string; status: string }>).filter(a => a.status === 'active');
    expect(finalActive.map(a => a.customerUserId).sort()).toEqual([firstUserId, secondUserId].sort());

    // Non-confirmer-manager cannot manage buyer authority.
    const salesList = await sales.agent.get(`/api/admin/companies/${companyId}/buyer-authorizations`);
    expect(salesList.status).toBe(403);
  });
});
