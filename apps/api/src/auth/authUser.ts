import type { DbPool } from '../db/pool.js';
import { loadInternalAccess } from './session.js';
import type { AuthUser } from './types.js';

type Queryable = Pick<DbPool, 'query'>;

/**
 * Loads the canonical AuthUser DTO from the database. Used after MFA
 * enrollment/verification, password changes and access changes so responses
 * always reflect committed server state rather than a stale request snapshot.
 */
export async function loadAuthUser(
  queryable: Queryable,
  type: 'customer' | 'internal',
  userId: string
): Promise<AuthUser | null> {
  if (type === 'customer') {
    const result = await queryable.query<{
      id: string;
      username: string;
      company_id: string;
      preferred_locale: AuthUser['preferredLocale'];
      must_change_password: boolean;
      password_reminder_dismissed_at: Date | null;
      customer_code: string;
      short_name: string;
    }>(
      `SELECT cu.id, cu.username, cu.company_id, cu.preferred_locale,
              cu.must_change_password, cu.password_reminder_dismissed_at,
              c.customer_code, c.short_name
         FROM customer_users cu JOIN customer_companies c ON c.id = cu.company_id
        WHERE cu.id = $1 AND cu.status = 'active' AND c.status = 'active'`,
      [userId]
    );
    const row = result.rows[0];
    if (!row) return null;
    return {
      id: row.id,
      type: 'customer',
      username: row.username,
      displayName: row.username,
      preferredLocale: row.preferred_locale,
      companyId: row.company_id,
      companyCode: row.customer_code,
      companyName: row.short_name,
      roles: ['customer'],
      permissions: ['customer.self'],
      mustChangePassword: row.must_change_password,
      passwordReminderDismissed: row.password_reminder_dismissed_at != null,
    };
  }
  const result = await queryable.query<{
    id: string;
    name: string;
    email: string;
    must_change_password: boolean;
    password_reminder_dismissed_at: Date | null;
  }>(
    `SELECT id, name, email, must_change_password, password_reminder_dismissed_at
       FROM internal_users WHERE id = $1 AND status = 'active'`,
    [userId]
  );
  const row = result.rows[0];
  if (!row) return null;
  const access = await loadInternalAccess(queryable, row.id);
  return {
    id: row.id,
    type: 'internal',
    username: row.email,
    displayName: row.name,
    roles: access.roles,
    permissions: access.permissions,
    mustChangePassword: row.must_change_password,
    passwordReminderDismissed: row.password_reminder_dismissed_at != null,
  };
}
