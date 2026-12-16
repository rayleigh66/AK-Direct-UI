import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assertSafeTestDatabase } from '../support/testDatabaseSafety.js';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { provisionRuntimeRole } from '../../src/db/provision-runtime-role.js';

const safeDatabase = process.env.TEST_DATABASE_URL
  ? assertSafeTestDatabase(process.env.TEST_DATABASE_URL)
  : null;
const describeDb = safeDatabase ? describe : describe.skip;
const databaseUrl = () => safeDatabase!.databaseUrl;

const ROLE = `sec_bind_${process.pid}`;
const PASSWORD = `BindPass_${randomBytes(18).toString('base64url')}`;
const hex64 = () => randomBytes(32).toString('hex');

const ids = {
  company: randomUUID(),
  requester: randomUUID(),
  approver: randomUUID(),
  other: randomUUID(),
  customerUser: randomUUID(),
  session: randomUUID(),
  order: randomUUID(),
  deleteOrder: randomUUID(),
  refundA: randomUUID(),
  refundB: randomUUID(),
  reversalA: randomUUID(),
  reversalB: randomUUID(),
  deleteA: randomUUID(),
  deleteB: randomUUID(),
  deleteC: randomUUID(),
  deleteD: randomUUID(),
} as const;

const challenges = {
  refundValid: randomUUID(),
  refundValid2: randomUUID(),
  refundWrongAction: randomUUID(),
  refundActive: randomUUID(),
  reversalValid: randomUUID(),
  reversalWrongAction: randomUUID(),
  deleteValid: randomUUID(),
  deleteValid2: randomUUID(),
  deleteWrongAction: randomUUID(),
  deleteActive: randomUUID(),
  deleteWrongActor: randomUUID(),
} as const;

const refundValidIds = { refundA: ids.refundA, refundB: ids.refundB };
void refundValidIds;

let owner: pg.Pool;
let runtime: pg.Pool;
let runtimeUrl: string;
let ownerUrl: string;

async function expectReject(pool: pg.Pool, sql: string, params: unknown[], pattern: RegExp): Promise<void> {
  let caught: unknown;
  try {
    await pool.query(sql, params);
  } catch (error) {
    caught = error;
  }
  expect(caught, `expected rejection ${pattern}`).toBeTruthy();
  expect((caught as Error).message).toMatch(pattern);
}

async function provisionRuntime(): Promise<void> {
  await provisionRuntimeRole({ adminDatabaseUrl: ownerUrl, runtimeUser: ROLE, runtimePassword: PASSWORD });
  const url = new URL(ownerUrl);
  url.username = ROLE;
  url.password = encodeURIComponent(PASSWORD);
  runtimeUrl = url.toString();
  runtime = createPool(runtimeUrl);
}

async function insertChallenge(
  client: pg.Pool | pg.PoolClient,
  id: string,
  purpose: string,
  status: 'ACTIVE' | 'CONSUMED',
  actorId: string,
  consumedAction: string | null
): Promise<void> {
  const now = Date.now();
  await client.query(
    `INSERT INTO step_up_challenges
       (id, auth_session_id, internal_user_id, purpose, action_digest, token_hash, status,
        verified_at, expires_at, consumed_at, consumed_action)
     VALUES ($1, $2, $3, $4, $5, $6, $7, now() - interval '1 minute', now() + interval '5 minutes',
             $8, $9)`,
    [
      id,
      ids.session,
      actorId,
      purpose,
      hex64(),
      hex64(),
      status,
      status === 'CONSUMED' ? new Date(now) : null,
      consumedAction,
    ]
  );
}

async function insertFixture(): Promise<void> {
  const client = await owner.connect();
  try {
    const companyCode = `C${String(randomInt(100000, 999999))}`;
    await client.query(
      `INSERT INTO customer_companies (id, customer_code, short_name, country_alpha3)
       VALUES ($1, $2, 'Binding Test Co', 'USA')`,
      [ids.company, companyCode]
    );
    for (const [id, email, name] of [
      [ids.requester, `req.${process.pid}@binding.test`, 'Requester'],
      [ids.approver, `appr.${process.pid}@binding.test`, 'Approver'],
      [ids.other, `other.${process.pid}@binding.test`, 'Other'],
    ] as const) {
      await client.query(
        `INSERT INTO internal_users (id, name, email, password_hash, must_change_password, status)
         VALUES ($1, $2, $3, 'scrypt$not-used', false, 'active')`,
        [id, name, email]
      );
    }
    const username = `AK${String(randomInt(100000, 999999))}A`;
    await client.query(
      `INSERT INTO customer_users (id, company_id, username, account_letter, password_hash, must_change_password, status)
       VALUES ($1, $2, $3, 'A', 'scrypt$not-used', false, 'active')`,
      [ids.customerUser, ids.company, username]
    );
    await client.query(
      `INSERT INTO auth_sessions (id, token_hash, user_type, internal_user_id, idle_expires_at, absolute_expires_at)
       VALUES ($1, $2, 'internal', $3, now() + interval '1 hour', now() + interval '12 hours')`,
      [ids.session, hex64(), ids.approver]
    );
    const orderSql = `INSERT INTO orders
         (id, order_no, company_id, submitted_by_user_id, status, revision, shipping_method,
          destination_country_alpha3, expected_ship_date, shipping_requirements, pricing_mode,
          pricing_version, is_reference_quote, reference_total_cents, customer_visible_note,
          submitted_at, created_at, updated_at)
       VALUES ($1, $2, $3, $4, 'PENDING_CONFIRMATION', 1, 'Express', 'USA', CURRENT_DATE + 7, '',
               'base_reference', '4b04-base-price-v1', true, 100000, '', now(), now(), now())`;
    await client.query(orderSql, [ids.order, `OD-261216-${String(randomInt(1000, 9999))}`, ids.company, ids.customerUser]);
    await client.query(orderSql, [ids.deleteOrder, `OD-261217-${String(randomInt(1000, 9999))}`, ids.company, ids.customerUser]);

    // Consumed challenges (canonical actions per STEP_UP_ACTIONS).
    await insertChallenge(client, challenges.refundValid, 'REFUND_APPROVE', 'CONSUMED', ids.approver, 'REFUND_APPROVE');
    await insertChallenge(client, challenges.refundValid2, 'REFUND_APPROVE', 'CONSUMED', ids.approver, 'REFUND_APPROVE');
    await insertChallenge(client, challenges.refundWrongAction, 'REVERSAL_APPROVE', 'CONSUMED', ids.approver, 'REVERSAL_APPROVE');
    await insertChallenge(client, challenges.refundActive, 'REFUND_APPROVE', 'ACTIVE', ids.approver, null);
    await insertChallenge(client, challenges.reversalValid, 'REVERSAL_APPROVE', 'CONSUMED', ids.approver, 'REVERSAL_APPROVE');
    await insertChallenge(client, challenges.reversalWrongAction, 'REFUND_APPROVE', 'CONSUMED', ids.approver, 'REFUND_APPROVE');
    await insertChallenge(client, challenges.deleteValid, 'ORDER_DELETE', 'CONSUMED', ids.approver, 'ORDER_DELETE');
    await insertChallenge(client, challenges.deleteValid2, 'ORDER_DELETE', 'CONSUMED', ids.approver, 'ORDER_DELETE');
    await insertChallenge(client, challenges.deleteWrongAction, 'REFUND_APPROVE', 'CONSUMED', ids.approver, 'REFUND_APPROVE');
    await insertChallenge(client, challenges.deleteActive, 'ORDER_DELETE', 'ACTIVE', ids.approver, null);
    await insertChallenge(client, challenges.deleteWrongActor, 'ORDER_DELETE', 'CONSUMED', ids.requester, 'ORDER_DELETE');

    // Pending rows (unbound).
    for (const [id, kind] of [[ids.refundA, 'GOODS'], [ids.refundB, 'GOODS']] as const) {
      await client.query(
        `INSERT INTO refund_requests
           (id, order_id, company_id, refund_kind, amount_cents, reason, requested_by_user_id, requested_by_label)
         VALUES ($1, $2, $3, $4, 5000, 'binding test', $5, 'Requester')`,
        [id, ids.order, ids.company, kind, ids.requester]
      );
    }
    for (const [id, target] of [[ids.reversalA, randomUUID()], [ids.reversalB, randomUUID()]] as const) {
      await client.query(
        `INSERT INTO finance_reversals
           (id, order_id, company_id, target_type, target_id, reason, requested_by_user_id, requested_by_label)
         VALUES ($1, $2, $3, 'SETTLEMENT', $4, 'binding test', $5, 'Requester')`,
        [id, ids.order, ids.company, target, ids.requester]
      );
    }
    // The one-open index allows one PENDING/APPROVED request per order, so each
    // pending fixture gets its own order (direct-admin INSERTs below are EXECUTED).
    await client.query(
      `INSERT INTO order_delete_requests
         (id, order_id, company_id, request_kind, reason, order_status_snapshot, requested_by_user_id, requested_by_label)
       VALUES ($1, $2, $3, 'DELETE', 'binding test', 'PENDING_CONFIRMATION', $4, 'Requester')`,
      [ids.deleteA, ids.order, ids.company, ids.requester]
    );
    await client.query(
      `INSERT INTO order_delete_requests
         (id, order_id, company_id, request_kind, reason, order_status_snapshot, requested_by_user_id, requested_by_label)
       VALUES ($1, $2, $3, 'DELETE', 'binding test', 'PENDING_CONFIRMATION', $4, 'Requester')`,
      [ids.deleteB, ids.deleteOrder, ids.company, ids.requester]
    );
  } finally {
    client.release();
  }
}

describeDb('step-up binding-column DB guard (migration 015 triggers, runtime role)', () => {
  beforeAll(async () => {
    if (!safeDatabase) return;
    ownerUrl = databaseUrl();
    await runMigrations(ownerUrl);
    owner = createPool(ownerUrl);
    await provisionRuntime();
    await insertFixture();
  }, 30_000);

  afterAll(async () => {
    if (!safeDatabase) return;
    await runtime?.end().catch(() => {});
    if (owner) {
      // Cleanup fixture rows in FK-safe order (owner is allowed to delete for test cleanup).
      await owner.query('DELETE FROM order_delete_requests WHERE id = ANY($1::uuid[])', [[ids.deleteA, ids.deleteB, ids.deleteC, ids.deleteD]]).catch(() => {});
      await owner.query('DELETE FROM finance_reversals WHERE id = ANY($1::uuid[])', [[ids.reversalA, ids.reversalB]]).catch(() => {});
      await owner.query('DELETE FROM refund_requests WHERE id = ANY($1::uuid[])', [[ids.refundA, ids.refundB]]).catch(() => {});
      await owner.query('DELETE FROM step_up_challenges WHERE id = ANY($1::uuid[])', [Object.values(challenges)]).catch(() => {});
      await owner.query('DELETE FROM auth_sessions WHERE id = $1', [ids.session]).catch(() => {});
      await owner.query('DELETE FROM orders WHERE id = ANY($1::uuid[])', [[ids.order, ids.deleteOrder]]).catch(() => {});
      await owner.query('DELETE FROM customer_users WHERE id = $1', [ids.customerUser]).catch(() => {});
      await owner.query('DELETE FROM customer_companies WHERE id = $1', [ids.company]).catch(() => {});
      await owner.query('DELETE FROM internal_users WHERE id = ANY($1::uuid[])', [[ids.requester, ids.approver, ids.other]]).catch(() => {});
      await owner.query(`DROP OWNED BY "${ROLE}"`).catch(() => {});
      await owner.query(`DROP ROLE "${ROLE}"`).catch(() => {});
      await owner.end().catch(() => {});
    }
  }, 30_000);

  it('applies the triggers idempotently (migration 015)', async () => {
    const triggers = await owner.query<{ tgname: string }>(
      `SELECT tgname FROM pg_trigger WHERE tgname IN (
         'aoking_refund_requests_step_up_binding',
         'aoking_finance_reversals_step_up_binding',
         'aoking_order_delete_requests_step_up_binding') ORDER BY tgname`
    );
    expect(triggers.rows.map(r => r.tgname)).toEqual([
      'aoking_finance_reversals_step_up_binding',
      'aoking_order_delete_requests_step_up_binding',
      'aoking_refund_requests_step_up_binding',
    ]);
    // Re-running the migration file is harmless and keeps the triggers.
    await runMigrations(ownerUrl);
  });

  it('allows legitimate refund approval via a CONSUMED REFUND_APPROVE challenge, then blocks reset/swap/actor rewrite', async () => {
    const approve = await runtime.query(
      `UPDATE refund_requests
          SET status = 'APPROVED', decided_by_user_id = $2, decided_by_label = 'Approver',
              decided_at = now(), decision_note = 'approved', approval_step_up_challenge_id = $3
        WHERE id = $1`,
      [ids.refundA, ids.approver, challenges.refundValid]
    );
    expect(approve.rowCount).toBe(1);
    // Execution update (binding unchanged, decided_by unchanged) must pass.
    const execute = await runtime.query(
      `UPDATE refund_requests SET status = 'EXECUTED', executed_at = now() WHERE id = $1`,
      [ids.refundA]
    );
    expect(execute.rowCount).toBe(1);

    await expectReject(
      runtime,
      `UPDATE refund_requests SET approval_step_up_challenge_id = NULL WHERE id = $1`,
      [ids.refundA],
      /step_up_binding_immutable/
    );
    await expectReject(
      runtime,
      `UPDATE refund_requests SET approval_step_up_challenge_id = $2 WHERE id = $1`,
      [ids.refundA, challenges.refundValid2],
      /step_up_binding_immutable/
    );
    await expectReject(
      runtime,
      `UPDATE refund_requests SET decided_by_user_id = $2 WHERE id = $1`,
      [ids.refundA, ids.other],
      /step_up_binding_actor_immutable/
    );
    // Owner/superuser is constrained by the same trigger.
    await expectReject(
      owner,
      `UPDATE refund_requests SET approval_step_up_challenge_id = NULL WHERE id = $1`,
      [ids.refundA],
      /step_up_binding_immutable/
    );
  });

  it('rejects refund binding to wrong action, unconsumed, wrong actor, missing actor or unknown challenge', async () => {
    const approveSql = `UPDATE refund_requests
        SET status = 'APPROVED', decided_by_user_id = $2, decided_by_label = 'Approver',
            decided_at = now(), approval_step_up_challenge_id = $3
      WHERE id = $1`;
    await expectReject(runtime, approveSql, [ids.refundB, ids.approver, challenges.refundWrongAction], /step_up_binding_invalid/);
    await expectReject(runtime, approveSql, [ids.refundB, ids.approver, challenges.refundActive], /step_up_binding_invalid/);
    await expectReject(runtime, approveSql, [ids.refundB, ids.other, challenges.refundValid2], /step_up_binding_invalid/);
    await expectReject(runtime, approveSql, [ids.refundB, ids.approver, randomUUID()], /step_up_binding_invalid/);
    // Missing decided_by actor (trigger fires before the table CHECK constraint).
    await expectReject(
      runtime,
      `UPDATE refund_requests
          SET status = 'APPROVED', decided_by_user_id = NULL, decided_by_label = NULL,
              decided_at = now(), approval_step_up_challenge_id = $2
        WHERE id = $1`,
      [ids.refundB, challenges.refundValid2],
      /step_up_binding_actor_required|violates check constraint/
    );
    const stillPending = await owner.query<{ status: string; approval_step_up_challenge_id: string | null }>(
      'SELECT status, approval_step_up_challenge_id FROM refund_requests WHERE id = $1',
      [ids.refundB]
    );
    expect(stillPending.rows[0]).toEqual({ status: 'PENDING', approval_step_up_challenge_id: null });
  });

  it('allows legitimate reversal approval/execution and blocks binding reset or wrong action', async () => {
    const sql = `UPDATE finance_reversals
        SET status = 'APPROVED', decided_by_user_id = $2, decided_by_label = 'Approver',
            decided_at = now(), approval_step_up_challenge_id = $3
      WHERE id = $1`;
    await expectReject(runtime, sql, [ids.reversalB, ids.approver, challenges.reversalWrongAction], /step_up_binding_invalid/);
    const approve = await runtime.query(sql, [ids.reversalB, ids.approver, challenges.reversalValid]);
    expect(approve.rowCount).toBe(1);
    // Execution may set executed_by/executed_at while the approver binding stays.
    const execute = await runtime.query(
      `UPDATE finance_reversals
          SET status = 'EXECUTED', executed_by_user_id = $2, executed_by_label = 'Other',
              executed_at = now(), execution_note = 'executed'
        WHERE id = $1`,
      [ids.reversalB, ids.other]
    );
    expect(execute.rowCount).toBe(1);
    await expectReject(
      runtime,
      `UPDATE finance_reversals SET approval_step_up_challenge_id = NULL WHERE id = $1`,
      [ids.reversalB],
      /step_up_binding_immutable/
    );
    await expectReject(
      runtime,
      `UPDATE finance_reversals SET decided_by_user_id = $2 WHERE id = $1`,
      [ids.reversalB, ids.other],
      /step_up_binding_actor_immutable/
    );
  });

  it('allows legitimate order-delete approval (actor = challenge actor) and blocks wrong actor/action/unconsumed', async () => {
    const approveSql = `UPDATE order_delete_requests
        SET status = 'EXECUTED', decided_by_user_id = $2, decided_by_label = 'Approver',
            decided_at = now(), decision_note = 'ok', executed_by_user_id = $2,
            executed_by_label = 'Approver', executed_at = now(), step_up_challenge_id = $3
      WHERE id = $1`;
    await expectReject(runtime, approveSql, [ids.deleteB, ids.approver, challenges.deleteWrongAction], /step_up_binding_invalid/);
    await expectReject(runtime, approveSql, [ids.deleteB, ids.approver, challenges.deleteActive], /step_up_binding_invalid/);
    await expectReject(runtime, approveSql, [ids.deleteB, ids.approver, challenges.deleteWrongActor], /step_up_binding_invalid/);
    const approve = await runtime.query(approveSql, [ids.deleteA, ids.approver, challenges.deleteValid]);
    expect(approve.rowCount).toBe(1);
    await expectReject(
      runtime,
      `UPDATE order_delete_requests SET step_up_challenge_id = NULL WHERE id = $1`,
      [ids.deleteA],
      /step_up_binding_immutable/
    );
    await expectReject(
      runtime,
      `UPDATE order_delete_requests SET executed_by_user_id = $2 WHERE id = $1`,
      [ids.deleteA, ids.other],
      /step_up_binding_actor_immutable/
    );
  });

  it('validates direct admin-execution INSERTs (ORDER_DELETE consumed, same actor) and blocks forged inserts', async () => {
    const insertSql = `INSERT INTO order_delete_requests
        (id, order_id, company_id, request_kind, reason, order_status_snapshot, status,
         requested_by_user_id, requested_by_label, decided_by_user_id, decided_by_label, decided_at,
         executed_by_user_id, executed_by_label, executed_at, step_up_challenge_id, privileged_direct)
       VALUES ($1, $2, $3, 'DELETE', 'direct', 'PENDING_CONFIRMATION', 'EXECUTED',
               $4, 'Approver', $4, 'Approver', now(), $4, 'Approver', now(), $5, true)`;
    // Forged: wrong action / unconsumed / wrong actor rows must be rejected before insert.
    await expectReject(runtime, insertSql, [randomUUID(), ids.order, ids.company, ids.approver, challenges.deleteWrongAction], /step_up_binding_invalid/);
    await expectReject(runtime, insertSql, [randomUUID(), ids.order, ids.company, ids.approver, challenges.deleteActive], /step_up_binding_invalid/);
    await expectReject(runtime, insertSql, [randomUUID(), ids.order, ids.company, ids.requester, challenges.deleteValid2], /step_up_binding_invalid/);
    // Legit direct execution: decided_by = executed_by = challenge actor.
    const validId = ids.deleteD;
    const inserted = await runtime.query(insertSql, [validId, ids.order, ids.company, ids.approver, challenges.deleteValid2]);
    expect(inserted.rowCount).toBe(1);
    await expectReject(
      runtime,
      `UPDATE order_delete_requests SET step_up_challenge_id = NULL WHERE id = $1`,
      [validId],
      /step_up_binding_immutable/
    );
  });
});
