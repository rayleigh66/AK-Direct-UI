import React, { useMemo, useState } from 'react';
import {
  BellRing,
  KeyRound,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  UserCog,
} from 'lucide-react';
import type { AuthUserDto } from '../../../auth/api';
import { useInternalLanguage } from '../../internalLanguage';
import {
  getAdminUserSecurity,
  getRbacCatalog,
  listAdminEmployees,
  listAuditLogRows,
  resetAdminEmployeeMfa,
  revokeAdminUserSessions,
} from '../../api/v1Ops';
import type {
  AdminEmployeeDto,
  AdminUserSecurityDto,
  AuditLogRowDto,
  RbacCatalogDto,
} from '../../typesV1Ops';
import { PageHeader } from '../../components/v1Ops/PageHeader';
import { SectionCard } from '../../components/v1Ops/SectionCard';
import { StatusBadge, RoleBadge } from '../../components/v1Ops/StatusBadge';
import { Tabs } from '../../components/v1Ops/Tabs';
import { DataTable } from '../../components/v1Ops/DataTable';
import { Modal } from '../../components/v1Ops/Modal';
import { ConfirmDialog } from '../../components/v1Ops/ConfirmDialog';
import { EmptyState, ErrorState, InlineAlert, PermissionNotice } from '../../components/v1Ops/states';
import { useAsyncData } from '../../components/v1Ops/useAsyncData';
import { useStepUp, isStepUpCancelled } from '../../components/v1Ops/StepUpProvider';
import { errorTechnical, opsErrorMessage } from '../../components/v1Ops/errors';
import { AccountSecurityPanel } from './AccountSecurityPanel';
import { getSecuritySummary } from '../../api/v1Analytics';
import type { SecuritySummaryDto } from '../../typesV1Analytics';
import { KpiCard } from '../../components/v1Ops/KpiCard';
import { formatHours, formatInt, formatPercent, formatUtcDateTime } from '../v1Analytics/period';

export type SecurityTab = 'my' | 'overview' | 'org' | 'audit' | 'alerts';

export interface SecurityCenterViewProps {
  user: AuthUserDto;
  onSignOut?: () => void | Promise<void>;
  onUserChange?: (user: AuthUserDto) => void;
  onNavigate?: (tab: string) => void;
  /** Initial section; defaults to “My security” for backwards compatibility. */
  initialTab?: SecurityTab;
}

function formatDateTime(value: string | null | undefined, zh: boolean): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  try {
    return new Intl.DateTimeFormat(zh ? 'zh-CN' : 'en-GB', {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(date);
  } catch {
    return value;
  }
}

function auditActor(log: AuditLogRowDto): { actor: string; role: string } {
  return {
    actor: log.actorLabel ?? log.actor_label ?? '—',
    role: log.actorRole ?? log.actor_role ?? log.actorType ?? log.actor_type ?? '',
  };
}

function auditCreatedAt(log: AuditLogRowDto): string {
  return log.createdAt ?? log.created_at ?? '';
}

/**
 * P09 + P35 security centre (internal): my security (2FA, recovery codes,
 * sessions), organisation security (employee 2FA coverage, controlled MFA
 * reset, forced sign-out, read-only RBAC matrix), append-only audit log view
 * and the P34 alert/channel placeholder. No web path can bypass 2FA or edit
 * the audit trail.
 */
export const SecurityCenterView: React.FC<SecurityCenterViewProps> = ({
  user,
  onSignOut,
  onUserChange,
  onNavigate,
  initialTab = 'my',
}) => {
  const { t: ti, language } = useInternalLanguage();
  const zh = language === 'zh';
  const t = (en: string, cn: string) => ti(en, cn);
  const can = (permission: string) => user.permissions.includes(permission);
  const canOrg = can('accounts.manage_sales') || can('security.manage') || can('rbac.manage');
  const canSummary =
    can('security.manage') ||
    can('audit.read') ||
    can('ops.maintenance.manage') ||
    can('ops.backup.manage') ||
    can('thresholds.finance_security.manage');
  const canSecurity = can('security.manage');
  const canRbac = can('rbac.manage');
  const canAudit = can('audit.read');
  const canEmployees = can('accounts.manage_sales');
  const stepUp = useStepUp();

  const [tab, setTab] = useState<SecurityTab>(initialTab);
  const [notice, setNotice] = useState('');
  const [actionError, setActionError] = useState('');
  const [busyAction, setBusyAction] = useState<string | null>(null);

  // Security summary (P35): read-only organisation-wide posture from `/api/admin/security/summary`.
  const summaryState = useAsyncData<SecuritySummaryDto>(() => getSecuritySummary(), [], {
    enabled: canSummary && tab === 'overview',
  });

  // Org overview
  const employeesState = useAsyncData<AdminEmployeeDto[]>(
    () => listAdminEmployees(),
    [],
    { enabled: canEmployees && tab === 'org' }
  );
  const catalogState = useAsyncData<RbacCatalogDto>(() => getRbacCatalog(), [], {
    enabled: canRbac && tab === 'org',
  });

  // Security view modal
  const [securityTarget, setSecurityTarget] = useState<AdminEmployeeDto | null>(null);
  const [securityData, setSecurityData] = useState<AdminUserSecurityDto | null>(null);
  const [securityLoading, setSecurityLoading] = useState(false);
  const [securityError, setSecurityError] = useState('');

  // MFA reset / forced sign-out confirm (reason collected in confirm dialog, then step-up)
  const [confirmAction, setConfirmAction] = useState<{ kind: 'mfa' | 'sessions'; employee: AdminEmployeeDto } | null>(null);
  const [confirmReason, setConfirmReason] = useState('');
  const [confirmError, setConfirmError] = useState('');
  const [confirmBusy, setConfirmBusy] = useState(false);

  // Audit
  const auditState = useAsyncData<AuditLogRowDto[]>(() => listAuditLogRows(50, 0), [], {
    enabled: canAudit && tab === 'audit',
  });
  const [auditQuery, setAuditQuery] = useState('');
  const [auditExpanded, setAuditExpanded] = useState<string | null>(null);

  const employees = employeesState.data ?? [];
  const coverage = useMemo(() => {
    const enrolled = employees.filter(employee => employee.mfaEnrolled).length;
    return { total: employees.length, enrolled, missing: employees.length - enrolled };
  }, [employees]);

  const filteredAudit = useMemo(() => {
    const rows = auditState.data ?? [];
    const needle = auditQuery.trim().toLowerCase();
    if (!needle) return rows;
    return rows.filter(log => {
      const actor = auditActor(log);
      return [log.action, actor.actor, actor.role, log.targetType ?? log.target_type ?? '', log.targetId ?? log.target_id ?? '', JSON.stringify(log.details ?? {})]
        .filter(Boolean)
        .some(value => String(value).toLowerCase().includes(needle));
    });
  }, [auditState.data, auditQuery]);

  const openSecurityView = async (employee: AdminEmployeeDto) => {
    setSecurityTarget(employee);
    setSecurityData(null);
    setSecurityError('');
    setSecurityLoading(true);
    try {
      setSecurityData(await getAdminUserSecurity(employee.id));
    } catch (err) {
      setSecurityError(opsErrorMessage(err, ti));
    } finally {
      setSecurityLoading(false);
    }
  };

  const runConfirmAction = async () => {
    if (!confirmAction || confirmBusy) return;
    const reason = confirmReason.trim();
    if (!reason) {
      setConfirmError(t('Enter a reason for this action.', '请输入操作原因。'));
      return;
    }
    setConfirmError('');
    setConfirmBusy(true);
    const { kind, employee } = confirmAction;
    try {
      await stepUp.run({
        action: kind === 'mfa' ? 'MFA_RESET' : 'SECURITY_SESSION_REVOKE',
        target: `internal_user:${employee.id}`,
        params: kind === 'mfa' ? { operation: 'MFA_RESET' } : { scope: 'ALL' },
        initialReason: reason,
        meta: {
          actionLabel:
            kind === 'mfa'
              ? t('Reset two-step verification', '重置两步验证')
              : t('Force sign-out (all sessions)', '强制下线（全部会话）'),
          targetLabel: `${employee.name} (${employee.email})`,
          summary:
            kind === 'mfa'
              ? t(
                  'The old enrollment and recovery codes are revoked, all sessions are signed out, and the user must bind a new authenticator at next sign-in.',
                  '旧绑定与恢复码将失效，全部会话被撤销，用户下次登录必须重新绑定身份验证器。'
                )
              : t(
                  'All active sessions for this account are revoked immediately. The user must sign in again.',
                  '该账户的全部活动会话将立即撤销，用户需要重新登录。'
                ),
          reasonRequired: true,
          reasonLabel: t('Reason (recorded in the audit log)', '原因（写入审计日志）'),
          riskNote: t(
            'The account owner is notified. This action is audited and cannot be undone.',
            '将通知账户本人。此操作会记录审计日志且不可撤销。'
          ),
        },
        execute: async ({ stepUpToken, reason: stepUpReason }) => {
          if (kind === 'mfa') await resetAdminEmployeeMfa(employee.id, { reason: stepUpReason || reason }, stepUpToken);
          else await revokeAdminUserSessions(employee.id, { scope: 'ALL', reason: stepUpReason || reason }, stepUpToken);
        },
      });
      setNotice(
        kind === 'mfa'
          ? t('Two-step verification was reset; sessions were revoked and the user must rebind.', '两步验证已重置，会话已撤销，用户需重新绑定。')
          : t('All sessions for the account were revoked.', '该账户的全部会话已撤销。')
      );
      setActionError('');
      setConfirmAction(null);
      setConfirmReason('');
      employeesState.reload();
    } catch (err) {
      if (isStepUpCancelled(err)) return;
      const message = opsErrorMessage(err, ti);
      setConfirmError(message);
      setActionError(message);
    } finally {
      setConfirmBusy(false);
    }
  };

  const tabs = [
    { key: 'my' as const, label: t('My security', '我的安全'), testId: 'security-tab-my' },
    ...(canSummary ? [{ key: 'overview' as const, label: t('Security overview', '安全总览'), testId: 'security-tab-overview' }] : []),
    ...(canOrg ? [{ key: 'org' as const, label: t('Organisation security', '组织安全'), testId: 'security-tab-org' }] : []),
    ...(canAudit ? [{ key: 'audit' as const, label: t('Audit log', '审计日志'), testId: 'security-tab-audit' }] : []),
    { key: 'alerts' as const, label: t('Alerts & channels', '告警与通道'), testId: 'security-tab-alerts' },
  ];

  return (
    <div data-testid="security-center" className="space-y-4">
      <PageHeader
        title={t('Security centre', '安全中心')}
        eyebrow={t('Trust & safety', '安全与合规')}
        description={t(
          'Two-step verification, recovery codes, active sessions, organisation security controls and the append-only audit trail. High-risk actions require re-authentication.',
          '两步验证、恢复码、活动会话、组织安全控制与只追加审计日志。高风险操作需要再次认证。'
        )}
        actions={
          <button
            type="button"
            onClick={() => {
              setNotice('');
              setActionError('');
              if (tab === 'overview') summaryState.reload();
              else if (tab === 'org') employeesState.reload();
              else if (tab === 'audit') auditState.reload();
              else if (tab === 'my') onNavigate?.('security');
            }}
            data-testid="security-refresh"
            className="fo-btn inline-flex min-h-[42px] items-center gap-1.5"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            {t('Refresh', '刷新')}
          </button>
        }
      />

      {notice && (
        <InlineAlert tone="success" testId="security-notice" live="polite">
          {notice}
        </InlineAlert>
      )}
      {actionError && !confirmAction && (
        <InlineAlert tone="danger" live="assertive" testId="security-error">
          {actionError}
        </InlineAlert>
      )}

      <Tabs
        tabs={tabs}
        active={tab}
        onChange={next => {
          setTab(next);
          setNotice('');
          setActionError('');
        }}
        ariaLabel={t('Security sections', '安全中心分区')}
        testId="security-tabs"
      />

      {tab === 'my' && (
        <div role="tabpanel" id="v1ops-panel-my" aria-labelledby="v1ops-tab-my" data-testid="security-panel-my">
          {user.type === 'internal' ? (
            <AccountSecurityPanel user={user} onUserChange={onUserChange} onSignOut={onSignOut} testId="my-security-panel" />
          ) : (
            <PermissionNotice required="internal session" message={t('The security centre is available to internal accounts.', '安全中心仅对内部账户开放。')} />
          )}
        </div>
      )}

      {tab === 'overview' && canSummary && (
        <div role="tabpanel" id="v1ops-panel-overview" aria-labelledby="v1ops-tab-overview" className="space-y-4" data-testid="security-panel-overview">
          <SectionCard
            title={t('Security overview', '安全总览')}
            description={t(
              'Read-only organisation-wide posture: account and 2FA coverage, active sessions, login security, alert incidents, audit retention, maintenance state, backup age and notification delivery backlog. N/A is shown when no completed backup or eligible denominator exists; nothing is fabricated.',
              '只读的组织安全态势：账户与两步验证覆盖、活动会话、登录安全、告警事件、审计保留、维护状态、备份时效与通知投递积压。无已完成备份或分母不存在时显示 N/A，不做伪造。'
            )}
            testId="security-overview"
            actions={
              <>
                <button
                  type="button"
                  onClick={() => summaryState.reload()}
                  disabled={summaryState.loading}
                  data-testid="security-overview-refresh"
                  className="fo-btn inline-flex min-h-[40px] items-center gap-1.5 disabled:opacity-50"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${summaryState.loading ? 'animate-spin motion-reduce:animate-none' : ''}`} aria-hidden="true" />
                  {t('Refresh', '刷新')}
                </button>
                {onNavigate && (
                  <button
                    type="button"
                    onClick={() => onNavigate('audit-ops')}
                    data-testid="security-open-audit-ops"
                    className="fo-btn fo-btn-primary inline-flex min-h-[40px] items-center gap-1.5"
                  >
                    {t('Open audit & operations', '打开审计与运维')}
                  </button>
                )}
              </>
            }
          >
            {summaryState.error ? (
              <ErrorState
                title={t('Security summary could not be loaded', '安全总览加载失败')}
                message={opsErrorMessage(summaryState.error, ti)}
                technicalDetail={errorTechnical(summaryState.error)}
                onRetry={summaryState.reload}
                testId="security-overview-error"
              />
            ) : summaryState.loading && !summaryState.data ? (
              <div className="py-8 text-center text-xs text-[var(--muted)]" data-testid="security-overview-loading">
                {t('Loading security summary…', '正在加载安全总览…')}
              </div>
            ) : summaryState.data ? (
              <div className="space-y-4" data-testid="security-overview-body">
                <div>
                  <div className="mb-1.5 text-xs font-bold">{t('Accounts & two-step verification', '账户与两步验证')}</div>
                  <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 xl:grid-cols-6">
                    <KpiCard label={t('Internal accounts', '内部账户')} value={formatInt(summaryState.data.accounts.internalTotal)} testId="summary-internal-total" valueTestId="summary-internal-total-value" />
                    <KpiCard label={t('Internal active', '启用内部账户')} value={formatInt(summaryState.data.accounts.internalActive)} testId="summary-internal-active" />
                    <KpiCard
                      label={t('Internal 2FA active', '内部已启用两步验证')}
                      value={formatInt(summaryState.data.accounts.internalMfaActive)}
                      tone="success"
                      testId="summary-internal-mfa"
                    />
                    <KpiCard
                      label={t('Internal 2FA coverage', '内部两步验证覆盖率')}
                      value={summaryState.data.accounts.internalMfaCoveragePercent === null ? null : formatPercent(summaryState.data.accounts.internalMfaCoveragePercent, 1)}
                      hint={summaryState.data.accounts.internalMfaCoveragePercent === null ? t('N/A: no active internal accounts', 'N/A：无启用内部账户') : undefined}
                      testId="summary-internal-mfa-coverage"
                    />
                    <KpiCard label={t('Customer accounts', '客户账户')} value={`${formatInt(summaryState.data.accounts.customerTotal)} / ${formatInt(summaryState.data.accounts.customerActive)}`} hint={t('total / active', '总数 / 启用')} testId="summary-customer-accounts" />
                    <KpiCard label={t('Customer 2FA active (voluntary)', '客户已启用两步验证（自愿）')} value={formatInt(summaryState.data.accounts.customerMfaActive)} testId="summary-customer-mfa" />
                  </div>
                </div>

                <div>
                  <div className="mb-1.5 text-xs font-bold">{t('Sessions, login security & alerts', '会话、登录安全与告警')}</div>
                  <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 xl:grid-cols-6">
                    <KpiCard label={t('Active internal sessions', '内部活动会话')} value={formatInt(summaryState.data.sessions.activeInternal)} testId="summary-sessions-internal" />
                    <KpiCard label={t('Active customer sessions', '客户活动会话')} value={formatInt(summaryState.data.sessions.activeCustomer)} testId="summary-sessions-customer" />
                    <KpiCard label={t('Failed logins (24h)', '24 小时登录失败')} value={formatInt(summaryState.data.loginSecurity.failedAttemptsLast24h)} tone={summaryState.data.loginSecurity.failedAttemptsLast24h > 0 ? 'warning' : 'default'} testId="summary-login-failed" />
                    <KpiCard label={t('Locked keys now', '当前锁定键')} value={formatInt(summaryState.data.loginSecurity.lockedKeysNow)} tone={summaryState.data.loginSecurity.lockedKeysNow > 0 ? 'warning' : 'default'} testId="summary-login-locked" />
                    <KpiCard
                      label={t('Open alert incidents', '未解决告警事件')}
                      value={formatInt(summaryState.data.alerts.open)}
                      hint={t(`Critical ${formatInt(summaryState.data.alerts.openCritical)} · warning ${formatInt(summaryState.data.alerts.openWarning)}`, `严重 ${formatInt(summaryState.data.alerts.openCritical)} · 警告 ${formatInt(summaryState.data.alerts.openWarning)}`)}
                      tone={summaryState.data.alerts.openCritical > 0 ? 'danger' : summaryState.data.alerts.open > 0 ? 'warning' : 'success'}
                      testId="summary-alerts-open"
                    />
                    <KpiCard
                      label={t('Acknowledged / resolved alerts', '已确认 / 已解决告警')}
                      value={`${formatInt(summaryState.data.alerts.acknowledged)} / ${formatInt(summaryState.data.alerts.resolved)}`}
                      hint={t(`Total ${formatInt(summaryState.data.alerts.total)}`, `累计 ${formatInt(summaryState.data.alerts.total)}`)}
                      testId="summary-alerts-handled"
                    />
                  </div>
                </div>

                <div>
                  <div className="mb-1.5 text-xs font-bold">{t('Audit, maintenance, backups & delivery', '审计、维护、备份与投递')}</div>
                  <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 xl:grid-cols-4">
                    <KpiCard
                      label={t('Audit entries (total / last 24h)', '审计记录（总数 / 24 小时）')}
                      value={`${formatInt(summaryState.data.audit.total)} / ${formatInt(summaryState.data.audit.last24h)}`}
                      hint={t(`Archived ${formatInt(summaryState.data.audit.archived)} · unarchived ${formatInt(summaryState.data.audit.unarchived)} · pending runs ${formatInt(summaryState.data.audit.pendingArchiveRuns)}`, `已归档 ${formatInt(summaryState.data.audit.archived)} · 未归档 ${formatInt(summaryState.data.audit.unarchived)} · 待执行归档 ${formatInt(summaryState.data.audit.pendingArchiveRuns)}`)}
                      testId="summary-audit-total"
                    />
                    <KpiCard
                      label={t('Maintenance mode', '维护模式')}
                      value={
                        summaryState.data.maintenance.active
                          ? `${summaryState.data.maintenance.active.mode} · ${t('ACTIVE', '生效中')}`
                          : t('Not active', '未生效')
                      }
                      hint={t(`Requested ${formatInt(summaryState.data.maintenance.requested)} · approved ${formatInt(summaryState.data.maintenance.approved)}`, `待批准 ${formatInt(summaryState.data.maintenance.requested)} · 已批准 ${formatInt(summaryState.data.maintenance.approved)}`)}
                      tone={summaryState.data.maintenance.active ? 'danger' : 'default'}
                      testId="summary-maintenance-active"
                    />
                    <KpiCard
                      label={t('Backup age', '备份时效')}
                      value={summaryState.data.backups.ageHours === null ? 'N/A' : formatHours(summaryState.data.backups.ageHours)}
                      hint={
                        summaryState.data.backups.lastCompletedAt
                          ? t(`Last ${summaryState.data.backups.lastCompletedType ?? ''} at ${formatUtcDateTime(summaryState.data.backups.lastCompletedAt, zh)} · alert > ${summaryState.data.backups.ageAlertThresholdHours} h · failed 7d ${formatInt(summaryState.data.backups.failedLast7d)}`, `最近 ${summaryState.data.backups.lastCompletedType ?? ''} 完成于 ${formatUtcDateTime(summaryState.data.backups.lastCompletedAt, zh)} · 告警阈值 > ${summaryState.data.backups.ageAlertThresholdHours} 小时 · 7 天失败 ${formatInt(summaryState.data.backups.failedLast7d)}`)
                          : t(`No completed backup yet (N/A). Alert threshold ${summaryState.data.backups.ageAlertThresholdHours} h.`, `暂无已完成备份（N/A）。告警阈值 ${summaryState.data.backups.ageAlertThresholdHours} 小时。`)
                      }
                      tone={summaryState.data.backups.ageBreach === true ? 'danger' : summaryState.data.backups.ageBreach === false ? 'success' : 'default'}
                      testId="summary-backup-age"
                    />
                    <KpiCard
                      label={t('Notification delivery backlog', '通知投递积压')}
                      value={`${formatInt(summaryState.data.notifications.deliveriesPending + summaryState.data.notifications.deliveriesRetry)}`}
                      hint={t(`Pending ${formatInt(summaryState.data.notifications.deliveriesPending)} · retry ${formatInt(summaryState.data.notifications.deliveriesRetry)} · dead-letter ${formatInt(summaryState.data.notifications.deliveriesDeadLetter)} · uncertain ${formatInt(summaryState.data.notifications.deliveriesUncertain)} · channels ${formatInt(summaryState.data.notifications.channelsEnabled)}/${formatInt(summaryState.data.notifications.channelsTotal)} enabled`, `待发送 ${formatInt(summaryState.data.notifications.deliveriesPending)} · 重试 ${formatInt(summaryState.data.notifications.deliveriesRetry)} · 死信 ${formatInt(summaryState.data.notifications.deliveriesDeadLetter)} · 待核实 ${formatInt(summaryState.data.notifications.deliveriesUncertain)} · 通道 ${formatInt(summaryState.data.notifications.channelsEnabled)}/${formatInt(summaryState.data.notifications.channelsTotal)} 已启用`)}
                      tone={summaryState.data.notifications.deliveriesDeadLetter > 0 ? 'danger' : 'default'}
                      testId="summary-delivery-backlog"
                    />
                  </div>
                </div>

                {summaryState.data.notes && summaryState.data.notes.length > 0 && (
                  <details className="rounded-xl border border-[var(--line)] bg-[var(--subtle-bg)]/60 p-3 text-[11px] leading-relaxed text-[var(--muted)]" data-testid="summary-notes">
                    <summary className="cursor-pointer font-semibold text-[var(--ink-soft)]">{t('Definitions & notes', '口径与说明')}</summary>
                    <ul className="mt-1.5 list-disc space-y-1 pl-5">
                      {summaryState.data.notes.map((note, index) => (
                        <li key={index}>{note}</li>
                      ))}
                    </ul>
                  </details>
                )}
                <p className="text-[10px] text-[var(--muted)]" data-testid="summary-generated-at">
                  {t('Generated at', '生成时间')}: {formatUtcDateTime(summaryState.data.generatedAt, zh)}
                </p>
              </div>
            ) : null}
          </SectionCard>
        </div>
      )}

      {tab === 'org' && canOrg && (
        <div role="tabpanel" id="v1ops-panel-org" aria-labelledby="v1ops-tab-org" className="space-y-4" data-testid="security-panel-org">
          <SectionCard
            title={t('Organisation two-step verification coverage', '组织两步验证覆盖情况')}
            description={t(
              'Internal accounts must use two-step verification. This view shows coverage and lets a highest administrator reset a lost authenticator after verifying the person’s identity. Secrets and recovery codes are never displayed.',
              '内部账户必须使用两步验证。此处显示覆盖率，并允许最高管理员在核实身份后重置丢失的身份验证器。密钥与恢复码永不显示。'
            )}
            testId="org-mfa-coverage"
            actions={
              <button
                type="button"
                onClick={employeesState.reload}
                disabled={employeesState.loading}
                className="fo-btn inline-flex min-h-[40px] items-center gap-1.5 disabled:opacity-50"
                data-testid="org-mfa-refresh"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${employeesState.loading ? 'animate-spin motion-reduce:animate-none' : ''}`} aria-hidden="true" />
                {t('Refresh', '刷新')}
              </button>
            }
          >
            {!canEmployees ? (
              <PermissionNotice required="accounts.manage_sales" message={t('Employee security overview requires access to employee accounts.', '查看员工安全概览需要员工账户管理权限。')} />
            ) : employeesState.error ? (
              <ErrorState
                message={opsErrorMessage(employeesState.error, ti)}
                technicalDetail={errorTechnical(employeesState.error)}
                onRetry={employeesState.reload}
                testId="org-mfa-error"
              />
            ) : (
              <>
                <div className="mb-3 grid grid-cols-2 gap-2 sm:grid-cols-4" data-testid="org-mfa-summary">
                  <div className="rounded-xl border border-[var(--line)] bg-[var(--subtle-bg)] p-3">
                    <div className="text-[10px] font-bold uppercase tracking-wider text-[var(--muted)]">{t('Accounts', '账户数')}</div>
                    <div className="mt-1 text-xl font-extrabold">{coverage.total}</div>
                  </div>
                  <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3">
                    <div className="text-[10px] font-bold uppercase tracking-wider text-emerald-700">{t('2FA enabled', '已启用两步验证')}</div>
                    <div className="mt-1 text-xl font-extrabold text-emerald-800" data-testid="org-mfa-enrolled-count">{coverage.enrolled}</div>
                  </div>
                  <div className={`rounded-xl border p-3 ${coverage.missing > 0 ? 'border-amber-200 bg-amber-50' : 'border-[var(--line)] bg-[var(--subtle-bg)]'}`}>
                    <div className="text-[10px] font-bold uppercase tracking-wider text-amber-800">{t('Not yet bound', '尚未绑定')}</div>
                    <div className="mt-1 text-xl font-extrabold text-amber-900" data-testid="org-mfa-missing-count">{coverage.missing}</div>
                  </div>
                  <div className="rounded-xl border border-[var(--line)] bg-[var(--subtle-bg)] p-3">
                    <div className="text-[10px] font-bold uppercase tracking-wider text-[var(--muted)]">{t('Control', '控制方式')}</div>
                    <div className="mt-1 text-[11px] font-semibold leading-snug text-[var(--ink-soft)]">
                      {t('Enforced on every internal session', '所有内部会话强制校验')}
                    </div>
                  </div>
                </div>
                {coverage.missing > 0 && (
                  <div className="mb-3">
                    <InlineAlert tone="warning" testId="org-mfa-missing-warning">
                      {t(
                        'Some internal accounts have not completed two-step verification yet. They cannot access business pages until they bind an authenticator; reset only after verifying identity.',
                        '部分内部账户尚未完成两步验证绑定，绑定前无法访问业务页面；仅在核实身份后进行重置。'
                      )}
                    </InlineAlert>
                  </div>
                )}
                <DataTable<AdminEmployeeDto>
                  testId="org-mfa-table"
                  caption={t('Employee two-step verification status', '员工两步验证状态')}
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
                      header: t('Account', '账户'),
                      render: employee => <StatusBadge value={employee.status} />,
                    },
                    {
                      key: 'mfa',
                      header: t('2FA', '两步验证'),
                      render: employee => (
                        <StatusBadge
                          value={employee.mfaEnrolled ? 'enrolled' : 'enrollment_required'}
                          label={employee.mfaEnrolled ? t('2FA enabled', '已启用') : t('Not bound', '未绑定')}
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
                        <div className="flex flex-wrap justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => void openSecurityView(employee)}
                            data-testid={`security-view-${employee.id}`}
                            className="fo-btn min-h-[34px] !px-2.5 !text-[11px]"
                          >
                            {t('Security view', '安全视图')}
                          </button>
                          {canSecurity && (
                            <>
                              <button
                                type="button"
                                onClick={() => {
                                  setConfirmReason('');
                                  setConfirmError('');
                                  setConfirmAction({ kind: 'mfa', employee });
                                }}
                                data-testid={`mfa-reset-${employee.id}`}
                                className="fo-btn min-h-[34px] !px-2.5 !text-[11px]"
                              >
                                {t('Reset 2FA', '重置 2FA')}
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setConfirmReason('');
                                  setConfirmError('');
                                  setConfirmAction({ kind: 'sessions', employee });
                                }}
                                data-testid={`sessions-revoke-${employee.id}`}
                                className="fo-btn min-h-[34px] !px-2.5 !text-[11px]"
                              >
                                {t('Force sign-out', '强制下线')}
                              </button>
                            </>
                          )}
                        </div>
                      ),
                    },
                  ]}
                  rows={employees}
                  rowKey={employee => employee.id}
                  loading={employeesState.loading && employees.length === 0}
                  empty={
                    <EmptyState
                      icon={<UserCog className="h-5 w-5" />}
                      title={t('No employee accounts', '暂无员工账户')}
                      description={t('Create the first employee in Team & permissions.', '请先在“员工与权限”中创建员工账户。')}
                    />
                  }
                />
              </>
            )}
          </SectionCard>

          {canRbac && (
            <SectionCard
              title={t('Role permission matrix (read-only)', '角色权限矩阵（只读）')}
              description={t(
                'Role baselines are maintained by migrations and the highest administrator through controlled access changes. Grant or revoke a specific person’s roles and direct permissions in Team & permissions; every change requires re-authentication, revokes that user’s sessions and is audited.',
                '角色基线由迁移与最高管理员通过受控访问变更维护。为具体员工授予/撤销角色与直接权限请到“员工与权限”；每次变更都需要再次认证、撤销该用户会话并记录审计。'
              )}
              testId="rbac-matrix"
              actions={
                onNavigate ? (
                  <button type="button" onClick={() => onNavigate('team')} className="fo-btn min-h-[40px]" data-testid="rbac-open-team">
                    {t('Open Team & permissions', '前往员工与权限')}
                  </button>
                ) : undefined
              }
            >
              {catalogState.error ? (
                <ErrorState message={opsErrorMessage(catalogState.error, ti)} onRetry={catalogState.reload} testId="rbac-matrix-error" />
              ) : catalogState.loading && !catalogState.data ? (
                <div className="py-6 text-center text-xs text-[var(--muted)]">{t('Loading…', '加载中…')}</div>
              ) : (
                <div className="space-y-2" data-testid="rbac-matrix-list">
                  {(catalogState.data?.roles ?? []).map(role => (
                    <details key={role.id} className="rounded-xl border border-[var(--line)] bg-white p-3" data-testid={`rbac-role-${role.id}`}>
                      <summary className="flex cursor-pointer flex-wrap items-center gap-2">
                        <RoleBadge role={role.id} />
                        <span className="text-xs font-semibold">{role.name}</span>
                        <span className="ml-auto text-[11px] text-[var(--muted)]">
                          {t(`${role.permissions.length} permissions`, `${role.permissions.length} 项权限`)}
                        </span>
                      </summary>
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {role.permissions.map(permission => (
                          <code key={permission} className="rounded-md bg-[var(--subtle-bg)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--ink-soft)]">
                            {permission}
                          </code>
                        ))}
                      </div>
                    </details>
                  ))}
                </div>
              )}
            </SectionCard>
          )}

          <SectionCard
            title={t('Controlled recovery (R08-Q05 / R09-Q14)', '受控恢复说明（R08-Q05 / R09-Q14）')}
            tone="warning"
            testId="controlled-recovery"
          >
            <ul className="list-disc space-y-1.5 pl-5 text-xs leading-relaxed text-[var(--ink-soft)]">
              <li>
                {t(
                  'Ordinary internal accounts: the highest administrator verifies the person’s identity, then resets two-step verification above. Old sessions are revoked, recovery codes are invalidated, the user must rebind at next sign-in, and the action is audited and notified.',
                  '普通内部账户：由最高管理员核实身份后，通过上方“重置 2FA”处理。旧会话被撤销、恢复码失效、用户下次登录需重新绑定，操作记录审计并通知本人。'
                )}
              </li>
              <li>
                {t(
                  'Highest administrator loses both authenticator and recovery codes: follow the controlled server recovery procedure (R09-Q14) — identity verification, old sessions revoked, forced rebind, audit and notification. There is no web self-service unlock and no email unlock.',
                  '最高管理员同时丢失验证器与恢复码：按 R09-Q14 受控服务器恢复流程处理——身份核验、撤销旧会话、强制重绑、审计并通知。网页与邮件均不提供直接解锁入口。'
                )}
              </li>
              <li>
                {t(
                  'Never share TOTP secrets or recovery codes in tickets or chat; reset through this controlled flow instead.',
                  '请勿在工单或聊天中传递 TOTP 密钥或恢复码；请通过上述受控流程重置。'
                )}
              </li>
            </ul>
          </SectionCard>
        </div>
      )}

      {tab === 'audit' && canAudit && (
        <div role="tabpanel" id="v1ops-panel-audit" aria-labelledby="v1ops-tab-audit" className="space-y-4" data-testid="security-panel-audit">
          <SectionCard
            title={t('Audit log (append-only)', '审计日志（只追加）')}
            description={t(
              'Audit entries are read-only and cannot be edited or deleted from the web. Ordinary audit logs stay online for 365 days and are then encrypted and archived; key business evidence is retained separately (P35).',
              '审计记录只读，网页不提供编辑或删除。普通审计日志在线保留 365 天后加密归档；关键业务证据单独保留（P35）。'
            )}
            testId="audit-card"
            actions={
              <button
                type="button"
                onClick={auditState.reload}
                disabled={auditState.loading}
                data-testid="audit-refresh"
                className="fo-btn inline-flex min-h-[40px] items-center gap-1.5 disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${auditState.loading ? 'animate-spin motion-reduce:animate-none' : ''}`} aria-hidden="true" />
                {t('Refresh', '刷新')}
              </button>
            }
          >
            <div className="relative mb-3 max-w-md">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted)]" aria-hidden="true" />
              <input
                type="search"
                value={auditQuery}
                onChange={event => setAuditQuery(event.target.value)}
                placeholder={t('Filter loaded entries by actor, action, target or details', '按操作者、动作、对象或详情筛选已加载记录')}
                aria-label={t('Filter audit entries', '筛选审计记录')}
                data-testid="audit-filter"
                className="fo-input !pl-8"
              />
            </div>
            {auditState.error ? (
              <ErrorState
                message={opsErrorMessage(auditState.error, ti)}
                technicalDetail={errorTechnical(auditState.error)}
                onRetry={auditState.reload}
                testId="audit-error"
              />
            ) : (
              <DataTable<AuditLogRowDto>
                testId="audit-table"
                caption={t('Audit log entries', '审计日志记录')}
                loading={auditState.loading && (auditState.data ?? []).length === 0}
                columns={[
                  {
                    key: 'time',
                    header: t('Time', '时间'),
                    render: log => <span className="whitespace-nowrap text-[11px]">{formatDateTime(auditCreatedAt(log), zh)}</span>,
                  },
                  {
                    key: 'actor',
                    header: t('Actor', '操作者'),
                    render: log => {
                      const actor = auditActor(log);
                      return (
                        <div className="min-w-0">
                          <div className="truncate font-semibold">{actor.actor}</div>
                          <div className="truncate font-mono text-[10px] text-[var(--muted)]">{actor.role}</div>
                        </div>
                      );
                    },
                  },
                  {
                    key: 'action',
                    header: t('Action', '动作'),
                    render: log => (
                      <div className="min-w-0">
                        <code className="break-all font-mono text-[11px] font-semibold text-[var(--ink)]">{log.action}</code>
                        {log.privileged && (
                          <StatusBadge value="mandatory" label={t('Privileged', '特权')} tone="orange" className="ml-1.5" />
                        )}
                      </div>
                    ),
                  },
                  {
                    key: 'target',
                    header: t('Target', '对象'),
                    render: log => (
                      <div className="min-w-0 text-[11px]">
                        <div>{log.targetType ?? log.target_type ?? '—'}</div>
                        <div className="truncate font-mono text-[10px] text-[var(--muted)]">{log.targetId ?? log.target_id ?? ''}</div>
                      </div>
                    ),
                  },
                  {
                    key: 'source',
                    header: t('Source', '来源'),
                    hideOnMobile: true,
                    render: log => <span className="text-[11px]">{log.source ?? 'api'}</span>,
                  },
                  {
                    key: 'details',
                    header: '',
                    align: 'right',
                    render: log => (
                      <button
                        type="button"
                        onClick={() => setAuditExpanded(current => (current === log.id ? null : log.id))}
                        aria-expanded={auditExpanded === log.id}
                        data-testid={`audit-detail-${log.id}`}
                        className="fo-btn min-h-[34px] !px-2.5 !text-[11px]"
                      >
                        {auditExpanded === log.id ? t('Hide', '收起') : t('Details', '详情')}
                      </button>
                    ),
                  },
                ]}
                rows={filteredAudit}
                rowKey={log => log.id}
                rowTestId={log => `audit-row-${log.id}`}
                footer={
                  auditExpanded ? (
                    <div className="space-y-1 text-[11px]" data-testid="audit-detail-panel">
                      {(() => {
                        const log = filteredAudit.find(item => item.id === auditExpanded);
                        if (!log) return null;
                        const details = log.details ?? {};
                        const before = log.beforeData ?? log.before_data ?? null;
                        const after = log.afterData ?? log.after_data ?? null;
                        return (
                          <>
                            <div>
                              <span className="font-semibold">{t('Reason', '原因')}:</span> {log.reason ?? '—'}
                            </div>
                            <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-[var(--subtle-bg)] p-2 font-mono text-[10px]">
                              {JSON.stringify({ details, before, after }, null, 2)}
                            </pre>
                            <div className="text-[10px] text-[var(--muted)]">
                              {t('Sensitive fields are masked by the server; secrets, passwords and full credentials are never logged.', '敏感字段由服务端脱敏；密钥、密码与完整凭据不会写入日志。')}
                            </div>
                          </>
                        );
                      })()}
                    </div>
                  ) : undefined
                }
                empty={
                  <EmptyState
                    icon={<ShieldCheck className="h-5 w-5" />}
                    title={auditQuery ? t('No matching audit entries', '没有匹配的审计记录') : t('No audit entries yet', '暂无审计记录')}
                    description={auditQuery ? t('Clear the filter to see all loaded entries.', '清除筛选可查看全部已加载记录。') : undefined}
                    action={auditQuery ? { label: t('Clear filter', '清除筛选'), onClick: () => setAuditQuery('') } : { label: t('Refresh', '刷新'), onClick: auditState.reload }}
                    testId="audit-table-empty"
                  />
                }
              />
            )}
            <p className="mt-2 text-[11px] leading-relaxed text-[var(--muted)]">
              {t(
                'Showing the latest 50 entries. Full filtered search, export and 365-day archive retrieval are delivered with P35.',
                '当前显示最近 50 条。完整筛选检索、导出与 365 天归档检索将在 P35 交付。'
              )}
            </p>
          </SectionCard>
        </div>
      )}

      {tab === 'alerts' && (
        <div role="tabpanel" id="v1ops-panel-alerts" aria-labelledby="v1ops-tab-alerts" className="space-y-4" data-testid="security-panel-alerts">
          <SectionCard
            title={t('Alerts & notification channels', '告警与通知通道')}
            description={t(
              'Channel configuration (email, WeCom group webhook, WeCom WebSocket alert), delivery retries/dead letters and alert incidents are delivered with P33/P34. No credentials or channel switches are editable in this release.',
              '通道配置（邮件、企业微信群机器人、企业微信 WebSocket 告警）、投递重试/死信与告警事件将在 P33/P34 交付。本版本不提供凭据或通道开关编辑。'
            )}
            testId="alerts-placeholder"
          >
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="rounded-xl border border-[var(--line)] bg-[var(--subtle-bg)] p-3">
                <div className="flex items-center gap-2 text-xs font-bold">
                  <BellRing className="h-4 w-4 text-[var(--orange-deep)]" aria-hidden="true" />
                  {t('Mandatory in-app notifications', '必达站内通知')}
                </div>
                <p className="mt-1.5 text-[11px] leading-relaxed text-[var(--muted)]">
                  {t(
                    'Security, system, settlement, deletion, permission-change and floor-price events are always delivered in-app. They cannot be disabled by subscription switches.',
                    '安全、系统、核销、删除、权限变更与底价修改事件始终送达站内，不能被订阅开关关闭。'
                  )}
                </p>
              </div>
              <div className="rounded-xl border border-[var(--line)] bg-[var(--subtle-bg)] p-3">
                <div className="flex items-center gap-2 text-xs font-bold">
                  <ShieldAlert className="h-4 w-4 text-amber-700" aria-hidden="true" />
                  {t('External channels (P33/P34)', '外部通道（P33/P34）')}
                </div>
                <p className="mt-1.5 text-[11px] leading-relaxed text-[var(--muted)]">
                  {t(
                    'External delivery stays disabled until real credentials and allowlists are configured. Test sends and configuration changes require re-authentication; no webhook keys or secrets are stored or shown here.',
                    '在配置真实凭据与白名单前，外部投递保持关闭。测试发送与配置变更需要再次认证；此处不存储或显示任何 Webhook 密钥。'
                  )}
                </p>
              </div>
            </div>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <div className="rounded-xl border border-dashed border-[var(--line)] p-3 text-[11px] text-[var(--muted)]">
                <div className="flex items-center gap-2 font-bold text-[var(--ink-soft)]">
                  <Smartphone className="h-3.5 w-3.5" aria-hidden="true" />
                  {t('WeCom group webhook (@ current salesperson)', '企业微信群机器人（@ 当前业务员）')}
                </div>
                <p className="mt-1">{t('Coming with P33: minimal summaries only, no customer names, amounts or SKU details.', 'P33 接入：仅发送最小摘要，不含客户名、金额或 SKU 明细。')}</p>
              </div>
              <div className="rounded-xl border border-dashed border-[var(--line)] p-3 text-[11px] text-[var(--muted)]">
                <div className="flex items-center gap-2 font-bold text-[var(--ink-soft)]">
                  <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
                  {t('WebSocket serious alerts + external probe', 'WebSocket 严重告警 + 外部探活')}
                </div>
                <p className="mt-1">{t('Coming with P34: long-lived connection with backoff, receipts, email/in-app fallbacks and independent external monitoring.', 'P34 接入：长连接退避重连、回执、邮件/站内兜底与独立外部探活。')}</p>
              </div>
            </div>
          </SectionCard>

          <SectionCard
            title={t('Security event coverage', '安全事件覆盖')}
            description={t(
              'Login failures, 2FA enrollment/verification/reset, permission changes and session revocations are written to the audit trail and, where mandatory, to the security notification category.',
              '登录失败、两步验证绑定/验证/重置、权限变更与会话撤销都会写入审计日志；必达事件同时进入“安全”通知分类。'
            )}
            testId="security-events-info"
          >
            <div className="flex flex-wrap gap-2">
              {canAudit ? (
                <button type="button" onClick={() => setTab('audit')} className="fo-btn min-h-[42px]" data-testid="security-open-audit">
                  {t('Open audit log', '查看审计日志')}
                </button>
              ) : (
                <p className="self-center text-xs text-[var(--muted)]">{t('Audit access requires audit.read.', '查看审计日志需要 audit.read 权限。')}</p>
              )}
              {onNavigate && (
                <button type="button" onClick={() => onNavigate('audit-ops')} className="fo-btn fo-btn-primary min-h-[42px]" data-testid="security-open-audit-ops-alerts">
                  {t('Open audit & operations', '打开审计与运维')}
                </button>
              )}
            </div>
          </SectionCard>
        </div>
      )}

      {/* Employee security view modal */}
      <Modal
        open={securityTarget !== null}
        onClose={() => {
          setSecurityTarget(null);
          setSecurityData(null);
          setSecurityError('');
        }}
        title={securityTarget ? t(`Security view — ${securityTarget.name}`, `安全视图 — ${securityTarget.name}`) : t('Security view', '安全视图')}
        description={t(
          'Two-step verification state, recovery-code counts and active sessions. No secrets, tokens or ciphertext are returned.',
          '两步验证状态、恢复码数量与活动会话。不返回任何密钥、令牌或密文。'
        )}
        size="md"
        testId="employee-security-modal"
      >
        {securityLoading ? (
          <div className="py-8 text-center text-xs text-[var(--muted)]">{t('Loading…', '加载中…')}</div>
        ) : securityError ? (
          <ErrorState message={securityError} onRetry={() => securityTarget && void openSecurityView(securityTarget)} testId="employee-security-error" />
        ) : securityData ? (
          <div className="space-y-3" data-testid="employee-security-body">
            <div className="grid gap-2 sm:grid-cols-2">
              <div className="rounded-xl border border-[var(--line)] bg-[var(--subtle-bg)] p-3">
                <div className="text-[10px] font-bold uppercase tracking-wider text-[var(--muted)]">{t('Two-step verification', '两步验证')}</div>
                <div className="mt-1 flex items-center gap-2">
                  <StatusBadge
                    value={securityData.mfa?.state ?? 'not_enrolled'}
                    label={
                      securityData.mfa?.state === 'active'
                        ? t('Active', '已启用')
                        : securityData.mfa?.state === 'pending'
                          ? t('Pending', '待确认')
                          : securityData.mfa?.state === 'revoked'
                            ? t('Revoked', '已撤销')
                            : t('Not bound', '未绑定')
                    }
                    tone={securityData.mfa?.state === 'active' ? 'success' : securityData.mfa?.state === 'pending' ? 'warning' : 'neutral'}
                  />
                </div>
                <div className="mt-1.5 text-[11px] text-[var(--muted)]">
                  {t('Enrolled at', '绑定时间')}: {formatDateTime(securityData.mfa?.enrolledAt ?? null, zh)}
                </div>
              </div>
              <div className="rounded-xl border border-[var(--line)] bg-[var(--subtle-bg)] p-3">
                <div className="text-[10px] font-bold uppercase tracking-wider text-[var(--muted)]">{t('Recovery codes', '恢复码')}</div>
                <div className="mt-1 text-sm font-extrabold">
                  {t('Remaining', '剩余')}: {securityData.recoveryCodes?.remaining ?? '—'}
                </div>
                <div className="mt-1 text-[11px] text-[var(--muted)]">
                  {t('Used', '已使用')}: {securityData.recoveryCodes?.used ?? '—'} · {t('Revoked', '已撤销')}: {securityData.recoveryCodes?.revoked ?? '—'}
                </div>
              </div>
            </div>
            <div>
              <div className="mb-1.5 text-xs font-bold">{t('Active sessions', '活动会话')}</div>
              {securityData.sessions && securityData.sessions.length > 0 ? (
                <ul className="space-y-1.5" data-testid="employee-security-sessions">
                  {securityData.sessions.map(session => (
                    <li key={session.id} className="rounded-lg border border-[var(--line)] p-2 text-[11px]">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <code className="font-mono text-[10px]">{session.id.slice(0, 8)}</code>
                        {session.current && <StatusBadge value="active" label={t('Current', '当前')} tone="success" />}
                        {session.mfaVerified === false && <StatusBadge value="verify_required" label={t('2FA pending', '待验证')} tone="warning" />}
                      </div>
                      <div className="mt-1 text-[var(--muted)]">
                        {t('Signed in', '登录')}: {formatDateTime(session.createdAt, zh)} · {t('Last active', '最近活动')}: {formatDateTime(session.lastSeenAt ?? null, zh)}
                      </div>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-[11px] text-[var(--muted)]">{t('No active sessions.', '暂无活动会话。')}</p>
              )}
            </div>
            <p className="text-[11px] text-[var(--muted)]">
              {t(
                'Use “Reset 2FA” or “Force sign-out” in the table after closing this view; both require re-authentication and a reason.',
                '关闭本视图后可在表格中使用“重置 2FA”或“强制下线”；两者都需要再次认证并填写原因。'
              )}
            </p>
          </div>
        ) : null}
      </Modal>

      {/* Confirm + reason before step-up for MFA reset / forced sign-out */}
      <ConfirmDialog
        open={confirmAction !== null}
        title={
          confirmAction?.kind === 'mfa'
            ? t('Reset two-step verification', '重置两步验证')
            : t('Force sign-out (all sessions)', '强制下线（全部会话）')
        }
        description={
          confirmAction
            ? `${confirmAction.employee.name} · ${confirmAction.employee.email}`
            : undefined
        }
        confirmLabel={confirmAction?.kind === 'mfa' ? t('Continue to re-authentication', '继续并再次认证') : t('Continue to re-authentication', '继续并再次认证')}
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
        testId="security-confirm-dialog"
      >
        <div className="space-y-2">
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs leading-relaxed text-amber-900">
            {confirmAction?.kind === 'mfa'
              ? t(
                  'The old authenticator enrollment and all unused recovery codes are revoked, every session for this account is signed out, and the user must bind a new authenticator at next sign-in. Identity must be verified offline before continuing.',
                  '旧身份验证器绑定与所有未使用恢复码将失效，该账户全部会话被撤销，用户下次登录必须重新绑定身份验证器。继续前请先在线下核实身份。'
                )
              : t(
                  'All active sessions for this account are revoked immediately. The user must sign in again (with 2FA).',
                  '该账户的全部活动会话将立即撤销，用户需重新登录（并完成两步验证）。'
                )}
          </div>
          <label htmlFor="security-confirm-reason" className="block text-xs font-semibold">
            {t('Reason (required, recorded in the audit log)', '原因（必填，写入审计日志）')}
            <span className="ml-1 text-rose-600" aria-hidden="true">*</span>
          </label>
          <textarea
            id="security-confirm-reason"
            value={confirmReason}
            onChange={event => setConfirmReason(event.target.value)}
            maxLength={500}
            rows={3}
            data-testid="security-confirm-reason"
            className="fo-input min-h-[76px] resize-y"
          />
        </div>
      </ConfirmDialog>
    </div>
  );
};
