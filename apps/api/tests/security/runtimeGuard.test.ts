import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assertSafeTestDatabase } from '../support/testDatabaseSafety.js';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { provisionRuntimeRole } from '../../src/db/provision-runtime-role.js';
import {
  RuntimeDbRoleGuardError,
  assertProductionRuntimeDbRole,
  isProductionRuntimeDbRole,
} from '../../src/db/runtime-role-guard.js';

const safeDatabase = process.env.TEST_DATABASE_URL
  ? assertSafeTestDatabase(process.env.TEST_DATABASE_URL)
  : null;
const describeDb = safeDatabase ? describe : describe.skip;
const databaseUrl = () => safeDatabase!.databaseUrl;

const ROLE = `sec_guard_${process.pid}`;
const PASSWORD = `GuardPass_${randomBytes(18).toString('base64url')}`;

let ownerPool: pg.Pool;
let runtimePool: pg.Pool;

describeDb('production runtime DB role startup guard (isolated DB)', () => {
  beforeAll(async () => {
    if (!safeDatabase) return;
    await runMigrations(databaseUrl());
    await provisionRuntimeRole({ adminDatabaseUrl: databaseUrl(), runtimeUser: ROLE, runtimePassword: PASSWORD });
    ownerPool = createPool(databaseUrl());
    const url = new URL(databaseUrl());
    url.username = ROLE;
    url.password = encodeURIComponent(PASSWORD);
    runtimePool = createPool(url.toString());
  }, 30_000);

  afterAll(async () => {
    if (!safeDatabase) return;
    await runtimePool?.end().catch(() => {});
    await ownerPool?.end().catch(() => {});
    const admin = new pg.Client({ connectionString: databaseUrl() });
    await admin.connect();
    await admin.query(`DROP OWNED BY "${ROLE}"`).catch(() => {});
    await admin.query(`DROP ROLE "${ROLE}"`).catch(() => {});
    await admin.end();
  }, 30_000);

  it('accepts the provisioned least-privilege runtime role', async () => {
    await expect(isProductionRuntimeDbRole(runtimePool)).resolves.toBe(true);
    await expect(assertProductionRuntimeDbRole(runtimePool)).resolves.toBeUndefined();
  });

  it('rejects the owner/superuser role (misconfigured DATABASE_URL) with a generic error', async () => {
    await expect(isProductionRuntimeDbRole(ownerPool)).resolves.toBe(false);
    let caught: unknown;
    try {
      await assertProductionRuntimeDbRole(ownerPool);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(RuntimeDbRoleGuardError);
    const message = (caught as Error).message;
    expect(message).toBe('Runtime database role verification failed.');
    // Must never leak DSN, password, SQL or role details.
    expect(message).not.toContain('postgres://');
    expect(message).not.toContain(PASSWORD);
    expect(message).not.toContain('aoking_test');
    expect(message).not.toContain('SELECT');
    expect(message).not.toContain('permission denied');
  });

  it('fails closed with a generic error when the database is unreachable / query throws', async () => {
    const broken = {
      query: async () => {
        throw new Error(`connect ECONNREFUSED postgres://owner:${PASSWORD}@db:5432/aoking`);
      },
    } as unknown as pg.Pool;
    await expect(assertProductionRuntimeDbRole(broken)).rejects.toThrow(RuntimeDbRoleGuardError);
    try {
      await assertProductionRuntimeDbRole(broken);
    } catch (error) {
      expect((error as Error).message).toBe('Runtime database role verification failed.');
      expect((error as Error).message).not.toContain(PASSWORD);
    }
    await expect(isProductionRuntimeDbRole(broken)).rejects.toThrow();
  });
});
