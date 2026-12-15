import React, { useMemo, useState } from 'react';
import { RefreshCw, ShieldCheck, UserPlus, Users } from 'lucide-react';
import type { AuthUserDto } from '../../../auth/api';
import { useInternalLanguage } from '../../internalLanguage';
import {
  changeUserPermission,
  changeUserRole,
  createAdminEmployee,
  getRbacCatalog,
  listAdminEmployees,
  resetAdminEmployeeMfa,
  resetAdminEmployeePassword,
  setAdminEmployeeStatus,
  updateAdminEmployee,
} from '../../api/v1Ops';
import type { AdminEmployeeDto, RbacCatalogDto } from '../../typesV1Ops';
import { PageHeader } from '../../components/v1Ops/PageHeader';
import { DataTable } from '../../components/v1Ops/DataTable';
import { FilterBar } from '../../components/v1Ops/FilterBar';
import { Modal } from '../../components/v1Ops/Modal';
import { ConfirmDialog } from '../../components/v1Ops/ConfirmDialog';
import { FormField } from '../../components/v1Ops/FormField';
import { StatusBadge, RoleBadge } from '../../components/v1Ops/StatusBadge';
import { EmptyState, ErrorState, InlineAlert, PermissionNotice } from '../../components/v1Ops/states';
import { CredentialDeliveryDialog } from '../../components/v1Ops/CredentialDeliveryDialog';
import { useAsyncData } from '../../components/v1Ops/useAsyncData';
import { useStepUp, isStepUpCancelled } from '../../components/v1Ops/StepUpProvider';
import { errorTechnical, opsErrorMessage } from '../../components/v1Ops/errors';

export interface TeamViewProps {
  user: AuthUserDto;
  onNavigate?: (tab: string) => void;
}

type StatusFilter = 'ALL' | 'active' | 'suspended';

const ROLE_OPTIONS_ADMIN = ['sales', 'business_admin', 'auditor', 'sales_writer', 'admin'];

function formatDateTime(value: string | null | undefined, zh: boolean): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  try {
    return new Intl.DateTimeFormat(zh ? 'zh-CN' : 'en-GB', { dateStyle: 'medium', timeStyle: 'short' }).format(date);
  } catch {
    return value;
  }
}

/**
 * P10 employee accounts & RBAC. Highest administrators manage all accounts and
 * role/permission grants (step-up + reason, sessions revoked, audited);
 * business managers can only create/edit/suspend/restore sales accounts and
 * can never escalate roles or permissions. Temporary passwords are delivered
 * once through CredentialDeliveryDialog.
 */
export const TeamView: React.FC<TeamViewProps> = ({ user, onNavigate }) => {
  const { t: ti, language } = useInternalLanguage();
  const zh = language === 'zh';
  const t = (en: string, cn: string) => ti(en, cn);
  const can = (permission: string) => user.permissions.includes(permission);
  const canManage = can('accounts.manage_sales');
  const canRbac = can('rbac.manage');
  const canSecurity = can('security.manage');
  const isAdmin = user.roles.includes('admin');
  const stepUp = useStepUp();

  const [notice, setNotice] = useState('');
  const [actionError, setActionError] = useState('');
  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('ALL');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [createBusy, setCreateBusy] = useState(false);
  const [createError, setCreateError] = useState('');
  const [createName, setCreateName] = useState('');
  const [createEmail, setCreateEmail] = useState('');
  const [createRole, setCreateRole] = useState('sales');
  const [editName, setEditName] = useState('');
  const [editEmail, setEditEmail] = useState('');
  const [editBusy, setEditBusy] = useState(false);
  const [editError, setEditError] = useState('');
  const [confirmAction, setConfirmAction] = useState<{ kind: 'suspend' | 'restore' | 'reset-password' | 'reset-mfa'; employee: AdminEmployeeDto } | null>(null);
  const [confirmReason, setConfirmReason] = useState('');
  const [confirmError, setConfirmError] = useState('');
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [credential, setCredential] = useState<{ username?: string; password: string; title: string } | null>(null);
  const [roleBusy, setRoleBusy] = useState<string | null>(null);

  const employeesState = useAsyncData<AdminEmployeeDto[]>(() => listAdminEmployees(), [], { enabled: canManage });
  const catalogState = useAsyncData<RbacCatalogDto>(() => getRbacCatalog(), [], { enabled: canRbac && selectedId !== null });
  const employees = employeesState.data ?? [];
  const selected = employees.find(employee => employee.id === selectedId) ?? null;

  const roleOptions = useMemo(() => {
    if (!isAdmin) return ['sales'];
    const fromCatalog = (catalogState.data?.roles ?? []).map(role => role.id).filter(id => id !== 'customer');
    const merged = [...ROLE_OPTIONS_ADMIN.filter(id => fromCatalog.length === 0 || fromCatalog.includes(id)), ...fromCatalog.filter(id => !ROLE_OPTIONS_ADMIN.includes(id))];
    return merged.length ? merged : ROLE_OPTIONS_ADMIN;
  }, [isAdmin, catalogState.data]);

  const roleName = (roleId: string) => {
    const found = catalogState.data?.roles.find(role => role.id === roleId);
    return found?.name ?? roleId;
  };

  const filtered = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return employees.filter(employee => {
      if (roleFilter !== 'ALL' && !employee.roles.includes(roleFilter)) return false;
      if (statusFilter !== 'ALL' && employee.status !== statusFilter) return false;
      if (!needle) return true;
      return (
        employee.name.toLowerCase().includes(needle) ||
        employee.email.toLowerCase().includes(needle) ||
        employee.roles.some(role => role.toLowerCase().includes(needle))
      );
    });
  }, [employees, search, roleFilter, statusFilter]);

  const openManage = (employee: AdminEmployeeDto) => {
    setSelectedId(employee.id);
    setEditName(employee.name);
    setEditEmail(employee.email);
    setEditError('');
    setActionError('');
    setNotice('');
  };

  const closeManage = () => {
    if (editBusy || confirmBusy || roleBusy) return;
    setSelectedId(null);
    setEditError('');
  };

  const replaceEmployee = (updated: AdminEmployeeDto) => {
    employeesState.setData(current =>
      current ? current.map(item => (item.id === updated.id ? { ...item, ...updated } : item)) : current
    );
  };

  const runAction = async (label: string, fn: () => Promise<void>) => {
    setActionError('');
    setNotice('');
    try {
      await fn();
      setNotice(label);
    } catch (err) {
      setActionError(opsErrorMessage(err, ti));
    }
  };

  const submitCreate = async (event: React.FormEvent) => {
    event.preventDefault();
    if (createBusy) return;
    const name = createName.trim();
    const email = createEmail.trim().toLowerCase();
    const role = isAdmin ? createRole : 'sales';
    if (!name || !email) {
      setCreateError(t('Enter the employee name and work email.', '请输入员工姓名与工作邮箱。'));
      return;
    }
    setCreateError('');
    setCreateBusy(true);
    try {
      const result = await stepUp.run({
        action: 'EMPLOYEE_MANAGE',
        target: 'employee:new',
        params: { email, role },
        meta: {
          actionLabel: t('Create employee account', '创建员工账户'),
          targetLabel: `${name} · ${email}`,
          summary: t(
            `A new ${role} account is created with a one-time initial password. The employee must change it at first sign-in and bind two-step verification.`,
            `将创建新的 ${role} 账户并生成一次性初始密码。员工首次登录须修改密码并绑定两步验证。`
          ),
          reasonRequired: false,
        },
        execute: async ({ stepUpToken }) => createAdminEmployee({ name, email, role }, stepUpToken),
      });
      setCreateOpen(false);
      setCreateName('');
      setCreateEmail('');
      setCreateRole('sales');
      employeesState.reload();
      if (result.temporaryPassword) {
        setCredential({
          username: email,
          password: result.temporaryPassword,
          title: t('Employee account created — one-time password', '员工账户已创建 — 一次性初始密码'),
        });
      }
      setNotice(t('Employee account created.', '员工账户已创建。'));
    } catch (err) {
      if (isStepUpCancelled(err)) return;
      setCreateError(opsErrorMessage(err, ti));
    } finally {
      setCreateBusy(false);
    }
  };

  const submitEdit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!selected || editBusy) return;
    const name = editName.trim();
    const email = editEmail.trim().toLowerCase();
    if (!name || !email) {
      setEditError(t('Enter the employee name and work email.', '请输入员工姓名与工作邮箱。'));
      return;
    }
    setEditError('');
    setEditBusy(true);
    try {
      const result = await stepUp.run({
        action: 'EMPLOYEE_MANAGE',
        target: `internal_user:${selected.id}`,
        params: { operation: 'UPDATE' },
        meta: {
          actionLabel: t('Update employee profile', '更新员工资料'),
          targetLabel: `${selected.name} (${selected.email})`,
          summary: t('Updates the display name and/or work email. Sign-in identity changes to the new email.', '更新显示姓名和/或工作邮箱；登录身份将改为新邮箱。'),
          reasonRequired: false,
        },
        execute: async ({ stepUpToken }) => updateAdminEmployee(selected.id, { name, email }, stepUpToken),
      });
      replaceEmployee(result.user);
      setNotice(t('Employee profile updated.', '员工资料已更新。'));
      setActionError('');
    } catch (err) {
      if (isStepUpCancelled(err)) return;
      setEditError(opsErrorMessage(err, ti));
    } finally {
      setEditBusy(false);
    }
  };

  const runConfirmAction = async () => {
    if (!confirmAction || confirmBusy) return;
    const { kind, employee } = confirmAction;
    const reason = confirmReason.trim();
    if (!reason) {
      setConfirmError(t('Enter a reason for this action.', '请输入操作原因。'));
      return;
    }
    setConfirmError('');
    setConfirmBusy(true);
    const action = kind === 'reset-mfa' ? 'MFA_RESET' : 'EMPLOYEE_MANAGE';
    const params =
      kind === 'suspend'
        ? { operation: 'SUSPEND' }
        : kind === 'restore'
          ? { operation: 'RESTORE' }
          : kind === 'reset-password'
            ? { operation: 'RESET_PASSWORD' }
            : { operation: 'MFA_RESET' };
    const metaLabel =
      kind === 'suspend'
        ? t('Suspend employee account', '停用员工账户')
        : kind === 'restore'
          ? t('Restore employee account', '恢复员工账户')
          : kind === 'reset-password'
            ? t('Reset employee password', '重置员工密码')
            : t('Reset two-step verification', '重置两步验证');
    const summary =
      kind === 'suspend'
        ? t('The account is suspended, all its sessions are revoked and sign-in is blocked until restored.', '账户将被停用，全部会话撤销，恢复前无法登录。')
        : kind === 'restore'
          ? t('The account is restored. Old sessions are not revived; the employee must sign in again.', '账户恢复启用。旧会话不会复活，员工需重新登录。')
          : kind === 'reset-password'
            ? t('A new one-time password is generated and shown once; all sessions are revoked.', '将生成一次性新密码并仅显示一次；全部会话被撤销。')
            : t('The old enrollment and recovery codes are revoked, all sessions are signed out, and the employee must rebind at next sign-in.', '旧绑定与恢复码失效，全部会话撤销，员工下次登录需重新绑定。');
    try {
      const result = await stepUp.run({
        action,
        target: `internal_user:${employee.id}`,
        params,
        initialReason: reason,
        meta: {
          actionLabel: metaLabel,
          targetLabel: `${employee.name} (${employee.email})`,
          summary,
          reasonRequired: true,
          reasonLabel: t('Reason (recorded in the audit log)', '原因（写入审计日志）'),
          riskNote: t('The employee is notified and the action is audited.', '将通知该员工并记录审计日志。'),
        },
        execute: async ({ stepUpToken, reason: stepUpReason }) => {
          const effectiveReason = stepUpReason || reason;
          if (kind === 'suspend') return setAdminEmployeeStatus(employee.id, { status: 'suspended', reason: effectiveReason }, stepUpToken);
          if (kind === 'restore') return setAdminEmployeeStatus(employee.id, { status: 'active', reason: effectiveReason }, stepUpToken);
          if (kind === 'reset-password') return resetAdminEmployeePassword(employee.id, { reason: effectiveReason }, stepUpToken);
          return resetAdminEmployeeMfa(employee.id, { reason: effectiveReason }, stepUpToken);
        },
      });
      setConfirmAction(null);
      setConfirmReason('');
      employeesState.reload();
      if (kind === 'reset-password' && result && 'temporaryPassword' in result && result.temporaryPassword) {
        setCredential({
          username: employee.email,
          password: result.temporaryPassword,
          title: t('Password reset — one-time password', '密码已重置 — 一次性临时密码'),
        });
      }
      setNotice(`${metaLabel} — ${t('done.', '已完成。')}`);
    } catch (err) {
      if (isStepUpCancelled(err)) return;
      setConfirmError(opsErrorMessage(err, ti));
    } finally {
      setConfirmBusy(false);
    }
  };

  const assignRole = async (roleId: string, action: 'grant' | 'revoke') => {
    if (!selected || roleBusy) return;
    setActionError('');
    setNotice('');
    setRoleBusy(`${action}:${roleId}`);
    try {
      const result = await stepUp.run({
        action: 'RBAC_MANAGE',
        target: `internal_user:${selected.id}`,
        params: { changeType: action === 'grant' ? 'ROLE_GRANT' : 'ROLE_REVOKE', targetId: roleId },
        meta: {
          actionLabel: action === 'grant' ? t('Grant role', '授予角色') : t('Revoke role', '撤销角色'),
          targetLabel: `${selected.name} · ${roleName(roleId)}`,
          summary: t(
            'The role change takes effect immediately and revokes all sessions of this user. The user and highest administrators are notified.',
            '角色变更立即生效，并撤销该用户的全部会话；将通知本人与最高管理员。'
          ),
          reasonRequired: true,
          reasonLabel: t('Reason (recorded in the access-change history)', '原因（写入权限变更历史）'),
        },
        execute: async ({ stepUpToken, reason }) => changeUserRole(selected.id, { roleId, action, reason }, stepUpToken),
      });
      if (result.user) replaceEmployee(result.user);
      employeesState.reload();
      setNotice(t('Role updated. The user must sign in again.', '角色已更新，该用户需重新登录。'));
    } catch (err) {
      if (isStepUpCancelled(err)) return;
      setActionError(opsErrorMessage(err, ti));
    } finally {
      setRoleBusy(null);
    }
  };

  const changePermission = async (permissionId: string, action: 'grant' | 'revoke') => {
    if (!selected || roleBusy) return;
    setActionError('');
    setNotice('');
    setRoleBusy(`${action}:${permissionId}`);
    try {
      const result = await stepUp.run({
        action: 'RBAC_MANAGE',
        target: `internal_user:${selected.id}`,
        params: { changeType: action === 'grant' ? 'PERMISSION_GRANT' : 'PERMISSION_REVOKE', targetId: permissionId },
        meta: {
          actionLabel: action === 'grant' ? t('Grant permission', '授予权限') : t('Revoke permission', '撤销权限'),
          targetLabel: `${selected.name} · ${permissionId}`,
          summary: t(
            'Direct permission changes take effect immediately and revoke all sessions of this user. Admin-only permissions cannot be granted to non-admin accounts.',
            '直接权限变更立即生效，并撤销该用户全部会话。仅最高管理员可持有的权限不能授予非最高管理员账户。'
          ),
          reasonRequired: true,
          reasonLabel: t('Reason (recorded in the access-change history)', '原因（写入权限变更历史）'),
        },
        execute: async ({ stepUpToken, reason }) => changeUserPermission(selected.id, { permissionId, action, reason }, stepUpToken),
      });
      if (result.user) replaceEmployee(result.user);
      employeesState.reload();
      setNotice(t('Permission updated. The user must sign in again.', '权限已更新，该用户需重新登录。'));
    } catch (err) {
      if (isStepUpCancelled(err)) return;
      setActionError(opsErrorMessage(err, ti));
    } finally {
      setRoleBusy(null);
    }
  };

  const directPermissions = useMemo(() => {
    if (!selected) return [] as string[];
    if (Array.isArray(selected.directPermissions)) return selected.directPermissions;
    // Fallback: derive direct grants from effective permissions minus role permissions.
    const rolePermissions = new Set<string>();
    for (const role of catalogState.data?.roles ?? []) {
      if (selected.roles.includes(role.id)) role.permissions.forEach(permission => rolePermissions.add(permission));
    }
    return (selected.permissions ?? []).filter(permission => !rolePermissions.has(permission));
  }, [selected, catalogState.data]);

  if (!canManage && !canRbac) {
    return (
      <PermissionNotice
        required="accounts.manage_sales"
        testId="team-permission-notice"
        message={t(
          'Employee account management requires accounts.manage_sales. Business managers can only manage sales accounts; role and permission changes require rbac.manage (highest administrator).',
          '管理员工账户需要 accounts.manage_sales 权限。业务经理只能管理业务员账户；角色与权限变更需要 rbac.manage（最高管理员）。'
        )}
      />
    );
  }

  const manageable = (employee: AdminEmployeeDto) =>
    canManage && (isAdmin || employee.roles.includes('sales'));

  return (
    <div data-testid="team-view" className="space-y-4">
      <PageHeader
        title={t('Team & permissions', '员工与权限')}
        eyebrow={t('Access governance', '权限治理')}
        description={t(
          'Highest administrators manage all internal accounts, roles and direct permissions. Business managers can only create, edit, suspend or restore sales accounts and cannot grant roles or permissions. Every access change requires re-authentication, revokes the affected sessions and is audited.',
          '最高管理员管理全部内部账户、角色与直接权限。业务经理只能创建、编辑、停用或恢复业务员账户，不能授予角色或权限。每次权限变更都需要再次认证、撤销目标会话并记录审计。'
        )}
        actions={
          <>
            <button
              type="button"
              onClick={employeesState.reload}
              disabled={employeesState.loading}
              data-testid="team-refresh"
              className="fo-btn inline-flex min-h-[42px] items-center gap-1.5 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${employeesState.loading ? 'animate-spin motion-reduce:animate-none' : ''}`} aria-hidden="true" />
              {t('Refresh', '刷新')}
            </button>
            {canManage && (
              <button
                type="button"
                onClick={() => {
                  setCreateOpen(true);
                  setCreateError('');
                  setCreateName('');
                  setCreateEmail('');
                  setCreateRole(isAdmin ? 'sales' : 'sales');
                }}
                data-testid="team-create"
                className="fo-btn fo-btn-primary inline-flex min-h-[42px] items-center gap-1.5"
              >
                <UserPlus className="h-4 w-4" aria-hidden="true" />
                {t('New employee', '新建员工')}
              </button>
            )}
          </>
        }
      />

      {notice && (
        <InlineAlert tone="success" live="polite" testId="team-notice">
          {notice}
        </InlineAlert>
      )}
      {actionError && (
        <InlineAlert tone="danger" live="assertive" testId="team-error">
          {actionError}
        </InlineAlert>
      )}

      <FilterBar
        testId="team-filter"
        search={{
          value: search,
          onChange: setSearch,
          placeholder: t('Search name, email or role', '搜索姓名、邮箱或角色'),
          ariaLabel: t('Search employees', '搜索员工'),
          testId: 'team-search',
        }}
        filters={
          <>
            <label className="block text-[11px] font-semibold text-[var(--muted)]">
              {t('Role', '角色')}
              <select
                value={roleFilter}
                onChange={event => setRoleFilter(event.target.value)}
                data-testid="team-role-filter"
                className="fo-input mt-1 !w-auto min-w-[120px]"
              >
                <option value="ALL">{t('All roles', '全部角色')}</option>
                {['sales', 'business_admin', 'admin', 'auditor', 'sales_writer'].map(role => (
                  <option key={role} value={role}>
                    {role}
                  </option>
                ))}
              </select>
            </label>
            <label className="block text-[11px] font-semibold text-[var(--muted)]">
              {t('Status', '状态')}
              <select
                value={statusFilter}
                onChange={event => setStatusFilter(event.target.value as StatusFilter)}
                data-testid="team-status-filter"
                className="fo-input mt-1 !w-auto min-w-[120px]"
              >
                <option value="ALL">{t('All statuses', '全部状态')}</option>
                <option value="active">{t('Active', '启用')}</option>
                <option value="suspended">{t('Suspended', '已停用')}</option>
              </select>
            </label>
          </>
        }
        active={[
          ...(roleFilter !== 'ALL' ? [{ key: 'role', label: `${t('Role', '角色')}: ${roleFilter}`, onRemove: () => setRoleFilter('ALL') }] : []),
          ...(statusFilter !== 'ALL' ? [{ key: 'status', label: `${t('Status', '状态')}: ${statusFilter}`, onRemove: () => setStatusFilter('ALL') }] : []),
        ]}
        onClear={() => {
          setRoleFilter('ALL');
          setStatusFilter('ALL');
          setSearch('');
        }}
        resultCount={{ visible: filtered.length, total: employees.length, label: (visible, total) => (zh ? `显示 ${visible} / ${total}` : `${visible} of ${total}`) }}
      />

      {!isAdmin && (
        <InlineAlert tone="info" testId="team-manager-scope">
          {t(
            'Manager view: you can only manage sales accounts. Roles, permissions and two-step verification resets are restricted to the highest administrator.',
            '经理视图：你只能管理业务员账户。角色、权限与两步验证重置仅最高管理员可操作。'
          )}
        </InlineAlert>
      )}

      {employeesState.error ? (
        <ErrorState
          message={opsErrorMessage(employeesState.error, ti)}
          technicalDetail={errorTechnical(employeesState.error)}
          onRetry={employeesState.reload}
          testId="team-error-state"
        />
      ) : (
        <DataTable<AdminEmployeeDto>
          testId="team-table"
          caption={t('Employee accounts', '员工账户')}
          loading={employeesState.loading && employees.length === 0}
          columns={[
            {
              key: 'employee',
              header: t('Employee', '员工'),
              render: employee => (
                <div className="min-w-0">
                  <div className="truncate font-semibold">{employee.name}</div>
                  <div className="truncate font-mono text-[10px] text-[var(--muted)]">{employee.email}</div>
                </div>
              ),
            },
            {
              key: 'roles',
              header: t('Roles', '角色'),
              render: employee => (
                <div className="flex flex-wrap gap-1">
                  {employee.roles.map(role => (
                    <RoleBadge key={role} role={role} />
                  ))}
                </div>
              ),
            },
            {
              key: 'status',
              header: t('Status', '状态'),
              render: employee => (
                <div className="space-y-1">
                  <StatusBadge value={employee.status} />
                  {employee.mustChangePassword && (
                    <div>
                      <StatusBadge value="mandatory" label={t('Initial password', '初始密码')} tone="warning" />
                    </div>
                  )}
                </div>
              ),
            },
            {
              key: 'mfa',
              header: t('2FA', '两步验证'),
              render: employee => (
                <StatusBadge
                  value={employee.mfaEnrolled ? 'enrolled' : 'enrollment_required'}
                  label={employee.mfaEnrolled ? t('Enabled', '已启用') : t('Not bound', '未绑定')}
                  tone={employee.mfaEnrolled ? 'success' : 'warning'}
                />
              ),
            },
            {
              key: 'lastLogin',
              header: t('Last login', '最近登录'),
              hideOnMobile: true,
              render: employee => <span className="text-[11px]">{formatDateTime(employee.lastLoginAt, zh)}</span>,
            },
            {
              key: 'actions',
              header: '',
              align: 'right',
              render: employee => (
                <button
                  type="button"
                  onClick={() => openManage(employee)}
                  disabled={!manageable(employee)}
                  data-testid={`team-manage-${employee.id}`}
                  className="fo-btn min-h-[36px] !px-3 !text-[11px] disabled:opacity-40"
                >
                  {t('Manage', '管理')}
                </button>
              ),
            },
          ]}
          rows={filtered}
          rowKey={employee => employee.id}
          rowTestId={employee => `team-row-${employee.id}`}
          empty={
            <EmptyState
              icon={<Users className="h-5 w-5" />}
              title={search || roleFilter !== 'ALL' || statusFilter !== 'ALL' ? t('No matching employees', '没有匹配的员工') : t('No employee accounts yet', '暂无员工账户')}
              description={
                search || roleFilter !== 'ALL' || statusFilter !== 'ALL'
                  ? t('Clear the filters to see all accounts.', '清除筛选可查看全部账户。')
                  : canManage
                    ? t('Create the first sales or manager account. Initial passwords are shown once.', '请创建第一个业务员或经理账户；初始密码仅显示一次。')
                    : undefined
              }
              action={
                canManage && !search && roleFilter === 'ALL' && statusFilter === 'ALL'
                  ? { label: t('New employee', '新建员工'), onClick: () => setCreateOpen(true), testId: 'team-empty-create' }
                  : undefined
              }
            />
          }
        />
      )}

      {/* Create employee modal */}
      <Modal
        open={createOpen}
        onClose={() => {
          if (!createBusy) setCreateOpen(false);
        }}
        title={t('New employee', '新建员工')}
        description={
          isAdmin
            ? t('Create an internal account. You will re-authenticate; the initial password is shown once after creation.', '创建内部账户。需再次认证；初始密码仅在创建后显示一次。')
            : t('Managers can create sales accounts only. The initial password is shown once after creation.', '业务经理只能创建业务员账户；初始密码仅在创建后显示一次。')
        }
        size="md"
        busy={createBusy}
        testId="team-create-modal"
        footer={
          <>
            <button type="button" onClick={() => setCreateOpen(false)} disabled={createBusy} className="fo-btn min-h-[42px] disabled:opacity-50">
              {t('Cancel', '取消')}
            </button>
            <button type="submit" form="team-create-form" disabled={createBusy} data-testid="team-create-submit" className="fo-btn fo-btn-primary min-h-[42px] disabled:opacity-50">
              {createBusy ? t('Saving…', '保存中…') : t('Create and re-authenticate', '创建并再次认证')}
            </button>
          </>
        }
      >
        <form id="team-create-form" onSubmit={submitCreate} className="space-y-3" noValidate>
          <FormField id="team-create-name" label={t('Name', '姓名')} required>
            <input id="team-create-name" value={createName} onChange={event => setCreateName(event.target.value)} data-testid="team-create-name" className="fo-input" autoComplete="off" />
          </FormField>
          <FormField id="team-create-email" label={t('Work email', '工作邮箱')} required hint={t('Used to sign in and for notifications.', '用于登录与接收通知。')}>
            <input id="team-create-email" type="email" value={createEmail} onChange={event => setCreateEmail(event.target.value)} data-testid="team-create-email" className="fo-input font-mono" autoComplete="off" />
          </FormField>
          <FormField id="team-create-role" label={t('Role', '角色')} required hint={isAdmin ? t('Admin-only permissions are never granted implicitly.', '仅最高管理员可持有的权限不会被隐式授予。') : t('Managers can only create sales accounts.', '业务经理只能创建业务员账户。')}>
            <select id="team-create-role" value={isAdmin ? createRole : 'sales'} onChange={event => setCreateRole(event.target.value)} disabled={!isAdmin} data-testid="team-create-role" className="fo-input">
              {(isAdmin ? roleOptions : ['sales']).map(role => (
                <option key={role} value={role}>
                  {role}
                </option>
              ))}
            </select>
          </FormField>
          {createError && (
            <InlineAlert tone="danger" live="assertive" testId="team-create-error">
              {createError}
            </InlineAlert>
          )}
        </form>
      </Modal>

      {/* Manage employee modal */}
      <Modal
        open={selected !== null}
        onClose={closeManage}
        title={selected ? t(`Manage — ${selected.name}`, `管理 — ${selected.name}`) : t('Manage employee', '管理员工')}
        description={selected ? `${selected.email} · ${selected.roles.join(', ')}` : undefined}
        size="lg"
        busy={editBusy || confirmBusy || roleBusy !== null}
        testId="team-manage-modal"
      >
        {selected && (
          <div className="space-y-4" data-testid="team-manage-body">
            {!manageable(selected) && (
              <InlineAlert tone="warning" testId="team-manage-restricted">
                {t('This account is outside your management scope. Only the highest administrator can manage managers, administrators and technical roles.', '该账户超出你的管理范围。经理、最高管理员与技术角色仅最高管理员可管理。')}
              </InlineAlert>
            )}
            {selected.status === 'suspended' && (
              <InlineAlert tone="warning" testId="team-manage-suspended">
                {t('This account is suspended. All sessions are revoked and sign-in is blocked.', '该账户已停用：全部会话已撤销，无法登录。')}
              </InlineAlert>
            )}

            <section className="space-y-2">
              <h3 className="text-xs font-bold">{t('Profile', '基本资料')}</h3>
              <form onSubmit={submitEdit} className="grid gap-2 sm:grid-cols-2">
                <FormField id="team-edit-name" label={t('Name', '姓名')}>
                  <input id="team-edit-name" value={editName} onChange={event => setEditName(event.target.value)} disabled={!manageable(selected) || editBusy} data-testid="team-edit-name" className="fo-input" />
                </FormField>
                <FormField id="team-edit-email" label={t('Work email', '工作邮箱')}>
                  <input id="team-edit-email" type="email" value={editEmail} onChange={event => setEditEmail(event.target.value)} disabled={!manageable(selected) || editBusy} data-testid="team-edit-email" className="fo-input font-mono" />
                </FormField>
                {editError && (
                  <div className="sm:col-span-2">
                    <InlineAlert tone="danger" live="assertive" testId="team-edit-error">{editError}</InlineAlert>
                  </div>
                )}
                <div className="sm:col-span-2">
                  <button type="submit" disabled={!manageable(selected) || editBusy} data-testid="team-edit-save" className="fo-btn fo-btn-dark min-h-[40px] disabled:opacity-40">
                    {editBusy ? t('Saving…', '保存中…') : t('Save profile (re-authenticate)', '保存资料（需再次认证）')}
                  </button>
                </div>
              </form>
            </section>

            <section className="space-y-2">
              <h3 className="text-xs font-bold">{t('Account controls', '账户控制')}</h3>
              <div className="flex flex-wrap gap-2">
                {selected.status === 'active' ? (
                  <button
                    type="button"
                    disabled={!manageable(selected) || confirmBusy}
                    onClick={() => {
                      setConfirmReason('');
                      setConfirmError('');
                      setConfirmAction({ kind: 'suspend', employee: selected });
                    }}
                    data-testid="team-action-suspend"
                    className="fo-btn min-h-[40px] !border-rose-300 !text-rose-800 disabled:opacity-40"
                  >
                    {t('Suspend account', '停用账户')}
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={!manageable(selected) || confirmBusy}
                    onClick={() => {
                      setConfirmReason('');
                      setConfirmError('');
                      setConfirmAction({ kind: 'restore', employee: selected });
                    }}
                    data-testid="team-action-restore"
                    className="fo-btn min-h-[40px] disabled:opacity-40"
                  >
                    {t('Restore account', '恢复账户')}
                  </button>
                )}
                <button
                  type="button"
                  disabled={!manageable(selected) || confirmBusy}
                  onClick={() => {
                    setConfirmReason('');
                    setConfirmError('');
                    setConfirmAction({ kind: 'reset-password', employee: selected });
                  }}
                  data-testid="team-action-reset-password"
                  className="fo-btn min-h-[40px] disabled:opacity-40"
                >
                  {t('Reset password', '重置密码')}
                </button>
                {canSecurity && (
                  <button
                    type="button"
                    disabled={!manageable(selected) || confirmBusy}
                    onClick={() => {
                      setConfirmReason('');
                      setConfirmError('');
                      setConfirmAction({ kind: 'reset-mfa', employee: selected });
                    }}
                    data-testid="team-action-reset-mfa"
                    className="fo-btn min-h-[40px] disabled:opacity-40"
                  >
                    {t('Reset 2FA', '重置 2FA')}
                  </button>
                )}
              </div>
            </section>

            <section className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-xs font-bold">{t('Roles & permissions', '角色与权限')}</h3>
                {onNavigate && canSecurity && (
                  <button type="button" onClick={() => onNavigate('security')} className="text-[11px] font-semibold text-[var(--muted)] underline underline-offset-2">
                    {t('Open security centre', '打开安全中心')}
                  </button>
                )}
              </div>
              {!canRbac ? (
                <p className="rounded-xl border border-[var(--line)] bg-[var(--subtle-bg)] p-3 text-[11px] leading-relaxed text-[var(--muted)]" data-testid="team-rbac-readonly">
                  {t(
                    'Role and permission changes require rbac.manage (highest administrator). Managers cannot escalate accounts.',
                    '角色与权限变更需要 rbac.manage（最高管理员）。业务经理不能提权。'
                  )}
                </p>
              ) : selected.roles.includes('admin') ? (
                <InlineAlert tone="info" testId="team-admin-immutable">
                  {t(
                    'The highest administrator role is immutable. This account already holds all business capabilities; direct permission changes are not needed.',
                    '最高管理员角色不可修改。该账户已拥有全部业务能力，无需单独授予权限。'
                  )}
                </InlineAlert>
              ) : (
                <div className="space-y-3" data-testid="team-rbac-editor">
                  <div>
                    <div className="mb-1.5 text-[11px] font-semibold text-[var(--muted)]">{t('Roles', '角色')}</div>
                    <div className="flex flex-wrap gap-1.5">
                      {(catalogState.data?.roles ?? []).filter(role => role.id !== 'customer').map(role => {
                        const has = selected.roles.includes(role.id);
                        const busyKey = `${has ? 'revoke' : 'grant'}:${role.id}`;
                        const disallowed = role.id === 'admin';
                        return (
                          <button
                            key={role.id}
                            type="button"
                            disabled={roleBusy !== null || disallowed}
                            onClick={() => void assignRole(role.id, has ? 'revoke' : 'grant')}
                            data-testid={`team-role-toggle-${role.id}`}
                            aria-pressed={has}
                            className={`min-h-[38px] rounded-lg border px-2.5 text-[11px] font-bold disabled:opacity-40 ${
                              has ? 'border-[var(--ink)] bg-[var(--nav-active-bg)] text-white' : 'border-[var(--line)] bg-white text-[var(--muted)]'
                            }`}
                            title={disallowed ? t('The administrator role cannot be granted here.', '最高管理员角色不能在此授予。') : undefined}
                          >
                            {roleBusy === busyKey ? '…' : `${has ? '−' : '+'} ${roleName(role.id)}`}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  <div>
                    <div className="mb-1.5 text-[11px] font-semibold text-[var(--muted)]">
                      {t('Direct permission grants', '直接授予的权限')} ({directPermissions.length})
                    </div>
                    {directPermissions.length === 0 ? (
                      <p className="text-[11px] text-[var(--muted)]">{t('No direct grants; permissions come from roles.', '没有直接授权；权限来自角色。')}</p>
                    ) : (
                      <div className="flex flex-wrap gap-1.5">
                        {directPermissions.map(permission => (
                          <button
                            key={permission}
                            type="button"
                            disabled={roleBusy !== null}
                            onClick={() => void changePermission(permission, 'revoke')}
                            data-testid={`team-permission-revoke-${permission}`}
                            className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2 font-mono text-[10px] font-semibold text-rose-800 disabled:opacity-40"
                            title={t('Revoke direct grant', '撤销直接授权')}
                          >
                            − {permission}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                  {catalogState.error ? (
                    <InlineAlert tone="warning" testId="team-catalog-error">
                      {t('The permission catalogue could not be loaded. Role changes are limited to the roles shown above.', '权限目录加载失败，角色变更仅限上方已有选项。')}
                    </InlineAlert>
                  ) : null}
                  {catalogState.loading && !catalogState.data && (
                    <p className="text-[11px] text-[var(--muted)]">{t('Loading permission catalogue…', '正在加载权限目录…')}</p>
                  )}
                </div>
              )}
            </section>

            {selected.roles.includes('admin') && !canRbac && (
              <InlineAlert tone="info">
                {t('Highest administrator accounts can only be managed by the highest administrator.', '最高管理员账户仅最高管理员可管理。')}
              </InlineAlert>
            )}
          </div>
        )}
      </Modal>

      {/* Confirm + reason before step-up */}
      <ConfirmDialog
        open={confirmAction !== null}
        title={
          confirmAction?.kind === 'suspend'
            ? t('Suspend employee account', '停用员工账户')
            : confirmAction?.kind === 'restore'
              ? t('Restore employee account', '恢复员工账户')
              : confirmAction?.kind === 'reset-password'
                ? t('Reset employee password', '重置员工密码')
                : t('Reset two-step verification', '重置两步验证')
        }
        description={confirmAction ? `${confirmAction.employee.name} · ${confirmAction.employee.email}` : undefined}
        confirmLabel={t('Continue to re-authentication', '继续并再次认证')}
        cancelLabel={t('Cancel', '取消')}
        tone="danger"
        busy={confirmBusy}
        error={confirmError}
        onConfirm={() => void runConfirmAction()}
        onCancel={() => {
          if (!confirmBusy) {
            setConfirmAction(null);
            setConfirmReason('');
            setConfirmError('');
          }
        }}
        testId="team-confirm-dialog"
      >
        <div className="space-y-2">
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs leading-relaxed text-amber-900">
            {confirmAction?.kind === 'suspend'
              ? t('The account is suspended, every session is revoked and sign-in is blocked until restored.', '账户将被停用，全部会话撤销，恢复前无法登录。')
              : confirmAction?.kind === 'restore'
                ? t('The account is restored. Old sessions are not revived; the employee must sign in again.', '账户恢复启用；旧会话不会复活，员工需重新登录。')
                : confirmAction?.kind === 'reset-password'
                  ? t('A one-time password is generated and shown once. All existing sessions are revoked.', '将生成一次性密码并仅显示一次；全部现有会话被撤销。')
                  : t('The old authenticator enrollment and recovery codes are revoked, all sessions are signed out and the employee must rebind at next sign-in. Verify the employee’s identity offline first.', '旧绑定与恢复码失效，全部会话撤销，员工下次登录需重新绑定；继续前请先在线下核实身份。')}
          </div>
          <label htmlFor="team-confirm-reason" className="block text-xs font-semibold">
            {t('Reason (required, recorded in the audit log)', '原因（必填，写入审计日志）')}
            <span className="ml-1 text-rose-600" aria-hidden="true">*</span>
          </label>
          <textarea
            id="team-confirm-reason"
            value={confirmReason}
            onChange={event => setConfirmReason(event.target.value)}
            maxLength={500}
            rows={3}
            data-testid="team-confirm-reason"
            className="fo-input min-h-[76px] resize-y"
          />
        </div>
      </ConfirmDialog>

      <CredentialDeliveryDialog
        open={credential !== null}
        title={credential?.title}
        username={credential?.username}
        password={credential?.password ?? ''}
        onClose={() => setCredential(null)}
        testId="team-credential-dialog"
      />
    </div>
  );
};
