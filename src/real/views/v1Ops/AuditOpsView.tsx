import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  BellRing,
  CheckCircle2,
  DatabaseBackup,
  FileSearch,
  History,
  Play,
  Plus,
  Power,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Wrench,
  XCircle,
} from 'lucide-react';
import type { AuthUserDto } from '../../../auth/api';
import { useInternalLanguage } from '../../internalLanguage';
import {
  acknowledgeAlertIncident,
  approveMaintenanceWindow,
  cancelMaintenanceWindow,
  createAuditArchive,
  createBackup,
  createMaintenanceWindow,
  createRestoreDrill,
  endMaintenanceWindow,
  getAuditArchive,
  listAlertIncidents,
  listAuditArchives,
  listAuditLogs,
  listBackups,
  listMaintenanceWindows,
  listNotificationChannels,
  listRestoreDrills,
  listThresholds,
  resolveAlertIncident,
  startMaintenanceWindow,
  updateThresholds,
  createAuditExport,
} from '../../api/v1Analytics';
import type {
  AlertIncidentDto,
  AuditArchiveDetailResponse,
  AuditArchiveRunDto,
  AuditLogQuery,
  BackupRunDto,
  MaintenanceMode,
  MaintenanceStatus,
  MaintenanceWindowDto,
  NotificationChannelSummaryDto,
  RestoreDrillDto,
  ThresholdDto,
  ThresholdUpdateDto,
} from '../../typesV1Analytics';
import type { AuditLogRowDto } from '../../typesV1Ops';
import { PageHeader } from '../../components/v1Ops/PageHeader';
import { SectionCard } from '../../components/v1Ops/SectionCard';
import { Tabs } from '../../components/v1Ops/Tabs';
import { DataTable } from '../../components/v1Ops/DataTable';
import { Modal } from '../../components/v1Ops/Modal';
import { ConfirmDialog } from '../../components/v1Ops/ConfirmDialog';
import { FormField } from '../../components/v1Ops/FormField';
import { StatusBadge, type StatusTone } from '../../components/v1Ops/StatusBadge';
import { EmptyState, ErrorState, InlineAlert, PermissionNotice } from '../../components/v1Ops/states';
import { useAsyncData } from '../../components/v1Ops/useAsyncData';
import { useDebouncedValue } from '../../components/v1Ops/useAsyncData';
import { useStepUp, isStepUpCancelled } from '../../components/v1Ops/StepUpProvider';
import { errorTechnical, opsErrorMessage } from '../../components/v1Ops/errors';
import { ExportBar } from '../v1Analytics/ExportBar';
import { PaginationBar } from '../v1Analytics/PaginationBar';
import { formatBytes, formatDateOnly, formatInt, formatUtcDateTime } from '../v1Analytics/period';

export interface AuditOpsViewProps {
  user: AuthUserDto;
  /** Shell navigation callback receiving an ID-only deep link. */
  onNavigate?: (link: string) => void;
  initialTab?: AuditOpsTabKey;
}

export type AuditOpsTabKey = 'audit' | 'archives' | 'backups' | 'maintenance' | 'thresholds' | 'alerts';

const AUDIT_PAGE_SIZES = [50, 100, 200];
const ARCHIVE_CATEGORIES = ['STANDARD', 'AUTH', 'SECURITY', 'CRITICAL_ORDER', 'CRITICAL_FINANCE', 'CRITICAL_INVENTORY'];
const BACKUP_TYPES: Array<{ value: string; en: string; zh: string }> = [
  { value: 'daily_full', en: 'Daily full', zh: '每日完整备份' },
  { value: 'hourly_wal', en: 'Hourly WAL / PITR', zh: '小时级 WAL / 时间点恢复' },
  { value: 'pre_upgrade', en: 'Pre-upgrade', zh: '升级前备份' },
  { value: 'restore_drill', en: 'Restore drill', zh: '恢复演练备份' },
  { value: 'manual_full', en: 'Manual full', zh: '手动完整备份' },
];
const BACKUP_STATUSES = ['pending', 'running', 'completed', 'verified', 'failed'];
const DRILL_STATUSES = ['planned', 'running', 'passed', 'failed'];
const MAINTENANCE_STATUSES: MaintenanceStatus[] = ['REQUESTED', 'APPROVED', 'ACTIVE', 'COMPLETED', 'CANCELLED'];
const ALERT_CATEGORIES = ['system', 'finance', 'security', 'backup', 'outbox', 'external'];
const ALERT_SEVERITIES = ['info', 'warning', 'critical'];
const ALERT_STATUSES = ['open', 'acknowledged', 'resolved'];
const BUSINESS_THRESHOLD_CATEGORIES = ['SALES', 'INVENTORY', 'CUSTOMER', 'FULFILLMENT', 'PRICING'];
const ADMIN_THRESHOLD_CATEGORIES = ['FINANCE', 'SECURITY', 'OPS'];

function auditField(log: AuditLogRowDto, camel: string, snake: string): unknown {
  const row = log as unknown as Record<string, unknown>;
  return row[camel] ?? row[snake];
}

function auditText(log: AuditLogRowDto, camel: string, snake: string): string {
  const value = auditField(log, camel, snake);
  return value === null || value === undefined ? '' : String(value);
}

function auditTime(log: AuditLogRowDto): string {
  return auditText(log, 'createdAt', 'created_at');
}

function pretty(value: unknown): string {
  try {
    return JSON.stringify(value ?? {}, null, 2);
  } catch {
    return String(value);
  }
}

function dateToIsoStart(value: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function dateTimeInputToIso(value: string): string | undefined {
  if (!value) return undefined;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return undefined;
  return date.toISOString();
}

function maintenanceStatusMeta(status: string): { label: string; tone: StatusTone } {
  switch (status) {
    case 'REQUESTED':
      return { label: 'REQUESTED', tone: 'warning' };
    case 'APPROVED':
      return { label: 'APPROVED', tone: 'info' };
    case 'ACTIVE':
      return { label: 'ACTIVE', tone: 'danger' };
    case 'COMPLETED':
      return { label: 'COMPLETED', tone: 'success' };
    case 'CANCELLED':
      return { label: 'CANCELLED', tone: 'neutral' };
    default:
      return { label: status, tone: 'neutral' };
  }
}

function backupStatusTone(status: string): StatusTone {
  if (status === 'completed' || status === 'verified' || status === 'passed') return 'success';
  if (status === 'failed') return 'danger';
  if (status === 'running') return 'info';
  return 'warning';
}

/**
 * P35/P36 audit & operations centre (role-gated, no destructive web actions):
 *
 * - Audit query (filterable, paginated, read-only append-only log), audit
 *   export (CSV/XLSX via `/api/admin/ops/audit-exports`, authenticated blob
 *   download, export history), archive-run requests + run details, backup and
 *   restore-drill metadata registration (the API records metadata only — real
 *   backup/restore runs through ops scripts; no web DB-restore button), and
 *   maintenance windows (request → approve/start with step-up `MAINTENANCE_APPROVE`
 *   → end/cancel; while ACTIVE, business writes return 503 `maintenance_mode`).
 * - Thresholds (business categories manager-managed without step-up;
 *   FINANCE/SECURITY/OPS admin-only with step-up `SECURITY_POLICY_CHANGE`
 *   binding the exact `{updates}` payload) and alert incidents (ack/resolve;
 *   read-only notification-channel summary; no fake test-send button).
 */
export const AuditOpsView: React.FC<AuditOpsViewProps> = ({ user, onNavigate, initialTab }) => {
  const { t: ti, language } = useInternalLanguage();
  const zh = language === 'zh';
  const t = (en: string, cn: string) => ti(en, cn);
  const can = (permission: string) => user.permissions.includes(permission);
  const canAuditRead = can('audit.read');
  const canAuditExport = can('audit.export');
  const canArchive = can('audit.archive.manage');
  const canBackup = can('ops.backup.manage');
  const canMaintenance = can('ops.maintenance.manage');
  const canBusinessThresholds = can('thresholds.business.manage');
  const canAdminThresholds = can('thresholds.finance_security.manage');
  const canThresholds = canBusinessThresholds || canAdminThresholds;
  const canAlerts = can('alerts.manage');
  const canChannels = can('notifications.config.manage');

  const availableTabs = useMemo(() => {
    const tabs: Array<{ key: AuditOpsTabKey; label: string; testId: string }> = [];
    if (canAuditRead) tabs.push({ key: 'audit', label: t('Audit log & export', '审计查询与导出'), testId: 'audit-ops-tab-audit' });
    if (canArchive) tabs.push({ key: 'archives', label: t('Audit archives', '审计归档'), testId: 'audit-ops-tab-archives' });
    if (canBackup) tabs.push({ key: 'backups', label: t('Backups & drills', '备份与演练'), testId: 'audit-ops-tab-backups' });
    if (canMaintenance) tabs.push({ key: 'maintenance', label: t('Maintenance mode', '维护模式'), testId: 'audit-ops-tab-maintenance' });
    if (canThresholds) tabs.push({ key: 'thresholds', label: t('Thresholds', '阈值设置'), testId: 'audit-ops-tab-thresholds' });
    if (canAlerts || canChannels) tabs.push({ key: 'alerts', label: t('Alerts & channels', '告警与通道'), testId: 'audit-ops-tab-alerts' });
    return tabs;
  }, [canAuditRead, canArchive, canBackup, canMaintenance, canThresholds, canAlerts, canChannels, t]);

  const [tab, setTab] = useState<AuditOpsTabKey>(() => {
    if (initialTab && availableTabs.some(entry => entry.key === initialTab)) return initialTab;
    return availableTabs[0]?.key ?? 'audit';
  });
  const [archiveSearch, setArchiveSearch] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [actionError, setActionError] = useState('');

  useEffect(() => {
    if (!availableTabs.some(entry => entry.key === tab) && availableTabs[0]) setTab(availableTabs[0].key);
  }, [availableTabs, tab]);

  if (availableTabs.length === 0) {
    return (
      <PermissionNotice
        required="audit.read / audit.export / audit.archive.manage / ops.backup.manage / ops.maintenance.manage / thresholds.* / alerts.manage"
        testId="audit-ops-permission-notice"
        message={t(
          'The audit & operations centre is restricted to audit, operations, security and threshold permissions (typically the highest administrator and auditors).',
          '审计与运维中心仅对审计、运维、安全与阈值权限开放（通常为最高管理员与审计角色）。'
        )}
      />
    );
  }

  const clearMessages = () => {
    setNotice('');
    setActionError('');
  };

  return (
    <div data-testid="audit-ops-view" className="space-y-4">
      <PageHeader
        title={t('Audit & operations', '审计与运维')}
        eyebrow={t('P35 / P36 · Audit, archive, backup, maintenance, thresholds, alerts', 'P35 / P36 · 审计、归档、备份、维护、阈值与告警')}
        description={t(
          'Audit entries are append-only and read-only from the web. Archiving is requested here and executed by the ops encryption script; backups and restore drills are recorded as metadata only (real backup/restore runs through ops scripts, never a web button). Maintenance mode pauses business writes while active and requires step-up to approve and start.',
          '审计记录只追加、网页只读。归档在此提交申请，由运维加密脚本执行；备份与恢复演练仅登记元数据（真实备份/恢复由运维脚本执行，网页不提供还原入口）。维护模式生效期间暂停业务写入；批准与开始均需再次认证。'
        )}
        meta={
          <span className="inline-flex items-center gap-1">
            <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
            {t('Role-gated: only sections permitted for your account are shown', '按权限裁剪：仅显示当前账户有权限的分区')}
          </span>
        }
      />

      {notice && (
        <InlineAlert tone="success" live="polite" testId="audit-ops-notice">
          {notice}
        </InlineAlert>
      )}
      {actionError && (
        <InlineAlert tone="danger" live="assertive" testId="audit-ops-error">
          {actionError}
        </InlineAlert>
      )}

      <Tabs
        tabs={availableTabs}
        active={tab}
        onChange={next => {
          setTab(next);
          clearMessages();
        }}
        ariaLabel={t('Audit & operations sections', '审计与运维分区')}
        testId="audit-ops-tabs"
      />

      {tab === 'audit' && canAuditRead && (
        <AuditSection
          canExport={canAuditExport}
          archiveRunId={archiveSearch}
          onClearArchive={() => setArchiveSearch(null)}
          onNotice={setNotice}
          onError={setActionError}
        />
      )}

      {tab === 'archives' && canArchive && (
        <ArchivesSection
          canSearch={canAuditRead}
          onNotice={setNotice}
          onError={setActionError}
          onSearchArchive={runId => {
            setArchiveSearch(runId);
            setTab('audit');
            clearMessages();
          }}
        />
      )}

      {tab === 'backups' && canBackup && <BackupsSection onNotice={setNotice} onError={setActionError} />}

      {tab === 'maintenance' && canMaintenance && (
        <MaintenanceSection canLoadBackups={canBackup} onNotice={setNotice} onError={setActionError} />
      )}

      {tab === 'thresholds' && canThresholds && (
        <ThresholdsSection canBusiness={canBusinessThresholds} canAdmin={canAdminThresholds} onNotice={setNotice} onError={setActionError} />
      )}

      {tab === 'alerts' && (canAlerts || canChannels) && (
        <AlertsSection canAlerts={canAlerts} canChannels={canChannels} onNotice={setNotice} onError={setActionError} />
      )}
    </div>
  );
};

/* ========================================================================== */
/* Audit query & export                                                       */
/* ========================================================================== */

interface AuditSectionProps {
  canExport: boolean;
  archiveRunId: string | null;
  onClearArchive: () => void;
  onNotice: (message: string) => void;
  onError: (message: string) => void;
}

const AuditSection: React.FC<AuditSectionProps> = ({ canExport, archiveRunId, onClearArchive, onNotice, onError }) => {
  const { t: ti, language } = useInternalLanguage();
  const zh = language === 'zh';
  const t = (en: string, cn: string) => ti(en, cn);

  const [q, setQ] = useState('');
  const [actor, setActor] = useState('');
  const [action, setAction] = useState('');
  const [targetType, setTargetType] = useState('');
  const [targetId, setTargetId] = useState('');
  const [source, setSource] = useState('');
  const [archived, setArchived] = useState<'' | 'true' | 'false'>('');
  const [privileged, setPrivileged] = useState<'' | 'true' | 'false'>('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [limit, setLimit] = useState(50);
  const [offset, setOffset] = useState(0);
  const [detail, setDetail] = useState<AuditLogRowDto | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const debounced = useDebouncedValue({ q, actor, action, targetType, targetId, source }, 350);
  const effectiveArchived = archiveRunId ? 'true' : archived;
  const fromIso = dateToIsoStart(fromDate);
  const toIso = dateToIsoStart(toDate);

  useEffect(() => {
    setOffset(0);
  }, [q, actor, action, targetType, targetId, source, archived, privileged, fromIso, toIso, archiveRunId, limit]);

  const query: AuditLogQuery = useMemo(
    () => ({
      q: debounced.q.trim() || undefined,
      actor: debounced.actor.trim() || undefined,
      action: debounced.action.trim() || undefined,
      targetType: debounced.targetType.trim() || undefined,
      targetId: debounced.targetId.trim() || undefined,
      source: debounced.source.trim() || undefined,
      archived: effectiveArchived || undefined,
      privileged: privileged || undefined,
      from: fromIso ?? undefined,
      to: toIso ?? undefined,
      archiveRunId: archiveRunId ?? undefined,
      limit,
      offset,
    }),
    [debounced, effectiveArchived, privileged, fromIso, toIso, archiveRunId, limit, offset]
  );

  const state = useAsyncData(() => listAuditLogs(query), [query]);
  const logs = state.data?.logs ?? [];
  const total = state.data?.total ?? logs.length;
  const page = Math.floor(offset / limit) + 1;
  const hasMore = state.data?.hasMore ?? offset + logs.length < total;
  const activeFilterCount = [
    q, actor, action, targetType, targetId, source, archived, privileged, fromDate, toDate,
  ].filter(Boolean).length;

  const clearFilters = () => {
    setQ('');
    setActor('');
    setAction('');
    setTargetType('');
    setTargetId('');
    setSource('');
    setArchived('');
    setPrivileged('');
    setFromDate('');
    setToDate('');
    setOffset(0);
    onClearArchive();
  };

  const exportParams = (): Record<string, unknown> => ({
    ...(debounced.q.trim() ? { q: debounced.q.trim() } : {}),
    ...(debounced.actor.trim() ? { actor: debounced.actor.trim() } : {}),
    ...(debounced.action.trim() ? { action: debounced.action.trim() } : {}),
    ...(debounced.targetType.trim() ? { targetType: debounced.targetType.trim() } : {}),
    ...(debounced.targetId.trim() ? { targetId: debounced.targetId.trim() } : {}),
    ...(debounced.source.trim() ? { source: debounced.source.trim() } : {}),
    ...(effectiveArchived ? { archived: effectiveArchived } : {}),
    ...(privileged ? { privileged } : {}),
    ...(fromIso ? { from: fromIso } : {}),
    ...(toIso ? { to: toIso } : {}),
    ...(archiveRunId ? { archiveRunId } : {}),
  });

  return (
    <div role="tabpanel" id="v1ops-panel-audit" aria-labelledby="v1ops-tab-audit" className="space-y-3" data-testid="audit-section">
      {archiveRunId && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-sky-200 bg-sky-50 px-3 py-2 text-[11px] text-sky-900" data-testid="audit-archive-filter">
          <span>
            {t('Filtered to archive run', '仅显示归档任务')}: <span className="font-mono font-semibold">{archiveRunId}</span>
          </span>
          <button
            type="button"
            onClick={() => {
              onClearArchive();
              setArchived('');
            }}
            data-testid="audit-archive-filter-clear"
            className="fo-btn min-h-[32px] !px-2.5 !text-[11px]"
          >
            {t('Clear archive filter', '清除归档筛选')}
          </button>
        </div>
      )}

      <section className="fo-card p-3 sm:p-4" data-testid="audit-filters" aria-label={t('Audit filters', '审计筛选')}>
        <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
          <label className="block text-[11px] font-semibold text-[var(--muted)]">
            {t('Search (action, actor, target)', '搜索（动作、操作者、对象）')}
            <input
              type="search"
              value={q}
              onChange={event => setQ(event.target.value)}
              placeholder={t('e.g. ORDER_DELETE, admin, order id', '例如 ORDER_DELETE、admin、订单 ID')}
              data-testid="audit-filter-q"
              className="fo-input mt-1"
            />
          </label>
          <label className="block text-[11px] font-semibold text-[var(--muted)]">
            {t('Actor (contains)', '操作者（包含）')}
            <input
              type="text"
              value={actor}
              onChange={event => setActor(event.target.value)}
              placeholder={t('e.g. ada@aoking', '例如 ada@aoking')}
              data-testid="audit-filter-actor"
              className="fo-input mt-1"
            />
          </label>
          <label className="block text-[11px] font-semibold text-[var(--muted)]">
            {t('Action (exact)', '动作（精确）')}
            <input
              type="text"
              value={action}
              onChange={event => setAction(event.target.value)}
              placeholder={t('e.g. ORDER_DELETE_APPROVED', '例如 ORDER_DELETE_APPROVED')}
              data-testid="audit-filter-action"
              className="fo-input mt-1 font-mono"
            />
          </label>
          <label className="block text-[11px] font-semibold text-[var(--muted)]">
            {t('Source (exact)', '来源（精确）')}
            <input
              type="text"
              value={source}
              onChange={event => setSource(event.target.value)}
              placeholder={t('e.g. api, worker, monitor', '例如 api、worker、monitor')}
              data-testid="audit-filter-source"
              className="fo-input mt-1"
            />
          </label>
          <label className="block text-[11px] font-semibold text-[var(--muted)]">
            {t('Target type', '对象类型')}
            <input
              type="text"
              value={targetType}
              onChange={event => setTargetType(event.target.value)}
              placeholder={t('e.g. order, internal_user', '例如 order、internal_user')}
              data-testid="audit-filter-target-type"
              className="fo-input mt-1"
            />
          </label>
          <label className="block text-[11px] font-semibold text-[var(--muted)]">
            {t('Target id', '对象 ID')}
            <input
              type="text"
              value={targetId}
              onChange={event => setTargetId(event.target.value)}
              placeholder={t('UUID or external id', 'UUID 或外部 ID')}
              data-testid="audit-filter-target-id"
              className="fo-input mt-1 font-mono"
            />
          </label>
          <label className="block text-[11px] font-semibold text-[var(--muted)]">
            {t('Archived', '归档状态')}
            <select
              value={archived}
              onChange={event => setArchived(event.target.value as '' | 'true' | 'false')}
              disabled={Boolean(archiveRunId)}
              data-testid="audit-filter-archived"
              className="fo-input mt-1 disabled:opacity-60"
            >
              <option value="">{t('All', '全部')}</option>
              <option value="true">{t('Archived only', '仅已归档')}</option>
              <option value="false">{t('Not archived', '未归档')}</option>
            </select>
          </label>
          <label className="block text-[11px] font-semibold text-[var(--muted)]">
            {t('Privileged', '特权操作')}
            <select
              value={privileged}
              onChange={event => setPrivileged(event.target.value as '' | 'true' | 'false')}
              data-testid="audit-filter-privileged"
              className="fo-input mt-1"
            >
              <option value="">{t('All', '全部')}</option>
              <option value="true">{t('Privileged only', '仅特权')}</option>
              <option value="false">{t('Not privileged', '非特权')}</option>
            </select>
          </label>
          <label className="block text-[11px] font-semibold text-[var(--muted)]">
            {t('From (UTC, inclusive)', '开始日期（UTC，含）')}
            <input
              type="date"
              value={fromDate}
              onChange={event => setFromDate(event.target.value)}
              data-testid="audit-filter-from"
              className="fo-input mt-1"
            />
          </label>
          <label className="block text-[11px] font-semibold text-[var(--muted)]">
            {t('To (UTC, exclusive)', '结束日期（UTC，不含）')}
            <input
              type="date"
              value={toDate}
              onChange={event => setToDate(event.target.value)}
              data-testid="audit-filter-to"
              className="fo-input mt-1"
            />
          </label>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              state.reload();
            }}
            disabled={state.loading}
            data-testid="audit-refresh"
            className="fo-btn inline-flex min-h-[40px] items-center gap-1.5 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${state.loading ? 'animate-spin motion-reduce:animate-none' : ''}`} aria-hidden="true" />
            {t('Refresh', '刷新')}
          </button>
          <button
            type="button"
            onClick={clearFilters}
            disabled={activeFilterCount === 0 && !archiveRunId}
            data-testid="audit-filter-clear"
            className="fo-btn min-h-[40px] disabled:opacity-40"
          >
            {t('Clear filters', '清除筛选')}
          </button>
          <span className="ml-auto text-[11px] text-[var(--muted)]" data-testid="audit-total">
            {t(`${formatInt(total)} matching entries`, `共 ${formatInt(total)} 条匹配记录`)}
          </span>
          <ExportBar
            canExport={canExport}
            permissionHint={t(
              'You do not have audit.export permission, so audit export is not available.',
              '当前账户没有 audit.export 权限，无法导出审计日志。'
            )}
            reportLabel={t('audit log', '审计日志')}
            reportType="AUDIT_LOGS"
            testId="audit-export"
            create={(format, idempotencyKey) => createAuditExport({ format, idempotencyKey, params: exportParams() })}
          />
        </div>
        <p className="mt-2 text-[10px] leading-relaxed text-[var(--muted)]">
          {t(
            'Filters: actor is a substring match; action/source/target/target id/archived/privileged are exact; from/to are UTC [from, to). Exports include masked details/before/after (max 50,000 rows) and never contain session tokens, request/UA hashes or secrets.',
            '筛选：操作者为包含匹配；动作/来源/对象/对象 ID/归档/特权为精确匹配；from/to 为 UTC [from, to)。导出包含脱敏后的 details/before/after（上限 50,000 行），不包含会话令牌、请求/UA 哈希或密钥。'
          )}
        </p>
      </section>

      {state.error ? (
        <ErrorState
          title={t('Audit log could not be loaded', '审计日志加载失败')}
          message={opsErrorMessage(state.error, ti)}
          technicalDetail={errorTechnical(state.error)}
          onRetry={state.reload}
          testId="audit-error-state"
        />
      ) : (
        <DataTable<AuditLogRowDto>
          testId="audit-table"
          caption={t('Audit log entries', '审计日志记录')}
          loading={state.loading && !state.data}
          columns={[
            {
              key: 'time',
              header: t('Time', '时间'),
              render: log => <span className="whitespace-nowrap text-[11px]">{formatUtcDateTime(auditTime(log), zh)}</span>,
            },
            {
              key: 'actor',
              header: t('Actor', '操作者'),
              render: log => (
                <div className="min-w-0">
                  <div className="truncate text-[11px] font-semibold">{auditText(log, 'actorLabel', 'actor_label') || '—'}</div>
                  <div className="truncate font-mono text-[10px] text-[var(--muted)]">{auditText(log, 'actorRole', 'actor_role') || auditText(log, 'actorType', 'actor_type')}</div>
                </div>
              ),
            },
            {
              key: 'action',
              header: t('Action', '动作'),
              render: log => (
                <div className="min-w-0">
                  <code className="break-all font-mono text-[11px] font-semibold text-[var(--ink)]">{auditText(log, 'action', 'action')}</code>
                  <div className="mt-0.5 flex flex-wrap gap-1">
                    {Boolean(auditField(log, 'privileged', 'privileged')) && <StatusBadge value="mandatory" label={t('Privileged', '特权')} tone="orange" />}
                    {auditText(log, 'archiveRunId', 'archive_run_id') && <StatusBadge value="archived" label={t('Archived', '已归档')} tone="info" />}
                  </div>
                </div>
              ),
            },
            {
              key: 'target',
              header: t('Target', '对象'),
              render: log => (
                <div className="min-w-0 text-[11px]">
                  <div>{auditText(log, 'targetType', 'target_type') || '—'}</div>
                  <div className="truncate font-mono text-[10px] text-[var(--muted)]">{auditText(log, 'targetId', 'target_id')}</div>
                </div>
              ),
            },
            {
              key: 'source',
              header: t('Source', '来源'),
              hideOnMobile: true,
              render: log => <span className="text-[11px]">{auditText(log, 'source', 'source') || '—'}</span>,
            },
            {
              key: 'actions',
              header: '',
              align: 'right',
              render: log => (
                <div className="flex flex-wrap justify-end gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setDetail(log);
                      setExpandedId(null);
                    }}
                    data-testid={`audit-detail-open-${log.id}`}
                    className="fo-btn min-h-[34px] !px-2.5 !text-[11px]"
                  >
                    {t('Details', '详情')}
                  </button>
                  <button
                    type="button"
                    onClick={() => setExpandedId(current => (current === log.id ? null : log.id))}
                    aria-expanded={expandedId === log.id}
                    data-testid={`audit-inline-${log.id}`}
                    className="fo-btn min-h-[34px] !px-2.5 !text-[11px]"
                  >
                    {expandedId === log.id ? t('Hide', '收起') : t('Quick view', '快览')}
                  </button>
                </div>
              ),
            },
          ]}
          rows={logs}
          rowKey={log => log.id}
          rowTestId={log => `audit-row-${log.id}`}
          footer={
            <PaginationBar
              testId="audit-pagination"
              page={page}
              pageSize={limit}
              total={total}
              hasMore={hasMore}
              pageSizeOptions={AUDIT_PAGE_SIZES}
              onPageChange={next => setOffset((Math.max(1, next) - 1) * limit)}
              onPageSizeChange={next => {
                setLimit(next);
                setOffset(0);
              }}
            />
          }
          empty={
            <EmptyState
              icon={<FileSearch className="h-5 w-5" />}
              title={t('No audit entries match the filters', '没有匹配的审计记录')}
              description={t('Widen the time range or clear the filters. Audit entries are append-only and cannot be edited or deleted from the web.', '可放宽时间范围或清除筛选。审计记录只追加，网页不提供编辑或删除。')}
              action={activeFilterCount > 0 || archiveRunId ? { label: t('Clear filters', '清除筛选'), onClick: clearFilters } : { label: t('Refresh', '刷新'), onClick: state.reload }}
              testId="audit-empty"
            />
          }
        />
      )}

      {expandedId && (() => {
        const log = logs.find(entry => entry.id === expandedId);
        if (!log) return null;
        return (
          <div className="fo-card space-y-1 p-3 text-[11px]" data-testid="audit-inline-panel">
            <div className="font-bold">{t('Quick view', '快览')} · <span className="font-mono">{auditText(log, 'action', 'action')}</span></div>
            <div>
              <span className="font-semibold">{t('Reason', '原因')}:</span> {auditText(log, 'reason', 'reason') || '—'}
            </div>
            <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-[var(--subtle-bg)] p-2 font-mono text-[10px]">
              {pretty({ details: auditField(log, 'details', 'details'), before: auditField(log, 'beforeData', 'before_data'), after: auditField(log, 'afterData', 'after_data') })}
            </pre>
          </div>
        );
      })()}

      <Modal
        open={detail !== null}
        onClose={() => setDetail(null)}
        title={detail ? `${t('Audit entry', '审计记录')} · ${auditText(detail, 'action', 'action')}` : t('Audit entry', '审计记录')}
        description={detail ? `${formatUtcDateTime(auditTime(detail), zh)} · ${auditText(detail, 'actorLabel', 'actor_label')}` : undefined}
        size="lg"
        testId="audit-detail-modal"
        footer={
          <button type="button" onClick={() => setDetail(null)} className="fo-btn min-h-[42px]">
            {t('Close', '关闭')}
          </button>
        }
      >
        {detail && (
          <div className="space-y-3" data-testid="audit-detail-body">
            <div className="grid gap-2 sm:grid-cols-2">
              <div className="rounded-xl border border-[var(--line)] bg-[var(--subtle-bg)] p-2.5 text-[11px]">
                <div className="font-bold">{t('Actor', '操作者')}</div>
                <div>{auditText(detail, 'actorLabel', 'actor_label') || '—'}</div>
                <div className="font-mono text-[10px] text-[var(--muted)]">
                  {auditText(detail, 'actorType', 'actor_type')} · {auditText(detail, 'actorRole', 'actor_role')} · {auditText(detail, 'actorId', 'actor_id')}
                </div>
              </div>
              <div className="rounded-xl border border-[var(--line)] bg-[var(--subtle-bg)] p-2.5 text-[11px]">
                <div className="font-bold">{t('Target', '对象')}</div>
                <div>{auditText(detail, 'targetType', 'target_type') || '—'}</div>
                <div className="break-all font-mono text-[10px] text-[var(--muted)]">{auditText(detail, 'targetId', 'target_id')}</div>
              </div>
            </div>
            <div className="grid gap-2 sm:grid-cols-2">
              <div className="rounded-xl border border-[var(--line)] bg-[var(--subtle-bg)] p-2.5 text-[11px]">
                <div className="font-bold">{t('Reason / source', '原因 / 来源')}</div>
                <div>{auditText(detail, 'reason', 'reason') || '—'}</div>
                <div className="text-[10px] text-[var(--muted)]">
                  {t('Source', '来源')}: {auditText(detail, 'source', 'source') || '—'} · {t('Privileged', '特权')}: {auditField(detail, 'privileged', 'privileged') ? t('Yes', '是') : t('No', '否')}
                </div>
              </div>
              <div className="rounded-xl border border-[var(--line)] bg-[var(--subtle-bg)] p-2.5 text-[11px]">
                <div className="font-bold">{t('Archive / step-up', '归档 / 再次认证')}</div>
                <div className="break-all font-mono text-[10px] text-[var(--muted)]">
                  {t('Archive run', '归档任务')}: {auditText(detail, 'archiveRunId', 'archive_run_id') || '—'}
                </div>
                <div className="break-all font-mono text-[10px] text-[var(--muted)]">
                  {t('Step-up challenge', '再次认证挑战')}: {auditText(detail, 'stepUpChallengeId', 'step_up_challenge_id') || '—'}
                </div>
                <div className="break-all font-mono text-[10px] text-[var(--muted)]">
                  {t('On behalf of', '代操作对象')}: {auditText(detail, 'onBehalfOfUserId', 'on_behalf_of_user_id') || '—'}
                </div>
              </div>
            </div>
            <div>
              <div className="mb-1 text-xs font-bold">{t('Details (masked by the server)', '详情（服务端已脱敏）')}</div>
              <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-[var(--subtle-bg)] p-2 font-mono text-[10px]">{pretty(auditField(detail, 'details', 'details'))}</pre>
            </div>
            {Boolean(auditField(detail, 'beforeData', 'before_data') || auditField(detail, 'afterData', 'after_data')) && (
              <div className="grid gap-2 sm:grid-cols-2">
                <div>
                  <div className="mb-1 text-xs font-bold">{t('Before', '变更前')}</div>
                  <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-[var(--subtle-bg)] p-2 font-mono text-[10px]">{pretty(auditField(detail, 'beforeData', 'before_data'))}</pre>
                </div>
                <div>
                  <div className="mb-1 text-xs font-bold">{t('After', '变更后')}</div>
                  <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-[var(--subtle-bg)] p-2 font-mono text-[10px]">{pretty(auditField(detail, 'afterData', 'after_data'))}</pre>
                </div>
              </div>
            )}
            <p className="text-[10px] leading-relaxed text-[var(--muted)]">
              {t(
                'Audit entries are append-only. Secrets, passwords, tokens and full credentials are never logged; details/before/after are masked by the server.',
                '审计记录只追加。密钥、密码、令牌与完整凭据不会写入日志；details/before/after 由服务端脱敏。'
              )}
            </p>
          </div>
        )}
      </Modal>
    </div>
  );
};

/* ========================================================================== */
/* Audit archives                                                             */
/* ========================================================================== */

interface ArchivesSectionProps {
  canSearch: boolean;
  onNotice: (message: string) => void;
  onError: (message: string) => void;
  onSearchArchive: (runId: string) => void;
}

const ArchivesSection: React.FC<ArchivesSectionProps> = ({ canSearch, onNotice, onError, onSearchArchive }) => {
  const { t: ti, language } = useInternalLanguage();
  const zh = language === 'zh';
  const t = (en: string, cn: string) => ti(en, cn);
  const [createOpen, setCreateOpen] = useState(false);
  const [category, setCategory] = useState('STANDARD');
  const [periodStart, setPeriodStart] = useState('');
  const [periodEnd, setPeriodEnd] = useState('');
  const [formError, setFormError] = useState('');
  const [busy, setBusy] = useState(false);
  const [detailRun, setDetailRun] = useState<AuditArchiveRunDto | null>(null);
  const [detail, setDetail] = useState<AuditArchiveDetailResponse | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');

  const state = useAsyncData(() => listAuditArchives(50), []);
  const runs = state.data ?? [];

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const start = dateToIsoStart(periodStart);
    const end = dateToIsoStart(periodEnd);
    if (!start || !end) {
      setFormError(t('Enter the archive period start and end dates.', '请输入归档期间的开始与结束日期。'));
      return;
    }
    if (new Date(end).getTime() <= new Date(start).getTime()) {
      setFormError(t('The archive period end must be after the start.', '归档期间结束必须晚于开始。'));
      return;
    }
    setFormError('');
    setBusy(true);
    try {
      await createAuditArchive({ category, periodStart: start, periodEnd: end });
      setCreateOpen(false);
      setPeriodStart('');
      setPeriodEnd('');
      onNotice(
        t(
          'Archive run requested (pending). The encrypted archive and bookkeeping are executed by scripts/v1/archive-audit.mjs; audit rows are never deleted.',
          '归档任务已创建（pending）。加密归档与回写由 scripts/v1/archive-audit.mjs 执行；审计记录不会被删除。'
        )
      );
      onError('');
      state.reload();
    } catch (err) {
      setFormError(opsErrorMessage(err, ti));
    } finally {
      setBusy(false);
    }
  };

  const openDetail = async (run: AuditArchiveRunDto) => {
    setDetailRun(run);
    setDetail(null);
    setDetailError('');
    setDetailLoading(true);
    try {
      setDetail(await getAuditArchive(run.id));
    } catch (err) {
      setDetailError(opsErrorMessage(err, ti));
    } finally {
      setDetailLoading(false);
    }
  };

  return (
    <div role="tabpanel" id="v1ops-panel-archives" aria-labelledby="v1ops-tab-archives" className="space-y-3" data-testid="archives-section">
      <InlineAlert tone="info" testId="archives-explainer">
        {t(
          'Archiving is non-destructive: audit rows are never deleted. Create a pending run here, then run scripts/v1/archive-audit.mjs --apply --confirm=ARCHIVE-AUDIT --record-run with the run id on the controlled ops host to write the encrypted archive and bookkeeping. Completed runs can be searched in the audit tab with archived=true + archiveRunId.',
          '归档为非破坏性操作：不会删除任何审计记录。在此创建 pending 任务后，由受控运维主机执行 scripts/v1/archive-audit.mjs --apply --confirm=ARCHIVE-AUDIT --record-run（带 run id）写入加密归档与回写；完成后可在审计页以 archived=true + archiveRunId 检索。'
        )}
      </InlineAlert>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => {
            state.reload();
            onError('');
          }}
          disabled={state.loading}
          data-testid="archives-refresh"
          className="fo-btn inline-flex min-h-[40px] items-center gap-1.5 disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${state.loading ? 'animate-spin motion-reduce:animate-none' : ''}`} aria-hidden="true" />
          {t('Refresh', '刷新')}
        </button>
        <button
          type="button"
          onClick={() => {
            setCategory('STANDARD');
            setPeriodStart('');
            setPeriodEnd('');
            setFormError('');
            setCreateOpen(true);
          }}
          data-testid="archive-create"
          className="fo-btn fo-btn-primary inline-flex min-h-[40px] items-center gap-1.5"
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
          {t('Request archive run', '申请归档任务')}
        </button>
      </div>

      {state.error ? (
        <ErrorState
          title={t('Archive runs could not be loaded', '归档任务加载失败')}
          message={opsErrorMessage(state.error, ti)}
          technicalDetail={errorTechnical(state.error)}
          onRetry={state.reload}
          testId="archives-error-state"
        />
      ) : (
        <DataTable<AuditArchiveRunDto>
          testId="archives-table"
          caption={t('Audit archive runs', '审计归档任务')}
          loading={state.loading && !state.data}
          columns={[
            {
              key: 'created',
              header: t('Created', '创建时间'),
              render: run => <span className="text-[11px]">{formatUtcDateTime(run.createdAt, zh)}</span>,
            },
            {
              key: 'category',
              header: t('Category', '类别'),
              render: run => <span className="font-mono text-[11px] font-semibold">{run.category}</span>,
            },
            {
              key: 'period',
              header: t('Period', '期间'),
              render: run => (
                <span className="text-[11px]">
                  {formatDateOnly(run.periodStart)} → {formatDateOnly(run.periodEnd)}
                </span>
              ),
            },
            {
              key: 'status',
              header: t('Status', '状态'),
              render: run => (
                <StatusBadge
                  value={run.status}
                  label={run.status}
                  tone={run.status === 'completed' ? 'success' : run.status === 'failed' ? 'danger' : run.status === 'running' ? 'info' : 'warning'}
                  testId={`archive-status-${run.id}`}
                />
              ),
            },
            {
              key: 'rows',
              header: t('Rows', '行数'),
              align: 'right',
              render: run => <span className="tabular-nums text-[11px]">{formatInt(run.rowCount)}</span>,
            },
            {
              key: 'completed',
              header: t('Completed', '完成时间'),
              hideOnMobile: true,
              render: run => <span className="text-[11px]">{formatUtcDateTime(run.completedAt, zh)}</span>,
            },
            {
              key: 'actions',
              header: '',
              align: 'right',
              render: run => (
                <div className="flex flex-wrap justify-end gap-1.5">
                  <button
                    type="button"
                    onClick={() => void openDetail(run)}
                    data-testid={`archive-detail-open-${run.id}`}
                    className="fo-btn min-h-[34px] !px-2.5 !text-[11px]"
                  >
                    {t('Details', '详情')}
                  </button>
                  {canSearch && run.status === 'completed' && (
                    <button
                      type="button"
                      onClick={() => onSearchArchive(run.id)}
                      data-testid={`archive-search-${run.id}`}
                      className="fo-btn fo-btn-primary min-h-[34px] !px-2.5 !text-[11px]"
                    >
                      <Search className="h-3.5 w-3.5" aria-hidden="true" />
                      {t('Search logs', '检索日志')}
                    </button>
                  )}
                </div>
              ),
            },
          ]}
          rows={runs}
          rowKey={run => run.id}
          rowTestId={run => `archive-row-${run.id}`}
          empty={
            <EmptyState
              icon={<Archive className="h-5 w-5" />}
              title={t('No archive runs yet', '暂无归档任务')}
              description={t('Request an archive run for a retention category and period; execution is performed by the ops script.', '可按保留类别与期间申请归档任务；实际执行由运维脚本完成。')}
              action={{ label: t('Request archive run', '申请归档任务'), onClick: () => setCreateOpen(true) }}
              testId="archives-empty"
            />
          }
        />
      )}

      <Modal
        open={createOpen}
        onClose={() => {
          if (!busy) setCreateOpen(false);
        }}
        title={t('Request audit archive run', '申请审计归档任务')}
        description={t(
          'Creates a pending archive run for the selected retention category and UTC period. It does not archive or delete rows by itself; complete it with the ops script on the controlled host.',
          '为所选保留类别与 UTC 期间创建 pending 归档任务；本操作不会自行归档或删除记录，需在受控主机上以运维脚本完成。'
        )}
        size="md"
        busy={busy}
        testId="archive-create-modal"
        footer={
          <>
            <button type="button" onClick={() => setCreateOpen(false)} disabled={busy} className="fo-btn min-h-[42px] disabled:opacity-50">
              {t('Cancel', '取消')}
            </button>
            <button type="submit" form="archive-create-form" disabled={busy} data-testid="archive-create-submit" className="fo-btn fo-btn-primary min-h-[42px] disabled:opacity-50">
              {busy ? t('Creating…', '创建中…') : t('Create pending run', '创建 pending 任务')}
            </button>
          </>
        }
      >
        <form id="archive-create-form" onSubmit={submit} className="space-y-3" noValidate>
          <FormField id="archive-category" label={t('Retention category', '保留类别')} required hint={t('STANDARD: ordinary audit logs (365 online days). AUTH/SECURITY/CRITICAL_*: conservative 1825-day policies; no deletion is enabled.', 'STANDARD：普通审计日志（在线 365 天）。AUTH/SECURITY/CRITICAL_*：保守 1825 天策略；不启用删除。')}>
            <select id="archive-category" value={category} onChange={event => setCategory(event.target.value)} data-testid="archive-create-category" className="fo-input">
              {ARCHIVE_CATEGORIES.map(value => (
                <option key={value} value={value}>{value}</option>
              ))}
            </select>
          </FormField>
          <div className="grid gap-3 sm:grid-cols-2">
            <FormField id="archive-start" label={t('Period start (UTC, inclusive)', '期间开始（UTC，含）')} required>
              <input id="archive-start" type="date" value={periodStart} onChange={event => setPeriodStart(event.target.value)} data-testid="archive-create-start" className="fo-input" />
            </FormField>
            <FormField id="archive-end" label={t('Period end (UTC, exclusive)', '期间结束（UTC，不含）')} required>
              <input id="archive-end" type="date" value={periodEnd} onChange={event => setPeriodEnd(event.target.value)} data-testid="archive-create-end" className="fo-input" />
            </FormField>
          </div>
          {formError && (
            <InlineAlert tone="danger" live="assertive" testId="archive-create-error">
              {formError}
            </InlineAlert>
          )}
        </form>
      </Modal>

      <Modal
        open={detailRun !== null}
        onClose={() => {
          setDetailRun(null);
          setDetail(null);
          setDetailError('');
        }}
        title={t('Archive run details', '归档任务详情')}
        description={detailRun ? `${detailRun.category} · ${formatDateOnly(detailRun.periodStart)} → ${formatDateOnly(detailRun.periodEnd)}` : undefined}
        size="lg"
        testId="archive-detail-modal"
        footer={
          <>
            <button
              type="button"
              onClick={() => {
                setDetailRun(null);
                setDetail(null);
              }}
              className="fo-btn min-h-[42px]"
            >
              {t('Close', '关闭')}
            </button>
            {detailRun && canSearch && detailRun.status === 'completed' && (
              <button
                type="button"
                onClick={() => {
                  const id = detailRun.id;
                  setDetailRun(null);
                  setDetail(null);
                  onSearchArchive(id);
                }}
                data-testid="archive-detail-search"
                className="fo-btn fo-btn-primary inline-flex min-h-[42px] items-center gap-1.5"
              >
                <Search className="h-3.5 w-3.5" aria-hidden="true" />
                {t('Search archived logs', '检索该归档日志')}
              </button>
            )}
          </>
        }
      >
        {detailLoading ? (
          <div className="py-8 text-center text-xs text-[var(--muted)]">{t('Loading archive run…', '正在加载归档任务…')}</div>
        ) : detailError ? (
          <ErrorState message={detailError} testId="archive-detail-error" />
        ) : detail ? (
          <div className="space-y-3" data-testid="archive-detail-body">
            <div className="grid gap-2 sm:grid-cols-2">
              <div className="rounded-xl border border-[var(--line)] bg-[var(--subtle-bg)] p-2.5 text-[11px]">
                <div className="font-bold">{t('Run', '任务')}</div>
                <div className="break-all font-mono text-[10px] text-[var(--muted)]">{detail.run.id}</div>
                <div className="mt-1">
                  {t('Status', '状态')}: <StatusBadge value={detail.run.status} label={detail.run.status} tone={detail.run.status === 'completed' ? 'success' : detail.run.status === 'failed' ? 'danger' : 'warning'} />
                </div>
                <div className="mt-1">
                  {t('Rows', '行数')}: {formatInt(detail.run.rowCount)} · {t('Items listed', '列出的条目')}: {detail.items.length}
                  {detail.itemsTruncated ? ` (${t('truncated to first 500', '仅列前 500 条')})` : ''}
                </div>
              </div>
              <div className="rounded-xl border border-[var(--line)] bg-[var(--subtle-bg)] p-2.5 text-[11px]">
                <div className="font-bold">{t('Archive integrity', '归档完整性')}</div>
                <div className="break-all font-mono text-[10px] text-[var(--muted)]">
                  {t('Storage key', '存储标识')}: {detail.run.archiveStorageKey ?? '—'}
                </div>
                <div className="break-all font-mono text-[10px] text-[var(--muted)]">
                  SHA-256: {detail.run.archiveSha256 ?? '—'}
                </div>
                <div className="break-all font-mono text-[10px] text-[var(--muted)]">
                  {t('Encryption key ref', '加密密钥引用')}: {detail.run.encryptionKeyRef ?? '—'}
                </div>
                <div className="text-[10px] text-[var(--muted)]">
                  {t('Started', '开始')}: {formatUtcDateTime(detail.run.startedAt, zh)} · {t('Completed', '完成')}: {formatUtcDateTime(detail.run.completedAt, zh)}
                </div>
              </div>
            </div>
            <InlineAlert tone="info" testId="archive-detail-note">
              {detail.note}
            </InlineAlert>
            <div>
              <div className="mb-1 text-xs font-bold">{t('Archived audit entries (first 500)', '已归档审计条目（前 500 条）')}</div>
              {detail.items.length === 0 ? (
                <p className="text-[11px] text-[var(--muted)]">{t('No items recorded yet; completion is written back by the archive script.', '尚未记录条目；完成后由归档脚本回写。')}</p>
              ) : (
                <ul className="max-h-56 space-y-1 overflow-y-auto rounded-lg border border-[var(--line)] p-2 font-mono text-[10px]" data-testid="archive-detail-items">
                  {detail.items.map(item => (
                    <li key={item.auditLogId} className="flex flex-wrap items-center justify-between gap-2">
                      <span className="break-all">{item.auditLogId}</span>
                      <span className="text-[var(--muted)]">{formatUtcDateTime(item.auditCreatedAt, zh)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        ) : null}
      </Modal>
    </div>
  );
};

/* ========================================================================== */
/* Backups & restore drills                                                   */
/* ========================================================================== */

interface BackupsSectionProps {
  onNotice: (message: string) => void;
  onError: (message: string) => void;
}

const BackupsSection: React.FC<BackupsSectionProps> = ({ onNotice, onError }) => {
  const { t: ti, language } = useInternalLanguage();
  const zh = language === 'zh';
  const t = (en: string, cn: string) => ti(en, cn);
  const backupsState = useAsyncData(() => listBackups(50), []);
  const drillsState = useAsyncData(() => listRestoreDrills(50), []);
  const backups = backupsState.data ?? [];
  const drills = drillsState.data ?? [];

  const [backupOpen, setBackupOpen] = useState(false);
  const [drillOpen, setDrillOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState('');

  // Backup form
  const [bType, setBType] = useState('manual_full');
  const [bStatus, setBStatus] = useState('completed');
  const [bCompletedAt, setBCompletedAt] = useState('');
  const [bSize, setBSize] = useState('');
  const [bChecksum, setBChecksum] = useState('');
  const [bStorage, setBStorage] = useState('');
  const [bKeyRef, setBKeyRef] = useState('');
  const [bRpo, setBRpo] = useState('');
  const [bNotes, setBNotes] = useState('');

  // Drill form
  const [dBackupId, setDBackupId] = useState('');
  const [dStatus, setDStatus] = useState('passed');
  const [dCompletedAt, setDCompletedAt] = useState('');
  const [dDuration, setDDuration] = useState('');
  const [dRpo, setDRpo] = useState('');
  const [dRto, setDRto] = useState('');
  const [dNotes, setDNotes] = useState('');

  const openBackup = () => {
    setBType('manual_full');
    setBStatus('completed');
    setBCompletedAt('');
    setBSize('');
    setBChecksum('');
    setBStorage('');
    setBKeyRef('');
    setBRpo('');
    setBNotes('');
    setFormError('');
    setBackupOpen(true);
  };
  const openDrill = () => {
    setDBackupId(backups[0]?.id ?? '');
    setDStatus('passed');
    setDCompletedAt('');
    setDDuration('');
    setDRpo('');
    setDRto('');
    setDNotes('');
    setFormError('');
    setDrillOpen(true);
  };

  const submitBackup = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const terminal = bStatus === 'completed' || bStatus === 'verified';
    const checksum = bChecksum.trim();
    const storage = bStorage.trim();
    if (checksum && !/^[a-f0-9]{64}$/.test(checksum)) {
      setFormError(t('The SHA-256 checksum must be 64 lower-case hex characters.', 'SHA-256 校验值必须为 64 位小写十六进制字符。'));
      return;
    }
    if (terminal && (!checksum || !storage)) {
      setFormError(t('Completed/verified backups require both the SHA-256 checksum and the storage location reference.', '状态为 completed/verified 的备份必须填写 SHA-256 校验值与存储位置引用。'));
      return;
    }
    const completedAt = dateTimeInputToIso(bCompletedAt);
    setFormError('');
    setBusy(true);
    try {
      await createBackup({
        backupType: bType as never,
        status: bStatus as never,
        ...(completedAt ? { completedAt } : {}),
        ...(bSize.trim() ? { sizeBytes: Number(bSize) } : {}),
        ...(checksum ? { checksumSha256: checksum } : {}),
        ...(storage ? { storageLocationRef: storage } : {}),
        ...(bKeyRef.trim() ? { encryptionKeyRef: bKeyRef.trim() } : {}),
        ...(bRpo.trim() ? { rpoMinutes: Number(bRpo) } : {}),
        ...(bNotes.trim() ? { notes: bNotes.trim() } : {}),
      });
      setBackupOpen(false);
      onNotice(t('Backup metadata recorded. No backup artifact is created by the API; the real backup runs through the ops script.', '备份元数据已登记。API 不创建备份文件；真实备份由运维脚本执行。'));
      onError('');
      backupsState.reload();
    } catch (err) {
      setFormError(opsErrorMessage(err, ti));
    } finally {
      setBusy(false);
    }
  };

  const submitDrill = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const completedAt = dateTimeInputToIso(dCompletedAt);
    setFormError('');
    setBusy(true);
    try {
      await createRestoreDrill({
        backupRunId: dBackupId || null,
        status: dStatus as never,
        ...(completedAt ? { completedAt } : {}),
        ...(dDuration.trim() ? { durationSeconds: Number(dDuration) } : {}),
        ...(dRpo.trim() ? { rpoMinutes: Number(dRpo) } : {}),
        ...(dRto.trim() ? { rtoMinutes: Number(dRto) } : {}),
        ...(dNotes.trim() ? { notes: dNotes.trim() } : {}),
      });
      setDrillOpen(false);
      onNotice(t('Restore-drill metadata recorded. The API does not restore anything; real drill execution follows the controlled ops procedure.', '恢复演练元数据已登记。API 不执行任何恢复；真实演练按受控运维流程执行。'));
      onError('');
      drillsState.reload();
    } catch (err) {
      setFormError(opsErrorMessage(err, ti));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div role="tabpanel" id="v1ops-panel-backups" aria-labelledby="v1ops-tab-backups" className="space-y-4" data-testid="backups-section">
      <InlineAlert tone="warning" testId="backups-explainer">
        {t(
          'This page records and displays backup/restore metadata only. It provides no web button to restore the database or restore a snapshot; real backups, encrypted offsite copies and restore drills run through the controlled ops scripts on the designated host (R08-Q06/Q08). Encryption-key references are labels only — no key material is stored or shown here.',
          '本页仅登记与展示备份/恢复元数据，不提供网页还原数据库或恢复快照的按钮；真实备份、异地加密副本与恢复演练由受控运维主机上的脚本执行（R08-Q06/Q08）。加密密钥引用仅为标识，不存储或显示任何密钥内容。'
        )}
      </InlineAlert>

      <SectionCard
        title={t('Backup runs', '备份记录')}
        description={t('Metadata for daily full, hourly WAL/PITR capability, pre-upgrade and manual backups (no artifact stored by this API).', '每日完整备份、小时级 WAL/PITR 能力、升级前与手动备份的元数据（本 API 不保存备份文件）。')}
        testId="backups-card"
        actions={
          <>
            <button type="button" onClick={backupsState.reload} disabled={backupsState.loading} data-testid="backups-refresh" className="fo-btn inline-flex min-h-[40px] items-center gap-1.5 disabled:opacity-50">
              <RefreshCw className={`h-3.5 w-3.5 ${backupsState.loading ? 'animate-spin motion-reduce:animate-none' : ''}`} aria-hidden="true" />
              {t('Refresh', '刷新')}
            </button>
            <button type="button" onClick={openBackup} data-testid="backup-create" className="fo-btn fo-btn-primary inline-flex min-h-[40px] items-center gap-1.5">
              <Plus className="h-4 w-4" aria-hidden="true" />
              {t('Record backup', '登记备份')}
            </button>
          </>
        }
      >
        {backupsState.error ? (
          <ErrorState title={t('Backups could not be loaded', '备份记录加载失败')} message={opsErrorMessage(backupsState.error, ti)} technicalDetail={errorTechnical(backupsState.error)} onRetry={backupsState.reload} testId="backups-error-state" />
        ) : (
          <DataTable<BackupRunDto>
            testId="backups-table"
            caption={t('Backup runs', '备份记录')}
            loading={backupsState.loading && !backupsState.data}
            columns={[
              {
                key: 'type',
                header: t('Type', '类型'),
                render: row => (
                  <div className="min-w-0">
                    <div className="text-[11px] font-semibold">{BACKUP_TYPES.find(type => type.value === row.backupType)?.[zh ? 'zh' : 'en'] ?? row.backupType}</div>
                    <div className="font-mono text-[10px] text-[var(--muted)]">{row.backupType}</div>
                  </div>
                ),
              },
              { key: 'status', header: t('Status', '状态'), render: row => <StatusBadge value={row.status} label={row.status} tone={backupStatusTone(row.status)} testId={`backup-status-${row.id}`} /> },
              { key: 'completed', header: t('Completed', '完成时间'), render: row => <span className="text-[11px]">{formatUtcDateTime(row.completedAt, zh)}</span> },
              { key: 'size', header: t('Size', '大小'), align: 'right', render: row => <span className="tabular-nums text-[11px]">{formatBytes(row.sizeBytes)}</span> },
              {
                key: 'checksum',
                header: t('Checksum / storage', '校验 / 存储'),
                hideOnMobile: true,
                render: row => (
                  <div className="max-w-[220px] text-[10px]">
                    <div className="truncate font-mono text-[var(--muted)]" title={row.checksumSha256 ?? ''}>{row.checksumSha256 ? `${row.checksumSha256.slice(0, 16)}…` : '—'}</div>
                    <div className="truncate text-[var(--muted)]" title={row.storageLocationRef ?? ''}>{row.storageLocationRef ?? '—'}</div>
                  </div>
                ),
              },
              { key: 'rpo', header: t('RPO (min)', 'RPO（分钟）'), align: 'right', hideOnMobile: true, render: row => <span className="tabular-nums text-[11px]">{row.rpoMinutes ?? 'N/A'}</span> },
              { key: 'error', header: t('Error', '错误'), render: row => <span className="text-[10px] text-rose-700">{row.errorCode ?? '—'}</span> },
              { key: 'notes', header: t('Notes', '备注'), hideOnMobile: true, render: row => <span className="block max-w-[180px] break-words text-[11px] text-[var(--muted)]">{row.notes || '—'}</span> },
            ]}
            rows={backups}
            rowKey={row => row.id}
            rowTestId={row => `backup-row-${row.id}`}
            empty={<EmptyState icon={<DatabaseBackup className="h-5 w-5" />} title={t('No backups recorded yet', '暂无备份记录')} description={t('Record backup metadata after the ops script completes (checksum + storage reference are required for completed/verified states).', '运维脚本完成后登记备份元数据（completed/verified 状态必须填写校验值与存储引用）。')} action={{ label: t('Record backup', '登记备份'), onClick: openBackup }} testId="backups-empty" />}
          />
        )}
      </SectionCard>

      <SectionCard
        title={t('Restore drills', '恢复演练记录')}
        description={t('Metadata for planned/running/passed/failed restore drills (RPO/RTO records). Real drills run on the controlled ops host and are verified by QA/ops.', '计划/进行中/通过/失败的恢复演练元数据（RPO/RTO 记录）。真实演练在受控运维主机执行并由 QA/运维验证。')}
        testId="drills-card"
        actions={
          <>
            <button type="button" onClick={drillsState.reload} disabled={drillsState.loading} data-testid="drills-refresh" className="fo-btn inline-flex min-h-[40px] items-center gap-1.5 disabled:opacity-50">
              <RefreshCw className={`h-3.5 w-3.5 ${drillsState.loading ? 'animate-spin motion-reduce:animate-none' : ''}`} aria-hidden="true" />
              {t('Refresh', '刷新')}
            </button>
            <button type="button" onClick={openDrill} data-testid="drill-create" className="fo-btn fo-btn-primary inline-flex min-h-[40px] items-center gap-1.5">
              <Plus className="h-4 w-4" aria-hidden="true" />
              {t('Record drill', '登记演练')}
            </button>
          </>
        }
      >
        {drillsState.error ? (
          <ErrorState title={t('Restore drills could not be loaded', '恢复演练加载失败')} message={opsErrorMessage(drillsState.error, ti)} technicalDetail={errorTechnical(drillsState.error)} onRetry={drillsState.reload} testId="drills-error-state" />
        ) : (
          <DataTable<RestoreDrillDto>
            testId="drills-table"
            caption={t('Restore drills', '恢复演练记录')}
            loading={drillsState.loading && !drillsState.data}
            columns={[
              { key: 'status', header: t('Status', '状态'), render: row => <StatusBadge value={row.status} label={row.status} tone={backupStatusTone(row.status)} testId={`drill-status-${row.id}`} /> },
              { key: 'completed', header: t('Completed', '完成时间'), render: row => <span className="text-[11px]">{formatUtcDateTime(row.completedAt, zh)}</span> },
              { key: 'duration', header: t('Duration (s)', '耗时（秒）'), align: 'right', render: row => <span className="tabular-nums text-[11px]">{row.durationSeconds ?? 'N/A'}</span> },
              { key: 'rpo', header: t('RPO (min)', 'RPO（分钟）'), align: 'right', render: row => <span className="tabular-nums text-[11px]">{row.rpoMinutes ?? 'N/A'}</span> },
              { key: 'rto', header: t('RTO (min)', 'RTO（分钟）'), align: 'right', render: row => <span className="tabular-nums text-[11px]">{row.rtoMinutes ?? 'N/A'}</span> },
              { key: 'backup', header: t('Backup run', '关联备份'), hideOnMobile: true, render: row => <span className="break-all font-mono text-[10px] text-[var(--muted)]">{row.backupRunId ?? '—'}</span> },
              { key: 'notes', header: t('Notes', '备注'), hideOnMobile: true, render: row => <span className="block max-w-[180px] break-words text-[11px] text-[var(--muted)]">{row.notes || '—'}</span> },
            ]}
            rows={drills}
            rowKey={row => row.id}
            rowTestId={row => `drill-row-${row.id}`}
            empty={<EmptyState icon={<History className="h-5 w-5" />} title={t('No restore drills recorded yet', '暂无恢复演练记录')} description={t('Record the planned/passed/failed drill with RPO/RTO after running the controlled drill.', '执行受控演练后登记计划/通过/失败结果与 RPO/RTO。')} action={{ label: t('Record drill', '登记演练'), onClick: openDrill }} testId="drills-empty" />}
          />
        )}
      </SectionCard>

      {/* Backup create modal */}
      <Modal
        open={backupOpen}
        onClose={() => {
          if (!busy) setBackupOpen(false);
        }}
        title={t('Record backup run', '登记备份记录')}
        description={t(
          'Records backup metadata only. For completed/verified states, a 64-hex SHA-256 checksum and a storage location reference are required. Never paste encryption keys or credentials here — record only a key reference label.',
          '仅登记备份元数据。completed/verified 状态必须填写 64 位十六进制 SHA-256 校验值与存储位置引用。请勿在此粘贴密钥或凭据——只登记密钥引用标识。'
        )}
        size="md"
        busy={busy}
        testId="backup-modal"
        footer={
          <>
            <button type="button" onClick={() => setBackupOpen(false)} disabled={busy} className="fo-btn min-h-[42px] disabled:opacity-50">{t('Cancel', '取消')}</button>
            <button type="submit" form="backup-form" disabled={busy} data-testid="backup-form-submit" className="fo-btn fo-btn-primary min-h-[42px] disabled:opacity-50">
              {busy ? t('Saving…', '保存中…') : t('Save backup metadata', '保存备份元数据')}
            </button>
          </>
        }
      >
        <form id="backup-form" onSubmit={submitBackup} className="space-y-3" noValidate>
          <div className="grid gap-3 sm:grid-cols-2">
            <FormField id="backup-form-type" label={t('Backup type', '备份类型')} required>
              <select id="backup-form-type" value={bType} onChange={event => setBType(event.target.value)} data-testid="backup-form-type" className="fo-input">
                {BACKUP_TYPES.map(type => (
                  <option key={type.value} value={type.value}>{zh ? type.zh : type.en}</option>
                ))}
              </select>
            </FormField>
            <FormField id="backup-form-status" label={t('Status', '状态')} required>
              <select id="backup-form-status" value={bStatus} onChange={event => setBStatus(event.target.value)} data-testid="backup-form-status" className="fo-input">
                {BACKUP_STATUSES.map(status => (
                  <option key={status} value={status}>{status}</option>
                ))}
              </select>
            </FormField>
            <FormField id="backup-form-completed" label={t('Completed at (optional)', '完成时间（可选）')} hint={t('Defaults to now for completed/verified states.', 'completed/verified 状态默认当前时间。')}>
              <input id="backup-form-completed" type="datetime-local" value={bCompletedAt} onChange={event => setBCompletedAt(event.target.value)} data-testid="backup-form-completed" className="fo-input" />
            </FormField>
            <FormField id="backup-form-size" label={t('Size (bytes)', '大小（字节）')}>
              <input id="backup-form-size" type="number" min={0} value={bSize} onChange={event => setBSize(event.target.value)} data-testid="backup-form-size" className="fo-input" />
            </FormField>
            <FormField id="backup-form-checksum" label={t('SHA-256 checksum', 'SHA-256 校验值')} hint={t('64 lower-case hex characters; required for completed/verified.', '64 位小写十六进制；completed/verified 必填。')}>
              <input id="backup-form-checksum" value={bChecksum} onChange={event => setBChecksum(event.target.value)} data-testid="backup-form-checksum" className="fo-input font-mono" autoComplete="off" />
            </FormField>
            <FormField id="backup-form-storage" label={t('Storage location reference', '存储位置引用')} hint={t('Reference only (e.g. offsite bucket path); required for completed/verified. No secrets.', '仅引用（如异地存储路径）；completed/verified 必填；不要填写密钥。')}>
              <input id="backup-form-storage" value={bStorage} onChange={event => setBStorage(event.target.value)} data-testid="backup-form-storage" className="fo-input" autoComplete="off" />
            </FormField>
            <FormField id="backup-form-keyref" label={t('Encryption key reference (optional)', '加密密钥引用（可选）')} hint={t('Label only, e.g. key-version-1.', '仅标识，例如 key-version-1。')}>
              <input id="backup-form-keyref" value={bKeyRef} onChange={event => setBKeyRef(event.target.value)} data-testid="backup-form-keyref" className="fo-input" autoComplete="off" />
            </FormField>
            <FormField id="backup-form-rpo" label={t('RPO (minutes, optional)', 'RPO（分钟，可选）')}>
              <input id="backup-form-rpo" type="number" min={0} value={bRpo} onChange={event => setBRpo(event.target.value)} data-testid="backup-form-rpo" className="fo-input" />
            </FormField>
          </div>
          <FormField id="backup-form-notes" label={t('Notes (optional)', '备注（可选）')}>
            <textarea id="backup-form-notes" value={bNotes} onChange={event => setBNotes(event.target.value)} maxLength={1000} rows={2} data-testid="backup-form-notes" className="fo-input min-h-[64px] resize-y" />
          </FormField>
          {formError && <InlineAlert tone="danger" live="assertive" testId="backup-form-error">{formError}</InlineAlert>}
        </form>
      </Modal>

      {/* Drill create modal */}
      <Modal
        open={drillOpen}
        onClose={() => {
          if (!busy) setDrillOpen(false);
        }}
        title={t('Record restore drill', '登记恢复演练')}
        description={t(
          'Records the drill outcome metadata (planned/running/passed/failed) with RPO/RTO. The API performs no restore; run the controlled restore drill on the ops host first.',
          '登记恢复演练结果元数据（planned/running/passed/failed）与 RPO/RTO。API 不执行恢复；请先在运维主机完成受控恢复演练。'
        )}
        size="md"
        busy={busy}
        testId="drill-modal"
        footer={
          <>
            <button type="button" onClick={() => setDrillOpen(false)} disabled={busy} className="fo-btn min-h-[42px] disabled:opacity-50">{t('Cancel', '取消')}</button>
            <button type="submit" form="drill-form" disabled={busy} data-testid="drill-form-submit" className="fo-btn fo-btn-primary min-h-[42px] disabled:opacity-50">
              {busy ? t('Saving…', '保存中…') : t('Save drill metadata', '保存演练元数据')}
            </button>
          </>
        }
      >
        <form id="drill-form" onSubmit={submitDrill} className="space-y-3" noValidate>
          <div className="grid gap-3 sm:grid-cols-2">
            <FormField id="drill-form-backup" label={t('Linked backup run (optional)', '关联备份记录（可选）')}>
              <select id="drill-form-backup" value={dBackupId} onChange={event => setDBackupId(event.target.value)} data-testid="drill-form-backup" className="fo-input">
                <option value="">{t('None', '不关联')}</option>
                {backups.map(backup => (
                  <option key={backup.id} value={backup.id}>
                    {backup.backupType} · {backup.status} · {formatUtcDateTime(backup.completedAt ?? backup.createdAt, zh)}
                  </option>
                ))}
              </select>
            </FormField>
            <FormField id="drill-form-status" label={t('Result / status', '结果 / 状态')} required>
              <select id="drill-form-status" value={dStatus} onChange={event => setDStatus(event.target.value)} data-testid="drill-form-status" className="fo-input">
                {DRILL_STATUSES.map(status => (
                  <option key={status} value={status}>{status}</option>
                ))}
              </select>
            </FormField>
            <FormField id="drill-form-completed" label={t('Completed at (optional)', '完成时间（可选）')}>
              <input id="drill-form-completed" type="datetime-local" value={dCompletedAt} onChange={event => setDCompletedAt(event.target.value)} data-testid="drill-form-completed" className="fo-input" />
            </FormField>
            <FormField id="drill-form-duration" label={t('Duration (seconds)', '耗时（秒）')}>
              <input id="drill-form-duration" type="number" min={0} value={dDuration} onChange={event => setDDuration(event.target.value)} data-testid="drill-form-duration" className="fo-input" />
            </FormField>
            <FormField id="drill-form-rpo" label={t('Measured RPO (minutes)', '实测 RPO（分钟）')}>
              <input id="drill-form-rpo" type="number" min={0} value={dRpo} onChange={event => setDRpo(event.target.value)} data-testid="drill-form-rpo" className="fo-input" />
            </FormField>
            <FormField id="drill-form-rto" label={t('Measured RTO (minutes)', '实测 RTO（分钟）')}>
              <input id="drill-form-rto" type="number" min={0} value={dRto} onChange={event => setDRto(event.target.value)} data-testid="drill-form-rto" className="fo-input" />
            </FormField>
          </div>
          <FormField id="drill-form-notes" label={t('Notes (optional)', '备注（可选）')}>
            <textarea id="drill-form-notes" value={dNotes} onChange={event => setDNotes(event.target.value)} maxLength={2000} rows={2} data-testid="drill-form-notes" className="fo-input min-h-[64px] resize-y" />
          </FormField>
          {formError && <InlineAlert tone="danger" live="assertive" testId="drill-form-error">{formError}</InlineAlert>}
        </form>
      </Modal>
    </div>
  );
};

/* ========================================================================== */
/* Maintenance windows (step-up approve / start)                              */
/* ========================================================================== */

interface MaintenanceSectionProps {
  canLoadBackups: boolean;
  onNotice: (message: string) => void;
  onError: (message: string) => void;
}

const MaintenanceSection: React.FC<MaintenanceSectionProps> = ({ canLoadBackups, onNotice, onError }) => {
  const { t: ti, language } = useInternalLanguage();
  const zh = language === 'zh';
  const t = (en: string, cn: string) => ti(en, cn);
  const stepUp = useStepUp();
  const [statusFilter, setStatusFilter] = useState<'' | MaintenanceStatus>('');
  const state = useAsyncData(
    () => listMaintenanceWindows({ status: statusFilter || undefined, limit: 100 }),
    [statusFilter]
  );
  const windows = state.data ?? [];
  const activeWindow = windows.find(window => window.status === 'ACTIVE') ?? null;

  const [createOpen, setCreateOpen] = useState(false);
  const [mode, setMode] = useState<MaintenanceMode>('MAINTENANCE');
  const [reason, setReason] = useState('');
  const [backupId, setBackupId] = useState('');
  const [drillId, setDrillId] = useState('');
  const [notes, setNotes] = useState('');
  const [formError, setFormError] = useState('');
  const [busy, setBusy] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  const [confirm, setConfirm] = useState<{ kind: 'cancel' | 'end'; window: MaintenanceWindowDto } | null>(null);
  const [endNotes, setEndNotes] = useState('');
  const [confirmError, setConfirmError] = useState('');
  const [confirmBusy, setConfirmBusy] = useState(false);

  const [backups, setBackups] = useState<BackupRunDto[]>([]);
  const [drills, setDrills] = useState<RestoreDrillDto[]>([]);

  const loadLinks = async () => {
    if (!canLoadBackups) return;
    try {
      const [b, d] = await Promise.all([listBackups(50), listRestoreDrills(50)]);
      setBackups(b);
      setDrills(d);
    } catch {
      /* optional selects: fall back to manual UUID inputs */
    }
  };

  const openCreate = () => {
    setMode('MAINTENANCE');
    setReason('');
    setBackupId('');
    setDrillId('');
    setNotes('');
    setFormError('');
    setCreateOpen(true);
    void loadLinks();
  };

  const submitCreate = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    if (!reason.trim()) {
      setFormError(t('Enter a reason (1–1000 characters).', '请填写原因（1–1000 字符）。'));
      return;
    }
    if (mode === 'RESTORE' && !backupId.trim() && !drillId.trim()) {
      setFormError(t('RESTORE windows require a backupRunId or restoreDrillId.', '恢复（RESTORE）窗口必须关联 backupRunId 或 restoreDrillId。'));
      return;
    }
    setFormError('');
    setBusy(true);
    try {
      const created = await createMaintenanceWindow({
        mode,
        reason: reason.trim(),
        ...(backupId.trim() ? { backupRunId: backupId.trim() } : {}),
        ...(drillId.trim() ? { restoreDrillId: drillId.trim() } : {}),
        ...(notes.trim() ? { notes: notes.trim() } : {}),
      });
      setCreateOpen(false);
      onNotice(
        mode === 'RESTORE'
          ? t('Restore window requested. Approval and start each require step-up re-authentication.', '恢复窗口已申请；批准与开始各需一次再次认证。')
          : t('Maintenance window requested. Approval and start each require step-up re-authentication.', '维护窗口已申请；批准与开始各需一次再次认证。')
      );
      onError('');
      state.reload();
      return created;
    } catch (err) {
      setFormError(opsErrorMessage(err, ti));
    } finally {
      setBusy(false);
    }
  };

  const runStepUp = async (window: MaintenanceWindowDto, action: 'approve' | 'start') => {
    if (busyAction) return;
    setBusyAction(`${action}:${window.id}`);
    onError('');
    try {
      await stepUp.run({
        action: 'MAINTENANCE_APPROVE',
        target: `maintenance:${window.id}`,
        params: {},
        meta: {
          actionLabel:
            action === 'approve'
              ? t('Approve maintenance window', '批准维护窗口')
              : t('Start maintenance window', '开始维护窗口'),
          targetLabel: `${window.mode} · ${window.reason.slice(0, 80)}`,
          summary:
            action === 'approve'
              ? t(
                  'Approving moves the window to APPROVED. Starting requires a separate step-up re-authentication; while ACTIVE, business writes return 503 maintenance_mode.',
                  '批准后窗口进入 APPROVED；开始还需另行再次认证；ACTIVE 期间业务写入将返回 503 maintenance_mode。'
                )
              : t(
                  'Starting puts the system into maintenance mode: business writes return 503 maintenance_mode while reads, authentication, security and ops stay available. A system alert incident is raised. End the window explicitly when done.',
                  '开始后系统进入维护模式：业务写入返回 503 maintenance_mode；读取、认证、安全与运维接口保持可用。将产生系统告警事件。完成后请显式结束窗口。'
                ),
          reasonRequired: false,
          riskNote:
            action === 'start'
              ? t(
                  'Only start after confirming ops preparation. Users cannot create orders, payments, dispatches or other business writes while ACTIVE.',
                  '请确认运维准备就绪后再开始。ACTIVE 期间用户无法创建订单、登记收款、出库等业务写入。'
                )
              : undefined,
        },
        execute: async ({ stepUpToken }) =>
          action === 'approve'
            ? approveMaintenanceWindow(window.id, stepUpToken)
            : startMaintenanceWindow(window.id, stepUpToken),
      });
      onNotice(
        action === 'approve'
          ? t('Maintenance window approved. A separate step-up is required to start it.', '维护窗口已批准；开始前还需另行再次认证。')
          : t('Maintenance window is now ACTIVE: business writes return 503 maintenance_mode until it is ended.', '维护窗口已进入 ACTIVE：结束前业务写入返回 503 maintenance_mode。')
      );
      state.reload();
    } catch (err) {
      if (isStepUpCancelled(err)) return;
      onError(opsErrorMessage(err, ti));
    } finally {
      setBusyAction(null);
    }
  };

  const submitConfirm = async () => {
    if (!confirm || confirmBusy) return;
    setConfirmError('');
    setConfirmBusy(true);
    try {
      if (confirm.kind === 'cancel') {
        await cancelMaintenanceWindow(confirm.window.id);
        onNotice(t('Maintenance window cancelled.', '维护窗口已取消。'));
      } else {
        await endMaintenanceWindow(confirm.window.id, {
          ...(endNotes.trim() ? { notes: endNotes.trim() } : {}),
          ...(confirm.window.backupRunId ? { backupRunId: confirm.window.backupRunId } : {}),
          ...(confirm.window.restoreDrillId ? { restoreDrillId: confirm.window.restoreDrillId } : {}),
        });
        onNotice(t('Maintenance window completed; business writes are available again and the maintenance alert is resolved.', '维护窗口已完成；业务写入恢复，维护告警已解决。'));
      }
      onError('');
      setConfirm(null);
      setEndNotes('');
      state.reload();
    } catch (err) {
      setConfirmError(opsErrorMessage(err, ti));
    } finally {
      setConfirmBusy(false);
    }
  };

  return (
    <div role="tabpanel" id="v1ops-panel-maintenance" aria-labelledby="v1ops-tab-maintenance" className="space-y-3" data-testid="maintenance-section">
      {activeWindow && (
        <InlineAlert tone="danger" live="assertive" testId="maintenance-active-banner">
          {t(
            `Maintenance mode is ACTIVE (${activeWindow.mode}) since ${formatUtcDateTime(activeWindow.startedAt, zh)}. Business writes return 503 maintenance_mode; reads, authentication, security and ops remain available. Complete the window explicitly when maintenance is finished.`,
            `维护模式生效中（${activeWindow.mode}），开始于 ${formatUtcDateTime(activeWindow.startedAt, zh)}。业务写入返回 503 maintenance_mode；读取、认证、安全与运维接口保持可用。维护完成后请显式结束窗口。`
          )}
        </InlineAlert>
      )}
      <InlineAlert tone="warning" testId="maintenance-explainer">
        {t(
          'Workflow: REQUESTED → (step-up MAINTENANCE_APPROVE) APPROVED → (step-up MAINTENANCE_APPROVE) ACTIVE → (end with notes) COMPLETED; CANCELLED from REQUESTED/APPROVED. Only one ACTIVE window is allowed. RESTORE windows must reference a backup run or restore drill. This page does not restore the database or run backups.',
          '流程：REQUESTED →（step-up MAINTENANCE_APPROVE）APPROVED →（再次 step-up）ACTIVE →（填写备注结束）COMPLETED；REQUESTED/APPROVED 可取消。同一时刻仅允许一个 ACTIVE 窗口。RESTORE 窗口必须关联备份记录或恢复演练。本页不执行数据库还原或备份。'
        )}
      </InlineAlert>

      <div className="flex flex-wrap items-center gap-2">
        <label className="block text-[11px] font-semibold text-[var(--muted)]">
          {t('Status', '状态')}
          <select
            value={statusFilter}
            onChange={event => setStatusFilter(event.target.value as '' | MaintenanceStatus)}
            data-testid="maintenance-status-filter"
            className="fo-input mt-0.5 !h-9 !min-h-[36px] !w-auto !py-1 !text-[11px]"
          >
            <option value="">{t('All', '全部')}</option>
            {MAINTENANCE_STATUSES.map(status => (
              <option key={status} value={status}>{status}</option>
            ))}
          </select>
        </label>
        <button type="button" onClick={state.reload} disabled={state.loading} data-testid="maintenance-refresh" className="fo-btn inline-flex min-h-[40px] items-center gap-1.5 disabled:opacity-50">
          <RefreshCw className={`h-3.5 w-3.5 ${state.loading ? 'animate-spin motion-reduce:animate-none' : ''}`} aria-hidden="true" />
          {t('Refresh', '刷新')}
        </button>
        <button type="button" onClick={openCreate} data-testid="maintenance-create" className="fo-btn fo-btn-primary inline-flex min-h-[40px] items-center gap-1.5">
          <Plus className="h-4 w-4" aria-hidden="true" />
          {t('Request window', '申请维护窗口')}
        </button>
      </div>

      {state.error ? (
        <ErrorState title={t('Maintenance windows could not be loaded', '维护窗口加载失败')} message={opsErrorMessage(state.error, ti)} technicalDetail={errorTechnical(state.error)} onRetry={state.reload} testId="maintenance-error-state" />
      ) : (
        <DataTable<MaintenanceWindowDto>
          testId="maintenance-table"
          caption={t('Maintenance windows', '维护窗口')}
          loading={state.loading && !state.data}
          columns={[
            {
              key: 'mode',
              header: t('Mode', '模式'),
              render: window => (
                <div className="flex flex-wrap items-center gap-1">
                  <StatusBadge value={window.mode} label={window.mode} tone={window.mode === 'RESTORE' ? 'danger' : 'orange'} testId={`maintenance-mode-${window.id}`} />
                  <StatusBadge value={window.status} label={window.status} tone={maintenanceStatusMeta(window.status).tone} testId={`maintenance-status-${window.id}`} />
                </div>
              ),
            },
            {
              key: 'reason',
              header: t('Reason', '原因'),
              render: window => (
                <div className="max-w-[260px] text-[11px] leading-snug">
                  <div className="break-words">{window.reason}</div>
                  {window.notes && <div className="mt-1 text-[10px] text-[var(--muted)]">{window.notes}</div>}
                </div>
              ),
            },
            {
              key: 'requester',
              header: t('Requested by', '申请人'),
              render: window => (
                <div className="text-[11px]">
                  <div>{window.requestedByLabel}</div>
                  <div className="text-[10px] text-[var(--muted)]">{formatUtcDateTime(window.requestedAt, zh)}</div>
                  {window.approvedByLabel && (
                    <div className="text-[10px] text-[var(--muted)]">
                      {t('Approved', '批准')}: {window.approvedByLabel} · {formatUtcDateTime(window.approvedAt, zh)}
                    </div>
                  )}
                </div>
              ),
            },
            {
              key: 'timing',
              header: t('Started / ended', '开始 / 结束'),
              hideOnMobile: true,
              render: window => (
                <div className="text-[11px]">
                  <div>{formatUtcDateTime(window.startedAt, zh)}</div>
                  <div className="text-[10px] text-[var(--muted)]">{formatUtcDateTime(window.endedAt, zh)}</div>
                </div>
              ),
            },
            {
              key: 'links',
              header: t('Linked backup / drill', '关联备份 / 演练'),
              hideOnMobile: true,
              render: window => (
                <div className="max-w-[160px] break-all font-mono text-[10px] text-[var(--muted)]">
                  {window.backupRunId ?? '—'}
                  {window.restoreDrillId ? ` / ${window.restoreDrillId}` : ''}
                </div>
              ),
            },
            {
              key: 'actions',
              header: '',
              align: 'right',
              render: window => (
                <div className="flex flex-wrap justify-end gap-1.5">
                  {window.status === 'REQUESTED' && (
                    <>
                      <button
                        type="button"
                        onClick={() => void runStepUp(window, 'approve')}
                        disabled={busyAction !== null}
                        data-testid={`maintenance-approve-${window.id}`}
                        className="fo-btn fo-btn-primary inline-flex min-h-[34px] items-center gap-1 !px-2.5 !text-[11px] disabled:opacity-50"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                        {busyAction === `approve:${window.id}` ? t('Approving…', '批准中…') : t('Approve (step-up)', '批准（需再认证）')}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setConfirm({ kind: 'cancel', window });
                          setConfirmError('');
                          setEndNotes('');
                        }}
                        data-testid={`maintenance-cancel-${window.id}`}
                        className="fo-btn min-h-[34px] !px-2.5 !text-[11px]"
                      >
                        {t('Cancel', '取消')}
                      </button>
                    </>
                  )}
                  {window.status === 'APPROVED' && (
                    <>
                      <button
                        type="button"
                        onClick={() => void runStepUp(window, 'start')}
                        disabled={busyAction !== null}
                        data-testid={`maintenance-start-${window.id}`}
                        className="fo-btn fo-btn-primary inline-flex min-h-[34px] items-center gap-1 !px-2.5 !text-[11px] disabled:opacity-50"
                      >
                        <Play className="h-3.5 w-3.5" aria-hidden="true" />
                        {busyAction === `start:${window.id}` ? t('Starting…', '开始中…') : t('Start (step-up)', '开始（需再认证）')}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setConfirm({ kind: 'cancel', window });
                          setConfirmError('');
                          setEndNotes('');
                        }}
                        data-testid={`maintenance-cancel-${window.id}`}
                        className="fo-btn min-h-[34px] !px-2.5 !text-[11px]"
                      >
                        {t('Cancel', '取消')}
                      </button>
                    </>
                  )}
                  {window.status === 'ACTIVE' && (
                    <button
                      type="button"
                      onClick={() => {
                        setConfirm({ kind: 'end', window });
                        setEndNotes('');
                        setConfirmError('');
                      }}
                      data-testid={`maintenance-end-${window.id}`}
                      className="fo-btn inline-flex min-h-[34px] items-center gap-1 !px-2.5 !text-[11px] !border-rose-300 !text-rose-800"
                    >
                      <Power className="h-3.5 w-3.5" aria-hidden="true" />
                      {t('End maintenance', '结束维护')}
                    </button>
                  )}
                </div>
              ),
            },
          ]}
          rows={windows}
          rowKey={window => window.id}
          rowTestId={window => `maintenance-row-${window.id}`}
          empty={
            <EmptyState
              icon={<Wrench className="h-5 w-5" />}
              title={t('No maintenance windows', '暂无维护窗口')}
              description={t('Request a MAINTENANCE or RESTORE window; approving and starting each require step-up re-authentication.', '可申请 MAINTENANCE 或 RESTORE 窗口；批准与开始各需一次再次认证。')}
              action={{ label: t('Request window', '申请维护窗口'), onClick: openCreate }}
              testId="maintenance-empty"
            />
          }
        />
      )}

      {/* Create window modal */}
      <Modal
        open={createOpen}
        onClose={() => {
          if (!busy) setCreateOpen(false);
        }}
        title={t('Request maintenance / restore window', '申请维护 / 恢复窗口')}
        description={t(
          'REQUESTED does not affect traffic. After a separate step-up approval and a separate step-up start, ACTIVE pauses business writes with 503 maintenance_mode. RESTORE windows must reference a backup run or restore drill before completion.',
          'REQUESTED 不影响业务流量；经两次独立的再次认证“批准”和“开始”后，ACTIVE 状态会以 503 maintenance_mode 暂停业务写入。RESTORE 窗口完成前必须关联备份记录或恢复演练。'
        )}
        size="md"
        busy={busy}
        testId="maintenance-modal"
        footer={
          <>
            <button type="button" onClick={() => setCreateOpen(false)} disabled={busy} className="fo-btn min-h-[42px] disabled:opacity-50">{t('Cancel', '取消')}</button>
            <button type="submit" form="maintenance-form" disabled={busy} data-testid="maintenance-form-submit" className="fo-btn fo-btn-primary min-h-[42px] disabled:opacity-50">
              {busy ? t('Creating…', '创建中…') : t('Create request', '创建申请')}
            </button>
          </>
        }
      >
        <form id="maintenance-form" onSubmit={submitCreate} className="space-y-3" noValidate>
          <FormField id="maintenance-form-mode" label={t('Mode', '模式')} required hint={t('MAINTENANCE: planned maintenance. RESTORE: controlled restore (requires a linked backup run or restore drill).', 'MAINTENANCE：计划维护；RESTORE：受控恢复（必须关联备份记录或恢复演练）。')}>
            <select id="maintenance-form-mode" value={mode} onChange={event => setMode(event.target.value as MaintenanceMode)} data-testid="maintenance-form-mode" className="fo-input">
              <option value="MAINTENANCE">MAINTENANCE</option>
              <option value="RESTORE">RESTORE</option>
            </select>
          </FormField>
          <FormField id="maintenance-form-reason" label={t('Reason', '原因')} required hint={t('1–1000 characters; recorded in the audit log and shown to other operators.', '1–1000 字符；写入审计日志并展示给其他运维人员。')}>
            <textarea id="maintenance-form-reason" value={reason} onChange={event => setReason(event.target.value)} maxLength={1000} rows={3} data-testid="maintenance-form-reason" className="fo-input min-h-[76px] resize-y" />
          </FormField>
          {mode === 'RESTORE' && (
            <div className="grid gap-3 sm:grid-cols-2">
              <FormField id="maintenance-form-backup" label={t('Backup run', '关联备份记录')} hint={backups.length === 0 ? t('No backups loaded; enter the backup run UUID manually.', '未加载到备份列表；可手动填写备份记录 UUID。') : undefined}>
                {backups.length > 0 ? (
                  <select id="maintenance-form-backup" value={backupId} onChange={event => setBackupId(event.target.value)} data-testid="maintenance-form-backup" className="fo-input">
                    <option value="">{t('None', '不关联')}</option>
                    {backups.map(backup => (
                      <option key={backup.id} value={backup.id}>
                        {backup.backupType} · {backup.status} · {formatUtcDateTime(backup.completedAt ?? backup.createdAt, zh)}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input id="maintenance-form-backup" value={backupId} onChange={event => setBackupId(event.target.value)} data-testid="maintenance-form-backup" className="fo-input font-mono" placeholder="backup run UUID" autoComplete="off" />
                )}
              </FormField>
              <FormField id="maintenance-form-drill" label={t('Restore drill', '关联恢复演练')} hint={drills.length === 0 ? t('No drills loaded; enter the drill UUID manually.', '未加载到演练列表；可手动填写演练 UUID。') : undefined}>
                {drills.length > 0 ? (
                  <select id="maintenance-form-drill" value={drillId} onChange={event => setDrillId(event.target.value)} data-testid="maintenance-form-drill" className="fo-input">
                    <option value="">{t('None', '不关联')}</option>
                    {drills.map(drill => (
                      <option key={drill.id} value={drill.id}>
                        {drill.status} · {formatUtcDateTime(drill.completedAt ?? drill.createdAt, zh)}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input id="maintenance-form-drill" value={drillId} onChange={event => setDrillId(event.target.value)} data-testid="maintenance-form-drill" className="fo-input font-mono" placeholder="restore drill UUID" autoComplete="off" />
                )}
              </FormField>
            </div>
          )}
          <FormField id="maintenance-form-notes" label={t('Notes (optional)', '备注（可选）')}>
            <textarea id="maintenance-form-notes" value={notes} onChange={event => setNotes(event.target.value)} maxLength={2000} rows={2} data-testid="maintenance-form-notes" className="fo-input min-h-[64px] resize-y" />
          </FormField>
          {formError && <InlineAlert tone="danger" live="assertive" testId="maintenance-form-error">{formError}</InlineAlert>}
        </form>
      </Modal>

      {/* Cancel / end confirm dialog */}
      <ConfirmDialog
        open={confirm !== null}
        title={
          confirm?.kind === 'end'
            ? t('End maintenance window', '结束维护窗口')
            : t('Cancel maintenance window', '取消维护窗口')
        }
        description={confirm ? `${confirm.window.mode} · ${confirm.window.reason.slice(0, 120)}` : undefined}
        confirmLabel={
          confirm?.kind === 'end'
            ? t('End maintenance and resume writes', '结束维护并恢复写入')
            : t('Cancel window', '取消窗口')
        }
        cancelLabel={t('Back', '返回')}
        tone="danger"
        busy={confirmBusy}
        error={confirmError}
        onConfirm={() => void submitConfirm()}
        onCancel={() => {
          if (!confirmBusy) {
            setConfirm(null);
            setConfirmError('');
            setEndNotes('');
          }
        }}
        testId="maintenance-confirm-dialog"
      >
        <div className="space-y-2">
          {confirm?.kind === 'end' ? (
            <>
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs leading-relaxed text-amber-900">
                {t(
                  'Ending the window marks it COMPLETED, resolves the maintenance alert and makes business writes available again. Ending does not require step-up but is audited. For RESTORE windows ensure the linked backup run or restore drill is attached.',
                  '结束窗口会将其标记为 COMPLETED、解决维护告警并恢复业务写入。结束不需要再次认证，但会记录审计。RESTORE 窗口请确保已关联备份记录或恢复演练。'
                )}
              </div>
              <label htmlFor="maintenance-end-notes" className="block text-xs font-semibold">
                {t('Completion notes (optional, recorded in audit)', '完成备注（可选，写入审计）')}
              </label>
              <textarea
                id="maintenance-end-notes"
                value={endNotes}
                onChange={event => setEndNotes(event.target.value)}
                maxLength={1500}
                rows={3}
                data-testid="maintenance-end-notes"
                className="fo-input min-h-[76px] resize-y"
              />
            </>
          ) : (
            <div className="rounded-xl border border-[var(--line)] bg-[var(--subtle-bg)] p-3 text-xs leading-relaxed text-[var(--ink-soft)]">
              {t(
                'Cancelling moves the window from REQUESTED/APPROVED to CANCELLED. No maintenance mode is entered and no step-up is required; the action is audited.',
                '取消会将窗口从 REQUESTED/APPROVED 变为 CANCELLED；不会进入维护模式，也不需要再次认证；操作会记录审计。'
              )}
            </div>
          )}
        </div>
      </ConfirmDialog>
    </div>
  );
};

/* ========================================================================== */
/* Thresholds                                                                 */
/* ========================================================================== */

interface ThresholdsSectionProps {
  canBusiness: boolean;
  canAdmin: boolean;
  onNotice: (message: string) => void;
  onError: (message: string) => void;
}

interface ThresholdDraft {
  raw: string;
  value: number | string | boolean;
  dirty: boolean;
}

const ThresholdsSection: React.FC<ThresholdsSectionProps> = ({ canBusiness, canAdmin, onNotice, onError }) => {
  const { t: ti, language } = useInternalLanguage();
  const zh = language === 'zh';
  const t = (en: string, cn: string) => ti(en, cn);
  const stepUp = useStepUp();
  const state = useAsyncData(() => listThresholds(), []);
  const rows = state.data ?? [];
  const [drafts, setDrafts] = useState<Record<string, ThresholdDraft>>({});
  const [saveError, setSaveError] = useState('');
  const [busyGroup, setBusyGroup] = useState<'business' | 'admin' | null>(null);

  const keyOf = (row: ThresholdDto) => `${row.category}:${row.thresholdKey}`;
  const typeOf = (value: unknown): 'number' | 'boolean' | 'string' => (typeof value === 'number' ? 'number' : typeof value === 'boolean' ? 'boolean' : 'string');

  useEffect(() => {
    // Reset drafts when fresh threshold data arrives.
    setDrafts({});
  }, [state.data]);

  const edit = (row: ThresholdDto, raw: string) => {
    const kind = typeOf(row.value);
    let value: number | string | boolean;
    if (kind === 'number') {
      const parsed = raw.trim() === '' ? NaN : Number(raw);
      value = Number.isFinite(parsed) ? parsed : raw;
    } else if (kind === 'boolean') {
      value = raw === 'true';
    } else {
      value = raw;
    }
    setDrafts(current => ({
      ...current,
      [keyOf(row)]: { raw, value, dirty: raw !== String(row.value) },
    }));
  };

  const changedUpdates = (categories: string[]): ThresholdUpdateDto[] => {
    const updates: ThresholdUpdateDto[] = [];
    for (const row of rows) {
      if (!categories.includes(row.category)) continue;
      const draft = drafts[keyOf(row)];
      if (!draft || !draft.dirty) continue;
      updates.push({ category: row.category, thresholdKey: row.thresholdKey, value: draft.value as ThresholdUpdateDto['value'] });
    }
    return updates;
  };

  const saveBusiness = async () => {
    if (busyGroup) return;
    const updates = changedUpdates(BUSINESS_THRESHOLD_CATEGORIES);
    if (updates.length === 0) {
      onNotice(t('No business threshold changes to save.', '没有需要保存的业务阈值变更。'));
      return;
    }
    for (const update of updates) {
      if (typeof update.value === 'number' && !Number.isFinite(update.value)) {
        setSaveError(t('Enter a valid number for every threshold change.', '请为每项阈值变更填写有效数字。'));
        return;
      }
    }
    setSaveError('');
    setBusyGroup('business');
    try {
      await updateThresholds(updates);
      onNotice(
        t(
          `Saved ${updates.length} business threshold change(s). Customer activity thresholds affect classification only — never the tier.`,
          `已保存 ${updates.length} 项业务阈值；客户活跃/沉睡阈值仅影响分类，不改变客户等级。`
        )
      );
      onError('');
      state.reload();
    } catch (err) {
      const message = opsErrorMessage(err, ti);
      setSaveError(message);
      onError(message);
    } finally {
      setBusyGroup(null);
    }
  };

  const saveAdmin = async () => {
    if (busyGroup) return;
    const updates = changedUpdates(ADMIN_THRESHOLD_CATEGORIES);
    if (updates.length === 0) {
      onNotice(t('No finance/security/ops threshold changes to save.', '没有需要保存的财务/安全/运维阈值变更。'));
      return;
    }
    for (const update of updates) {
      if (typeof update.value === 'number' && !Number.isFinite(update.value)) {
        setSaveError(t('Enter a valid number for every threshold change.', '请为每项阈值变更填写有效数字。'));
        return;
      }
    }
    setSaveError('');
    setBusyGroup('admin');
    try {
      const changes = updates
        .map(update => `${update.category}/${update.thresholdKey}=${String(update.value)}`)
        .join(', ');
      await stepUp.run({
        action: 'SECURITY_POLICY_CHANGE',
        target: 'thresholds:policy',
        params: { updates },
        meta: {
          actionLabel: t('Change finance / security / ops thresholds', '修改财务 / 安全 / 运维阈值'),
          targetLabel: t('Security policy thresholds (FINANCE / SECURITY / OPS)', '安全策略阈值（FINANCE / SECURITY / OPS）'),
          summary: t(
            `The following values will be updated immediately: ${changes}. The re-authentication token is bound to this exact update list.`,
            `将立即更新以下阈值：${changes}。再次认证令牌与本更新列表精确绑定。`
          ),
          reasonRequired: true,
          reasonLabel: t('Reason (recorded in the audit log)', '原因（写入审计日志）'),
          riskNote: t(
            'Finance/security/ops thresholds are admin-only and require re-authentication. They only affect alerting/monitoring policy; they never change existing orders, invoices or permissions.',
            '财务/安全/运维阈值仅最高管理员可改且需再次认证；仅影响告警/监控策略，不会改变既有订单、单据或权限。'
          ),
        },
        execute: async ({ stepUpToken }) => updateThresholds(updates, stepUpToken),
      });
      onNotice(t(`Saved ${updates.length} finance/security/ops threshold change(s).`, `已保存 ${updates.length} 项财务/安全/运维阈值。`));
      onError('');
      state.reload();
    } catch (err) {
      if (isStepUpCancelled(err)) return;
      const message = opsErrorMessage(err, ti);
      setSaveError(message);
      onError(message);
    } finally {
      setBusyGroup(null);
    }
  };

  const renderRows = (categories: string[]) => {
    const groupRows = rows.filter(row => categories.includes(row.category));
    return groupRows.map(row => {
      const key = keyOf(row);
      const kind = typeOf(row.value);
      const draft = drafts[key];
      const display = draft ? draft.raw : String(row.value);
      const editable = categories === BUSINESS_THRESHOLD_CATEGORIES ? canBusiness : canAdmin;
      return (
        <tr key={key} data-testid={`threshold-row-${row.category}-${row.thresholdKey}`}>
          <td>
            <div className="font-mono text-[11px] font-semibold">{row.thresholdKey}</div>
            <div className="text-[10px] text-[var(--muted)]">{row.category}</div>
          </td>
          <td className="max-w-[360px]">
            <div className="break-words text-[11px] leading-snug">{row.description ?? '—'}</div>
            <div className="text-[10px] text-[var(--muted)]">
              {t('Updated', '更新时间')}: {formatUtcDateTime(row.updatedAt, zh)}
            </div>
          </td>
          <td>
            {editable && kind === 'boolean' ? (
              <select
                value={display}
                onChange={event => edit(row, event.target.value)}
                aria-label={`${row.category} ${row.thresholdKey}`}
                data-testid={`threshold-input-${row.category}-${row.thresholdKey}`}
                className="fo-input !h-9 !min-h-[36px] !w-auto !py-1 !text-[11px]"
              >
                <option value="true">true</option>
                <option value="false">false</option>
              </select>
            ) : editable ? (
              <input
                type={kind === 'number' ? 'number' : 'text'}
                step={kind === 'number' ? 'any' : undefined}
                value={display}
                onChange={event => edit(row, event.target.value)}
                aria-label={`${row.category} ${row.thresholdKey}`}
                data-testid={`threshold-input-${row.category}-${row.thresholdKey}`}
                className="fo-input !h-9 !min-h-[36px] !w-auto min-w-[110px] !py-1 !text-[11px]"
              />
            ) : (
              <span className="font-mono text-[11px]" data-testid={`threshold-value-${row.category}-${row.thresholdKey}`}>{display}</span>
            )}
            {editable && draft?.dirty && (
              <div className="mt-0.5 text-[10px] font-semibold text-amber-700">{t('Edited', '已修改')}</div>
            )}
          </td>
        </tr>
      );
    });
  };

  const businessDirty = changedUpdates(BUSINESS_THRESHOLD_CATEGORIES).length;
  const adminDirty = changedUpdates(ADMIN_THRESHOLD_CATEGORIES).length;

  return (
    <div role="tabpanel" id="v1ops-panel-thresholds" aria-labelledby="v1ops-tab-thresholds" className="space-y-4" data-testid="thresholds-section">
      <InlineAlert tone="info" testId="thresholds-explainer">
        {t(
          'Business thresholds (SALES / INVENTORY / CUSTOMER / FULFILLMENT / PRICING) are manager-managed and saved without step-up. Finance / security / ops thresholds are highest-administrator-only and require step-up `SECURITY_POLICY_CHANGE` bound to the exact update list. Thresholds only drive classification/alerting — they never change tiers, prices, permissions or existing documents.',
          '业务阈值（SALES / INVENTORY / CUSTOMER / FULFILLMENT / PRICING）由经理管理，保存无需再次认证。财务/安全/运维阈值仅最高管理员可改，且需以 `SECURITY_POLICY_CHANGE` 再次认证并绑定精确更新列表。阈值仅用于分类/告警，不会改变等级、价格、权限或既有单据。'
        )}
      </InlineAlert>
      {saveError && (
        <InlineAlert tone="danger" live="assertive" testId="thresholds-save-error">
          {saveError}
        </InlineAlert>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" onClick={state.reload} disabled={state.loading} data-testid="thresholds-refresh" className="fo-btn inline-flex min-h-[40px] items-center gap-1.5 disabled:opacity-50">
          <RefreshCw className={`h-3.5 w-3.5 ${state.loading ? 'animate-spin motion-reduce:animate-none' : ''}`} aria-hidden="true" />
          {t('Refresh', '刷新')}
        </button>
      </div>

      {state.error ? (
        <ErrorState title={t('Thresholds could not be loaded', '阈值加载失败')} message={opsErrorMessage(state.error, ti)} technicalDetail={errorTechnical(state.error)} onRetry={state.reload} testId="thresholds-error-state" />
      ) : state.loading && !state.data ? (
        <div className="fo-card py-8 text-center text-xs text-[var(--muted)]">{t('Loading thresholds…', '正在加载阈值…')}</div>
      ) : rows.length === 0 ? (
        <EmptyState icon={<SlidersHorizontal className="h-5 w-5" />} title={t('No thresholds configured', '暂无阈值配置')} testId="thresholds-empty" />
      ) : (
        <>
          <SectionCard
            title={t('Business thresholds (manager-managed)', '业务阈值（经理管理）')}
            description={t(
              'Saved directly without step-up. Customer active/dormant days drive the P30 customer activity classification; fulfillment/pricing defaults are used by their domains. Changing them never rewrites historical orders, tiers or prices.',
              '直接保存，无需再次认证。客户活跃/沉睡天数用于 P30 客户活跃度分类；履约/定价默认值供相应域使用。修改不会改写历史订单、等级或价格。'
            )}
            testId="thresholds-business-card"
            actions={
              canBusiness ? (
                <button
                  type="button"
                  onClick={() => void saveBusiness()}
                  disabled={busyGroup !== null || businessDirty === 0}
                  data-testid="thresholds-save-business"
                  className="fo-btn fo-btn-primary min-h-[40px] disabled:opacity-40"
                >
                  {busyGroup === 'business' ? t('Saving…', '保存中…') : t(`Save business changes (${businessDirty})`, `保存业务阈值（${businessDirty}）`)}
                </button>
              ) : (
                <span className="text-[11px] text-[var(--muted)]" data-testid="thresholds-business-readonly">
                  {t('Requires thresholds.business.manage (read-only for you).', '需要 thresholds.business.manage 权限（当前只读）。')}
                </span>
              )
            }
          >
            <div className="overflow-x-auto">
              <table className="fo-table w-full">
                <caption className="sr-only">{t('Business thresholds', '业务阈值')}</caption>
                <thead>
                  <tr>
                    <th scope="col">{t('Key', '键')}</th>
                    <th scope="col">{t('Description', '说明')}</th>
                    <th scope="col">{t('Value', '值')}</th>
                  </tr>
                </thead>
                <tbody>{renderRows(BUSINESS_THRESHOLD_CATEGORIES)}</tbody>
              </table>
            </div>
          </SectionCard>

          <SectionCard
            title={t('Finance / security / ops thresholds (highest administrator)', '财务 / 安全 / 运维阈值（最高管理员）')}
            description={t(
              'Highest administrator only. Saving requires step-up re-authentication (`SECURITY_POLICY_CHANGE`, target `thresholds:policy`, params bound to the exact update list). These thresholds drive alerts/monitoring only.',
              '仅最高管理员可修改。保存需再次认证（动作 `SECURITY_POLICY_CHANGE`，目标 `thresholds:policy`，参数绑定精确更新列表）。这些阈值仅用于告警/监控。'
            )}
            testId="thresholds-admin-card"
            tone="warning"
            actions={
              canAdmin ? (
                <button
                  type="button"
                  onClick={() => void saveAdmin()}
                  disabled={busyGroup !== null || adminDirty === 0}
                  data-testid="thresholds-save-admin"
                  className="fo-btn fo-btn-primary min-h-[40px] disabled:opacity-40"
                >
                  {busyGroup === 'admin' ? t('Saving…', '保存中…') : t(`Save security-policy changes (${adminDirty})`, `保存安全策略阈值（${adminDirty}）`)}
                </button>
              ) : (
                <span className="text-[11px] text-[var(--muted)]" data-testid="thresholds-admin-readonly">
                  {t('Requires thresholds.finance_security.manage (highest administrator only; read-only for you).', '需要 thresholds.finance_security.manage（仅最高管理员；当前只读）。')}
                </span>
              )
            }
          >
            <div className="overflow-x-auto">
              <table className="fo-table w-full">
                <caption className="sr-only">{t('Finance, security and ops thresholds', '财务、安全与运维阈值')}</caption>
                <thead>
                  <tr>
                    <th scope="col">{t('Key', '键')}</th>
                    <th scope="col">{t('Description', '说明')}</th>
                    <th scope="col">{t('Value', '值')}</th>
                  </tr>
                </thead>
                <tbody>{renderRows(ADMIN_THRESHOLD_CATEGORIES)}</tbody>
              </table>
            </div>
          </SectionCard>
          <p className="text-[11px] leading-relaxed text-[var(--muted)]" data-testid="thresholds-note">
            {t(
              'The re-authentication token is bound to the exact update list (order and values). If you change another value after re-authenticating, the token no longer matches and the save is rejected — simply re-authenticate again. Unknown keys are rejected before the token is consumed.',
              '再次认证令牌与更新列表（顺序与值）精确绑定。若认证后再次修改其他值，令牌将不再匹配并被拒绝——重新再次认证即可。未知键会在消费令牌前被校验拒绝。'
            )}
          </p>
        </>
      )}
    </div>
  );
};

/* ========================================================================== */
/* Alerts & notification channels                                             */
/* ========================================================================== */

interface AlertsSectionProps {
  canAlerts: boolean;
  canChannels: boolean;
  onNotice: (message: string) => void;
  onError: (message: string) => void;
}

const AlertsSection: React.FC<AlertsSectionProps> = ({ canAlerts, canChannels, onNotice, onError }) => {
  const { t: ti, language } = useInternalLanguage();
  const zh = language === 'zh';
  const t = (en: string, cn: string) => ti(en, cn);

  const [statusFilter, setStatusFilter] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [severityFilter, setSeverityFilter] = useState('');
  const incidentsState = useAsyncData(
    () =>
      canAlerts
        ? listAlertIncidents({
            status: statusFilter || undefined,
            category: categoryFilter || undefined,
            severity: severityFilter || undefined,
            limit: 100,
          })
        : Promise.resolve({ items: [], hasMore: false, limit: 100 }),
    [canAlerts, statusFilter, categoryFilter, severityFilter]
  );
  const incidents = incidentsState.data?.items ?? [];
  const channelsState = useAsyncData<NotificationChannelSummaryDto[]>(
    () => (canChannels ? listNotificationChannels() : Promise.resolve([])),
    [canChannels],
    { enabled: canChannels }
  );
  const channels = channelsState.data ?? [];

  const [busyId, setBusyId] = useState<string | null>(null);
  const [resolveTarget, setResolveTarget] = useState<AlertIncidentDto | null>(null);
  const [resolveNote, setResolveNote] = useState('');
  const [resolveError, setResolveError] = useState('');
  const [resolveBusy, setResolveBusy] = useState(false);
  const [detail, setDetail] = useState<AlertIncidentDto | null>(null);

  const ack = async (incident: AlertIncidentDto) => {
    if (busyId) return;
    setBusyId(incident.id);
    onError('');
    try {
      await acknowledgeAlertIncident(incident.id);
      onNotice(t('Alert acknowledged. Resolve it with a note once handled.', '告警已确认；处理完成后请填写说明并解决。'));
      incidentsState.reload();
    } catch (err) {
      onError(opsErrorMessage(err, ti));
    } finally {
      setBusyId(null);
    }
  };

  const submitResolve = async () => {
    if (!resolveTarget || resolveBusy) return;
    const note = resolveNote.trim();
    if (!note) {
      setResolveError(t('Enter a resolution note (1–1000 characters).', '请填写处理说明（1–1000 字符）。'));
      return;
    }
    setResolveError('');
    setResolveBusy(true);
    try {
      await resolveAlertIncident(resolveTarget.id, note);
      setResolveTarget(null);
      setResolveNote('');
      onNotice(t('Alert resolved with a resolution note. Resolved incidents are never silently reopened.', '告警已解决并记录处理说明；已解决事件不会被静默重开。'));
      onError('');
      incidentsState.reload();
    } catch (err) {
      setResolveError(opsErrorMessage(err, ti));
    } finally {
      setResolveBusy(false);
    }
  };

  const severityTone = (severity: string): StatusTone => (severity === 'critical' ? 'danger' : severity === 'warning' ? 'warning' : 'info');
  const incidentStatusTone = (status: string): StatusTone => (status === 'open' ? 'danger' : status === 'acknowledged' ? 'warning' : 'success');

  return (
    <div role="tabpanel" id="v1ops-panel-alerts" aria-labelledby="v1ops-tab-alerts" className="space-y-4" data-testid="alerts-section">
      <InlineAlert tone="info" testId="alerts-explainer">
        {t(
          'Alert incidents come from the outbox/backup/maintenance/external probe monitors; acknowledging and resolving is audited. There is no external test-send button here: real WeCom/email/WebSocket delivery requires configured credentials and the Owner/Environment gate; a test alert endpoint is not available.',
          '告警事件来自 outbox / 备份 / 维护 / 外部探活监控；确认与解决均记录审计。本页不提供外部测试发送按钮：真实企业微信/邮件/WebSocket 投递需配置凭据并通过 Owner/环境门禁；当前没有测试告警端点。'
        )}
      </InlineAlert>

      {canChannels && (
        <SectionCard
          title={t('Notification channels (read-only summary)', '通知通道（只读摘要）')}
          description={t(
            'Channel configuration, credentials, allowlists and test sends are managed in the P33/P34 notification settings (highest administrator; credentials are write-only and never returned). This page only shows a read-only status summary.',
            '通道配置、凭据、白名单与测试发送在 P33/P34 通知设置中管理（最高管理员；凭据只写不回显）。本页仅展示只读状态摘要。'
          )}
          testId="channels-summary"
          actions={
            <button type="button" onClick={channelsState.reload} disabled={channelsState.loading} data-testid="channels-refresh" className="fo-btn inline-flex min-h-[40px] items-center gap-1.5 disabled:opacity-50">
              <RefreshCw className={`h-3.5 w-3.5 ${channelsState.loading ? 'animate-spin motion-reduce:animate-none' : ''}`} aria-hidden="true" />
              {t('Refresh', '刷新')}
            </button>
          }
        >
          {channelsState.error ? (
            <InlineAlert tone="warning" testId="channels-error">{t('Notification channels are not available for this account.', '当前账户无法查看通知通道。')}</InlineAlert>
          ) : channels.length === 0 && !channelsState.loading ? (
            <EmptyState icon={<BellRing className="h-5 w-5" />} title={t('No notification channels configured', '尚未配置通知通道')} description={t('External channels stay disabled until real credentials and allowlists are configured (Owner/Environment gate). In-app notifications work independently.', '在配置真实凭据与白名单前，外部通道保持关闭（Owner/环境门禁）；站内通知独立可用。')} testId="channels-empty" />
          ) : (
            <DataTable<NotificationChannelSummaryDto>
              testId="channels-table"
              caption={t('Notification channels', '通知通道')}
              loading={channelsState.loading && !channelsState.data}
              columns={[
                { key: 'type', header: t('Channel type', '通道类型'), render: row => <span className="font-mono text-[11px] font-semibold">{row.channelType}</span> },
                { key: 'name', header: t('Name', '名称'), render: row => <span className="text-[11px]">{row.name ?? '—'}</span> },
                {
                  key: 'status',
                  header: t('Status', '状态'),
                  render: row => (
                    <StatusBadge
                      value={row.status}
                      label={row.status}
                      tone={row.status === 'enabled' ? 'success' : row.status === 'testing' ? 'warning' : 'neutral'}
                      testId={`channel-status-${row.id}`}
                    />
                  ),
                },
                { key: 'events', header: t('Events', '事件'), hideOnMobile: true, render: row => <span className="text-[11px]">{Array.isArray(row.eventTypes) ? row.eventTypes.length : '—'}</span> },
                { key: 'hosts', header: t('Allowed hosts', '白名单主机'), hideOnMobile: true, render: row => <span className="block max-w-[200px] break-all font-mono text-[10px] text-[var(--muted)]">{Array.isArray(row.allowedHosts) ? row.allowedHosts.join(', ') || '—' : '—'}</span> },
                { key: 'updated', header: t('Updated', '更新时间'), hideOnMobile: true, render: row => <span className="text-[11px]">{formatUtcDateTime(row.updatedAt ?? row.createdAt, zh)}</span> },
              ]}
              rows={channels}
              rowKey={row => row.id}
              rowTestId={row => `channel-row-${row.id}`}
              empty={<EmptyState title={t('No notification channels configured', '尚未配置通知通道')} testId="channels-empty" />}
            />
          )}
          <p className="mt-2 text-[10px] leading-relaxed text-[var(--muted)]">
            {t(
              'Credentials are never returned by the API or shown here; enablement requires empty-safe configuration and real delivery remains Owner/Environment gate pending.',
              'API 不会返回凭据，本页也不显示；启用需完成安全配置，真实外部投递仍为 Owner/环境门禁待确认项。'
            )}
          </p>
        </SectionCard>
      )}

      {canAlerts && (
        <SectionCard
          title={t('Alert incidents', '告警事件')}
          description={t(
            'Open → acknowledged → resolved. Resolved incidents are never silently reopened (a new occurrence gets a new incident key). Details are masked by the server and contain no secrets.',
            '状态：open → acknowledged → resolved。已解决事件不会被静默重开（新的发生会生成新的 incident key）。详情由服务端脱敏，不含密钥。'
          )}
          testId="alerts-card"
          actions={
            <button type="button" onClick={incidentsState.reload} disabled={incidentsState.loading} data-testid="alerts-refresh" className="fo-btn inline-flex min-h-[40px] items-center gap-1.5 disabled:opacity-50">
              <RefreshCw className={`h-3.5 w-3.5 ${incidentsState.loading ? 'animate-spin motion-reduce:animate-none' : ''}`} aria-hidden="true" />
              {t('Refresh', '刷新')}
            </button>
          }
        >
          <div className="mb-3 flex flex-wrap items-end gap-2.5">
            <label className="block text-[11px] font-semibold text-[var(--muted)]">
              {t('Status', '状态')}
              <select value={statusFilter} onChange={event => setStatusFilter(event.target.value)} data-testid="alerts-filter-status" className="fo-input mt-1 !w-auto min-w-[130px]">
                <option value="">{t('All', '全部')}</option>
                {ALERT_STATUSES.map(value => (
                  <option key={value} value={value}>{value}</option>
                ))}
              </select>
            </label>
            <label className="block text-[11px] font-semibold text-[var(--muted)]">
              {t('Category', '类别')}
              <select value={categoryFilter} onChange={event => setCategoryFilter(event.target.value)} data-testid="alerts-filter-category" className="fo-input mt-1 !w-auto min-w-[130px]">
                <option value="">{t('All', '全部')}</option>
                {ALERT_CATEGORIES.map(value => (
                  <option key={value} value={value}>{value}</option>
                ))}
              </select>
            </label>
            <label className="block text-[11px] font-semibold text-[var(--muted)]">
              {t('Severity', '级别')}
              <select value={severityFilter} onChange={event => setSeverityFilter(event.target.value)} data-testid="alerts-filter-severity" className="fo-input mt-1 !w-auto min-w-[120px]">
                <option value="">{t('All', '全部')}</option>
                {ALERT_SEVERITIES.map(value => (
                  <option key={value} value={value}>{value}</option>
                ))}
              </select>
            </label>
          </div>
          {incidentsState.error ? (
            <ErrorState title={t('Alert incidents could not be loaded', '告警事件加载失败')} message={opsErrorMessage(incidentsState.error, ti)} technicalDetail={errorTechnical(incidentsState.error)} onRetry={incidentsState.reload} testId="alerts-error-state" />
          ) : (
            <DataTable<AlertIncidentDto>
              testId="alerts-table"
              caption={t('Alert incidents', '告警事件')}
              loading={incidentsState.loading && !incidentsState.data}
              columns={[
                {
                  key: 'severity',
                  header: t('Severity', '级别'),
                  render: row => <StatusBadge value={row.severity} label={row.severity} tone={severityTone(row.severity)} testId={`alert-severity-${row.id}`} />,
                },
                {
                  key: 'incident',
                  header: t('Incident', '事件'),
                  render: row => (
                    <div className="min-w-0">
                      <div className="break-words text-[11px] font-semibold">{row.title}</div>
                      <div className="mt-0.5 line-clamp-2 break-words text-[10px] text-[var(--muted)]">{row.summary}</div>
                      <div className="mt-0.5 font-mono text-[10px] text-[var(--muted)]">{row.category} · {row.source} · {row.incidentKey}</div>
                    </div>
                  ),
                },
                {
                  key: 'status',
                  header: t('Status', '状态'),
                  render: row => <StatusBadge value={row.status} label={row.status} tone={incidentStatusTone(row.status)} testId={`alert-status-${row.id}`} />,
                },
                {
                  key: 'detected',
                  header: t('Detected', '发现时间'),
                  render: row => <span className="text-[11px]">{formatUtcDateTime(row.detectedAt, zh)}</span>,
                },
                {
                  key: 'handled',
                  header: t('Acknowledged / resolved', '确认 / 解决'),
                  hideOnMobile: true,
                  render: row => (
                    <div className="text-[10px] text-[var(--muted)]">
                      <div>{t('Ack', '确认')}: {formatUtcDateTime(row.acknowledgedAt, zh)}</div>
                      <div>{t('Resolved', '解决')}: {formatUtcDateTime(row.resolvedAt, zh)}</div>
                      {row.resolutionNote && <div className="break-words">{row.resolutionNote}</div>}
                    </div>
                  ),
                },
                {
                  key: 'actions',
                  header: '',
                  align: 'right',
                  render: row => (
                    <div className="flex flex-wrap justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={() => setDetail(row)}
                        data-testid={`alert-detail-open-${row.id}`}
                        className="fo-btn min-h-[34px] !px-2.5 !text-[11px]"
                      >
                        {t('Details', '详情')}
                      </button>
                      {row.status === 'open' && (
                        <button
                          type="button"
                          onClick={() => void ack(row)}
                          disabled={busyId !== null}
                          data-testid={`alert-ack-${row.id}`}
                          className="fo-btn min-h-[34px] !px-2.5 !text-[11px] disabled:opacity-50"
                        >
                          {busyId === row.id ? t('Saving…', '保存中…') : t('Acknowledge', '确认')}
                        </button>
                      )}
                      {row.status !== 'resolved' && (
                        <button
                          type="button"
                          onClick={() => {
                            setResolveTarget(row);
                            setResolveNote('');
                            setResolveError('');
                          }}
                          data-testid={`alert-resolve-${row.id}`}
                          className="fo-btn fo-btn-primary min-h-[34px] !px-2.5 !text-[11px]"
                        >
                          {t('Resolve', '解决')}
                        </button>
                      )}
                    </div>
                  ),
                },
              ]}
              rows={incidents}
              rowKey={row => row.id}
              rowTestId={row => `alerts-row-${row.id}`}
              empty={
                <EmptyState
                  icon={<CheckCircle2 className="h-5 w-5" />}
                  title={t('No alert incidents match the filters', '没有匹配的告警事件')}
                  description={t('Outbox lag, backup age, maintenance-mode and external-probe incidents appear here when raised.', 'outbox 积压、备份超龄、维护模式与外部探活事件产生后会显示在这里。')}
                  testId="alerts-empty"
                />
              }
            />
          )}
          <p className="mt-2 text-[10px] leading-relaxed text-[var(--muted)]">
            {t(
              'External alert delivery (WebSocket / email / WeCom webhook) is independent of in-app records; channel failures never roll back business transactions. Real delivery remains Owner/Environment gate pending.',
              '外部告警投递（WebSocket / 邮件 / 企业微信 Webhook）与站内记录相互独立；通道失败不会回滚业务事务。真实投递仍为 Owner/环境门禁待确认项。'
            )}
          </p>
        </SectionCard>
      )}

      {/* Resolve modal */}
      <Modal
        open={resolveTarget !== null}
        onClose={() => {
          if (!resolveBusy) setResolveTarget(null);
        }}
        title={t('Resolve alert incident', '解决告警事件')}
        description={resolveTarget ? `${resolveTarget.severity} · ${resolveTarget.category} · ${resolveTarget.title}` : undefined}
        size="md"
        busy={resolveBusy}
        testId="alert-resolve-modal"
        footer={
          <>
            <button type="button" onClick={() => setResolveTarget(null)} disabled={resolveBusy} className="fo-btn min-h-[42px] disabled:opacity-50">{t('Cancel', '取消')}</button>
            <button type="button" onClick={() => void submitResolve()} disabled={resolveBusy} data-testid="alert-resolve-submit" className="fo-btn fo-btn-primary min-h-[42px] disabled:opacity-50">
              {resolveBusy ? t('Resolving…', '解决中…') : t('Resolve incident', '解决事件')}
            </button>
          </>
        }
      >
        <div className="space-y-2">
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs leading-relaxed text-amber-900">
            {t(
              'Resolving records your note, resolves the incident permanently and is audited. Resolved incidents are never silently reopened; a new occurrence creates a new incident.',
              '解决会记录处理说明、永久关闭该事件并写入审计。已解决事件不会被静默重开；新的发生会创建新事件。'
            )}
          </div>
          <label htmlFor="alert-resolve-note" className="block text-xs font-semibold">
            {t('Resolution note (required, 1–1000 characters)', '处理说明（必填，1–1000 字符）')}
            <span className="ml-1 text-rose-600" aria-hidden="true">*</span>
          </label>
          <textarea
            id="alert-resolve-note"
            value={resolveNote}
            onChange={event => setResolveNote(event.target.value)}
            maxLength={1000}
            rows={3}
            data-testid="alert-resolve-note"
            className="fo-input min-h-[76px] resize-y"
          />
          {resolveError && (
            <InlineAlert tone="danger" live="assertive" testId="alert-resolve-error">
              {resolveError}
            </InlineAlert>
          )}
        </div>
      </Modal>

      {/* Incident detail modal */}
      <Modal
        open={detail !== null}
        onClose={() => setDetail(null)}
        title={detail ? detail.title : t('Alert incident', '告警事件')}
        description={detail ? `${detail.severity} · ${detail.category} · ${detail.source}` : undefined}
        size="lg"
        testId="alert-detail-modal"
        footer={
          <button type="button" onClick={() => setDetail(null)} className="fo-btn min-h-[42px]">
            {t('Close', '关闭')}
          </button>
        }
      >
        {detail && (
          <div className="space-y-3" data-testid="alert-detail-body">
            <div className="rounded-xl border border-[var(--line)] bg-[var(--subtle-bg)] p-2.5 text-xs leading-relaxed">{detail.summary}</div>
            <div className="grid gap-2 sm:grid-cols-2 text-[11px]">
              <div className="rounded-xl border border-[var(--line)] p-2.5">
                <div className="font-bold">{t('Timeline', '时间线')}</div>
                <div>{t('Detected', '发现')}: {formatUtcDateTime(detail.detectedAt, zh)}</div>
                <div>{t('First notified', '首次通知')}: {formatUtcDateTime(detail.firstNotifiedAt, zh)}</div>
                <div>{t('Acknowledged', '确认')}: {formatUtcDateTime(detail.acknowledgedAt, zh)}</div>
                <div>{t('Resolved', '解决')}: {formatUtcDateTime(detail.resolvedAt, zh)}</div>
              </div>
              <div className="rounded-xl border border-[var(--line)] p-2.5">
                <div className="font-bold">{t('Identity', '标识')}</div>
                <div className="break-all font-mono text-[10px] text-[var(--muted)]">{detail.incidentKey}</div>
                <div className="mt-1">
                  <StatusBadge value={detail.status} label={detail.status} tone={incidentStatusTone(detail.status)} />
                </div>
                {detail.resolutionNote && <div className="mt-1">{t('Resolution', '处理说明')}: {detail.resolutionNote}</div>}
              </div>
            </div>
            <div>
              <div className="mb-1 text-xs font-bold">{t('Details (masked by the server)', '详情（服务端已脱敏）')}</div>
              <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-[var(--subtle-bg)] p-2 font-mono text-[10px]">{pretty(detail.details)}</pre>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
};
