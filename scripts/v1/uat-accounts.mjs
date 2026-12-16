// Local, empty UAT database only. This file is sent to the migration container
// via stdin, outside the API image. Both user records and audit events commit
// together. Never log credentials or real-world actor identities.
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { hashPassword, validatePasswordPolicy } from './apps/api/dist/auth/password.js';
import { writeAudit } from './apps/api/dist/audit/audit.js';

export async function bootstrap({ admin, customer }) {
  const url = new URL(process.env.MIGRATION_DATABASE_URL);
  if (url.hostname !== 'db' || url.port !== '5432' || url.pathname !== '/direct_v1_uat'
      || url.username !== 'direct_uat_owner' || url.search || url.hash) {
    throw new Error('Unexpected UAT database target');
  }
  const client = new pg.Client({ connectionString: url.toString(), connectionTimeoutMillis: 5000 });
  await client.connect();
  try {
    await client.query('BEGIN');
    await client.query('LOCK TABLE internal_users, customer_companies, customer_users IN EXCLUSIVE MODE');
    const check = await client.query(`
      SELECT current_database() = 'direct_v1_uat' AND current_user = 'direct_uat_owner'
        AND NOT EXISTS (SELECT 1 FROM internal_users)
        AND NOT EXISTS (SELECT 1 FROM customer_companies)
        AND NOT EXISTS (SELECT 1 FROM customer_users)
        AND NOT EXISTS (SELECT 1 FROM orders) AS empty_uat`);
    if (!check.rows[0].empty_uat) throw new Error('UAT bootstrap requires an empty UAT');
    for (const { username, password } of [admin, customer]) {
      if (!validatePasswordPolicy(password, username).valid) throw new Error('Password policy failure');
    }
    const adminId = randomUUID();
    const companyId = randomUUID();
    const buyerId = randomUUID();
    const customerCode = 'C' + customer.username.slice(2, -1);
    await client.query(`INSERT INTO internal_users
      (id, name, email, password_hash, must_change_password, status)
      VALUES ($1, 'UAT Admin', $2, $3, true, 'active')`,
      [adminId, admin.username, await hashPassword(admin.password)]);
    await client.query("INSERT INTO internal_user_roles VALUES ($1,'admin')", [adminId]);
    await client.query(`INSERT INTO customer_companies(id, customer_code, short_name, country_alpha3)
      VALUES ($1, $2, 'UAT Sample Company', 'USA')`, [companyId, customerCode]);
    await client.query(`INSERT INTO customer_users
      (id, company_id, username, account_letter, password_hash, must_change_password)
      VALUES ($1, $2, $3, 'A', $4, true)`,
      [buyerId, companyId, customer.username, await hashPassword(customer.password)]);
    await client.query("INSERT INTO brand_grants(company_id, brand_id) VALUES ($1, 'brand-aoking')", [companyId]);
    const actor = { actorType: 'system', actorLabel: 'uat-bootstrap' };
    await writeAudit(client, {
      ...actor, action: 'CREATE_INTERNAL_USER', targetType: 'internal_user',
      targetId: adminId, details: { roles: ['admin'], mustChange: true },
    });
    await writeAudit(client, {
      ...actor, action: 'CREATE_COMPANY', targetType: 'customer_company',
      targetId: companyId, details: { customerCode, brandIds: ['brand-aoking'] },
    });
    await writeAudit(client, {
      ...actor, action: 'CREATE_CUSTOMER_USER', targetType: 'customer_user',
      targetId: buyerId, details: { companyId, accountLetter: 'A', mustChange: true },
    });
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    await client.end();
  }
}
