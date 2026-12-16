import { randomBytes, randomUUID } from 'node:crypto';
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

const ROLE = `sec_lp_${process.pid}`;
const PASSWORD = `LpPass_${randomBytes(18).toString('base64url')}`;
const AUDIT_ID = randomUUID();
let owner: ReturnType<typeof createPool>;
let runtime: ReturnType<typeof createPool>;

async function expectDenied(sql: string): Promise<void> {
  await expect(runtime.query(sql)).rejects.toThrow(/permission denied|must be owner|are not allowed|cannot be run|permission denied for/i);
}

describeDb('runtime database role least privilege (direct SQL negative tests)', () => {
  beforeAll(async () => {
    if (!safeDatabase) return;
    await runMigrations(databaseUrl());
    owner = createPool(databaseUrl());
    await provisionRuntimeRole({ adminDatabaseUrl: databaseUrl(), runtimeUser: ROLE, runtimePassword: PASSWORD });
    const url = new URL(databaseUrl());
    url.username = ROLE;
    url.password = encodeURIComponent(PASSWORD);
    runtime = createPool(url.toString());
  }, 30_000);

  afterAll(async () => {
    if (!safeDatabase) return;
    await owner?.query('DELETE FROM audit_logs WHERE id = $1', [AUDIT_ID]).catch(() => {});
    await runtime?.end().catch(() => {});
    await owner?.query(`DROP OWNED BY "${ROLE}"`).catch(() => {});
    await owner?.query(`DROP ROLE "${ROLE}"`).catch(() => {});
    await owner?.end().catch(() => {});
  }, 30_000);

  it('cannot run DDL or escalate to the owner role', async () => {
    await expectDenied('CREATE TABLE lp_probe (id integer)');
    await expectDenied('ALTER TABLE audit_logs ADD COLUMN lp_probe text');
    await expectDenied('DROP TABLE refund_requests');
    await expectDenied('CREATE SCHEMA lp_probe');
    const ownerRole = new URL(databaseUrl()).username;
    await expectDenied(`SET ROLE "${ownerRole}"`);
    const isSuper = await runtime.query<{ super: boolean; owner: boolean }>(
      `SELECT rolsuper AS super, rolcreatedb AS owner FROM pg_roles WHERE rolname = current_user`
    );
    expect(isSuper.rows[0]).toEqual({ super: false, owner: false });
  });

  it('cannot mutate or delete the audit trail, but can append', async () => {
    await expectDenied(`UPDATE audit_logs SET action = 'TAMPERED' WHERE false`);
    await expectDenied(`DELETE FROM audit_logs WHERE false`);
    await expectDenied('TRUNCATE audit_logs');
    await expectDenied(`UPDATE audit_logs SET details = '{}'::jsonb WHERE id = '${AUDIT_ID}'`);
    const inserted = await runtime.query(
      `INSERT INTO audit_logs (id, actor_type, actor_label, action) VALUES ($1, 'system', 'lp-probe', 'LP_PROBE')`,
      [AUDIT_ID]
    );
    expect(inserted.rowCount).toBe(1);
    const read = await runtime.query('SELECT action FROM audit_logs WHERE id = $1', [AUDIT_ID]);
    expect(read.rows[0].action).toBe('LP_PROBE');
  });

  it('cannot write reserved stock, MFA secrets or financial/immutable identifiers', async () => {
    await expectDenied('UPDATE inventory_balances SET reserved = 1 WHERE false');
    await expectDenied(`UPDATE mfa_enrollments SET secret_ciphertext = 'v1.forged.forged' WHERE false`);
    await expectDenied('UPDATE mfa_enrollments SET secret_key_version = 2 WHERE false');
    await expectDenied('UPDATE refund_requests SET amount_cents = 1 WHERE false');
    await expectDenied('UPDATE finance_reversals SET target_id = target_id WHERE false');
    await expectDenied('UPDATE order_delete_requests SET order_id = order_id WHERE false');
  });

  it('can perform only the granted narrow updates (MFA step, channel ciphertext configured by the API)', async () => {
    // Granted narrow columns are accepted even when no row matches; disallowed
    // columns are rejected at privilege-check time.
    await expect(runtime.query('UPDATE mfa_enrollments SET last_used_step = 1 WHERE false')).resolves.toMatchObject({ rowCount: 0 });
    await expect(
      runtime.query(`UPDATE notification_channels SET credentials_ciphertext = 'v1.x.y' WHERE false`)
    ).resolves.toMatchObject({ rowCount: 0 });
    await expect(
      runtime.query('UPDATE notification_channels SET name = name WHERE false')
    ).resolves.toMatchObject({ rowCount: 0 });
  });

  it('cannot delete business rows (refund/order-delete/plan/reservation/evidence)', async () => {
    await expectDenied('DELETE FROM refund_requests WHERE false');
    await expectDenied('DELETE FROM order_delete_requests WHERE false');
    await expectDenied('DELETE FROM order_plans WHERE false');
    await expectDenied('DELETE FROM order_reservation_ledger WHERE false');
    await expectDenied('DELETE FROM audit_archive_items WHERE false');
    await expectDenied('DELETE FROM order_documents WHERE false');
    await expectDenied('DELETE FROM shipment_dispatch_ledger WHERE false');
  });

  it('retains EXECUTE only on the intended atomic stock functions, with PUBLIC revoked', async () => {
    const fn = await runtime.query<{ reserve: boolean; dispatch: boolean; release: boolean; correction: boolean; pub: boolean }>(
      `SELECT
         has_function_privilege(current_user, 'aoking_reserve_inventory(uuid,uuid,uuid,uuid,integer,bigint,bigint,integer,uuid)', 'EXECUTE') AS reserve,
         has_function_privilege(current_user, 'aoking_dispatch_inventory(uuid,uuid,bigint,integer,uuid)', 'EXECUTE') AS dispatch,
         has_function_privilege(current_user, 'aoking_release_inventory(uuid,uuid,uuid,uuid,uuid,integer,bigint,integer,uuid)', 'EXECUTE') AS release,
         has_function_privilege(current_user, 'aoking_apply_inventory_correction(uuid,uuid)', 'EXECUTE') AS correction,
         has_function_privilege('public', 'aoking_apply_inventory_correction(uuid,uuid)', 'EXECUTE') AS pub`
    );
    expect(fn.rows[0]).toEqual({ reserve: true, dispatch: true, release: true, correction: true, pub: false });
  });
});
