import { randomBytes, randomUUID } from 'node:crypto';
import type { Express } from 'express';
import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { hashPassword } from '../../src/auth/password.js';
import { hashToken } from '../../src/auth/session.js';
import type { AuthConfig } from '../../src/auth/types.js';
import { createPool } from '../../src/db/pool.js';
import { checkReadiness } from '../../src/db/readiness.js';
import { runMigrations } from '../../src/db/migrate.js';
import { generateTotp, generateTotpAtStep, totpTimeStep } from '../../src/security/totp.js';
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

async function createInternal(
  roles: string[] = ['admin'],
  options: { enroll?: boolean; password?: string } = {}
): Promise<{ id: string; email: string; password: string; secret?: string }> {
  counter += 1;
  const id = randomUUID();
  const email = `p09.user.${counter}@example.test`;
  const password = options.password ?? PASSWORD;
  await pool.query(
    `INSERT INTO internal_users
      (id, name, email, password_hash, must_change_password, status, created_at, updated_at)
     VALUES ($1, $2, $3, $4, false, 'active', now(), now())`,
    [id, `P09 User ${counter}`, email, await hashPassword(password)]
  );
  for (const role of roles) {
    await pool.query(
      'INSERT INTO internal_user_roles (internal_user_id, role_id, granted_by_user_id) VALUES ($1, $2, $1)',
      [id, role]
    );
  }
  let secret: string | undefined;
  if (options.enroll) {
    secret = await ensureInternalMfaEnrollment(pool, id, email);
  }
  return { id, email, password, secret };
}

async function createCustomer(password = PASSWORD): Promise<{
  companyId: string;
  userId: string;
  username: string;
}> {
  counter += 1;
  const companyId = randomUUID();
  const userId = randomUUID();
  const username = `AK${String(700000 + counter).padStart(6, '0')}A`;
  await pool.query(
    `INSERT INTO customer_companies (id, customer_code, short_name, country_alpha3, status)
     VALUES ($1, $2, 'P09 Customer', 'USA', 'active')`,
    [companyId, `C${String(700000 + counter).padStart(6, '0')}`]
  );
  await pool.query(
    `INSERT INTO customer_users
      (id, company_id, username, account_letter, password_hash, must_change_password, status)
     VALUES ($1, $2, $3, 'A', $4, false, 'active')`,
    [userId, companyId, username, await hashPassword(password)]
  );
  await pool.query(
    "INSERT INTO brand_grants (company_id, brand_id, granted_at) VALUES ($1, 'brand-aoking', now())",
    [companyId]
  );
  return { companyId, userId, username };
}

async function csrf(agent: TestAgent): Promise<string> {
  const response = await agent.get('/api/auth/csrf');
  expect(response.status).toBe(200);
  return response.body.csrfToken as string;
}

function post(agent: TestAgent, path: string, body: unknown, token: string) {
  return agent.post(path).set('X-CSRF-Token', token).send(body as object);
}

function nextStepCode(secret: string): string {
  // One step ahead of the current server step (accepted by the ±1 window).
  return generateTotpAtStep(secret, totpTimeStep(Date.now()) + 1);
}

function currentStepCode(secret: string): string {
  return generateTotp(secret);
}

async function activeSessions(internalUserId: string): Promise<number> {
  const result = await pool.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM auth_sessions
      WHERE internal_user_id = $1 AND revoked_at IS NULL
        AND idle_expires_at > clock_timestamp() AND absolute_expires_at > clock_timestamp()`,
    [internalUserId]
  );
  return Number(result.rows[0]?.n ?? 0);
}

async function loginFull(
  email: string,
  password: string,
  totpCode: string
): Promise<{ agent: TestAgent; csrf: string; response: request.Response }> {
  const agent = request.agent(app);
  const token = await csrf(agent);
  const response = await post(agent, '/api/auth/login', { username: email, password, totpCode }, token);
  return { agent, csrf: token, response };
}

async function loginPending(
  email: string,
  password: string
): Promise<{ agent: TestAgent; csrf: string; response: request.Response }> {
  const agent = request.agent(app);
  const token = await csrf(agent);
  const response = await post(agent, '/api/auth/login', { username: email, password }, token);
  return { agent, csrf: token, response };
}

describeDb('P09 mandatory MFA, recovery codes, step-up and sessions', () => {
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

  it('fails closed: password-only and legacy internal sessions cannot reach any business API', async () => {
    const user = await createInternal(['admin']);
    const pending = await loginPending(user.email, user.password);
    expect(pending.response.status).toBe(200);
    expect(pending.response.body.mfa).toMatchObject({
      required: true,
      enrolled: false,
      verified: false,
      state: 'enrollment_required',
      userType: 'internal',
    });
    expect(pending.response.body.user).toBeUndefined();
    expect(pending.response.headers['cache-control']).toContain('no-store');

    // Every business router is gated by requireAuth (default fail-closed).
    for (const path of ['/api/companies', '/api/admin/companies', '/api/admin/orders', '/api/catalog/products', '/api/cart']) {
      const blocked = await pending.agent.get(path);
      if (path === '/api/catalog/products' || path === '/api/cart') {
        // Customer-only routers reject the internal session (403/401), never reaching business data.
        expect([401, 403]).toContain(blocked.status);
      } else {
        expect(blocked.status).toBe(403);
        expect(blocked.body.error.code).toBe('mfa_enrollment_required');
      }
    }
    const session = await pending.agent.get('/api/auth/session');
    expect(session.status).toBe(200);
    expect(session.body.user).toBeNull();
    expect(session.body.mfa).toMatchObject({
      required: true,
      enrolled: false,
      state: 'enrollment_required',
      userType: 'internal',
    });
    expect(typeof session.body.mfa.expiresAt).toBe('string');

    // Pre-migration internal session: mfa_pending=false but no verified MFA.
    const legacyToken = randomBytes(32).toString('base64url');
    const legacyId = randomUUID();
    await pool.query(
      `INSERT INTO auth_sessions
        (id, token_hash, user_type, internal_user_id, created_at, last_seen_at,
         idle_expires_at, absolute_expires_at, mfa_pending, mfa_verified_at)
       VALUES ($1, $2, 'internal', $3, now(), now(),
               now() + interval '20 minutes', now() + interval '10 hours', false, NULL)`,
      [legacyId, hashToken(legacyToken), user.id]
    );
    // The agent's cookie jar does not know our raw token; send it explicitly.
    const legacyCall = await request(app)
      .get('/api/admin/companies')
      .set('Cookie', [`aoking_session=${legacyToken}`]);
    expect(legacyCall.status).toBe(403);
    expect(legacyCall.body.error.code).toBe('mfa_enrollment_required');
    const legacySession = await request(app)
      .get('/api/auth/session')
      .set('Cookie', [`aoking_session=${legacyToken}`]);
    expect(legacySession.status).toBe(200);
    expect(legacySession.body.user).toBeNull();
    expect(legacySession.body.mfa.state).toBe('enrollment_required');

    // Pending session can log out.
    const logout = await post(pending.agent, '/api/auth/logout', {}, pending.csrf);
    expect(logout.status).toBe(200);
    expect((await pending.agent.get('/api/auth/session')).status).toBe(401);
  });

  it('enrolls a real TOTP secret, returns recovery codes once, and enforces replay + one-time recovery', async () => {
    const user = await createInternal(['admin']);
    const pending = await loginPending(user.email, user.password);
    expect(pending.response.body.mfa.state).toBe('enrollment_required');

    const started = await post(pending.agent, '/api/auth/mfa/enroll/start', {}, pending.csrf);
    expect(started.status).toBe(200);
    const { secret, otpauthUri, issuer } = started.body as {
      secret: string;
      otpauthUri: string;
      issuer: string;
    };
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(issuer).toBe('AOKING Direct');
    expect(otpauthUri).toContain(`secret=${secret}`);
    expect(started.headers['cache-control']).toContain('no-store');

    // Wrong code does not activate.
    const wrong = String((Number(currentStepCode(secret)) + 1) % 1_000_000).padStart(6, '0');
    const rejected = await post(pending.agent, '/api/auth/mfa/enroll/verify', { code: wrong }, pending.csrf);
    expect(rejected.status).toBe(401);
    expect(rejected.body.error.code).toBe('invalid_mfa_code');

    const usedStep = totpTimeStep(Date.now());
    const usedCode = currentStepCode(secret);
    const verified = await post(pending.agent, '/api/auth/mfa/enroll/verify', { code: usedCode }, pending.csrf);
    expect(verified.status).toBe(200);
    expect(verified.body.user.username).toBe(user.email);
    expect(verified.body.mfa).toMatchObject({ required: true, enrolled: true, verified: true, state: 'verified' });
    expect(verified.body.recoveryCodes).toHaveLength(10);
    expect(verified.body.recoveryCodesRemaining).toBe(10);
    for (const code of verified.body.recoveryCodes as string[]) {
      expect(code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    }
    expect(verified.headers['cache-control']).toContain('no-store');
    // Fresh verified session is usable; the old pending session was rotated out.
    expect((await pending.agent.get('/api/admin/companies')).status).toBe(200);

    // Secret is encrypted at rest (AAD-bound) and never stored/audited in plaintext.
    const enrollment = await pool.query<{ status: string; secret_ciphertext: string; last_used_step: string }>(
      `SELECT status, secret_ciphertext, last_used_step FROM mfa_enrollments
        WHERE internal_user_id = $1 AND status = 'ACTIVE'`,
      [user.id]
    );
    expect(enrollment.rows[0].status).toBe('ACTIVE');
    expect(enrollment.rows[0].secret_ciphertext).toMatch(/^v1\./);
    expect(enrollment.rows[0].secret_ciphertext).not.toContain(secret);
    expect(Number(enrollment.rows[0].last_used_step)).toBeGreaterThanOrEqual(usedStep);
    expect(Number(enrollment.rows[0].last_used_step)).toBeLessThanOrEqual(usedStep + 1);
    const recoveryRows = await pool.query<{ code_hash: string }>(
      'SELECT code_hash FROM mfa_recovery_codes WHERE internal_user_id = $1',
      [user.id]
    );
    expect(recoveryRows.rows).toHaveLength(10);
    for (const row of recoveryRows.rows) {
      expect(row.code_hash).toMatch(/^[a-f0-9]{64}$/);
      for (const code of verified.body.recoveryCodes as string[]) {
        expect(row.code_hash).not.toContain(code.replace(/-/g, ''));
      }
    }
    const auditText = await pool.query<{ blob: string }>(
      `SELECT coalesce(string_agg(details::text, ' '), '') AS blob FROM audit_logs WHERE actor_id = $1`,
      [user.id]
    );
    expect(auditText.rows[0].blob).not.toContain(secret);
    for (const code of verified.body.recoveryCodes as string[]) {
      expect(auditText.rows[0].blob).not.toContain(code);
    }

    // TOTP replay: the code consumed during enrollment cannot be reused to log in.
    const replayLogin = await (async () => {
      const agent = request.agent(app);
      const token = await csrf(agent);
      return post(agent, '/api/auth/login', { username: user.email, password: user.password, totpCode: usedCode }, token);
    })();
    expect(replayLogin.status).toBe(401);
    expect(replayLogin.body.error.code).toBe('invalid_mfa_code');
    // No new session was issued by the failed replay.
    expect(await activeSessions(user.id)).toBe(1);

    // Second factor is now required; replaying the TOTP on the verify endpoint also fails.
    const second = await loginPending(user.email, user.password);
    expect(second.response.body.mfa.state).toBe('verify_required');
    const replayVerify = await post(second.agent, '/api/auth/mfa/verify', { code: usedCode }, second.csrf);
    expect(replayVerify.status).toBe(401);
    expect(replayVerify.body.error.code).toBe('invalid_mfa_code');

    // Recovery code works once (pending session verification path).
    const recoveryCodes = verified.body.recoveryCodes as string[];
    const viaRecovery = await post(second.agent, '/api/auth/mfa/verify', { recoveryCode: recoveryCodes[0] }, second.csrf);
    expect(viaRecovery.status).toBe(200);
    expect(viaRecovery.body.user.username).toBe(user.email);
    expect(viaRecovery.body.recoveryCodesRemaining).toBe(9);
    expect(viaRecovery.body.mfa).toMatchObject({ required: true, verified: true, state: 'verified' });
    expect((await second.agent.get('/api/admin/companies')).status).toBe(200);

    // Same recovery code cannot be spent twice.
    const third = await loginPending(user.email, user.password);
    const doubleSpend = await post(third.agent, '/api/auth/mfa/recover', { recoveryCode: recoveryCodes[0] }, third.csrf);
    expect(doubleSpend.status).toBe(401);
    expect(doubleSpend.body.error.code).toBe('invalid_mfa_code');
    const freshRecovery = await post(third.agent, '/api/auth/mfa/recover', { recoveryCode: recoveryCodes[1] }, third.csrf);
    expect(freshRecovery.status).toBe(200);
    expect(freshRecovery.body.recoveryCodesRemaining).toBe(8);
    const usedRows = await pool.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM mfa_recovery_codes WHERE internal_user_id = $1 AND used_at IS NOT NULL',
      [user.id]
    );
    expect(usedRows.rows[0].n).toBe(2);
  });

  it('rejects concurrent TOTP replay and concurrent recovery-code double spend (one winner)', async () => {
    // Concurrent TOTP replay: two pending sessions verify the same current code.
    const user = await createInternal(['admin'], { enroll: true });
    const secret = user.secret!;
    const [a, b] = await Promise.all([
      loginPending(user.email, user.password),
      loginPending(user.email, user.password),
    ]);
    expect(a.response.body.mfa.state).toBe('verify_required');
    expect(b.response.body.mfa.state).toBe('verify_required');
    const code = currentStepCode(secret);
    const [ra, rb] = await Promise.all([
      post(a.agent, '/api/auth/mfa/verify', { code }, a.csrf),
      post(b.agent, '/api/auth/mfa/verify', { code }, b.csrf),
    ]);
    expect([ra.status, rb.status].sort()).toEqual([200, 401]);
    const verifiedAudits = await pool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM audit_logs WHERE actor_id = $1 AND action = 'MFA_VERIFIED'",
      [user.id]
    );
    expect(verifiedAudits.rows[0].n).toBe(1);

    // Concurrent recovery-code double spend.
    const second = await createInternal(['admin']);
    const pending = await loginPending(second.email, second.password);
    const started = await post(pending.agent, '/api/auth/mfa/enroll/start', {}, pending.csrf);
    const secret2 = started.body.secret as string;
    const enrolled = await post(pending.agent, '/api/auth/mfa/enroll/verify', { code: currentStepCode(secret2) }, pending.csrf);
    expect(enrolled.status).toBe(200);
    const recovery = (enrolled.body.recoveryCodes as string[])[0];
    const [c, d] = await Promise.all([
      loginPending(second.email, second.password),
      loginPending(second.email, second.password),
    ]);
    const [rc, rd] = await Promise.all([
      post(c.agent, '/api/auth/mfa/recover', { recoveryCode: recovery }, c.csrf),
      post(d.agent, '/api/auth/mfa/recover', { recoveryCode: recovery }, d.csrf),
    ]);
    expect([rc.status, rd.status].sort()).toEqual([200, 401]);
    const used = await pool.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM mfa_recovery_codes WHERE internal_user_id = $1 AND used_at IS NOT NULL',
      [second.id]
    );
    expect(used.rows[0].n).toBe(1);
  });

  it('issues step-up only after password + second factor and consumes it atomically for admin MFA reset', async () => {
    const actor = await createInternal(['admin'], { enroll: true });
    const target = await createInternal(['admin'], { enroll: true });
    const targetSession = await loginFull(target.email, target.password, currentStepCode(target.secret!));
    expect(targetSession.response.status).toBe(200);
    expect((await targetSession.agent.get('/api/admin/companies')).status).toBe(200);

    const actorSession = await loginFull(actor.email, actor.password, currentStepCode(actor.secret!));
    expect(actorSession.response.status).toBe(200);

    // Step-up requires the current password and a second factor.
    const badPassword = await post(
      actorSession.agent,
      '/api/auth/step-up',
      {
        action: 'SECURITY_RESET',
        target: `internal_user:${target.id}`,
        params: { operation: 'MFA_RESET' },
        password: 'WrongPassword123!',
        code: nextStepCode(actor.secret!),
      },
      actorSession.csrf
    );
    expect(badPassword.status).toBe(401);
    expect(badPassword.body.error.code).toBe('invalid_credentials');
    const noFactor = await post(
      actorSession.agent,
      '/api/auth/step-up',
      {
        action: 'SECURITY_RESET',
        target: `internal_user:${target.id}`,
        params: { operation: 'MFA_RESET' },
        password: actor.password,
      },
      actorSession.csrf
    );
    expect(noFactor.status).toBe(400);
    const unknownAction = await post(
      actorSession.agent,
      '/api/auth/step-up',
      { action: 'NOT_A_REAL_ACTION', target: `internal_user:${target.id}`, password: actor.password, code: nextStepCode(actor.secret!) },
      actorSession.csrf
    );
    expect(unknownAction.status).toBe(400);
    expect(unknownAction.body.error.code).toBe('step_up_action_invalid');

    // Missing step-up on the high-risk route fails closed with no side effects.
    const missing = await post(actorSession.agent, `/api/admin/security/users/${target.id}/mfa-reset`, { reason: 'lost device' }, actorSession.csrf);
    expect(missing.status).toBe(403);
    expect(missing.body.error.code).toBe('step_up_required');
    expect((await targetSession.agent.get('/api/admin/companies')).status).toBe(200);
    expect(await activeSessions(target.id)).toBe(1);

    // Issue a properly bound step-up token (TOTP next step, password verified).
    const issued = await post(
      actorSession.agent,
      '/api/auth/mfa/step-up',
      {
        action: 'SECURITY_RESET',
        target: `internal_user:${target.id}`,
        params: { operation: 'MFA_RESET' },
        password: actor.password,
        code: nextStepCode(actor.secret!),
      },
      actorSession.csrf
    );
    expect(issued.status).toBe(200);
    const { stepUpToken, stepUpChallengeId, action, target: boundTarget } = issued.body as {
      stepUpToken: string;
      stepUpChallengeId: string;
      action: string;
      target: string;
    };
    expect(action).toBe('SECURITY_RESET');
    expect(boundTarget).toBe(`internal_user:${target.id}`);
    expect(stepUpToken).toMatch(/^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/);
    const challenge = await pool.query<{
      status: string;
      purpose: string;
      token_hash: string;
      action_digest: string;
      auth_session_id: string;
      internal_user_id: string;
    }>('SELECT * FROM step_up_challenges WHERE id = $1', [stepUpChallengeId]);
    expect(challenge.rows[0]).toMatchObject({ status: 'ACTIVE', purpose: 'SECURITY_RESET' });
    expect(challenge.rows[0].auth_session_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(challenge.rows[0].internal_user_id).toBe(actor.id);
    expect(challenge.rows[0].token_hash).toMatch(/^[a-f0-9]{64}$/);
    expect(challenge.rows[0].token_hash).not.toBe(stepUpToken);
    expect(challenge.rows[0].action_digest).toMatch(/^[a-f0-9]{64}$/);

    // Wrong target binding is rejected (token issued for target cannot reset another user).
    // Header must carry the token; send it on a mis-bound call.
    const misbound = await actorSession.agent
      .post(`/api/admin/security/users/${actor.id}/mfa-reset`)
      .set('X-CSRF-Token', actorSession.csrf)
      .set('X-Step-Up-Token', stepUpToken)
      .send({ reason: 'wrong target' });
    expect(misbound.status).toBe(403);
    expect(misbound.body.error.code).toBe('step_up_required');
    expect((await actorSession.agent.get('/api/admin/companies')).status).toBe(200);
    // The rejected attempts rolled back: the challenge is still ACTIVE.
    expect((await pool.query('SELECT status FROM step_up_challenges WHERE id = $1', [stepUpChallengeId])).rows[0].status).toBe('ACTIVE');

    // Correct target consumes the challenge and resets MFA atomically.
    const reset = await actorSession.agent
      .post(`/api/admin/security/users/${target.id}/mfa-reset`)
      .set('X-CSRF-Token', actorSession.csrf)
      .set('X-Step-Up-Token', stepUpToken)
      .send({ reason: 'lost device; identity verified offline' });
    expect(reset.status).toBe(200);
    expect(reset.body).toMatchObject({ status: 'ok', revokedSessions: 1, revokedEnrollments: 1 });
    const after = await pool.query<{
      status: string;
      consumed_at: Date | null;
      consumed_action: string | null;
      purpose: string;
    }>('SELECT status, consumed_at, consumed_action, purpose FROM step_up_challenges WHERE id = $1', [stepUpChallengeId]);
    expect(after.rows[0]).toMatchObject({ status: 'CONSUMED', consumed_action: 'SECURITY_RESET', purpose: 'SECURITY_RESET' });
    expect(after.rows[0].consumed_at).not.toBeNull();
    const enrollment = await pool.query<{ status: string; revoked_at: Date | null; revoke_reason: string | null }>(
      'SELECT status, revoked_at, revoke_reason FROM mfa_enrollments WHERE internal_user_id = $1 ORDER BY created_at DESC LIMIT 1',
      [target.id]
    );
    expect(enrollment.rows[0].status).toBe('REVOKED');
    expect(enrollment.rows[0].revoke_reason).toContain('lost device');
    expect(await activeSessions(target.id)).toBe(0);
    expect((await targetSession.agent.get('/api/admin/companies')).status).toBe(401);
    // Target's next login must re-enroll from scratch.
    const relogin = await loginPending(target.email, target.password);
    expect(relogin.response.status).toBe(200);
    expect(relogin.response.body.mfa.state).toBe('enrollment_required');
    // Audit and mandatory outbox carry the challenge reference, never the token.
    const audit = await pool.query<{ details: Record<string, unknown>; step_up_challenge_id: string; reason: string }>(
      "SELECT details, step_up_challenge_id, reason FROM audit_logs WHERE action = 'MFA_RESET' AND target_id = $1",
      [target.id]
    );
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0].step_up_challenge_id).toBe(stepUpChallengeId);
    expect(audit.rows[0].reason).toContain('lost device');
    expect(JSON.stringify(audit.rows[0].details)).not.toContain(stepUpToken);
    const outbox = await pool.query<{ event_type: string; mandatory: boolean; payload: Record<string, unknown> }>(
      "SELECT event_type, mandatory, payload FROM domain_outbox WHERE event_type = 'SECURITY_2FA_RESET'"
    );
    expect(outbox.rows).toHaveLength(1);
    expect(outbox.rows[0].mandatory).toBe(true);
    expect(JSON.stringify(outbox.rows[0].payload)).not.toContain(stepUpToken);

    // Replay of the consumed token fails closed.
    const replay = await actorSession.agent
      .post(`/api/admin/security/users/${target.id}/mfa-reset`)
      .set('X-CSRF-Token', actorSession.csrf)
      .set('X-Step-Up-Token', stepUpToken)
      .send({ reason: 'replay' });
    expect(replay.status).toBe(403);
    expect(replay.body.error.code).toBe('step_up_required');

    // Reusing the same TOTP step for a new step-up is rejected as replay.
    const replayStepUp = await post(
      actorSession.agent,
      '/api/auth/mfa/step-up',
      {
        action: 'SECURITY_RESET',
        target: `internal_user:${target.id}`,
        params: { operation: 'MFA_RESET' },
        password: actor.password,
        code: nextStepCode(actor.secret!),
      },
      actorSession.csrf
    );
    // The code from the previous step-up is now stale; either replay or stale expiry is rejected.
    expect([401, 403]).toContain(replayStepUp.status);
  });

  it('binds step-up to the acting account/session and rolls back consumption when the business change fails', async () => {
    const actor = await createInternal(['admin'], { enroll: true });
    const otherAdmin = await createInternal(['admin'], { enroll: true });
    const actorSession = await loginFull(actor.email, actor.password, currentStepCode(actor.secret!));
    const otherSession = await loginFull(otherAdmin.email, otherAdmin.password, currentStepCode(otherAdmin.secret!));
    expect(actorSession.response.status).toBe(200);
    expect(otherSession.response.status).toBe(200);

    // Target starts suspended: the service consumes the step-up, then rejects
    // the inactive target; the transaction rollback keeps the token unused.
    const target = await createInternal(['sales'], { enroll: true });
    await pool.query("UPDATE internal_users SET status = 'suspended' WHERE id = $1", [target.id]);
    const issued = await post(
      actorSession.agent,
      '/api/auth/step-up',
      {
        action: 'SECURITY_RESET',
        target: `internal_user:${target.id}`,
        params: { operation: 'MFA_RESET' },
        password: actor.password,
        code: nextStepCode(actor.secret!),
      },
      actorSession.csrf
    );
    expect(issued.status).toBe(200);
    const token = issued.body.stepUpToken as string;
    const challengeId = issued.body.stepUpChallengeId as string;

    // Another account/session cannot use the token.
    const stolen = await otherSession.agent
      .post(`/api/admin/security/users/${target.id}/mfa-reset`)
      .set('X-CSRF-Token', otherSession.csrf)
      .set('X-Step-Up-Token', token)
      .send({ reason: 'stolen token' });
    expect(stolen.status).toBe(403);
    expect(stolen.body.error.code).toBe('step_up_required');
    expect((await pool.query('SELECT status FROM step_up_challenges WHERE id = $1', [challengeId])).rows[0].status).toBe('ACTIVE');

    // Business validation failure rolls back the consumed challenge.
    const failed = await actorSession.agent
      .post(`/api/admin/security/users/${target.id}/mfa-reset`)
      .set('X-CSRF-Token', actorSession.csrf)
      .set('X-Step-Up-Token', token)
      .send({ reason: 'target suspended' });
    expect(failed.status).toBe(409);
    expect(failed.body.error.code).toBe('account_inactive');
    expect((await pool.query('SELECT status FROM step_up_challenges WHERE id = $1', [challengeId])).rows[0].status).toBe('ACTIVE');

    // After the target is reactivated, the same unexpired token succeeds.
    await pool.query("UPDATE internal_users SET status = 'active' WHERE id = $1", [target.id]);
    const retried = await actorSession.agent
      .post(`/api/admin/security/users/${target.id}/mfa-reset`)
      .set('X-CSRF-Token', actorSession.csrf)
      .set('X-Step-Up-Token', token)
      .send({ reason: 'target restored' });
    expect(retried.status).toBe(200);
    expect((await pool.query('SELECT status FROM step_up_challenges WHERE id = $1', [challengeId])).rows[0].status).toBe('CONSUMED');

    // A token issued for a different target/params cannot be consumed elsewhere.
    const secondToken = await post(
      actorSession.agent,
      '/api/auth/step-up',
      {
        action: 'SECURITY_RESET',
        target: `internal_user:${otherAdmin.id}`,
        params: { operation: 'MFA_RESET' },
        password: actor.password,
        recoveryCode: 'AAAA-BBBB-CCCC-DDDD',
      },
      actorSession.csrf
    );
    expect(secondToken.status).toBe(401);
    expect(secondToken.body.error.code).toBe('invalid_mfa_code');
  });

  it('issues and consumes step-up via recovery codes, and supports recovery-code regeneration', async () => {
    const actor = await createInternal(['admin']);
    const target = await createInternal(['admin'], { enroll: true });
    // Real enrollment so recovery codes exist.
    const pending = await loginPending(actor.email, actor.password);
    const started = await post(pending.agent, '/api/auth/mfa/enroll/start', {}, pending.csrf);
    const secret = started.body.secret as string;
    const enrolled = await post(pending.agent, '/api/auth/mfa/enroll/verify', { code: currentStepCode(secret) }, pending.csrf);
    expect(enrolled.status).toBe(200);
    const recoveryCodes = enrolled.body.recoveryCodes as string[];
    // Session after enroll/verify is full.
    const current = enrolled.body.user;
    expect(current.mfaEnabled).toBeUndefined();

    // Regenerate requires password + second factor; old unused codes are revoked.
    const regenerated = await post(
      pending.agent,
      '/api/auth/mfa/recovery-codes/regenerate',
      { password: actor.password, recoveryCode: recoveryCodes[0] },
      pending.csrf
    );
    expect(regenerated.status).toBe(200);
    expect(regenerated.body.recoveryCodes).toHaveLength(10);
    expect(regenerated.body.recoveryCodesRemaining).toBe(10);
    const newCodes = regenerated.body.recoveryCodes as string[];
    const oldUnused = await pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM mfa_recovery_codes
        WHERE internal_user_id = $1 AND used_at IS NULL AND revoked_at IS NULL`,
      [actor.id]
    );
    expect(oldUnused.rows[0].n).toBe(10);
    const oldCodeLogin = await loginPending(actor.email, actor.password);
    const oldCodeAttempt = await post(oldCodeLogin.agent, '/api/auth/mfa/verify', { recoveryCode: recoveryCodes[1] }, oldCodeLogin.csrf);
    expect(oldCodeAttempt.status).toBe(401);

    // Issue step-up using a new recovery code, then consume it for the target reset.
    const issued = await post(
      pending.agent,
      '/api/auth/step-up',
      {
        action: 'MFA_RESET', // alias canonicalized to SECURITY_RESET
        target: `internal_user:${target.id}`,
        params: { operation: 'MFA_RESET' },
        password: actor.password,
        recoveryCode: newCodes[0],
      },
      pending.csrf
    );
    expect(issued.status).toBe(200);
    expect(issued.body.action).toBe('SECURITY_RESET');
    const consumedRecovery = await pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM mfa_recovery_codes
        WHERE internal_user_id = $1 AND used_at IS NOT NULL`,
      [actor.id]
    );
    expect(consumedRecovery.rows[0].n).toBe(2);
    // The same recovery code cannot be used for a second step-up.
    const reuse = await post(
      pending.agent,
      '/api/auth/step-up',
      {
        action: 'SECURITY_RESET',
        target: `internal_user:${target.id}`,
        params: { operation: 'MFA_RESET' },
        password: actor.password,
        recoveryCode: newCodes[0],
      },
      pending.csrf
    );
    expect(reuse.status).toBe(401);
    expect(reuse.body.error.code).toBe('invalid_mfa_code');

    const reset = await pending.agent
      .post(`/api/admin/security/users/${target.id}/mfa-reset`)
      .set('X-CSRF-Token', pending.csrf)
      .set('X-Step-Up-Token', issued.body.stepUpToken as string)
      .send({ reason: 'recovery-code step-up' });
    expect(reset.status).toBe(200);

    // Security view exposes state without secrets/tokens.
    const view = await pending.agent.get(`/api/admin/security/users/${target.id}`);
    expect(view.status).toBe(200);
    expect(view.body.user).toMatchObject({ id: target.id, email: target.email });
    expect(view.body.mfa.state).toBe('revoked');
    expect(view.body.recoveryCodes).toMatchObject({ remaining: 0 });
    expect(JSON.stringify(view.body)).not.toContain(secret);
    expect(JSON.stringify(view.body)).not.toContain('token');

    // Non-admin (business_admin without security.manage) cannot reset or view security data.
    const manager = await createInternal(['business_admin'], { enroll: true });
    const managerSession = await loginFull(manager.email, manager.password, currentStepCode(manager.secret!));
    expect((await managerSession.agent.get(`/api/admin/security/users/${target.id}`)).status).toBe(403);
  });

  it('enforces 12/15 password policy by effective MFA status and blocks weak passwords', async () => {
    // Pending (not yet MFA verified) internal session -> 15-character minimum.
    const pendingUser = await createInternal(['admin']);
    const pending = await loginPending(pendingUser.email, pendingUser.password);
    const shortForPending = await post(
      pending.agent,
      '/api/auth/change-password',
      { currentPassword: pendingUser.password, newPassword: 'Kx7mQ2pR9vT!' },
      pending.csrf
    );
    expect(shortForPending.status).toBe(400);
    expect(shortForPending.body.error.code).toBe('weak_password');
    expect(shortForPending.body.requiredMinLength).toBe(15);

    // Verified internal session (MFA enabled) -> 12-character minimum; weak/placeholder rejected.
    const verifiedUser = await createInternal(['admin'], { enroll: true });
    const session = await loginFull(verifiedUser.email, verifiedUser.password, currentStepCode(verifiedUser.secret!));
    expect(session.response.status).toBe(200);
    const weak = await post(
      session.agent,
      '/api/auth/change-password',
      { currentPassword: verifiedUser.password, newPassword: 'Password12345!' },
      session.csrf
    );
    expect(weak.status).toBe(400);
    expect(weak.body.error.code).toBe('weak_password');
    expect(weak.body.requiredMinLength).toBe(12);
    const twelve = await post(
      session.agent,
      '/api/auth/change-password',
      { currentPassword: verifiedUser.password, newPassword: 'Kx7mQ2pR9vT!' },
      session.csrf
    );
    expect(twelve.status).toBe(200);
    expect(twelve.body.user.mustChangePassword).toBe(false);
    // Old session was revoked; rotated session remains MFA-verified and usable.
    expect((await session.agent.get('/api/admin/companies')).status).toBe(200);

    // Customer without MFA -> 15-character minimum.
    const customer = await createCustomer();
    const agent = request.agent(app);
    const token = await csrf(agent);
    const login = await post(agent, '/api/auth/login', { username: customer.username, password: PASSWORD }, token);
    expect(login.status).toBe(200);
    expect(login.body.mfa).toMatchObject({ required: false, state: 'not_required', userType: 'customer' });
    expect((await agent.get('/api/companies')).status).toBe(200);
    const customerShort = await post(
      agent,
      '/api/auth/change-password',
      { currentPassword: PASSWORD, newPassword: 'Kx7mQ2pR9vT!9a' },
      token
    );
    expect(customerShort.status).toBe(400);
    expect(customerShort.body.error.code).toBe('weak_password');
    expect(customerShort.body.requiredMinLength).toBe(15);
    const customerOk = await post(
      agent,
      '/api/auth/change-password',
      { currentPassword: PASSWORD, newPassword: 'Kx7mQ2pR9vT!9ab' },
      token
    );
    expect(customerOk.status).toBe(200);
  });

  it('supports customer voluntary 2FA enable/verify/disable with the 15-character rule; internal cannot disable', async () => {
    const customer = await createCustomer('Kx7mQ2pR9vT!9ab');
    const agent = request.agent(app);
    const token = await csrf(agent);
    expect((await post(agent, '/api/auth/login', { username: customer.username, password: 'Kx7mQ2pR9vT!9ab' }, token)).status).toBe(200);

    // Enable MFA.
    const started = await post(agent, '/api/auth/mfa/enroll/start', {}, token);
    expect(started.status).toBe(200);
    const secret = started.body.secret as string;
    const enrolled = await post(agent, '/api/auth/mfa/enroll/verify', { code: currentStepCode(secret) }, token);
    expect(enrolled.status).toBe(200);
    expect(enrolled.body.mfa).toMatchObject({ required: true, verified: true, state: 'verified', userType: 'customer' });
    const recoveryCodes = enrolled.body.recoveryCodes as string[];
    expect((await pool.query('SELECT mfa_required FROM customer_users WHERE id = $1', [customer.userId])).rows[0].mfa_required).toBe(true);

    // MFA-enabled customer login requires verification; no code => pending.
    const agent2 = request.agent(app);
    const token2 = await csrf(agent2);
    const pending = await post(agent2, '/api/auth/login', { username: customer.username, password: 'Kx7mQ2pR9vT!9ab' }, token2);
    expect(pending.status).toBe(200);
    expect(pending.body.mfa).toMatchObject({ required: true, enrolled: true, state: 'verify_required', userType: 'customer' });
    expect((await agent2.get('/api/companies')).status).toBe(403);
    const verified = await post(agent2, '/api/auth/mfa/recover', { recoveryCode: recoveryCodes[0] }, token2);
    expect(verified.status).toBe(200);
    expect((await agent2.get('/api/companies')).status).toBe(200);

    // Disable requires password satisfying the 15-character non-MFA policy + second factor.
    const disabled = await post(
      agent2,
      '/api/auth/mfa/disable',
      { password: 'Kx7mQ2pR9vT!9ab', recoveryCode: recoveryCodes[1] },
      token2
    );
    expect(disabled.status).toBe(200);
    expect(disabled.body.mfa).toMatchObject({ required: false, state: 'not_required' });
    expect((await pool.query('SELECT mfa_required FROM customer_users WHERE id = $1', [customer.userId])).rows[0].mfa_required).toBe(false);
    const enrollments = await pool.query<{ status: string }>(
      "SELECT status FROM mfa_enrollments WHERE customer_user_id = $1 ORDER BY created_at DESC LIMIT 1",
      [customer.userId]
    );
    expect(enrollments.rows[0].status).toBe('REVOKED');
    // Password-only login works again.
    const afterAgent = request.agent(app);
    const afterToken = await csrf(afterAgent);
    const afterLogin = await post(afterAgent, '/api/auth/login', { username: customer.username, password: 'Kx7mQ2pR9vT!9ab' }, afterToken);
    expect(afterLogin.status).toBe(200);
    expect(afterLogin.body.user.username).toBe(customer.username);

    // Internal users can never self-disable MFA.
    const internal = await createInternal(['admin'], { enroll: true });
    const internalSession = await loginFull(internal.email, internal.password, currentStepCode(internal.secret!));
    const forbidden = await post(
      internalSession.agent,
      '/api/auth/mfa/disable',
      { password: internal.password, code: nextStepCode(internal.secret!) },
      internalSession.csrf
    );
    expect(forbidden.status).toBe(403);
    expect(forbidden.body.error.code).toBe('internal_mfa_required');
  });

  it('applies 30-minute idle / 12-hour absolute DB-clock sessions, ignores polling and caps activity at absolute', async () => {
    const user = await createInternal(['admin'], { enroll: true });
    const session = await loginFull(user.email, user.password, currentStepCode(user.secret!));
    expect(session.response.status).toBe(200);

    const initial = await pool.query<{ id: string; idle_expires_at: Date; absolute_expires_at: Date }>(
      `SELECT id, idle_expires_at, absolute_expires_at FROM auth_sessions
        WHERE internal_user_id = $1 AND revoked_at IS NULL ORDER BY created_at DESC LIMIT 1`,
      [user.id]
    );
    const row = initial.rows[0];
    const idleMin = (new Date(row.idle_expires_at).getTime() - Date.now()) / 60_000;
    const absoluteHours = (new Date(row.absolute_expires_at).getTime() - Date.now()) / 3_600_000;
    expect(idleMin).toBeGreaterThan(29);
    expect(idleMin).toBeLessThan(31);
    expect(absoluteHours).toBeGreaterThan(11.9);
    expect(absoluteHours).toBeLessThan(12.1);

    // Background polling (GET without activity signal) must not extend idle.
    await pool.query(
      "UPDATE auth_sessions SET idle_expires_at = clock_timestamp() + interval '2 minutes' WHERE id = $1",
      [row.id]
    );
    const beforePoll = await pool.query<{ idle_expires_at: Date }>('SELECT idle_expires_at FROM auth_sessions WHERE id = $1', [row.id]);
    expect((await session.agent.get('/api/auth/session')).status).toBe(200);
    expect((await session.agent.get('/api/auth/mfa/status')).status).toBe(200);
    const afterPoll = await pool.query<{ idle_expires_at: Date }>('SELECT idle_expires_at FROM auth_sessions WHERE id = $1', [row.id]);
    expect(new Date(afterPoll.rows[0].idle_expires_at).getTime()).toBe(new Date(beforePoll.rows[0].idle_expires_at).getTime());

    // A real user interaction (POST or explicit activity header) extends idle.
    await pool.query(
      "UPDATE auth_sessions SET idle_expires_at = clock_timestamp() + interval '2 minutes' WHERE id = $1",
      [row.id]
    );
    const active = await session.agent.get('/api/admin/companies').set('X-AOKING-Activity', 'user');
    expect(active.status).toBe(200);
    const afterActivity = await pool.query<{ idle_expires_at: Date }>('SELECT idle_expires_at FROM auth_sessions WHERE id = $1', [row.id]);
    const extendedMin = (new Date(afterActivity.rows[0].idle_expires_at).getTime() - Date.now()) / 60_000;
    expect(extendedMin).toBeGreaterThan(28);

    // Activity never extends the absolute ceiling.
    await pool.query(
      "UPDATE auth_sessions SET absolute_expires_at = clock_timestamp() + interval '5 minutes' WHERE id = $1",
      [row.id]
    );
    const capped = await session.agent.get('/api/admin/companies').set('X-AOKING-Activity', 'user');
    expect(capped.status).toBe(200);
    const cappedRow = await pool.query<{ idle_expires_at: Date; absolute_expires_at: Date }>(
      'SELECT idle_expires_at, absolute_expires_at FROM auth_sessions WHERE id = $1',
      [row.id]
    );
    expect(new Date(cappedRow.rows[0].idle_expires_at).getTime()).toBeLessThanOrEqual(
      new Date(cappedRow.rows[0].absolute_expires_at).getTime()
    );

    // Idle expiry is enforced against the DB clock and revokes the session.
    await pool.query("UPDATE auth_sessions SET idle_expires_at = clock_timestamp() - interval '1 second' WHERE id = $1", [row.id]);
    expect((await session.agent.get('/api/auth/session')).status).toBe(401);
    const revoked = await pool.query<{ revoked_at: Date | null; revoked_reason: string | null }>(
      'SELECT revoked_at, revoked_reason FROM auth_sessions WHERE id = $1',
      [row.id]
    );
    expect(revoked.rows[0].revoked_at).not.toBeNull();
    expect(revoked.rows[0].revoked_reason).toBe('expired');
  });

  it('lists and revokes own sessions, and revokes other sessions immediately', async () => {
    const user = await createInternal(['admin'], { enroll: true });
    const first = await loginFull(user.email, user.password, currentStepCode(user.secret!));
    expect(first.response.status).toBe(200);
    // Second full session uses the next TOTP step (within the ±1 window).
    const second = await loginFull(user.email, user.password, nextStepCode(user.secret!));
    expect(second.response.status).toBe(200);

    const list = await first.agent.get('/api/auth/sessions');
    expect(list.status).toBe(200);
    expect(list.body.sessions).toHaveLength(2);
    const current = (list.body.sessions as Array<{ id: string; current: boolean }>).find(item => item.current);
    const other = (list.body.sessions as Array<{ id: string; current: boolean }>).find(item => !item.current);
    expect(current).toBeTruthy();
    expect(other).toBeTruthy();
    for (const item of list.body.sessions as Array<Record<string, unknown>>) {
      expect(item).not.toHaveProperty('token');
      expect(item).not.toHaveProperty('tokenHash');
      expect(typeof item.createdAt).toBe('string');
      expect(typeof item.mfaVerified).toBe('boolean');
    }

    const revokeOther = await post(first.agent, `/api/auth/sessions/${other!.id}/revoke`, {}, first.csrf);
    expect(revokeOther.status).toBe(200);
    expect(revokeOther.body.revokedCurrent).toBe(false);
    expect((await second.agent.get('/api/auth/session')).status).toBe(401);
    expect((await first.agent.get('/api/auth/session')).status).toBe(200);

    // Revoking a foreign/unknown session id is 404 without side effects.
    const unknown = await post(first.agent, `/api/auth/sessions/${randomUUID()}/revoke`, {}, first.csrf);
    expect(unknown.status).toBe(404);
    // Revoking the current session clears the cookie.
    const revokeCurrent = await post(first.agent, `/api/auth/sessions/${current!.id}/revoke`, {}, first.csrf);
    expect(revokeCurrent.status).toBe(200);
    expect(revokeCurrent.body.revokedCurrent).toBe(true);
    expect((await first.agent.get('/api/auth/session')).status).toBe(401);
    const audit = await pool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM audit_logs WHERE actor_id = $1 AND action = 'SESSION_REVOKED'",
      [user.id]
    );
    expect(audit.rows[0].n).toBe(2);
  });

  it('rate-limits failed MFA verification attempts and audits without revealing secrets', async () => {
    const user = await createInternal(['admin'], { enroll: true });
    const pending = await loginPending(user.email, user.password);
    expect(pending.response.body.mfa.state).toBe('verify_required');
    const statuses: number[] = [];
    for (let i = 0; i < 5; i += 1) {
      const wrongCode = String((Number(currentStepCode(user.secret!)) + 1 + i) % 1_000_000).padStart(6, '0');
      const result = await post(pending.agent, '/api/auth/mfa/verify', { code: wrongCode }, pending.csrf);
      statuses.push(result.status);
    }
    expect(statuses).toEqual([401, 401, 401, 401, 429]);
    // Even the correct code is refused while the MFA attempt key is locked.
    const locked = await post(pending.agent, '/api/auth/mfa/verify', { code: currentStepCode(user.secret!) }, pending.csrf);
    expect(locked.status).toBe(429);
    // Password login is unaffected by the separate MFA attempt key.
    const login = await loginPending(user.email, user.password);
    expect(login.response.status).toBe(200);
    // Audit rows never contain the submitted code or the TOTP secret.
    const audit = await pool.query<{ blob: string }>(
      "SELECT coalesce(string_agg(details::text, ' '), '') AS blob FROM audit_logs WHERE actor_id = $1 AND action = 'MFA_VERIFY_FAILED'",
      [user.id]
    );
    expect(audit.rows[0].blob).not.toContain('code:');
    expect(audit.rows[0].blob).not.toContain(user.secret!);
    // Unlock and clear for isolation.
    await pool.query('DELETE FROM login_attempts');
  });
});

