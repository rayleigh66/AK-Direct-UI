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
  fixtureTotpSecret,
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
  roles: string[];
  agent: TestAgent;
  csrf: string;
  recoveryCodes: string[];
  recoveryIndex: number;
  secret?: string;
}

async function createInternal(roles: string[], options: { enroll?: boolean } = {}): Promise<{ id: string; email: string }> {
  counter += 1;
  const id = randomUUID();
  const email = `p10.user.${counter}@example.test`;
  await pool.query(
    `INSERT INTO internal_users
      (id, name, email, password_hash, must_change_password, status, created_at, updated_at)
     VALUES ($1, $2, $3, $4, false, 'active', now(), now())`,
    [id, `P10 User ${counter}`, email, await hashPassword(PASSWORD)]
  );
  for (const role of roles) {
    await pool.query(
      'INSERT INTO internal_user_roles (internal_user_id, role_id, granted_by_user_id) VALUES ($1, $2, $1)',
      [id, role]
    );
  }
  if (options.enroll) await ensureInternalMfaEnrollment(pool, id, email);
  return { id, email };
}

async function seedRecoveryCodes(userId: string): Promise<string[]> {
  const codes = generateRecoveryCodes(20);
  const hashes = hashRecoveryCodes(codes, TEST_SECURITY_KEY);
  const batchId = randomUUID();
  for (const codeHash of hashes) {
    await pool.query(
      `INSERT INTO mfa_recovery_codes
        (id, user_type, internal_user_id, batch_id, code_hash, created_at)
       VALUES ($1, 'internal', $2, $3, $4, now())`,
      [randomUUID(), userId, batchId, codeHash]
    );
  }
  return codes;
}

async function signIn(userId: string, email: string, roles: string[]): Promise<Actor> {
  const secret = await ensureInternalMfaEnrollment(pool, userId, email);
  const agent = request.agent(app);
  const token = await csrf(agent);
  const login = await post(
    agent,
    '/api/auth/login',
    { username: email, password: PASSWORD, totpCode: generateTotp(secret) },
    token
  );
  expect(login.status, JSON.stringify(login.body)).toBe(200);
  return {
    id: userId,
    email,
    roles,
    agent,
    csrf: token,
    recoveryCodes: await seedRecoveryCodes(userId),
    recoveryIndex: 0,
    secret,
  };
}

async function stepUp(
  actor: Actor,
  action: string,
  target: string,
  params: Record<string, unknown>
): Promise<string> {
  const recoveryCode = actor.recoveryCodes[actor.recoveryIndex];
  actor.recoveryIndex += 1;
  if (!recoveryCode) throw new Error('Test actor ran out of recovery codes');
  const response = await post(
    actor.agent,
    '/api/auth/step-up',
    { action, target, params, password: PASSWORD, recoveryCode },
    actor.csrf
  );
  expect(response.status, JSON.stringify(response.body)).toBe(200);
  return response.body.stepUpToken as string;
}

async function createCustomerCompany(code: string, name: string, assignedSalesUserId?: string): Promise<string> {
  const companyId = randomUUID();
  await pool.query(
    `INSERT INTO customer_companies
      (id, customer_code, short_name, country_alpha3, assigned_sales_user_id, status)
     VALUES ($1, $2, $3, 'USA', $4, 'active')`,
    [companyId, code, name, assignedSalesUserId ?? null]
  );
  await pool.query(
    "INSERT INTO brand_grants (company_id, brand_id, granted_at) VALUES ($1, 'brand-aoking', now())",
    [companyId]
  );
  return companyId;
}

describeDb('P10 employees, RBAC, customer account requests and ownership', () => {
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

  it('creates/suspends/restores/resets employees with step-up and blocks manager escalation', async () => {
    const admin = await signIn(...(Object.values(await createInternal(['admin'])).slice(0, 2) as [string, string]), ['admin']);
    const manager = await signIn(
      ...(Object.values(await createInternal(['business_admin'])).slice(0, 2) as [string, string]),
      ['business_admin']
    );

    // Admin creates a salesperson (step-up EMPLOYEE_MANAGE bound to employee:new + email/role).
    const email = 'p10.employee.one@example.test';
    const token1 = await stepUp(admin, 'EMPLOYEE_MANAGE', 'employee:new', { email, role: 'sales' });
    const created = await post(
      admin.agent,
      '/api/admin/users',
      { name: 'Employee One', email, role: 'sales', reason: 'new hire' },
      admin.csrf,
      { 'X-Step-Up-Token': token1 }
    );
    expect(created.status).toBe(201);
    expect(created.body.user).toMatchObject({ email, roles: ['sales'], status: 'active', mfaEnrolled: false });
    expect(created.body.user.permissions).toContain('sales.write');
    expect(typeof created.body.temporaryPassword).toBe('string');
    expect(created.body.temporaryPassword.length).toBeGreaterThanOrEqual(15);
    const employeeId = created.body.user.id as string;
    // The new employee cannot access business APIs before enrolling MFA.
    const newAgent = request.agent(app);
    const newCsrf = await csrf(newAgent);
    const pending = await post(
      newAgent,
      '/api/auth/login',
      { username: email, password: created.body.temporaryPassword },
      newCsrf
    );
    expect(pending.status).toBe(200);
    expect(pending.body.mfa).toMatchObject({ state: 'enrollment_required', userType: 'internal' });
    expect((await newAgent.get('/api/admin/users')).status).toBe(403);

    // Missing step-up fails closed; wrong email binding is rejected.
    const noStepUp = await post(admin.agent, '/api/admin/users', { name: 'X', email: 'x@example.test', role: 'sales' }, admin.csrf);
    expect(noStepUp.status).toBe(403);
    expect(noStepUp.body.error.code).toBe('step_up_required');

    // Manager cannot create admins or manage non-sales accounts.
    const token2 = await stepUp(manager, 'EMPLOYEE_MANAGE', 'employee:new', {
      email: 'p10.escalate@example.test',
      role: 'admin',
    });
    const escalate = await post(
      manager.agent,
      '/api/admin/users',
      { name: 'Escalate', email: 'p10.escalate@example.test', role: 'admin' },
      manager.csrf,
      { 'X-Step-Up-Token': token2 }
    );
    expect(escalate.status).toBe(403);
    expect(escalate.body.error.code).toBe('cannot_escalate');
    // Manager creates a salesperson successfully.
    const mgrEmail = 'p10.manager.sales@example.test';
    const token3 = await stepUp(manager, 'EMPLOYEE_MANAGE', 'employee:new', { email: mgrEmail, role: 'sales' });
    const mgrCreated = await post(
      manager.agent,
      '/api/admin/users',
      { name: 'Managed Sales', email: mgrEmail, role: 'sales' },
      manager.csrf,
      { 'X-Step-Up-Token': token3 }
    );
    expect(mgrCreated.status).toBe(201);
    // Manager list only shows sales accounts.
    const listed = await manager.agent.get('/api/admin/users');
    expect(listed.status).toBe(200);
    const listedEmails = (listed.body.users as Array<{ email: string }>).map(u => u.email);
    expect(listedEmails).toContain(email);
    expect(listedEmails).toContain(mgrEmail);
    expect(listedEmails).not.toContain(admin.email);
    expect(listedEmails).not.toContain(manager.email);
    // Manager cannot suspend the admin (admin-only target).
    const token4 = await stepUp(manager, 'EMPLOYEE_MANAGE', `internal_user:${admin.id}`, { operation: 'SUSPEND' });
    const crossSuspend = await post(
      manager.agent,
      `/api/admin/users/${admin.id}/status`,
      { status: 'suspended', reason: 'nope' },
      manager.csrf,
      { 'X-Step-Up-Token': token4 }
    );
    expect(crossSuspend.status).toBe(403);
    expect(crossSuspend.body.error.code).toBe('cannot_escalate');

    // Admin suspends the new employee: pending session is revoked and login is refused.
    const token5 = await stepUp(admin, 'EMPLOYEE_MANAGE', `internal_user:${employeeId}`, { operation: 'SUSPEND' });
    const suspended = await post(
      admin.agent,
      `/api/admin/users/${employeeId}/status`,
      { status: 'suspended', reason: 'policy' },
      admin.csrf,
      { 'X-Step-Up-Token': token5 }
    );
    expect(suspended.status).toBe(200);
    expect(suspended.body.changed).toBe(true);
    expect((await newAgent.get('/api/auth/session')).status).toBe(401);
    const blockedLogin = await post(
      newAgent,
      '/api/auth/login',
      { username: email, password: created.body.temporaryPassword },
      newCsrf
    );
    expect(blockedLogin.status).toBe(401);
    // Restore does not revive old sessions; a fresh login is required.
    const token6 = await stepUp(admin, 'EMPLOYEE_MANAGE', `internal_user:${employeeId}`, { operation: 'RESTORE' });
    const restored = await post(
      admin.agent,
      `/api/admin/users/${employeeId}/status`,
      { status: 'active', reason: 'resolved' },
      admin.csrf,
      { 'X-Step-Up-Token': token6 }
    );
    expect(restored.status).toBe(200);
    expect((await newAgent.get('/api/auth/session')).status).toBe(401);

    // Password reset rotates the one-time credential and revokes sessions.
    const token7 = await stepUp(admin, 'EMPLOYEE_MANAGE', `internal_user:${employeeId}`, { operation: 'RESET_PASSWORD' });
    const reset = await post(
      admin.agent,
      `/api/admin/users/${employeeId}/reset-password`,
      { reason: 'forgotten' },
      admin.csrf,
      { 'X-Step-Up-Token': token7 }
    );
    expect(reset.status).toBe(200);
    expect(reset.body.temporaryPassword).not.toBe(created.body.temporaryPassword);
    const oldPw = await post(newAgent, '/api/auth/login', { username: email, password: created.body.temporaryPassword }, newCsrf);
    expect(oldPw.status).toBe(401);
    const newPw = await post(newAgent, '/api/auth/login', { username: email, password: reset.body.temporaryPassword }, newCsrf);
    expect(newPw.status).toBe(200);
    expect(newPw.body.mfa.state).toBe('enrollment_required');
    // Self-suspension is refused.
    const token8 = await stepUp(admin, 'EMPLOYEE_MANAGE', `internal_user:${admin.id}`, { operation: 'SUSPEND' });
    const selfSuspend = await post(
      admin.agent,
      `/api/admin/users/${admin.id}/status`,
      { status: 'suspended' },
      admin.csrf,
      { 'X-Step-Up-Token': token8 }
    );
    expect(selfSuspend.status).toBe(409);
    expect(selfSuspend.body.error.code).toBe('cannot_modify_self');
  });

  it('manages RBAC grants/revokes with step-up, session revocation, admin-only keys and last-admin protection', async () => {
    // Fresh admin (only admin at this point besides earlier one; use the only admin in a clean role state).
    const adminRow = await pool.query<{ id: string; email: string }>(
      "SELECT iu.id, iu.email FROM internal_users iu JOIN internal_user_roles r ON r.internal_user_id = iu.id AND r.role_id = 'admin' WHERE iu.email LIKE 'p10.user.%' ORDER BY iu.created_at LIMIT 1"
    );
    const admin = await signIn(adminRow.rows[0].id, adminRow.rows[0].email, ['admin']);
    const target = await createInternal(['sales'], { enroll: true });
    const targetActor = await signIn(target.id, target.email, ['sales']);
    const auditor = await createInternal(['auditor'], { enroll: true });
    const auditorActor = await signIn(auditor.id, auditor.email, ['auditor']);

    const catalog = await admin.agent.get('/api/admin/rbac/catalog');
    expect(catalog.status).toBe(200);
    expect((catalog.body.roles as Array<{ id: string }>).map(r => r.id)).toEqual(
      expect.arrayContaining(['admin', 'business_admin', 'sales', 'auditor'])
    );
    expect((catalog.body.permissions as Array<{ id: string }>).map(p => p.id)).toContain('finance.read');

    // Grant a regular permission directly; target session is revoked immediately.
    const grantToken = await stepUp(admin, 'ACCESS_CHANGE', `internal_user:${target.id}`, {
      changeType: 'PERMISSION_GRANT',
      targetId: 'finance.read',
    });
    const granted = await post(
      admin.agent,
      `/api/admin/users/${target.id}/permissions`,
      { permissionId: 'finance.read', action: 'grant', reason: 'finance cover' },
      admin.csrf,
      { 'X-Step-Up-Token': grantToken }
    );
    expect(granted.status).toBe(200);
    expect(granted.body.changed).toBe(true);
    expect(granted.body.user.permissions).toContain('finance.read');
    expect(granted.body.user.directPermissions).toContain('finance.read');
    // Sessions were revoked: old agent is no longer authenticated.
    expect((await targetActor.agent.get('/api/companies')).status).toBe(401);
    // Re-login reflects the new permission.
    const targetAgain = await signIn(target.id, target.email, ['sales']);
    expect((await targetAgain.agent.get('/api/companies')).status).toBe(200);

    // Admin-only permissions cannot be granted to a non-admin.
    const badToken = await stepUp(admin, 'ACCESS_CHANGE', `internal_user:${target.id}`, {
      changeType: 'PERMISSION_GRANT',
      targetId: 'rbac.manage',
    });
    const badGrant = await post(
      admin.agent,
      `/api/admin/users/${target.id}/permissions`,
      { permissionId: 'rbac.manage', action: 'grant' },
      admin.csrf,
      { 'X-Step-Up-Token': badToken }
    );
    expect(badGrant.status).toBe(403);
    expect(badGrant.body.error.code).toBe('admin_only_permission');
    // The failed change rolled back the step-up consumption, so the same token
    // can be retried only with identical params — but a new bound issue is the
    // normal path. (It is still ACTIVE in the database.)
    const stillActive = await pool.query<{ status: string }>(
      "SELECT status FROM step_up_challenges WHERE purpose = 'ACCESS_CHANGE' ORDER BY created_at DESC LIMIT 1"
    );
    expect(stillActive.rows[0].status).toBe('ACTIVE');

    // Role permission changes revoke sessions of all users holding the role.
    const roleToken = await stepUp(admin, 'ACCESS_CHANGE', 'role:auditor', {
      changeType: 'ROLE_PERMISSION_GRANT',
      targetId: 'finance.read',
    });
    const roleGrant = await post(
      admin.agent,
      '/api/admin/roles/auditor/permissions',
      { permissionId: 'finance.read', action: 'grant', reason: 'audit finance' },
      admin.csrf,
      { 'X-Step-Up-Token': roleToken }
    );
    expect(roleGrant.status).toBe(200);
    expect(roleGrant.body.changed).toBe(true);
    expect(roleGrant.body.role.permissions).toContain('finance.read');
    expect((await auditorActor.agent.get('/api/companies')).status).toBe(401);
    // Admin role permissions are immutable; admin-only permissions stay admin-only on roles.
    const immutableToken = await stepUp(admin, 'ACCESS_CHANGE', 'role:admin', {
      changeType: 'ROLE_PERMISSION_GRANT',
      targetId: 'finance.read',
    });
    const immutable = await post(
      admin.agent,
      '/api/admin/roles/admin/permissions',
      { permissionId: 'finance.read', action: 'grant' },
      admin.csrf,
      { 'X-Step-Up-Token': immutableToken }
    );
    expect(immutable.status).toBe(409);
    expect(immutable.body.error.code).toBe('admin_role_immutable');
    const roleAdminOnlyToken = await stepUp(admin, 'ACCESS_CHANGE', 'role:sales', {
      changeType: 'ROLE_PERMISSION_GRANT',
      targetId: 'security.manage',
    });
    const roleAdminOnly = await post(
      admin.agent,
      '/api/admin/roles/sales/permissions',
      { permissionId: 'security.manage', action: 'grant' },
      admin.csrf,
      { 'X-Step-Up-Token': roleAdminOnlyToken }
    );
    expect(roleAdminOnly.status).toBe(403);
    expect(roleAdminOnly.body.error.code).toBe('admin_only_permission');

    // Replace a user's role set via the architecture PUT alias.
    const setToken = await stepUp(admin, 'ACCESS_CHANGE', `internal_user:${target.id}`, {
      changeType: 'ROLE_SET',
      targetId: 'auditor,sales',
    });
    const setRoles = await admin.agent
      .put(`/api/admin/access/users/${target.id}/roles`)
      .set('X-CSRF-Token', admin.csrf)
      .set('X-Step-Up-Token', setToken)
      .send({ roles: ['sales', 'auditor'], reason: 'audit role added' });
    expect(setRoles.status).toBe(200);
    expect(setRoles.body.changed).toBe(true);
    expect(setRoles.body.user.roles).toEqual(['auditor', 'sales']);

    // Last active admin cannot lose the admin role.
    const lastAdminToken = await stepUp(admin, 'ACCESS_CHANGE', `internal_user:${admin.id}`, {
      changeType: 'ROLE_SET',
      targetId: 'sales',
    });
    const lastAdmin = await admin.agent
      .put(`/api/admin/access/users/${admin.id}/roles`)
      .set('X-CSRF-Token', admin.csrf)
      .set('X-Step-Up-Token', lastAdminToken)
      .send({ roles: ['sales'], reason: 'demote self' });
    expect(lastAdmin.status).toBe(409);
    expect(lastAdmin.body.error.code).toBe('last_admin_protected');

    // History + audit + mandatory outbox are recorded without secrets.
    const history = await admin.agent.get('/api/admin/access/history');
    expect(history.status).toBe(200);
    const changeTypes = (history.body.history as Array<{ changeType: string }>).map(h => h.changeType);
    expect(changeTypes).toEqual(
      expect.arrayContaining(['PERMISSION_GRANT', 'ROLE_PERMISSION_GRANT', 'ROLE_GRANT'])
    );
    const historyRows = await pool.query<{ n: number }>('SELECT count(*)::int AS n FROM access_change_history');
    expect(historyRows.rows[0].n).toBeGreaterThanOrEqual(3);
    const outbox = await pool.query<{ n: number }>("SELECT count(*)::int AS n FROM domain_outbox WHERE event_type = 'PERMISSION_CHANGED'");
    expect(outbox.rows[0].n).toBeGreaterThanOrEqual(3);
    const auditBlob = await pool.query<{ blob: string }>(
      "SELECT coalesce(string_agg(details::text || coalesce(before_data::text,'') || coalesce(after_data::text,''), ' '), '') AS blob FROM audit_logs WHERE action LIKE '%GRANT%' OR action LIKE '%REVOK%'"
    );
    expect(auditBlob.rows[0].blob).not.toContain(admin.recoveryCodes[0]);
    expect(auditBlob.rows[0].blob).not.toContain(PASSWORD);

    // Non-admin cannot use RBAC endpoints at all.
    const targetFinal = await signIn(target.id, target.email, ['sales', 'auditor']);
    expect((await targetFinal.agent.get('/api/admin/rbac/catalog')).status).toBe(403);
    expect((await targetFinal.agent.get('/api/admin/access/history')).status).toBe(403);
  });

  it('runs customer profile → account request → approval/rejection/resubmission and ownership transfer', async () => {
    const salesRow = await createInternal(['sales'], { enroll: true });
    const sales = await signIn(salesRow.id, salesRow.email, ['sales']);
    const sales2Row = await createInternal(['sales'], { enroll: true });
    const sales2 = await signIn(sales2Row.id, sales2Row.email, ['sales']);
    const managerRow = await createInternal(['business_admin'], { enroll: true });
    const manager = await signIn(managerRow.id, managerRow.email, ['business_admin']);

    // Sales creates a customer profile only (no login account).
    const code = 'C000901';
    const profile = await post(
      sales.agent,
      '/api/sales/customers',
      { customerCode: code, shortName: 'P10 Customer', countryAlpha3: 'USA' },
      sales.csrf
    );
    expect(profile.status).toBe(201);
    const companyId = profile.body.company.id as string;
    expect(profile.body.company.assignedSalesUserId).toBe(sales.id);
    const accounts = await pool.query('SELECT 1 FROM customer_users WHERE company_id = $1', [companyId]);
    expect(accounts.rowCount).toBe(0);
    const history = await sales.agent.get(`/api/sales/customers/${companyId}`);
    expect(history.status).toBe(200);

    // Account-opening request (letter auto-assigned A); duplicate PENDING rejected.
    const accountRequest = await post(
      sales.agent,
      '/api/sales/customer-requests',
      { companyId, contactName: 'Buyer A', contactEmail: 'buyer@example.test', note: 'first account' },
      sales.csrf
    );
    expect(accountRequest.status).toBe(201);
    expect(accountRequest.body.request).toMatchObject({ companyId, accountLetter: 'A', status: 'PENDING' });
    const requestId = accountRequest.body.request.id as string;
    const duplicate = await post(
      sales.agent,
      '/api/sales/customer-requests',
      { companyId, accountLetter: 'A' },
      sales.csrf
    );
    expect(duplicate.status).toBe(409);

    // Manager sees the queue; approval requires step-up and returns a one-time password.
    const queue = await manager.agent.get('/api/admin/account-requests?status=PENDING');
    expect(queue.status).toBe(200);
    expect((queue.body.requests as Array<{ id: string }>).map(r => r.id)).toContain(requestId);
    const noStep = await post(
      manager.agent,
      `/api/admin/account-requests/${requestId}/decision`,
      { decision: 'approve' },
      manager.csrf
    );
    expect(noStep.status).toBe(403);
    expect(noStep.body.error.code).toBe('step_up_required');
    const approveToken = await stepUp(manager, 'CUSTOMER_APPROVE', `customer_account_request:${requestId}`, {
      decision: 'approve',
    });
    const approved = await manager.agent
      .post(`/api/admin/account-requests/${requestId}/decision`)
      .set('X-CSRF-Token', manager.csrf)
      .set('X-Step-Up-Token', approveToken)
      .send({ decision: 'approve', note: 'verified' });
    expect(approved.status).toBe(200);
    expect(approved.body.account).toMatchObject({ username: 'AK000901A', accountLetter: 'A' });
    expect(typeof approved.body.temporaryPassword).toBe('string');
    expect(approved.body.request.status).toBe('APPROVED');
    const customerRow = await pool.query<{ id: string; must_change_password: boolean; account_request_id: string; is_primary_contact: boolean }>(
      'SELECT id, must_change_password, account_request_id, is_primary_contact FROM customer_users WHERE id = $1',
      [approved.body.account.id]
    );
    expect(customerRow.rows[0]).toMatchObject({ must_change_password: true, account_request_id: requestId, is_primary_contact: true });
    // New customer can sign in with the temporary password (no forced customer MFA).
    const customerAgent = request.agent(app);
    const customerCsrf = await csrf(customerAgent);
    const customerLogin = await post(
      customerAgent,
      '/api/auth/login',
      { username: 'AK000901A', password: approved.body.temporaryPassword },
      customerCsrf
    );
    expect(customerLogin.status).toBe(200);
    expect(customerLogin.body.user).toMatchObject({ mustChangePassword: true, type: 'customer' });
    expect((await customerAgent.get('/api/companies')).status).toBe(200);

    // Rejected request needs a note and can be resubmitted with a link to the rejected row.
    const second = await post(
      sales.agent,
      '/api/sales/customer-requests',
      { companyId, accountLetter: 'B', contactName: 'Buyer B' },
      sales.csrf
    );
    expect(second.status).toBe(201);
    const secondId = second.body.request.id as string;
    const rejectNoNote = await post(
      manager.agent,
      `/api/admin/account-requests/${secondId}/decision`,
      { decision: 'reject' },
      manager.csrf
    );
    expect(rejectNoNote.status).toBe(400);
    const rejected = await post(
      manager.agent,
      `/api/admin/account-requests/${secondId}/decision`,
      { decision: 'reject', note: 'contact missing' },
      manager.csrf
    );
    expect(rejected.status).toBe(200);
    expect(rejected.body.request.status).toBe('REJECTED');
    const resubmitted = await post(
      sales.agent,
      '/api/sales/customer-requests',
      { companyId, accountLetter: 'B', contactName: 'Buyer B', note: 'contact added', resubmittedFromRequestId: secondId },
      sales.csrf
    );
    expect(resubmitted.status).toBe(201);
    expect(resubmitted.body.request.resubmittedFromRequestId).toBe(secondId);
    expect(resubmitted.body.request.status).toBe('PENDING');
    // Rejecting another pending request without step-up does not consume anything.
    const thirdId = resubmitted.body.request.id as string;
    const rejectAgain = await post(
      manager.agent,
      `/api/admin/account-requests/${thirdId}/decision`,
      { decision: 'reject', note: 'still incomplete' },
      manager.csrf
    );
    expect(rejectAgain.status).toBe(200);

    // Ownership transfer: history + outbox + old owner loses access.
    const oldOwnerAssign = await sales.agent
      .patch(`/api/admin/companies/${companyId}/sales-assignment`)
      .set('X-CSRF-Token', sales.csrf)
      .send({ salesUserId: sales2.id });
    expect(oldOwnerAssign.status).toBe(403);
    const reassign = await manager.agent
      .patch(`/api/admin/customer-companies/${companyId}/assignment`)
      .set('X-CSRF-Token', manager.csrf)
      .send({ salesUserId: sales2.id, reason: 'territory change' });
    expect(reassign.status).toBe(200);
    expect(reassign.body.company.assignedSalesUserId).toBe(sales2.id);
    const assignmentHistory = await manager.agent.get(`/api/admin/customer-companies/${companyId}/assignment-history`);
    expect(assignmentHistory.status).toBe(200);
    const rows = assignmentHistory.body.history as Array<{
      previousSalesUserId: string | null;
      newSalesUserId: string | null;
      changedByUserId: string;
      reason: string;
    }>;
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ previousSalesUserId: sales.id, newSalesUserId: sales2.id, reason: 'territory change' });
    expect(rows[1]).toMatchObject({ previousSalesUserId: null, newSalesUserId: sales.id });
    const transferOutbox = await pool.query<{ event_type: string }>(
      "SELECT event_type FROM domain_outbox WHERE aggregate_id = $1 AND event_type IN ('CUSTOMER_TRANSFERRED_IN','CUSTOMER_TRANSFERRED_OUT') ORDER BY event_type",
      [companyId]
    );
    expect(transferOutbox.rows.map(r => r.event_type)).toEqual(
      expect.arrayContaining(['CUSTOMER_TRANSFERRED_IN', 'CUSTOMER_TRANSFERRED_OUT'])
    );
    // Old owner can no longer create requests for the company (404, no disclosure).
    const stale = await post(
      sales.agent,
      '/api/sales/customer-requests',
      { companyId, accountLetter: 'C' },
      sales.csrf
    );
    expect(stale.status).toBe(404);
    // New owner can.
    const newOwnerRequest = await post(
      sales2.agent,
      '/api/sales/customer-requests',
      { companyId, accountLetter: 'C' },
      sales2.csrf
    );
    expect(newOwnerRequest.status).toBe(201);

    // Customer suspension stores reason and revokes sessions; manager may use the
    // granular customers.suspend permission.
    const suspend = await manager.agent
      .post(`/api/admin/customer-accounts/${approved.body.account.id}/status`)
      .set('X-CSRF-Token', manager.csrf)
      .send({ status: 'suspended', reason: 'payment risk' });
    expect(suspend.status).toBe(200);
    expect((await customerAgent.get('/api/companies')).status).toBe(401);
    const reasonRow = await pool.query<{ status_reason: string | null }>(
      'SELECT status_reason FROM customer_users WHERE id = $1',
      [approved.body.account.id]
    );
    expect(reasonRow.rows[0].status_reason).toBe('payment risk');
  });
});
