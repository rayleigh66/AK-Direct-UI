import { randomUUID } from 'node:crypto';
import type { Request } from 'express';
import type { AuthConfig, AuthContext } from '../auth/types.js';
import { generateInitialPassword, hashPassword } from '../auth/password.js';
import type { DbPool } from '../db/pool.js';
import { withTransaction } from '../db/transaction.js';
import { HttpError } from '../http/errors.js';
import { auditActor, auditRequestMeta, writeSecurityAudit } from '../security/audit.js';
import { enqueueSecurityOutbox } from '../security/outbox.js';
import { STEP_UP_ACTIONS, buildStepUpTarget } from '../security/stepUp.js';
import { consumeStepUpInTransaction } from '../security/stepUpService.js';
import { loadAccessUser, type AccessUserDto } from './accessService.js';

/**
 * P10 employee account management (`accounts.manage_sales`).
 *
 * - admin can manage every internal account;
 * - business_admin (manager) may list and manage ONLY salesperson accounts
 *   (role set exactly ['sales']), cannot create admin/business_admin/auditor/
 *   sales_writer, and cannot elevate anyone (role changes go through RBAC);
 * - every mutation consumes an `EMPLOYEE_MANAGE` step-up inside the
 *   transaction; create/update/status/reset are audited; suspension revokes
 *   sessions; the last active admin cannot be suspended.
 */

const ALL_ROLES = ['admin', 'business_admin', 'sales', 'sales_writer', 'auditor'] as const;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface EmployeeDto extends AccessUserDto {
  statusReason?: string | null;
}

function isAdmin(auth: AuthContext): boolean {
  return auth.user.type === 'internal' && auth.user.roles.includes('admin');
}

function canManageTarget(actor: AuthContext, targetRoles: string[]): boolean {
  if (isAdmin(actor)) return true;
  // Managers may only manage plain salesperson accounts.
  return targetRoles.length === 1 && targetRoles[0] === 'sales';
}

function assertCanManageTarget(actor: AuthContext, target: EmployeeDto): void {
  if (!canManageTarget(actor, target.roles)) {
    throw new HttpError(
      403,
      'cannot_escalate',
      'Managers may only manage salesperson accounts; administrator roles cannot be modified here.'
    );
  }
}

async function loadEmployee(pool: Pick<DbPool, 'query'>, userId: string): Promise<EmployeeDto> {
  const dto = await loadAccessUser(pool, userId);
  const reason = await pool.query<{ status_reason: string | null }>(
    'SELECT status_reason FROM internal_users WHERE id = $1',
    [userId]
  );
  return { ...dto, statusReason: reason.rows[0]?.status_reason ?? null };
}

export async function listEmployees(
  pool: DbPool,
  auth: AuthContext
): Promise<EmployeeDto[]> {
  const users = await pool.query<{ id: string }>('SELECT id FROM internal_users ORDER BY created_at ASC');
  const result: EmployeeDto[] = [];
  for (const row of users.rows) {
    const dto = await loadEmployee(pool, row.id);
    if (isAdmin(auth) || canManageTarget(auth, dto.roles)) result.push(dto);
  }
  return result;
}

export async function getEmployee(
  pool: DbPool,
  auth: AuthContext,
  userId: string
): Promise<EmployeeDto> {
  const dto = await loadEmployee(pool, userId);
  if (!isAdmin(auth) && !canManageTarget(auth, dto.roles)) {
    throw new HttpError(403, 'cannot_escalate', 'You may not manage this account.');
  }
  return dto;
}

export interface CreateEmployeeInput {
  name?: unknown;
  email?: unknown;
  role?: unknown;
  reason?: unknown;
  stepUpToken?: unknown;
}

function readName(value: unknown): string {
  if (typeof value !== 'string') throw new HttpError(400, 'invalid_request', 'name is required.');
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 200) {
    throw new HttpError(400, 'invalid_request', 'name must be 1-200 characters.');
  }
  return trimmed;
}

function readEmail(value: unknown): string {
  if (typeof value !== 'string') throw new HttpError(400, 'invalid_request', 'email is required.');
  const email = value.trim().toLowerCase();
  if (!EMAIL_PATTERN.test(email) || email.length > 320) {
    throw new HttpError(400, 'invalid_request', 'A valid email address is required.');
  }
  return email;
}

function readReason(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw new HttpError(400, 'invalid_request', 'reason must be a string.');
  const trimmed = value.trim();
  if (trimmed.length > 500) throw new HttpError(400, 'invalid_request', 'reason is too long.');
  return trimmed;
}

function readStepUp(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

function readRole(value: unknown): string {
  if (typeof value !== 'string' || !(ALL_ROLES as readonly string[]).includes(value.trim())) {
    throw new HttpError(400, 'invalid_role', `role must be one of: ${ALL_ROLES.join(', ')}.`);
  }
  return value.trim();
}

export async function createEmployee(
  pool: DbPool,
  auth: AuthContext,
  config: AuthConfig,
  input: CreateEmployeeInput,
  req: Request
): Promise<{ user: EmployeeDto; temporaryPassword: string }> {
  const name = readName(input.name);
  const email = readEmail(input.email);
  const role = readRole(input.role);
  const reason = readReason(input.reason);
  if (!isAdmin(auth) && role !== 'sales') {
    throw new HttpError(
      403,
      'cannot_escalate',
      'Managers may only create salesperson accounts.'
    );
  }
  const temporaryPassword = generateInitialPassword();
  const passwordHash = await hashPassword(temporaryPassword);
  const meta = auditRequestMeta(req);
  return withTransaction(pool, async client => {
    const challenge = await consumeStepUpInTransaction(
      client,
      auth,
      config.securityEncryptionKey,
      {
        action: STEP_UP_ACTIONS.EMPLOYEE_MANAGE,
        target: buildStepUpTarget('employee', 'new'),
        params: { email, role },
        token: readStepUp(input.stepUpToken),
      }
    );
    const existing = await client.query('SELECT 1 FROM internal_users WHERE email = $1', [email]);
    if (existing.rowCount) {
      throw new HttpError(409, 'duplicate_email', 'An internal account with that email already exists.');
    }
    const id = randomUUID();
    await client.query(
      `INSERT INTO internal_users
        (id, name, email, password_hash, must_change_password, status, mfa_required,
         created_by_user_id, updated_by_user_id, created_at, updated_at)
       VALUES ($1, $2, $3, $4, true, 'active', true, $5, $5, now(), now())`,
      [id, name, email, passwordHash, auth.user.id]
    );
    await client.query(
      `INSERT INTO internal_user_roles (internal_user_id, role_id, granted_by_user_id, granted_at)
       VALUES ($1, $2, $3, now())`,
      [id, role, auth.user.id]
    );
    await writeSecurityAudit(client, {
      ...auditActor(auth),
      action: 'EMPLOYEE_CREATED',
      targetType: 'internal_user',
      targetId: id,
      reason: reason || null,
      stepUpChallengeId: challenge.challengeId,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      userAgentHash: meta.userAgentHash,
      details: { email, role, temporaryPasswordShownOnce: true },
      afterData: { email, role, status: 'active' },
    });
    await enqueueSecurityOutbox(client, {
      eventType: 'PERMISSION_CHANGED',
      aggregateType: 'internal_user',
      aggregateId: id,
      dedupeSeed: `employee-created:${id}:${challenge.challengeId}`,
      data: {
        targetName: name,
        actorName: auth.user.username,
        changeSummary: `created employee account with role ${role}`,
      },
      recipients: {
        internalUserIds: [id],
        permissionKeys: ['rbac.manage'],
        admins: true,
      },
    });
    return {
      user: await loadEmployee(client, id),
      temporaryPassword,
    };
  });
}

export interface UpdateEmployeeInput {
  name?: unknown;
  email?: unknown;
  reason?: unknown;
  stepUpToken?: unknown;
}

export async function updateEmployee(
  pool: DbPool,
  auth: AuthContext,
  config: AuthConfig,
  targetUserId: string,
  input: UpdateEmployeeInput,
  req: Request
): Promise<{ user: EmployeeDto; changed: boolean }> {
  const name = input.name === undefined ? undefined : readName(input.name);
  const email = input.email === undefined ? undefined : readEmail(input.email);
  if (name === undefined && email === undefined) {
    throw new HttpError(400, 'invalid_request', 'Provide name and/or email to update.');
  }
  const reason = readReason(input.reason);
  const meta = auditRequestMeta(req);
  return withTransaction(pool, async client => {
    const challenge = await consumeStepUpInTransaction(
      client,
      auth,
      config.securityEncryptionKey,
      {
        action: STEP_UP_ACTIONS.EMPLOYEE_MANAGE,
        target: buildStepUpTarget('internal_user', targetUserId),
        params: { operation: 'UPDATE' },
        token: readStepUp(input.stepUpToken),
      }
    );
    const target = await client.query<{
      id: string;
      name: string;
      email: string;
      status: string;
    }>('SELECT id, name, email, status FROM internal_users WHERE id = $1 FOR UPDATE', [targetUserId]);
    const current = target.rows[0];
    if (!current) throw new HttpError(404, 'user_not_found', 'Internal user not found.');
    const roles = await client.query<{ role_id: string }>(
      'SELECT role_id FROM internal_user_roles WHERE internal_user_id = $1',
      [targetUserId]
    );
    assertCanManageTarget(auth, { ...(await loadEmployee(client, targetUserId)), roles: roles.rows.map(r => r.role_id) });
    const nextName = name ?? current.name;
    const nextEmail = email ?? current.email;
    if (nextEmail !== current.email) {
      const duplicate = await client.query(
        'SELECT 1 FROM internal_users WHERE email = $1 AND id <> $2',
        [nextEmail, targetUserId]
      );
      if (duplicate.rowCount) {
        throw new HttpError(409, 'duplicate_email', 'An internal account with that email already exists.');
      }
    }
    const changed = nextName !== current.name || nextEmail !== current.email;
    if (changed) {
      await client.query(
        'UPDATE internal_users SET name = $2, email = $3, updated_by_user_id = $4, updated_at = now() WHERE id = $1',
        [targetUserId, nextName, nextEmail, auth.user.id]
      );
      await writeSecurityAudit(client, {
        ...auditActor(auth),
        action: 'EMPLOYEE_UPDATED',
        targetType: 'internal_user',
        targetId: targetUserId,
        reason: reason || null,
        stepUpChallengeId: challenge.challengeId,
        requestId: meta.requestId,
        ipHash: meta.ipHash,
        userAgentHash: meta.userAgentHash,
        beforeData: { name: current.name, email: current.email },
        afterData: { name: nextName, email: nextEmail },
      });
    }
    return { user: await loadEmployee(client, targetUserId), changed };
  });
}

export interface StatusEmployeeInput {
  status?: unknown;
  reason?: unknown;
  stepUpToken?: unknown;
}

export async function setEmployeeStatus(
  pool: DbPool,
  auth: AuthContext,
  config: AuthConfig,
  targetUserId: string,
  input: StatusEmployeeInput,
  req: Request
): Promise<{ user: EmployeeDto; changed: boolean }> {
  if (input.status !== 'active' && input.status !== 'suspended') {
    throw new HttpError(400, 'invalid_status', 'Status must be active or suspended.');
  }
  const status = input.status;
  const reason = readReason(input.reason);
  const meta = auditRequestMeta(req);
  return withTransaction(pool, async client => {
    const challenge = await consumeStepUpInTransaction(
      client,
      auth,
      config.securityEncryptionKey,
      {
        action: STEP_UP_ACTIONS.EMPLOYEE_MANAGE,
        target: buildStepUpTarget('internal_user', targetUserId),
        params: { operation: status === 'suspended' ? 'SUSPEND' : 'RESTORE' },
        token: readStepUp(input.stepUpToken),
      }
    );
    const target = await client.query<{
      id: string;
      name: string;
      email: string;
      status: 'active' | 'suspended';
    }>('SELECT id, name, email, status FROM internal_users WHERE id = $1 FOR UPDATE', [targetUserId]);
    const current = target.rows[0];
    if (!current) throw new HttpError(404, 'user_not_found', 'Internal user not found.');
    const targetDto = await loadEmployee(client, targetUserId);
    assertCanManageTarget(auth, targetDto);
    if (status === 'suspended' && targetUserId === auth.user.id) {
      throw new HttpError(409, 'cannot_modify_self', 'You cannot suspend your own account.');
    }
    if (status === 'suspended' && targetDto.roles.includes('admin')) {
      const others = await client.query<{ n: number }>(
        `SELECT count(DISTINCT iu.id)::int AS n
           FROM internal_users iu
           JOIN internal_user_roles ur ON ur.internal_user_id = iu.id AND ur.role_id = 'admin'
          WHERE iu.status = 'active' AND iu.id <> $1`,
        [targetUserId]
      );
      if (Number(others.rows[0]?.n ?? 0) === 0) {
        throw new HttpError(
          409,
          'last_admin_protected',
          'The last active administrator cannot be suspended.'
        );
      }
    }
    const changed = current.status !== status;
    if (changed) {
      await client.query(
        `UPDATE internal_users
            SET status = $2, status_changed_at = now(), status_changed_by_user_id = $3,
                status_reason = $4, updated_by_user_id = $3, updated_at = now()
          WHERE id = $1`,
        [targetUserId, status, auth.user.id, reason || null]
      );
      if (status === 'suspended') {
        await client.query(
          `UPDATE auth_sessions
              SET revoked_at = COALESCE(revoked_at, now()),
                  revoked_reason = COALESCE(revoked_reason, 'account_suspended')
            WHERE internal_user_id = $1 AND revoked_at IS NULL`,
          [targetUserId]
        );
      }
      await writeSecurityAudit(client, {
        ...auditActor(auth),
        action: status === 'suspended' ? 'EMPLOYEE_SUSPENDED' : 'EMPLOYEE_RESTORED',
        targetType: 'internal_user',
        targetId: targetUserId,
        reason: reason || null,
        stepUpChallengeId: challenge.challengeId,
        requestId: meta.requestId,
        ipHash: meta.ipHash,
        userAgentHash: meta.userAgentHash,
        beforeData: { status: current.status },
        afterData: { status },
      });
      await enqueueSecurityOutbox(client, {
        eventType: 'PERMISSION_CHANGED',
        aggregateType: 'internal_user',
        aggregateId: targetUserId,
        dedupeSeed: `employee-status:${targetUserId}:${challenge.challengeId}`,
        data: {
          targetName: current.name,
          actorName: auth.user.username,
          changeSummary: status === 'suspended' ? 'employee account suspended' : 'employee account restored',
        },
        recipients: {
          internalUserIds: [targetUserId],
          permissionKeys: ['rbac.manage'],
          admins: true,
        },
      });
    }
    return { user: await loadEmployee(client, targetUserId), changed };
  });
}

export interface ResetEmployeePasswordInput {
  reason?: unknown;
  stepUpToken?: unknown;
}

export async function resetEmployeePassword(
  pool: DbPool,
  auth: AuthContext,
  config: AuthConfig,
  targetUserId: string,
  input: ResetEmployeePasswordInput,
  req: Request
): Promise<{ temporaryPassword: string }> {
  const reason = readReason(input.reason);
  const temporaryPassword = generateInitialPassword();
  const passwordHash = await hashPassword(temporaryPassword);
  const meta = auditRequestMeta(req);
  return withTransaction(pool, async client => {
    const challenge = await consumeStepUpInTransaction(
      client,
      auth,
      config.securityEncryptionKey,
      {
        action: STEP_UP_ACTIONS.EMPLOYEE_MANAGE,
        target: buildStepUpTarget('internal_user', targetUserId),
        params: { operation: 'RESET_PASSWORD' },
        token: readStepUp(input.stepUpToken),
      }
    );
    const target = await client.query<{ id: string; email: string; status: string }>(
      'SELECT id, email, status FROM internal_users WHERE id = $1 FOR UPDATE',
      [targetUserId]
    );
    if (!target.rows[0]) throw new HttpError(404, 'user_not_found', 'Internal user not found.');
    const targetDto = await loadEmployee(client, targetUserId);
    assertCanManageTarget(auth, targetDto);
    await client.query(
      `UPDATE internal_users
          SET password_hash = $2, must_change_password = true, password_reminder_dismissed_at = NULL,
              updated_by_user_id = $3, updated_at = now()
        WHERE id = $1`,
      [targetUserId, passwordHash, auth.user.id]
    );
    await client.query(
      `UPDATE auth_sessions
          SET revoked_at = COALESCE(revoked_at, now()),
              revoked_reason = COALESCE(revoked_reason, 'password_reset')
        WHERE internal_user_id = $1 AND revoked_at IS NULL`,
      [targetUserId]
    );
    await writeSecurityAudit(client, {
      ...auditActor(auth),
      action: 'EMPLOYEE_PASSWORD_RESET',
      targetType: 'internal_user',
      targetId: targetUserId,
      reason: reason || null,
      stepUpChallengeId: challenge.challengeId,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      userAgentHash: meta.userAgentHash,
      details: { email: target.rows[0].email, temporaryPasswordShownOnce: true },
    });
    await enqueueSecurityOutbox(client, {
      eventType: 'PERMISSION_CHANGED',
      aggregateType: 'internal_user',
      aggregateId: targetUserId,
      dedupeSeed: `employee-password-reset:${targetUserId}:${challenge.challengeId}`,
      data: {
        targetName: targetDto.name,
        actorName: auth.user.username,
        changeSummary: 'employee password reset and sessions revoked',
      },
      recipients: {
        internalUserIds: [targetUserId],
        permissionKeys: ['rbac.manage'],
        admins: true,
      },
    });
    return { temporaryPassword };
  });
}
