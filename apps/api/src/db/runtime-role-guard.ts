import type { DbPool } from './pool.js';

/**
 * Production runtime-database-role startup assertion (RC hardening, task-31/E).
 *
 * The API must connect as the least-privilege runtime role, never as the
 * migration/owner/superuser account. A misconfigured `DATABASE_URL` would
 * silently grant the API DDL, audit UPDATE/DELETE and reserved-stock writes
 * even though `provision-runtime-role.ts` provisions a safe role. This guard
 * fails closed at API startup when `NODE_ENV === 'production'`:
 *
 *   - current_user must equal session_user (no role switching);
 *   - not superuser / createrole / createdb / bypassrls, not database owner;
 *   - owns no relation or schema in `public`;
 *   - no CREATE privilege on database or `public` schema;
 *   - `audit_logs`: INSERT/SELECT allowed, UPDATE/DELETE/TRUNCATE denied;
 *   - `inventory_balances.reserved`: column UPDATE denied;
 *   - `mfa_enrollments.secret_ciphertext` / `secret_key_version`: column
 *     UPDATE denied (H-1 hardening regression guard).
 *
 * Errors are intentionally generic and contain no DSN, SQL or role details so
 * a failed startup cannot leak configuration to logs/operators beyond the
 * stable message. Non-production environments do not invoke the guard, so
 * development/test harnesses using the owner account are unaffected.
 */

export class RuntimeDbRoleGuardError extends Error {
  constructor() {
    super('Runtime database role verification failed.');
    this.name = 'RuntimeDbRoleGuardError';
  }
}

interface RoleRow {
  current_user: string;
  session_user: string;
  rolsuper: boolean;
  rolcreaterole: boolean;
  rolcreatedb: boolean;
  rolbypassrls: boolean;
  is_db_owner: boolean;
}

interface PrivilegeRow {
  schema_create: boolean;
  db_create: boolean;
  audit_update: boolean;
  audit_delete: boolean;
  audit_truncate: boolean;
  audit_insert: boolean;
  audit_select: boolean;
  reserved_update: boolean;
  mfa_secret_update: boolean;
  mfa_key_version_update: boolean;
}

const CRITICAL_TABLES = [
  'audit_logs',
  'auth_sessions',
  'internal_users',
  'customer_users',
  'inventory_balances',
  'orders',
  'order_confirmations',
  'order_reservation_ledger',
  'step_up_challenges',
  'mfa_enrollments',
  'refund_requests',
  'finance_reversals',
  'order_delete_requests',
] as const;

/**
 * Returns true only when every least-privilege invariant holds for the
 * connection's active role. Exported for tests; production startup uses
 * `assertProductionRuntimeDbRole`, which throws a generic error on any failure.
 */
export async function isProductionRuntimeDbRole(pool: Pick<DbPool, 'query'>): Promise<boolean> {
  const role = await pool.query<RoleRow>(
    `SELECT current_user, session_user,
            r.rolsuper, r.rolcreaterole, r.rolcreatedb, r.rolbypassrls,
            (SELECT d.datdba = r.oid FROM pg_database d WHERE d.datname = current_database()) AS is_db_owner
       FROM pg_roles r
      WHERE r.rolname = current_user`
  );
  const row = role.rows[0];
  if (!row) return false;
  if (row.current_user !== row.session_user) return false;
  if (row.rolsuper || row.rolcreaterole || row.rolcreatedb || row.rolbypassrls || row.is_db_owner) {
    return false;
  }

  const ownedRelations = await pool.query<{ n: number }>(
    `SELECT count(*)::int AS n
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public'
        AND pg_get_userbyid(c.relowner) = current_user`
  );
  if (Number(ownedRelations.rows[0]?.n ?? 0) > 0) return false;

  const ownedSchemas = await pool.query<{ n: number }>(
    `SELECT count(*)::int AS n
       FROM pg_namespace
      WHERE nspname = 'public'
        AND pg_get_userbyid(nspowner) = current_user`
  );
  if (Number(ownedSchemas.rows[0]?.n ?? 0) > 0) return false;

  const privileges = await pool.query<PrivilegeRow>(
    `SELECT
       has_schema_privilege(current_user, 'public', 'CREATE') AS schema_create,
       has_database_privilege(current_user, current_database(), 'CREATE') AS db_create,
       has_table_privilege(current_user, 'public.audit_logs', 'UPDATE') AS audit_update,
       has_table_privilege(current_user, 'public.audit_logs', 'DELETE') AS audit_delete,
       has_table_privilege(current_user, 'public.audit_logs', 'TRUNCATE') AS audit_truncate,
       has_table_privilege(current_user, 'public.audit_logs', 'INSERT') AS audit_insert,
       has_table_privilege(current_user, 'public.audit_logs', 'SELECT') AS audit_select,
       has_column_privilege(current_user, 'public.inventory_balances', 'reserved', 'UPDATE') AS reserved_update,
       has_column_privilege(current_user, 'public.mfa_enrollments', 'secret_ciphertext', 'UPDATE') AS mfa_secret_update,
       has_column_privilege(current_user, 'public.mfa_enrollments', 'secret_key_version', 'UPDATE') AS mfa_key_version_update`
  );
  const p = privileges.rows[0];
  if (!p) return false;
  if (p.schema_create || p.db_create) return false;
  if (p.audit_update || p.audit_delete || p.audit_truncate) return false;
  if (!p.audit_insert || !p.audit_select) return false;
  if (p.reserved_update) return false;
  if (p.mfa_secret_update || p.mfa_key_version_update) return false;

  // Defensive: every critical table must exist and be owned by someone else.
  // (The ownership query above already rejects owning any public relation;
  // this additionally fails closed when migrations were never applied.)
  const missing = await pool.query<{ n: number }>(
    `SELECT count(*)::int AS n
       FROM unnest($1::text[]) AS expected(name)
      WHERE NOT EXISTS (
        SELECT 1 FROM pg_class c
          JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public' AND c.relname = expected.name AND c.relkind IN ('r', 'p')
      )`,
    [CRITICAL_TABLES]
  );
  if (Number(missing.rows[0]?.n ?? 0) > 0) return false;

  return true;
}

/** Throws a generic `RuntimeDbRoleGuardError` unless the connection role is least-privileged. */
export async function assertProductionRuntimeDbRole(pool: Pick<DbPool, 'query'>): Promise<void> {
  let ok = false;
  try {
    ok = await isProductionRuntimeDbRole(pool);
  } catch {
    // Connection failure, missing migrations or any SQL error: fail closed and
    // never surface DSN/SQL details.
    ok = false;
  }
  if (!ok) throw new RuntimeDbRoleGuardError();
}
