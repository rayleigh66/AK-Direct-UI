import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { AuthConfig, AuthContext } from '../auth/types.js';
import { loadAuthUser } from '../auth/authUser.js';
import type { DbPool } from '../db/pool.js';
import { withTransaction } from '../db/transaction.js';
import { HttpError } from '../http/errors.js';
import {
  auditActor,
  auditRequestMeta,
  writeSecurityAudit,
  type SecurityAuditInput,
} from '../security/audit.js';
import { enqueueSecurityOutbox } from '../security/outbox.js';
import { STEP_UP_ACTIONS, buildStepUpTarget } from '../security/stepUp.js';
import { consumeStepUpInTransaction } from '../security/stepUpService.js';
import type { Request } from 'express';

/**
 * P10 RBAC management: role/permission catalog, grants/revokes and direct
 * permission assignments (V1_ARCHITECTURE §3/§4.1/§12.1).
 *
 * Every mutation:
 *  - requires `rbac.manage` (only admin by default; admin-only keys can never
 *    be granted to non-admin subjects/roles);
 *  - consumes a one-time `ACCESS_CHANGE` step-up inside the same transaction
 *    (target = internal_user:<id> or role:<roleId>, params = {changeType,targetId});
 *  - writes `access_change_history`, audit (actor/role/reason/step-up/before/
 *    after), revokes affected users' sessions and enqueues PERMISSION_CHANGED;
 *  - refuses to remove the last active admin (`last_admin_protected`) and
 *    refuses to mutate the `admin` role's permission set.
 */

/** Admin-only permissions (ADR-V1-03 / §3.2). Cannot be granted to non-admins. */
export const ADMIN_ONLY_PERMISSIONS: ReadonlySet<string> = new Set([
  'rbac.manage',
  'security.manage',
  'pricing.exception.approve',
  'finance.refund.approve',
  'finance.reversal.approve',
  'finance.review',
  'finance.bank_accounts.manage',
  'thresholds.finance_security.manage',
  'alerts.manage',
  'ops.backup.manage',
  'ops.maintenance.manage',
  'audit.archive.manage',
  'settings.manage',
  'notifications.config.manage',
  'orders.operate_on_behalf',
  'fulfillment.template.manage',
  'audit.export',
]);

type Meta = ReturnType<typeof auditRequestMeta>;

export interface AccessRoleDto {
  id: string;
  name: string;
  permissions: string[];
}

export interface AccessPermissionDto {
  id: string;
  description: string;
}

export interface AccessHistoryDto {
  id: string;
  subjectType: 'INTERNAL_USER' | 'ROLE';
  subjectId: string;
  changeType: string;
  targetId: string;
  reason: string;
  actorUserId: string;
  actorLabel: string;
  stepUpChallengeId: string;
  createdAt: string;
}

export interface AccessUserDto {
  id: string;
  name: string;
  email: string;
  status: 'active' | 'suspended';
  roles: string[];
  /** Effective permissions = role permissions ∪ direct grants. */
  permissions: string[];
  /** Only directly granted permissions (for RBAC UI revoke). */
  directPermissions: string[];
  mfaEnrolled: boolean;
  mustChangePassword: boolean;
  lastLoginAt: string | null;
  createdAt: string;
}

function requireAdminRole(auth: AuthContext): void {
  if (auth.user.type !== 'internal' || !auth.user.roles.includes('admin')) {
    throw new HttpError(403, 'forbidden', 'Only the highest administrator may manage access.');
  }
}

function metaFields(
  auth: AuthContext,
  meta: Meta
): Pick<
  SecurityAuditInput,
  'actorType' | 'actorId' | 'actorLabel' | 'actorRole' | 'sessionId' | 'requestId' | 'ipHash' | 'userAgentHash'
> {
  return {
    ...auditActor(auth),
    requestId: meta.requestId,
    ipHash: meta.ipHash,
    userAgentHash: meta.userAgentHash,
  };
}

export async function loadAccessUser(
  queryable: Pick<DbPool, 'query'>,
  userId: string
): Promise<AccessUserDto> {
  const userResult = await queryable.query<{
    id: string;
    name: string;
    email: string;
    status: 'active' | 'suspended';
    must_change_password: boolean;
    last_login_at: Date | null;
    created_at: Date;
  }>(
    `SELECT id, name, email, status, must_change_password, last_login_at, created_at
       FROM internal_users WHERE id = $1`,
    [userId]
  );
  const row = userResult.rows[0];
  if (!row) throw new HttpError(404, 'user_not_found', 'Internal user not found.');
  // Sequential queries: this helper runs on a transaction PoolClient, where
  // pipelining multiple client.query() calls concurrently is deprecated.
  const roles = await queryable.query<{ role_id: string }>(
    'SELECT role_id FROM internal_user_roles WHERE internal_user_id = $1 ORDER BY role_id',
    [userId]
  );
  const directPermissions = await queryable.query<{ permission_id: string }>(
    'SELECT permission_id FROM internal_user_permissions WHERE internal_user_id = $1 ORDER BY permission_id',
    [userId]
  );
  const enrolled = await queryable.query(
    `SELECT 1 FROM mfa_enrollments
      WHERE user_type = 'internal' AND internal_user_id = $1 AND status = 'ACTIVE' LIMIT 1`,
    [userId]
  );
  const roleIds = roles.rows.map(r => r.role_id);
  const access = await loadAuthUser(queryable, 'internal', userId);
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    status: row.status,
    roles: roleIds,
    permissions: access?.permissions ?? [],
    directPermissions: directPermissions.rows.map(r => r.permission_id),
    mfaEnrolled: enrolled.rows.length > 0,
    mustChangePassword: row.must_change_password,
    lastLoginAt: row.last_login_at ? new Date(row.last_login_at).toISOString() : null,
    createdAt: new Date(row.created_at).toISOString(),
  };
}

export async function listAccessCatalog(pool: DbPool): Promise<{
  roles: AccessRoleDto[];
  permissions: AccessPermissionDto[];
}> {
  const [roles, rolePermissions, permissions] = await Promise.all([
    pool.query<{ id: string; name: string }>('SELECT id, name FROM roles ORDER BY id'),
    pool.query<{ role_id: string; permission_id: string }>(
      'SELECT role_id, permission_id FROM role_permissions ORDER BY role_id, permission_id'
    ),
    pool.query<{ id: string; description: string }>(
      'SELECT id, description FROM permissions ORDER BY id'
    ),
  ]);
  const byRole = new Map<string, string[]>();
  for (const row of rolePermissions.rows) {
    const list = byRole.get(row.role_id) ?? [];
    list.push(row.permission_id);
    byRole.set(row.role_id, list);
  }
  return {
    roles: roles.rows.map(role => ({
      id: role.id,
      name: role.name,
      permissions: byRole.get(role.id) ?? [],
    })),
    permissions: permissions.rows,
  };
}

export async function listAccessHistory(
  pool: DbPool,
  options: { limit?: number; offset?: number; subjectType?: string; subjectId?: string } = {}
): Promise<AccessHistoryDto[]> {
  const limit = Math.min(200, Math.max(1, Number(options.limit ?? 100) || 100));
  const offset = Math.max(0, Number(options.offset ?? 0) || 0);
  const conditions: string[] = [];
  const params: unknown[] = [];
  if (options.subjectType === 'INTERNAL_USER' || options.subjectType === 'ROLE') {
    params.push(options.subjectType);
    conditions.push(`subject_type = $${params.length}`);
  }
  if (typeof options.subjectId === 'string' && options.subjectId.trim()) {
    params.push(options.subjectId.trim());
    conditions.push(`subject_id = $${params.length}`);
  }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  params.push(limit, offset);
  const result = await pool.query<{
    id: string;
    subject_type: 'INTERNAL_USER' | 'ROLE';
    subject_id: string;
    change_type: string;
    target_id: string;
    reason: string;
    actor_user_id: string;
    actor_label: string;
    step_up_challenge_id: string;
    created_at: Date;
  }>(
    `SELECT id, subject_type, subject_id, change_type, target_id, reason,
            actor_user_id, actor_label, step_up_challenge_id, created_at
       FROM access_change_history ${where}
      ORDER BY created_at DESC, id
      LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params
  );
  return result.rows.map(row => ({
    id: row.id,
    subjectType: row.subject_type,
    subjectId: row.subject_id,
    changeType: row.change_type,
    targetId: row.target_id,
    reason: row.reason,
    actorUserId: row.actor_user_id,
    actorLabel: row.actor_label,
    stepUpChallengeId: row.step_up_challenge_id,
    createdAt: new Date(row.created_at).toISOString(),
  }));
}

async function countOtherActiveAdmins(
  client: PoolClient,
  excludeUserId: string
): Promise<number> {
  const result = await client.query<{ n: number }>(
    `SELECT count(DISTINCT iu.id)::int AS n
       FROM internal_users iu
       JOIN internal_user_roles ur ON ur.internal_user_id = iu.id AND ur.role_id = 'admin'
      WHERE iu.status = 'active' AND iu.id <> $1`,
    [excludeUserId]
  );
  return Number(result.rows[0]?.n ?? 0);
}

async function recordAccessHistory(
  client: PoolClient,
  input: {
    subjectType: 'INTERNAL_USER' | 'ROLE';
    subjectId: string;
    changeType: string;
    targetId: string;
    reason: string;
    actor: AuthContext;
    challengeId: string;
  }
): Promise<string> {
  const id = randomUUID();
  await client.query(
    `INSERT INTO access_change_history
      (id, subject_type, subject_id, change_type, target_id, reason,
       actor_user_id, actor_label, step_up_challenge_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      id,
      input.subjectType,
      input.subjectId,
      input.changeType,
      input.targetId,
      input.reason,
      input.actor.user.id,
      input.actor.user.username,
      input.challengeId,
    ]
  );
  return id;
}

async function revokeAccessSessions(
  client: PoolClient,
  userIds: string[]
): Promise<number> {
  if (userIds.length === 0) return 0;
  const result = await client.query(
    `UPDATE auth_sessions
        SET revoked_at = COALESCE(revoked_at, now()),
            revoked_reason = COALESCE(revoked_reason, 'access_changed')
      WHERE internal_user_id = ANY($1::uuid[]) AND revoked_at IS NULL`,
    [userIds]
  );
  return result.rowCount ?? 0;
}

interface UserChangeContext {
  auth: AuthContext;
  meta: Meta;
  challengeId: string;
  reason: string;
  target: { id: string; name: string; email: string; roles: string[] };
}

async function writeUserAccessAudit(
  client: PoolClient,
  ctx: UserChangeContext,
  options: {
    action: string;
    changeType: string;
    targetId: string;
    before: unknown;
    after: unknown;
    historyId: string;
  }
): Promise<void> {
  await writeSecurityAudit(client, {
    ...metaFields(ctx.auth, ctx.meta),
    action: options.action,
    targetType: 'internal_user',
    targetId: ctx.target.id,
    reason: ctx.reason,
    stepUpChallengeId: ctx.challengeId,
    details: {
      changeType: options.changeType,
      subject: options.targetId,
      historyId: options.historyId,
      targetEmail: ctx.target.email,
    },
    beforeData: options.before,
    afterData: options.after,
  });
}

async function applyRoleGrant(
  client: PoolClient,
  ctx: UserChangeContext,
  roleId: string
): Promise<boolean> {
  const existing = await client.query(
    'SELECT 1 FROM internal_user_roles WHERE internal_user_id = $1 AND role_id = $2',
    [ctx.target.id, roleId]
  );
  if (existing.rowCount) return false;
  await client.query(
    `INSERT INTO internal_user_roles (internal_user_id, role_id, granted_by_user_id, granted_at)
     VALUES ($1, $2, $3, now())`,
    [ctx.target.id, roleId, ctx.auth.user.id]
  );
  const historyId = await recordAccessHistory(client, {
    subjectType: 'INTERNAL_USER',
    subjectId: ctx.target.id,
    changeType: 'ROLE_GRANT',
    targetId: roleId,
    reason: ctx.reason,
    actor: ctx.auth,
    challengeId: ctx.challengeId,
  });
  await writeUserAccessAudit(client, ctx, {
    action: 'ROLE_GRANTED',
    changeType: 'ROLE_GRANT',
    targetId: roleId,
    before: { roles: ctx.target.roles },
    after: { roles: [...ctx.target.roles, roleId].sort() },
    historyId,
  });
  return true;
}

async function applyRoleRevoke(
  client: PoolClient,
  ctx: UserChangeContext,
  roleId: string
): Promise<boolean> {
  const existing = await client.query(
    'SELECT 1 FROM internal_user_roles WHERE internal_user_id = $1 AND role_id = $2',
    [ctx.target.id, roleId]
  );
  if (!existing.rowCount) return false;
  if (roleId === 'admin') {
    if (ctx.target.roles.includes('admin') && (await countOtherActiveAdmins(client, ctx.target.id)) === 0) {
      throw new HttpError(
        409,
        'last_admin_protected',
        'The last active administrator cannot lose the admin role.'
      );
    }
  }
  await client.query(
    'DELETE FROM internal_user_roles WHERE internal_user_id = $1 AND role_id = $2',
    [ctx.target.id, roleId]
  );
  const historyId = await recordAccessHistory(client, {
    subjectType: 'INTERNAL_USER',
    subjectId: ctx.target.id,
    changeType: 'ROLE_REVOKE',
    targetId: roleId,
    reason: ctx.reason,
    actor: ctx.auth,
    challengeId: ctx.challengeId,
  });
  await writeUserAccessAudit(client, ctx, {
    action: 'ROLE_REVOKED',
    changeType: 'ROLE_REVOKE',
    targetId: roleId,
    before: { roles: ctx.target.roles },
    after: { roles: ctx.target.roles.filter(r => r !== roleId) },
    historyId,
  });
  if (roleId === 'admin') {
    // Losing the admin role must not leave admin-only direct permissions behind.
    const direct = await client.query<{ permission_id: string }>(
      'SELECT permission_id FROM internal_user_permissions WHERE internal_user_id = $1',
      [ctx.target.id]
    );
    for (const row of direct.rows) {
      if (!ADMIN_ONLY_PERMISSIONS.has(row.permission_id)) continue;
      await client.query(
        'DELETE FROM internal_user_permissions WHERE internal_user_id = $1 AND permission_id = $2',
        [ctx.target.id, row.permission_id]
      );
      const permissionHistoryId = await recordAccessHistory(client, {
        subjectType: 'INTERNAL_USER',
        subjectId: ctx.target.id,
        changeType: 'PERMISSION_REVOKE',
        targetId: row.permission_id,
        reason: `admin role revoked: ${ctx.reason}`.slice(0, 1000),
        actor: ctx.auth,
        challengeId: ctx.challengeId,
      });
      await writeUserAccessAudit(client, ctx, {
        action: 'PERMISSION_REVOKED',
        changeType: 'PERMISSION_REVOKE',
        targetId: row.permission_id,
        before: { directPermission: row.permission_id },
        after: { directPermission: null },
        historyId: permissionHistoryId,
      });
    }
  }
  return true;
}

async function applyPermissionGrant(
  client: PoolClient,
  ctx: UserChangeContext,
  permissionId: string
): Promise<boolean> {
  const permission = await client.query('SELECT 1 FROM permissions WHERE id = $1', [permissionId]);
  if (!permission.rowCount) throw new HttpError(400, 'invalid_permission', 'Unknown permission.');
  if (ADMIN_ONLY_PERMISSIONS.has(permissionId) && !ctx.target.roles.includes('admin')) {
    throw new HttpError(
      403,
      'admin_only_permission',
      'Administrator-only permissions cannot be granted to a non-administrator.'
    );
  }
  const existing = await client.query(
    'SELECT 1 FROM internal_user_permissions WHERE internal_user_id = $1 AND permission_id = $2',
    [ctx.target.id, permissionId]
  );
  if (existing.rowCount) return false;
  await client.query(
    `INSERT INTO internal_user_permissions (internal_user_id, permission_id, granted_at)
     VALUES ($1, $2, now())`,
    [ctx.target.id, permissionId]
  );
  const historyId = await recordAccessHistory(client, {
    subjectType: 'INTERNAL_USER',
    subjectId: ctx.target.id,
    changeType: 'PERMISSION_GRANT',
    targetId: permissionId,
    reason: ctx.reason,
    actor: ctx.auth,
    challengeId: ctx.challengeId,
  });
  await writeUserAccessAudit(client, ctx, {
    action: 'PERMISSION_GRANTED',
    changeType: 'PERMISSION_GRANT',
    targetId: permissionId,
    before: { directPermission: null },
    after: { directPermission: permissionId },
    historyId,
  });
  return true;
}

async function applyPermissionRevoke(
  client: PoolClient,
  ctx: UserChangeContext,
  permissionId: string
): Promise<boolean> {
  const existing = await client.query(
    'SELECT 1 FROM internal_user_permissions WHERE internal_user_id = $1 AND permission_id = $2',
    [ctx.target.id, permissionId]
  );
  if (!existing.rowCount) return false;
  await client.query(
    'DELETE FROM internal_user_permissions WHERE internal_user_id = $1 AND permission_id = $2',
    [ctx.target.id, permissionId]
  );
  const historyId = await recordAccessHistory(client, {
    subjectType: 'INTERNAL_USER',
    subjectId: ctx.target.id,
    changeType: 'PERMISSION_REVOKE',
    targetId: permissionId,
    reason: ctx.reason,
    actor: ctx.auth,
    challengeId: ctx.challengeId,
  });
  await writeUserAccessAudit(client, ctx, {
    action: 'PERMISSION_REVOKED',
    changeType: 'PERMISSION_REVOKE',
    targetId: permissionId,
    before: { directPermission: permissionId },
    after: { directPermission: null },
    historyId,
  });
  return true;
}

async function finishUserAccessChange(
  client: PoolClient,
  ctx: UserChangeContext,
  changed: boolean,
  summary: string
): Promise<void> {
  if (!changed) return;
  await revokeAccessSessions(client, [ctx.target.id]);
  await enqueueSecurityOutbox(client, {
    eventType: 'PERMISSION_CHANGED',
    aggregateType: 'internal_user',
    aggregateId: ctx.target.id,
    dedupeSeed: `access:${ctx.target.id}:${ctx.challengeId}`,
    data: {
      targetName: ctx.target.name,
      actorName: ctx.auth.user.username,
      changeSummary: summary,
    },
    recipients: {
      internalUserIds: [ctx.target.id],
      permissionKeys: ['rbac.manage'],
      admins: true,
    },
  });
}

async function loadChangeTarget(
  client: PoolClient,
  targetUserId: string
): Promise<{ id: string; name: string; email: string; roles: string[] }> {
  const result = await client.query<{ id: string; name: string; email: string }>(
    'SELECT id, name, email FROM internal_users WHERE id = $1 FOR UPDATE',
    [targetUserId]
  );
  const row = result.rows[0];
  if (!row) throw new HttpError(404, 'user_not_found', 'Internal user not found.');
  const roles = await client.query<{ role_id: string }>(
    'SELECT role_id FROM internal_user_roles WHERE internal_user_id = $1 ORDER BY role_id',
    [targetUserId]
  );
  return { ...row, roles: roles.rows.map(r => r.role_id) };
}

export interface SingleAccessChangeInput {
  roleId?: unknown;
  permissionId?: unknown;
  action?: unknown;
  reason?: unknown;
  stepUpToken?: unknown;
}

function actionValue(value: unknown): 'grant' | 'revoke' {
  if (value !== 'grant' && value !== 'revoke') {
    throw new HttpError(400, 'invalid_request', 'action must be grant or revoke.');
  }
  return value;
}

function reasonValue(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw new HttpError(400, 'invalid_request', 'reason must be a string.');
  const trimmed = value.trim();
  if (trimmed.length > 1000) throw new HttpError(400, 'invalid_request', 'reason is too long.');
  return trimmed;
}

function stepUpValue(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

export async function changeUserRole(
  pool: DbPool,
  auth: AuthContext,
  config: AuthConfig,
  targetUserId: string,
  input: SingleAccessChangeInput,
  req: Request
): Promise<{ user: AccessUserDto; changed: boolean }> {
  requireAdminRole(auth);
  const roleId = typeof input.roleId === 'string' ? input.roleId.trim() : '';
  if (!roleId) throw new HttpError(400, 'invalid_request', 'roleId is required.');
  const action = actionValue(input.action);
  const reason = reasonValue(input.reason);
  const meta = auditRequestMeta(req);
  return withTransaction(pool, async client => {
    const challenge = await consumeStepUpInTransaction(
      client,
      auth,
      config.securityEncryptionKey,
      {
        action: STEP_UP_ACTIONS.ACCESS_CHANGE,
        target: buildStepUpTarget('internal_user', targetUserId),
        params: {
          changeType: action === 'grant' ? 'ROLE_GRANT' : 'ROLE_REVOKE',
          targetId: roleId,
        },
        token: stepUpValue(input.stepUpToken),
      }
    );
    const role = await client.query('SELECT 1 FROM roles WHERE id = $1', [roleId]);
    if (!role.rowCount) throw new HttpError(400, 'invalid_role', 'Unknown role.');
    const target = await loadChangeTarget(client, targetUserId);
    const ctx: UserChangeContext = { auth, meta, challengeId: challenge.challengeId, reason, target };
    const changed =
      action === 'grant'
        ? await applyRoleGrant(client, ctx, roleId)
        : await applyRoleRevoke(client, ctx, roleId);
    await finishUserAccessChange(
      client,
      ctx,
      changed,
      `${action === 'grant' ? 'granted' : 'revoked'} role ${roleId}`
    );
    const user = await loadAccessUser(client, targetUserId);
    return { user, changed };
  });
}

export async function changeUserPermission(
  pool: DbPool,
  auth: AuthContext,
  config: AuthConfig,
  targetUserId: string,
  input: SingleAccessChangeInput,
  req: Request
): Promise<{ user: AccessUserDto; changed: boolean }> {
  requireAdminRole(auth);
  const permissionId = typeof input.permissionId === 'string' ? input.permissionId.trim() : '';
  if (!permissionId) throw new HttpError(400, 'invalid_request', 'permissionId is required.');
  const action = actionValue(input.action);
  const reason = reasonValue(input.reason);
  const meta = auditRequestMeta(req);
  return withTransaction(pool, async client => {
    const challenge = await consumeStepUpInTransaction(
      client,
      auth,
      config.securityEncryptionKey,
      {
        action: STEP_UP_ACTIONS.ACCESS_CHANGE,
        target: buildStepUpTarget('internal_user', targetUserId),
        params: {
          changeType: action === 'grant' ? 'PERMISSION_GRANT' : 'PERMISSION_REVOKE',
          targetId: permissionId,
        },
        token: stepUpValue(input.stepUpToken),
      }
    );
    const target = await loadChangeTarget(client, targetUserId);
    const ctx: UserChangeContext = { auth, meta, challengeId: challenge.challengeId, reason, target };
    const changed =
      action === 'grant'
        ? await applyPermissionGrant(client, ctx, permissionId)
        : await applyPermissionRevoke(client, ctx, permissionId);
    await finishUserAccessChange(
      client,
      ctx,
      changed,
      `${action === 'grant' ? 'granted' : 'revoked'} permission ${permissionId}`
    );
    const user = await loadAccessUser(client, targetUserId);
    return { user, changed };
  });
}

export interface SetAccessInput {
  roles?: unknown;
  permissions?: unknown;
  reason?: unknown;
  stepUpToken?: unknown;
}

function stringList(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) return null;
  return [...new Set(value.map(item => item.trim()).filter(Boolean))].sort();
}

/** PUT /access/users/:id/roles — replace the user's role set atomically. */
export async function setUserRoles(
  pool: DbPool,
  auth: AuthContext,
  config: AuthConfig,
  targetUserId: string,
  input: SetAccessInput,
  req: Request
): Promise<{ user: AccessUserDto; changed: boolean }> {
  requireAdminRole(auth);
  const desired = stringList(input.roles);
  if (!desired || desired.length === 0) {
    throw new HttpError(400, 'invalid_request', 'roles must be a non-empty array of role ids.');
  }
  const reason = reasonValue(input.reason);
  const meta = auditRequestMeta(req);
  return withTransaction(pool, async client => {
    const challenge = await consumeStepUpInTransaction(
      client,
      auth,
      config.securityEncryptionKey,
      {
        action: STEP_UP_ACTIONS.ACCESS_CHANGE,
        target: buildStepUpTarget('internal_user', targetUserId),
        params: { changeType: 'ROLE_SET', targetId: desired.join(',') },
        token: stepUpValue(input.stepUpToken),
      }
    );
    const roles = await client.query<{ id: string }>('SELECT id FROM roles ORDER BY id');
    const known = new Set(roles.rows.map(row => row.id));
    for (const roleId of desired) {
      if (!known.has(roleId)) throw new HttpError(400, 'invalid_role', `Unknown role: ${roleId}`);
    }
    const target = await loadChangeTarget(client, targetUserId);
    const ctx: UserChangeContext = { auth, meta, challengeId: challenge.challengeId, reason, target };
    let changed = false;
    const toAdd = desired.filter(roleId => !target.roles.includes(roleId));
    const toRemove = target.roles.filter(roleId => !desired.includes(roleId));
    for (const roleId of toRemove) {
      if (await applyRoleRevoke(client, ctx, roleId)) changed = true;
    }
    for (const roleId of toAdd) {
      if (await applyRoleGrant(client, ctx, roleId)) changed = true;
    }
    await finishUserAccessChange(
      client,
      ctx,
      changed,
      `roles set to [${desired.join(', ')}]`
    );
    return { user: await loadAccessUser(client, targetUserId), changed };
  });
}

/** PUT /access/users/:id/permissions — replace the user's direct permission set. */
export async function setUserPermissions(
  pool: DbPool,
  auth: AuthContext,
  config: AuthConfig,
  targetUserId: string,
  input: SetAccessInput,
  req: Request
): Promise<{ user: AccessUserDto; changed: boolean }> {
  requireAdminRole(auth);
  const desired = stringList(input.permissions);
  if (!desired) {
    throw new HttpError(400, 'invalid_request', 'permissions must be an array of permission ids.');
  }
  const reason = reasonValue(input.reason);
  const meta = auditRequestMeta(req);
  return withTransaction(pool, async client => {
    const challenge = await consumeStepUpInTransaction(
      client,
      auth,
      config.securityEncryptionKey,
      {
        action: STEP_UP_ACTIONS.ACCESS_CHANGE,
        target: buildStepUpTarget('internal_user', targetUserId),
        params: { changeType: 'PERMISSION_SET', targetId: desired.join(',') },
        token: stepUpValue(input.stepUpToken),
      }
    );
    const permissions = await client.query<{ id: string }>('SELECT id FROM permissions');
    const known = new Set(permissions.rows.map(row => row.id));
    for (const permissionId of desired) {
      if (!known.has(permissionId)) {
        throw new HttpError(400, 'invalid_permission', `Unknown permission: ${permissionId}`);
      }
    }
    const current = await client.query<{ permission_id: string }>(
      'SELECT permission_id FROM internal_user_permissions WHERE internal_user_id = $1 ORDER BY permission_id',
      [targetUserId]
    );
    const currentIds = current.rows.map(row => row.permission_id);
    const target = await loadChangeTarget(client, targetUserId);
    const ctx: UserChangeContext = { auth, meta, challengeId: challenge.challengeId, reason, target };
    let changed = false;
    for (const permissionId of currentIds.filter(id => !desired.includes(id))) {
      if (await applyPermissionRevoke(client, ctx, permissionId)) changed = true;
    }
    for (const permissionId of desired.filter(id => !currentIds.includes(id))) {
      if (await applyPermissionGrant(client, ctx, permissionId)) changed = true;
    }
    await finishUserAccessChange(
      client,
      ctx,
      changed,
      `direct permissions set to [${desired.join(', ') || 'none'}]`
    );
    return { user: await loadAccessUser(client, targetUserId), changed };
  });
}

export interface RolePermissionInput {
  permissionId?: unknown;
  action?: unknown;
  reason?: unknown;
  stepUpToken?: unknown;
}

/** Grant/revoke one permission on a role (`admin` role is immutable). */
export async function changeRolePermission(
  pool: DbPool,
  auth: AuthContext,
  config: AuthConfig,
  roleId: string,
  input: RolePermissionInput,
  req: Request
): Promise<{ role: AccessRoleDto; changed: boolean }> {
  requireAdminRole(auth);
  const permissionId = typeof input.permissionId === 'string' ? input.permissionId.trim() : '';
  if (!permissionId) throw new HttpError(400, 'invalid_request', 'permissionId is required.');
  const action = actionValue(input.action);
  const reason = reasonValue(input.reason);
  const meta = auditRequestMeta(req);
  return withTransaction(pool, async client => {
    const challenge = await consumeStepUpInTransaction(
      client,
      auth,
      config.securityEncryptionKey,
      {
        action: STEP_UP_ACTIONS.ACCESS_CHANGE,
        target: buildStepUpTarget('role', roleId),
        params: {
          changeType:
            action === 'grant' ? 'ROLE_PERMISSION_GRANT' : 'ROLE_PERMISSION_REVOKE',
          targetId: permissionId,
        },
        token: stepUpValue(input.stepUpToken),
      }
    );
    if (roleId === 'admin') {
      throw new HttpError(409, 'admin_role_immutable', 'The admin role permissions are immutable.');
    }
    const role = await client.query<{ id: string; name: string }>(
      // roles are static baseline data; FOR SHARE needs only SELECT and avoids
      // granting the runtime role UPDATE on the roles table.
      'SELECT id, name FROM roles WHERE id = $1 FOR SHARE',
      [roleId]
    );
    if (!role.rows[0]) throw new HttpError(404, 'role_not_found', 'Role not found.');
    const permission = await client.query<{ id: string }>(
      'SELECT id FROM permissions WHERE id = $1',
      [permissionId]
    );
    if (!permission.rows[0]) throw new HttpError(400, 'invalid_permission', 'Unknown permission.');
    if (action === 'grant' && ADMIN_ONLY_PERMISSIONS.has(permissionId)) {
      throw new HttpError(
        403,
        'admin_only_permission',
        'Administrator-only permissions cannot be granted to a non-administrator role.'
      );
    }
    const existing = await client.query(
      'SELECT 1 FROM role_permissions WHERE role_id = $1 AND permission_id = $2',
      [roleId, permissionId]
    );
    const changed = action === 'grant' ? !existing.rowCount : Boolean(existing.rowCount);
    if (changed) {
      if (action === 'grant') {
        await client.query(
          'INSERT INTO role_permissions (role_id, permission_id) VALUES ($1, $2)',
          [roleId, permissionId]
        );
      } else {
        await client.query(
          'DELETE FROM role_permissions WHERE role_id = $1 AND permission_id = $2',
          [roleId, permissionId]
        );
      }
      const changeType =
        action === 'grant' ? 'ROLE_PERMISSION_GRANT' : 'ROLE_PERMISSION_REVOKE';
      const historyId = await recordAccessHistory(client, {
        subjectType: 'ROLE',
        subjectId: roleId,
        changeType,
        targetId: permissionId,
        reason,
        actor: auth,
        challengeId: challenge.challengeId,
      });
      const affected = await client.query<{ internal_user_id: string }>(
        'SELECT internal_user_id FROM internal_user_roles WHERE role_id = $1',
        [roleId]
      );
      const affectedIds = affected.rows.map(row => row.internal_user_id);
      const revokedSessions = await revokeAccessSessions(client, affectedIds);
      await writeSecurityAudit(client, {
        ...metaFields(auth, meta),
        action: action === 'grant' ? 'ROLE_PERMISSION_GRANTED' : 'ROLE_PERMISSION_REVOKED',
        targetType: 'role',
        targetId: roleId,
        reason,
        stepUpChallengeId: challenge.challengeId,
        details: {
          permissionId,
          historyId,
          affectedUsers: affectedIds.length,
          revokedSessions,
        },
        beforeData: { roleId, permissionId, granted: action !== 'grant' },
        afterData: { roleId, permissionId, granted: action === 'grant' },
      });
      await enqueueSecurityOutbox(client, {
        eventType: 'PERMISSION_CHANGED',
        aggregateType: 'role',
        aggregateId: roleId,
        dedupeSeed: `role-access:${roleId}:${challenge.challengeId}`,
        data: {
          targetName: role.rows[0].name,
          actorName: auth.user.username,
          changeSummary: `${action === 'grant' ? 'granted' : 'revoked'} ${permissionId} on role ${roleId}`,
        },
        recipients: {
          internalUserIds: affectedIds,
          permissionKeys: ['rbac.manage'],
          admins: true,
        },
      });
    }
    const catalog = await listAccessCatalog(client as unknown as DbPool);
    const updated = catalog.roles.find(item => item.id === roleId);
    return {
      role: updated ?? { id: roleId, name: role.rows[0].name, permissions: [] },
      changed,
    };
  });
}
