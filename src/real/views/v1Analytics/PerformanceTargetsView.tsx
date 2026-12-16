import React, { useEffect, useMemo, useState } from 'react';
import {
  CalendarRange,
  Edit3,
  Plus,
  RefreshCw,
  Target,
  TrendingUp,
  UserCheck,
  Users,
} from 'lucide-react';
import type { AuthUserDto } from '../../../auth/api';
import { useInternalLanguage } from '../../internalLanguage';
import {
  createAnalyticsExport,
  getAnalyticsPerformance,
  listAdminSalesTargets,
  listSalesSalesTargets,
  upsertSalesTarget,
} from '../../api/v1Analytics';
import { listSalespersonOptions } from '../../api/v1Ops';
import type {
  PerformanceResponseDto,
  SalesTargetDto,
  TargetPeriodType,
} from '../../typesV1Analytics';
import { PageHeader } from '../../components/v1Ops/PageHeader';
import { SectionCard } from '../../components/v1Ops/SectionCard';
import { Tabs } from '../../components/v1Ops/Tabs';
import { DataTable } from '../../components/v1Ops/DataTable';
import { Modal } from '../../components/v1Ops/Modal';
import { FormField } from '../../components/v1Ops/FormField';
import { StatusBadge, type StatusTone } from '../../components/v1Ops/StatusBadge';
import { KpiCard } from '../../components/v1Ops/KpiCard';
import { EmptyState, ErrorState, InlineAlert, PermissionNotice } from '../../components/v1Ops/states';
import { useAsyncData } from '../../components/v1Ops/useAsyncData';
import { errorTechnical, opsErrorMessage } from '../../components/v1Ops/errors';
import { buildV1DeepLink } from '../../components/v1Ops/deepLink';
import { ExportBar } from './ExportBar';
import {
  centsToUsdInput,
  formatCents,
  formatPercent,
  formatUtcDateTime,
  monthInputValue,
  parseUsdToCents,
} from './period';

export interface PerformanceTargetsViewProps {
  user: AuthUserDto;
  onNavigate?: (link: string) => void;
  initialTab?: 'targets' | 'ranking';
}

type PeriodType = TargetPeriodType;

interface PeriodSelection {
  type: PeriodType;
  /** First UTC day of the period (`YYYY-MM-DD`). */
  start: string;
  /** Exclusive end (`YYYY-MM-DD`). */
  end: string;
  label: string;
}

function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function nextPeriodStart(type: PeriodType, start: string): string {
  const date = new Date(`${start}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime())) return start;
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth();
  if (type === 'YEAR') return `${year + 1}-01-01`;
  if (type === 'QUARTER') return isoDate(new Date(Date.UTC(year, month + 3, 1)));
  return isoDate(new Date(Date.UTC(year, month + 1, 1)));
}

function quarterOf(date: Date): number {
  return Math.floor(date.getUTCMonth() / 3) + 1;
}

function formatPeriodLabel(type: PeriodType, start: string, end: string): string {
  if (type === 'MONTH') return start.slice(0, 7);
  if (type === 'YEAR') return start.slice(0, 4);
  return `${start} → ${end} (exclusive)`;
}

function targetPeriodTypeLabel(type: PeriodType, t: (en: string, cn: string) => string): string {
  if (type === 'MONTH') return t('Month', '月度');
  if (type === 'QUARTER') return t('Quarter', '季度');
  return t('Year', '年度');
}

function achievementTone(percent: number | null): StatusTone {
  if (percent === null) return 'neutral';
  if (percent >= 100) return 'success';
  if (percent >= 60) return 'info';
  return 'warning';
}

function achievementLabel(percent: number | null, t: (en: string, cn: string) => string): string {
  if (percent === null) return t('No target set', '未设置目标');
  return formatPercent(percent, 0);
}

/**
 * P31 targets, achievement and performance ranking.
 *
 * - One shared period selector (month / quarter / year, UTC) drives both the
 *   target list and the performance window, so achievement is consistent.
 * - `targets.manage` + read-all (manager / highest admin) can create or update
 *   targets via PUT upsert; sales only see their own targets and the team
 *   ranking aggregate. Salespeople without a target for the period are listed
 *   as “No target set” and never shown as 0%.
 * - Performance counts actual net goods receipts only (fees, overpayments and
 *   non-goods amounts excluded; cross-month refunds are charged in the refund
 *   period to the original owner; no salary/commission is computed).
 */
export const PerformanceTargetsView: React.FC<PerformanceTargetsViewProps> = ({
  user,
  onNavigate,
  initialTab = 'targets',
}) => {
  const { t: ti, language } = useInternalLanguage();
  const zh = language === 'zh';
  const t = (en: string, cn: string) => ti(en, cn);
  const can = (permission: string) => user.permissions.includes(permission);
  const canRead = can('analytics.read');
  const allScope = can('orders.read_all') || can('sales.read_all');
  const canManageTargets = can('targets.manage') && allScope;
  const canExport = can('analytics.export');
  const scope = allScope ? 'all' : 'self';

  const now = useMemo(() => new Date(), []);
  const [tab, setTab] = useState<'targets' | 'ranking'>(initialTab);
  const [periodType, setPeriodType] = useState<PeriodType>('MONTH');
  const [monthValue, setMonthValue] = useState(() => monthInputValue(now));
  const [quarterYear, setQuarterYear] = useState(() => now.getUTCFullYear());
  const [quarter, setQuarter] = useState(() => quarterOf(now));
  const [yearValue, setYearValue] = useState(() => now.getUTCFullYear());
  const [notice, setNotice] = useState('');
  const [actionError, setActionError] = useState('');

  const yearOptions = useMemo(() => {
    const year = now.getUTCFullYear();
    return [year - 2, year - 1, year, year + 1, year + 2];
  }, [now]);

  const period: PeriodSelection = useMemo(() => {
    let start: string;
    if (periodType === 'MONTH') {
      const valid = /^\d{4}-\d{2}$/.test(monthValue) ? monthValue : monthInputValue(now);
      start = `${valid}-01`;
    } else if (periodType === 'QUARTER') {
      const startMonth = (quarter - 1) * 3 + 1;
      start = `${quarterYear}-${String(startMonth).padStart(2, '0')}-01`;
    } else {
      start = `${yearValue}-01-01`;
    }
    const end = nextPeriodStart(periodType, start);
    return { type: periodType, start, end, label: formatPeriodLabel(periodType, start, end) };
  }, [periodType, monthValue, quarterYear, quarter, yearValue, now]);

  /* ------------------------------ data loading --------------------------- */
  const targetsState = useAsyncData<SalesTargetDto[]>(
    () =>
      allScope
        ? listAdminSalesTargets({ periodType })
        : listSalesSalesTargets({ periodType }),
    [allScope, periodType],
    { enabled: canRead }
  );
  const performanceState = useAsyncData<PerformanceResponseDto>(
    () => getAnalyticsPerformance(scope, { from: period.start, to: period.end, limit: 200 }),
    [scope, period.start, period.end],
    { enabled: canRead }
  );
  const salespeopleState = useAsyncData(() => (allScope ? listSalespersonOptions() : Promise.resolve([])), [allScope], {
    enabled: canRead && allScope,
  });

  const salespeople = salespeopleState.data ?? [];
  const allTargets = targetsState.data ?? [];
  // Targets belonging to the selected period (the API returns all periods of the chosen type).
  const periodTargets = useMemo(
    () => allTargets.filter(target => target.periodStart === period.start),
    [allTargets, period.start]
  );

  const performance = performanceState.data ?? null;
  const ownPerformance = performance?.rows.find(row => row.salesUserId === user.id) ?? (scope === 'self' ? performance?.rows[0] : undefined);
  const ownTarget = periodTargets.find(target => target.salesUserId === user.id) ?? (scope === 'self' ? periodTargets[0] : undefined);

  const missingTargets = useMemo(() => {
    if (!allScope) return [];
    return salespeople.filter(person => !periodTargets.some(target => target.salesUserId === person.id));
  }, [allScope, salespeople, periodTargets]);

  interface RankingRow {
    rank: number;
    salesUserId: string | null;
    salesName: string;
    netPerformanceCents: number;
    isSelf: boolean;
    target: SalesTargetDto | null;
    achievementPercent: number | null;
  }

  const rankingRows: RankingRow[] = useMemo(() => {
    if (!performance) return [];
    if (allScope) {
      return [...performance.rows]
        .sort((a, b) => a.rank - b.rank)
        .map(row => {
          const target = periodTargets.find(entry => entry.salesUserId === row.salesUserId) ?? null;
          return {
            rank: row.rank,
            salesUserId: row.salesUserId,
            salesName: row.salesName,
            netPerformanceCents: row.netPerformanceCents,
            isSelf: row.salesUserId === user.id,
            target,
            achievementPercent: target ? target.achievementPercent : null,
          };
        });
    }
    return [...performance.teamRanking]
      .sort((a, b) => a.rank - b.rank)
      .map(row => {
        const target = periodTargets.find(entry => entry.salesName === row.salesName) ?? null;
        return {
          rank: row.rank,
          salesUserId: null,
          salesName: row.salesName,
          netPerformanceCents: row.netPerformanceCents,
          isSelf: row.isSelf,
          target,
          achievementPercent: target ? target.achievementPercent : null,
        };
      });
  }, [performance, allScope, periodTargets, user.id]);

  /* ------------------------------ target modal --------------------------- */
  const [modalOpen, setModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [formSalesId, setFormSalesId] = useState('');
  const [formType, setFormType] = useState<PeriodType>('MONTH');
  const [formMonth, setFormMonth] = useState(() => monthInputValue(now));
  const [formQuarterYear, setFormQuarterYear] = useState(() => now.getUTCFullYear());
  const [formQuarter, setFormQuarter] = useState(() => quarterOf(now));
  const [formYear, setFormYear] = useState(() => now.getUTCFullYear());
  const [formAmount, setFormAmount] = useState('');
  const [formNote, setFormNote] = useState('');
  const [formError, setFormError] = useState('');
  const [formBusy, setFormBusy] = useState(false);

  const formStart = useMemo(() => {
    if (formType === 'MONTH') {
      const valid = /^\d{4}-\d{2}$/.test(formMonth) ? formMonth : monthInputValue(now);
      return `${valid}-01`;
    }
    if (formType === 'QUARTER') {
      return `${formQuarterYear}-${String((formQuarter - 1) * 3 + 1).padStart(2, '0')}-01`;
    }
    return `${formYear}-01-01`;
  }, [formType, formMonth, formQuarterYear, formQuarter, formYear, now]);

  const openCreate = (salesUserId?: string) => {
    setEditingId(null);
    setFormSalesId(salesUserId ?? missingTargets[0]?.id ?? salespeople[0]?.id ?? '');
    setFormType(periodType);
    if (periodType === 'MONTH') setFormMonth(period.start.slice(0, 7));
    if (periodType === 'QUARTER') {
      setFormQuarterYear(Number(period.start.slice(0, 4)));
      setFormQuarter(Math.floor((Number(period.start.slice(5, 7)) - 1) / 3) + 1);
    }
    if (periodType === 'YEAR') setFormYear(Number(period.start.slice(0, 4)));
    setFormAmount('');
    setFormNote('');
    setFormError('');
    setModalOpen(true);
  };

  const openEdit = (target: SalesTargetDto) => {
    setEditingId(target.id);
    setFormSalesId(target.salesUserId);
    setFormType(target.periodType);
    if (target.periodType === 'MONTH') setFormMonth(target.periodStart.slice(0, 7));
    if (target.periodType === 'QUARTER') {
      setFormQuarterYear(Number(target.periodStart.slice(0, 4)));
      setFormQuarter(Math.floor((Number(target.periodStart.slice(5, 7)) - 1) / 3) + 1);
    }
    if (target.periodType === 'YEAR') setFormYear(Number(target.periodStart.slice(0, 4)));
    setFormAmount(centsToUsdInput(target.targetAmountCents));
    setFormNote(target.note ?? '');
    setFormError('');
    setModalOpen(true);
  };

  const submitTarget = async (event: React.FormEvent) => {
    event.preventDefault();
    if (formBusy) return;
    if (!formSalesId) {
      setFormError(t('Select a salesperson.', '请选择业务员。'));
      return;
    }
    const cents = parseUsdToCents(formAmount);
    if (cents === null) {
      setFormError(t('Enter a positive target amount in USD (at most 2 decimals).', '请输入大于 0 的美元目标金额（最多两位小数）。'));
      return;
    }
    setFormError('');
    setFormBusy(true);
    try {
      await upsertSalesTarget({
        salesUserId: formSalesId,
        periodType: formType,
        periodStart: formStart,
        targetAmountCents: cents,
        ...(formNote.trim() ? { note: formNote.trim() } : {}),
      });
      setModalOpen(false);
      setNotice(
        editingId
          ? t('Target updated. Achievement recalculates from the period’s net performance.', '目标已更新；达成率按本期净业绩重新计算。')
          : t('Target saved. Achievement recalculates from the period’s net performance.', '目标已保存；达成率按本期净业绩重新计算。')
      );
      setActionError('');
      targetsState.reload();
      performanceState.reload();
    } catch (err) {
      setFormError(opsErrorMessage(err, ti));
    } finally {
      setFormBusy(false);
    }
  };

  const refreshAll = () => {
    setNotice('');
    setActionError('');
    targetsState.reload();
    performanceState.reload();
    if (allScope) salespeopleState.reload();
  };

  if (!canRead) {
    return (
      <PermissionNotice
        required="analytics.read"
        testId="performance-permission-notice"
        message={t(
          'Targets and performance require analytics.read. Sales see their own targets and the team ranking aggregate; managers and the highest administrator can set targets for salespeople.',
          '目标与业绩需要 analytics.read 权限。业务员可查看本人目标与团队排名聚合；业务经理与最高管理员可为业务员设置目标。'
        )}
      />
    );
  }

  return (
    <div data-testid="performance-view" className="space-y-4">
      <PageHeader
        title={t('Targets & performance', '目标与业绩')}
        eyebrow={t('P31 · Sales goals, achievement and ranking', 'P31 · 销售目标、达成与排名')}
        description={t(
          'Net performance counts only actual net goods receipts: settled order net receipts + approved offline purchases − actual refunds/reversals. Approved bank fees, overpayments and non-goods amounts are excluded; cross-month refunds are deducted in the refund period from the original owner; historical ownership is preserved; no salary or commission is calculated.',
          '净业绩仅计实际净到账货款：已核销订单净到账 + 已批线下采购 − 实际退款/冲销。已批准手续费、超付与非货品款不计入；跨月退款在退款当期扣减原归属业务员；历史归属保留；不计算工资提成。'
        )}
        meta={
          <>
            <span data-testid="performance-scope-note" className="inline-flex items-center gap-1 font-semibold">
              <Users className="h-3.5 w-3.5" aria-hidden="true" />
              {allScope
                ? t('Business-wide scope (manager / highest administrator)', '业务全范围（经理 / 最高管理员）')
                : t('Own scope + team ranking aggregate', '本人范围 + 团队排名聚合')}
            </span>
            <span data-testid="targets-period-label" className="inline-flex items-center gap-1">
              <CalendarRange className="h-3.5 w-3.5" aria-hidden="true" />
              {periodType === 'MONTH'
                ? t('Month', '月度')
                : periodType === 'QUARTER'
                  ? t('Quarter', '季度')
                  : t('Year', '年度')}
              : {period.label} (UTC)
            </span>
          </>
        }
        actions={
          <>
            <button
              type="button"
              onClick={refreshAll}
              disabled={targetsState.loading || performanceState.loading}
              data-testid="performance-refresh"
              className="fo-btn inline-flex min-h-[42px] items-center gap-1.5 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${targetsState.loading || performanceState.loading ? 'animate-spin motion-reduce:animate-none' : ''}`} aria-hidden="true" />
              {t('Refresh', '刷新')}
            </button>
            {canManageTargets && (
              <button
                type="button"
                onClick={() => openCreate()}
                data-testid="targets-create"
                className="fo-btn fo-btn-primary inline-flex min-h-[42px] items-center gap-1.5"
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                {t('Set target', '设置目标')}
              </button>
            )}
            {onNavigate && (
              <button
                type="button"
                onClick={() => onNavigate(buildV1DeepLink({ tab: 'followups' }))}
                data-testid="targets-open-followups"
                className="fo-btn inline-flex min-h-[42px] items-center gap-1.5"
              >
                <UserCheck className="h-4 w-4" aria-hidden="true" />
                {t('Customer follow-ups', '客户跟进')}
              </button>
            )}
          </>
        }
      />

      {notice && (
        <InlineAlert tone="success" live="polite" testId="targets-notice">
          {notice}
        </InlineAlert>
      )}
      {actionError && (
        <InlineAlert tone="danger" live="assertive" testId="targets-error">
          {actionError}
        </InlineAlert>
      )}

      {/* Shared period selector (month / quarter / year, UTC) */}
      <section className="fo-card p-3 sm:p-4" data-testid="targets-period-bar" aria-label={t('Target period', '目标期间')}>
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 text-xs font-bold text-[var(--ink-soft)]">
            <Target className="h-4 w-4 text-[var(--orange-deep)]" aria-hidden="true" />
            {t('Period (UTC)', '统计期间（UTC）')}
          </span>
          <div className="flex gap-1" role="group" aria-label={t('Period type', '期间类型')}>
            {(['MONTH', 'QUARTER', 'YEAR'] as PeriodType[]).map(type => (
              <button
                key={type}
                type="button"
                onClick={() => setPeriodType(type)}
                aria-pressed={periodType === type}
                data-testid={`targets-period-type-${type.toLowerCase()}`}
                className={`min-h-[38px] rounded-lg border px-3 text-[11px] font-bold ${
                  periodType === type ? 'border-[var(--ink)] bg-[var(--nav-active-bg)] text-white' : 'border-[var(--line)] bg-white text-[var(--muted)]'
                }`}
              >
                {targetPeriodTypeLabel(type, t)}
              </button>
            ))}
          </div>
          {periodType === 'MONTH' && (
            <label className="block text-[10px] font-semibold text-[var(--muted)]">
              {t('Month (UTC)', '月份（UTC）')}
              <input
                type="month"
                value={monthValue}
                onChange={event => setMonthValue(event.target.value)}
                data-testid="targets-period-month"
                className="fo-input mt-0.5 !h-9 !min-h-[36px] !w-auto !py-1 !text-[11px]"
              />
            </label>
          )}
          {periodType === 'QUARTER' && (
            <div className="flex flex-wrap items-end gap-2">
              <label className="block text-[10px] font-semibold text-[var(--muted)]">
                {t('Year', '年份')}
                <select
                  value={quarterYear}
                  onChange={event => setQuarterYear(Number(event.target.value))}
                  data-testid="targets-period-quarter-year"
                  className="fo-input mt-0.5 !h-9 !min-h-[36px] !w-auto !py-1 !text-[11px]"
                >
                  {yearOptions.map(year => (
                    <option key={year} value={year}>{year}</option>
                  ))}
                </select>
              </label>
              <label className="block text-[10px] font-semibold text-[var(--muted)]">
                {t('Quarter', '季度')}
                <select
                  value={quarter}
                  onChange={event => setQuarter(Number(event.target.value))}
                  data-testid="targets-period-quarter"
                  className="fo-input mt-0.5 !h-9 !min-h-[36px] !w-auto !py-1 !text-[11px]"
                >
                  {[1, 2, 3, 4].map(value => (
                    <option key={value} value={value}>Q{value}</option>
                  ))}
                </select>
              </label>
            </div>
          )}
          {periodType === 'YEAR' && (
            <label className="block text-[10px] font-semibold text-[var(--muted)]">
              {t('Year', '年份')}
              <select
                value={yearValue}
                onChange={event => setYearValue(Number(event.target.value))}
                data-testid="targets-period-year"
                className="fo-input mt-0.5 !h-9 !min-h-[36px] !w-auto !py-1 !text-[11px]"
              >
                {yearOptions.map(year => (
                  <option key={year} value={year}>{year}</option>
                ))}
              </select>
            </label>
          )}
          <span className="ml-auto text-[10px] text-[var(--muted)]" data-testid="targets-period-range">
            {t('Performance window', '业绩窗口')}: [{period.start}, {period.end})
          </span>
        </div>
        <p className="mt-2 text-[10px] leading-relaxed text-[var(--muted)]">
          {t(
            'Targets are stored per salesperson + period type + period start. The same period drives the performance window, so achievement always compares the period’s net performance with its target. Salespeople without a target show “No target set” (never 0%).',
            '目标按“业务员 + 期间类型 + 期间起始”存储。业绩窗口使用同一期间，因此达成率始终以本期净业绩对比本期目标。未设置目标的业务员显示“未设置目标”（不会显示为 0%）。'
          )}
        </p>
      </section>

      <Tabs
        tabs={[
          { key: 'targets', label: t('Targets & achievement', '目标与达成'), testId: 'performance-tab-targets' },
          { key: 'ranking', label: t('Performance & ranking', '业绩与排名'), testId: 'performance-tab-ranking' },
        ]}
        active={tab}
        onChange={next => setTab(next as 'targets' | 'ranking')}
        ariaLabel={t('Performance sections', '目标与业绩分区')}
        testId="performance-tabs"
      />

      {/* ------------------------------- Targets ---------------------------- */}
      {tab === 'targets' && (
        <div role="tabpanel" id="v1ops-panel-targets" aria-labelledby="v1ops-tab-targets" className="space-y-3" data-testid="targets-panel">
          {!allScope && (
            <InlineAlert tone="info" testId="targets-sales-scope">
              {t(
                'Sales view: you can see your own targets and achievement. Targets are set by a business manager or the highest administrator. Team ranking shows only rank, name and net performance.',
                '销售视角：可查看本人目标与达成情况；目标由业务经理或最高管理员设置。团队排名仅显示名次、姓名与净业绩。'
              )}
            </InlineAlert>
          )}

          {!allScope && !ownTarget && targetsState.data && (
            <InlineAlert tone="warning" testId="targets-own-missing">
              {t(
                'No target is set for your account in this period. Achievement is shown as “No target set” (not 0%). Ask your manager to set a target.',
                '本期尚未为你的账户设置目标，达成率显示为“未设置目标”（不会显示为 0%）。请联系业务经理设置目标。'
              )}
            </InlineAlert>
          )}

          {targetsState.error ? (
            <ErrorState
              title={t('Targets could not be loaded', '目标加载失败')}
              message={opsErrorMessage(targetsState.error, ti)}
              technicalDetail={errorTechnical(targetsState.error)}
              onRetry={targetsState.reload}
              testId="targets-error-state"
            />
          ) : (
            <DataTable<SalesTargetDto>
              testId="targets-table"
              caption={t('Sales targets', '销售目标')}
              loading={targetsState.loading && !targetsState.data}
              columns={[
                {
                  key: 'sales',
                  header: t('Salesperson', '业务员'),
                  render: row => (
                    <div className="min-w-0">
                      <div className="truncate font-semibold">{row.salesName}</div>
                      {row.salesUserId === user.id && <span className="text-[10px] text-[var(--orange-deep)]">{t('You', '本人')}</span>}
                    </div>
                  ),
                },
                {
                  key: 'period',
                  header: t('Period', '期间'),
                  render: row => (
                    <div className="text-[11px]">
                      <div className="font-semibold">{targetPeriodTypeLabel(row.periodType, t)}</div>
                      <div className="text-[10px] text-[var(--muted)]">{row.periodStart} → {row.periodEnd}</div>
                    </div>
                  ),
                },
                {
                  key: 'target',
                  header: t('Target', '目标'),
                  align: 'right',
                  render: row => <span className="tabular-nums text-[11px] font-semibold">{formatCents(row.targetAmountCents)}</span>,
                },
                {
                  key: 'net',
                  header: t('Net performance', '净业绩'),
                  align: 'right',
                  render: row => <span className="tabular-nums text-[11px]">{formatCents(row.netPerformanceCents, { signed: true })}</span>,
                },
                {
                  key: 'achievement',
                  header: t('Achievement', '达成率'),
                  render: row => {
                    const pct = row.achievementPercent;
                    return (
                      <div className="min-w-[110px] space-y-1">
                        <StatusBadge
                          value={pct === null ? 'not_set' : 'achievement'}
                          label={achievementLabel(pct, t)}
                          tone={achievementTone(pct)}
                          testId={`targets-achievement-${row.id}`}
                        />
                        {pct !== null && (
                          <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--subtle-bg)]" aria-hidden="true">
                            <div
                              className={`h-full rounded-full ${pct >= 100 ? 'bg-emerald-500' : pct >= 60 ? 'bg-sky-500' : 'bg-amber-500'}`}
                              style={{ width: `${Math.max(0, Math.min(100, pct))}%` }}
                            />
                          </div>
                        )}
                      </div>
                    );
                  },
                },
                {
                  key: 'remaining',
                  header: t('Remaining to target', '距目标差额'),
                  align: 'right',
                  hideOnMobile: true,
                  render: row => <span className="tabular-nums text-[11px]">{row.remainingCents === null ? 'N/A' : formatCents(row.remainingCents)}</span>,
                },
                {
                  key: 'note',
                  header: t('Note', '备注'),
                  hideOnMobile: true,
                  render: row => <span className="block max-w-[180px] break-words text-[11px] text-[var(--muted)]">{row.note || '—'}</span>,
                },
                ...(canManageTargets
                  ? [
                      {
                        key: 'actions',
                        header: '',
                        align: 'right' as const,
                        render: (row: SalesTargetDto) => (
                          <button
                            type="button"
                            onClick={() => openEdit(row)}
                            data-testid={`targets-edit-${row.id}`}
                            className="fo-btn inline-flex min-h-[34px] items-center gap-1 !px-2.5 !text-[11px]"
                          >
                            <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                            {t('Edit', '编辑')}
                          </button>
                        ),
                      },
                    ]
                  : []),
              ]}
              rows={periodTargets}
              rowKey={row => row.id}
              rowTestId={row => `targets-row-${row.id}`}
              empty={
                <EmptyState
                  icon={<Target className="h-5 w-5" />}
                  title={t('No targets set for this period', '本期尚未设置目标')}
                  description={
                    canManageTargets
                      ? t('Use “Set target” to assign monthly, quarterly or yearly targets to salespeople.', '请使用“设置目标”为业务员设置月度、季度或年度目标。')
                      : t('Targets are set by a business manager or the highest administrator. Without a target, achievement is shown as “No target set”.', '目标由业务经理或最高管理员设置；未设置目标时达成率显示为“未设置目标”。')
                  }
                  action={canManageTargets ? { label: t('Set target', '设置目标'), onClick: () => openCreate(), testId: 'targets-empty-create' } : undefined}
                  testId="targets-empty"
                />
              }
            />
          )}

          {allScope && missingTargets.length > 0 && targetsState.data && (
            <SectionCard
              title={t('Salespeople without a target in this period', '本期未设置目标的业务员')}
              description={t(
                'No target is set for these salespeople in the selected period. They are shown as “No target set” in ranking (never 0%).',
                '以下业务员在所选期间尚未设置目标，在排名中显示“未设置目标”（不会显示为 0%）。'
              )}
              testId="targets-missing-card"
            >
              <div className="flex flex-wrap gap-2">
                {missingTargets.map(person => (
                  <div
                    key={person.id}
                    data-testid={`targets-missing-${person.id}`}
                    className="inline-flex items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[11px]"
                  >
                    <span className="font-semibold text-amber-900">{person.name}</span>
                    <span className="text-[10px] text-amber-800">{t('No target set', '未设置目标')}</span>
                    {canManageTargets && (
                      <button
                        type="button"
                        onClick={() => openCreate(person.id)}
                        data-testid={`targets-missing-set-${person.id}`}
                        className="fo-btn min-h-[30px] !px-2 !text-[10px]"
                      >
                        {t('Set', '设置')}
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </SectionCard>
          )}

          <p className="text-[11px] leading-relaxed text-[var(--muted)]" data-testid="targets-definition">
            {t(
              'Achievement = net performance in the period ÷ target × 100%. Net performance only counts actual goods receipts (settled orders, approved offline purchases, actual refunds/reversals); bank fees, overpayments and non-goods amounts are excluded. No salary or commission is calculated.',
              '达成率 = 本期净业绩 ÷ 目标 × 100%。净业绩仅计实际货品到账（已核销订单、已批线下采购、实际退款/冲销）；银行手续费、超付与非货品款不计入。不计算工资提成。'
            )}
          </p>
        </div>
      )}

      {/* ------------------------------- Ranking ---------------------------- */}
      {tab === 'ranking' && (
        <div role="tabpanel" id="v1ops-panel-ranking" aria-labelledby="v1ops-tab-ranking" className="space-y-3" data-testid="ranking-panel">
          {performanceState.error ? (
            <ErrorState
              title={t('Performance could not be loaded', '业绩加载失败')}
              message={opsErrorMessage(performanceState.error, ti)}
              technicalDetail={errorTechnical(performanceState.error)}
              onRetry={performanceState.reload}
              testId="ranking-error-state"
            />
          ) : (
            <>
              {scope === 'self' && (
                <SectionCard
                  title={t('My performance in the period', '本人在所选期间的业绩')}
                  description={t(
                    'Only your own performance (net goods receipts) and the team ranking aggregate are visible. Other salespeople’s customers and order details are never shown.',
                    '仅展示本人业绩（实际净到账货款）与团队排名聚合；不会显示他人的客户与订单明细。'
                  )}
                  testId="performance-my-card"
                >
                  {ownPerformance ? (
                    <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 xl:grid-cols-6">
                      <KpiCard label={t('Net performance', '净业绩')} value={formatCents(ownPerformance.netPerformanceCents, { signed: true })} tone="success" testId="performance-my-net" />
                      <KpiCard label={t('Order net receipts', '订单净到账')} value={formatCents(ownPerformance.orderNetReceiptCents)} testId="performance-my-order-net" />
                      <KpiCard label={t('Offline purchases', '线下采购')} value={formatCents(ownPerformance.offlinePurchaseCents)} testId="performance-my-offline" />
                      <KpiCard label={t('Refunds / reversals', '退款 / 冲销')} value={formatCents(ownPerformance.refundReversalCents, { signed: true })} tone="danger" testId="performance-my-refunds" />
                      <KpiCard
                        label={t('Target', '目标')}
                        value={ownTarget ? formatCents(ownTarget.targetAmountCents) : t('No target set', '未设置目标')}
                        testId="performance-my-target"
                      />
                      <KpiCard
                        label={t('Achievement', '达成率')}
                        value={ownTarget ? achievementLabel(ownTarget.achievementPercent, t) : t('No target set', '未设置目标')}
                        tone={ownTarget ? (achievementTone(ownTarget.achievementPercent) === 'neutral' ? 'default' : (achievementTone(ownTarget.achievementPercent) as 'success' | 'info' | 'warning')) : 'default'}
                        hint={ownTarget?.remainingCents !== null && ownTarget?.remainingCents !== undefined ? t(`Remaining ${formatCents(ownTarget.remainingCents)}`, `距目标还差 ${formatCents(ownTarget.remainingCents)}`) : undefined}
                        testId="performance-my-achievement"
                      />
                    </div>
                  ) : (
                    <EmptyState
                      icon={<TrendingUp className="h-5 w-5" />}
                      title={t('No settled performance in this period', '本期暂无已结清业绩')}
                      description={t('Performance is recognised only when an order is fully settled or an offline purchase is approved.', '仅在订单整单结清或线下采购批准后才计入业绩。')}
                      testId="performance-my-empty"
                    />
                  )}
                </SectionCard>
              )}

              <SectionCard
                title={t('Team ranking & achievement', '团队排名与达成率')}
                description={t(
                  'Ranking shows rank, salesperson, net performance and target achievement only — never another salesperson’s customers or order details. “No target set” means no target was configured for this period.',
                  '排名仅显示名次、业务员、净业绩与目标达成率，不包含他人的客户或订单明细。“未设置目标”表示本期未配置目标。'
                )}
                testId="ranking-card"
                actions={
                  canExport ? (
                    <ExportBar
                      canExport={canExport}
                      reportLabel={t('performance', '业绩')}
                      reportType="ANALYTICS_PERFORMANCE"
                      testId="export-ranking"
                      create={(format, idempotencyKey) =>
                        createAnalyticsExport(scope, {
                          reportType: 'ANALYTICS_PERFORMANCE',
                          format,
                          idempotencyKey,
                          params: { from: period.start, to: period.end },
                        })
                      }
                    />
                  ) : undefined
                }
              >
                {rankingRows.length === 0 ? (
                  <EmptyState
                    icon={<Users className="h-5 w-5" />}
                    title={t('No ranking data for this period', '本期暂无排名数据')}
                    description={t('Ranking appears when settled performance exists in the period.', '本期存在已结清业绩后才会显示排名。')}
                    testId="ranking-empty"
                  />
                ) : (
                  <DataTable<RankingRow>
                    testId="ranking-table"
                    caption={t('Team ranking', '团队排名')}
                    loading={performanceState.loading && !performanceState.data}
                    columns={[
                      { key: 'rank', header: t('Rank', '名次'), render: row => <span className="tabular-nums font-bold">#{row.rank}</span> },
                      {
                        key: 'name',
                        header: t('Member', '成员'),
                        render: row => (
                          <span className="inline-flex flex-wrap items-center gap-1.5 font-semibold">
                            {row.salesName}
                            {row.isSelf && <StatusBadge value="active" label={t('You', '本人')} tone="orange" testId={`ranking-self-${row.rank}`} />}
                          </span>
                        ),
                      },
                      {
                        key: 'net',
                        header: t('Net performance', '净业绩'),
                        align: 'right',
                        render: row => <span className="tabular-nums font-semibold">{formatCents(row.netPerformanceCents, { signed: true })}</span>,
                      },
                      {
                        key: 'target',
                        header: t('Target', '目标'),
                        align: 'right',
                        render: row => (
                          <span className="tabular-nums text-[11px]">
                            {row.target ? formatCents(row.target.targetAmountCents) : t('No target set', '未设置目标')}
                          </span>
                        ),
                      },
                      {
                        key: 'achievement',
                        header: t('Achievement', '达成率'),
                        render: row => (
                          <StatusBadge
                            value={row.achievementPercent === null ? 'not_set' : 'achievement'}
                            label={achievementLabel(row.achievementPercent, t)}
                            tone={achievementTone(row.achievementPercent)}
                            testId={`ranking-achievement-${row.rank}`}
                          />
                        ),
                      },
                      {
                        key: 'remaining',
                        header: t('Remaining to target', '距目标差额'),
                        align: 'right',
                        hideOnMobile: true,
                        render: row => (
                          <span className="tabular-nums text-[11px]">
                            {row.target ? (row.target.remainingCents === null ? 'N/A' : formatCents(row.target.remainingCents)) : 'N/A'}
                          </span>
                        ),
                      },
                    ]}
                    rows={rankingRows}
                    rowKey={row => `${row.rank}:${row.salesName}`}
                    rowTestId={row => `ranking-row-${row.rank}`}
                    empty={<EmptyState title={t('No ranking data', '暂无排名数据')} />}
                  />
                )}
                {performance?.notes && performance.notes.length > 0 && (
                  <details className="mt-3 rounded-xl border border-[var(--line)] bg-[var(--subtle-bg)]/60 p-3 text-[11px] leading-relaxed text-[var(--muted)]" data-testid="ranking-notes">
                    <summary className="cursor-pointer font-semibold text-[var(--ink-soft)]">{t('Definitions & calculation notes', '口径与计算说明')}</summary>
                    <ul className="mt-1.5 list-disc space-y-1 pl-5">
                      {performance.notes.map((note, index) => (
                        <li key={index}>{note}</li>
                      ))}
                    </ul>
                  </details>
                )}
              </SectionCard>

              {allScope && performance && performance.rows.length > 0 && (
                <SectionCard
                  title={t('Performance components (business scope)', '业绩构成（业务范围）')}
                  description={t(
                    'Net performance composition per salesperson: order net receipts + approved offline purchases − refunds/reversals. The period’s generated-at timestamp is shown below.',
                    '各业务员净业绩构成：订单净到账 + 已批线下采购 − 退款/冲销。下方显示本期数据生成时间。'
                  )}
                  testId="performance-components-card"
                >
                  <p className="mb-2 text-[10px] text-[var(--muted)]" data-testid="performance-generated-at">
                    {t('Generated at', '生成时间')}: {formatUtcDateTime(performance.generatedAt, zh)}
                  </p>
                  <DataTable
                    testId="performance-components-table"
                    caption={t('Performance components', '业绩构成')}
                    columns={[
                      { key: 'rank', header: t('Rank', '名次'), render: row => <span className="tabular-nums font-bold">#{row.rank}</span> },
                      { key: 'name', header: t('Salesperson', '业务员'), render: row => <span className="font-semibold">{row.salesName}</span> },
                      { key: 'net', header: t('Net performance', '净业绩'), align: 'right', render: row => <span className="tabular-nums font-semibold">{formatCents(row.netPerformanceCents, { signed: true })}</span> },
                      { key: 'orderNet', header: t('Order net receipts', '订单净到账'), align: 'right', render: row => <span className="tabular-nums">{formatCents(row.orderNetReceiptCents)}</span> },
                      { key: 'offline', header: t('Offline purchases', '线下采购'), align: 'right', hideOnMobile: true, render: row => <span className="tabular-nums">{formatCents(row.offlinePurchaseCents)}</span> },
                      { key: 'refund', header: t('Refunds / reversals', '退款 / 冲销'), align: 'right', render: row => <span className="tabular-nums">{formatCents(row.refundReversalCents, { signed: true })}</span> },
                    ]}
                    rows={[...performance.rows].sort((a, b) => a.rank - b.rank)}
                    rowKey={row => row.salesUserId}
                    rowTestId={row => `performance-component-${row.salesUserId}`}
                    empty={<EmptyState title={t('No performance rows', '暂无业绩行')} />}
                  />
                </SectionCard>
              )}
            </>
          )}
        </div>
      )}

      {/* Target create/edit modal */}
      <Modal
        open={modalOpen}
        onClose={() => {
          if (!formBusy) setModalOpen(false);
        }}
        title={editingId ? t('Edit sales target', '编辑销售目标') : t('Set sales target', '设置销售目标')}
        description={t(
          'Targets are upserted by salesperson + period type + period start (UTC). A target of the same period is updated; changing the period creates or updates that period’s target. Achievement is recomputed from the period’s net performance.',
          '目标按“业务员 + 期间类型 + 期间起始（UTC）”更新或新建；同一期间重复保存会更新原目标，切换期间则更新/新建对应期间的目标。达成率按本期净业绩重新计算。'
        )}
        size="md"
        busy={formBusy}
        testId="targets-modal"
        footer={
          <>
            <button type="button" onClick={() => setModalOpen(false)} disabled={formBusy} className="fo-btn min-h-[42px] disabled:opacity-50">
              {t('Cancel', '取消')}
            </button>
            <button type="submit" form="targets-form" disabled={formBusy} data-testid="targets-form-submit" className="fo-btn fo-btn-primary min-h-[42px] disabled:opacity-50">
              {formBusy ? t('Saving…', '保存中…') : t('Save target', '保存目标')}
            </button>
          </>
        }
      >
        <form id="targets-form" onSubmit={submitTarget} className="space-y-3" noValidate>
          <FormField id="targets-form-sales" label={t('Salesperson', '业务员')} required hint={t('Only active sales accounts can receive targets.', '仅启用中的业务员账户可设置目标。')}>
            <select
              id="targets-form-sales"
              value={formSalesId}
              onChange={event => setFormSalesId(event.target.value)}
              disabled={editingId !== null}
              data-testid="targets-form-sales"
              className="fo-input disabled:opacity-60"
            >
              <option value="">{t('Select a salesperson', '请选择业务员')}</option>
              {salespeople.map(person => (
                <option key={person.id} value={person.id}>
                  {person.name} ({person.email})
                </option>
              ))}
            </select>
          </FormField>
          <FormField id="targets-form-type" label={t('Period type', '期间类型')} required>
            <select
              id="targets-form-type"
              value={formType}
              onChange={event => setFormType(event.target.value as PeriodType)}
              data-testid="targets-form-type"
              className="fo-input"
            >
              <option value="MONTH">{t('Month', '月度')}</option>
              <option value="QUARTER">{t('Quarter', '季度')}</option>
              <option value="YEAR">{t('Year', '年度')}</option>
            </select>
          </FormField>
          {formType === 'MONTH' && (
            <FormField id="targets-form-month" label={t('Month (UTC)', '月份（UTC）')} required>
              <input
                id="targets-form-month"
                type="month"
                value={formMonth}
                onChange={event => setFormMonth(event.target.value)}
                data-testid="targets-form-month"
                className="fo-input"
              />
            </FormField>
          )}
          {formType === 'QUARTER' && (
            <div className="grid gap-3 sm:grid-cols-2">
              <FormField id="targets-form-quarter-year" label={t('Year', '年份')} required>
                <select
                  id="targets-form-quarter-year"
                  value={formQuarterYear}
                  onChange={event => setFormQuarterYear(Number(event.target.value))}
                  data-testid="targets-form-quarter-year"
                  className="fo-input"
                >
                  {yearOptions.map(year => (
                    <option key={year} value={year}>{year}</option>
                  ))}
                </select>
              </FormField>
              <FormField id="targets-form-quarter" label={t('Quarter', '季度')} required>
                <select
                  id="targets-form-quarter"
                  value={formQuarter}
                  onChange={event => setFormQuarter(Number(event.target.value))}
                  data-testid="targets-form-quarter"
                  className="fo-input"
                >
                  {[1, 2, 3, 4].map(value => (
                    <option key={value} value={value}>Q{value}</option>
                  ))}
                </select>
              </FormField>
            </div>
          )}
          {formType === 'YEAR' && (
            <FormField id="targets-form-year" label={t('Year', '年份')} required>
              <select
                id="targets-form-year"
                value={formYear}
                onChange={event => setFormYear(Number(event.target.value))}
                data-testid="targets-form-year"
                className="fo-input"
              >
                {yearOptions.map(year => (
                  <option key={year} value={year}>{year}</option>
                ))}
              </select>
            </FormField>
          )}
          <div className="rounded-lg bg-[var(--subtle-bg)] px-2.5 py-1.5 text-[11px] text-[var(--muted)]" data-testid="targets-form-period-preview">
            {t('Target period starts', '目标期间起始')}: <span className="font-mono font-semibold">{formStart}</span> (UTC)
          </div>
          <FormField id="targets-form-amount" label={t('Target amount (USD)', '目标金额（USD）')} required hint={t('Positive amount, at most 2 decimals; converted to integer cents.', '正数金额，最多两位小数；按整数分存储。')}>
            <input
              id="targets-form-amount"
              type="text"
              inputMode="decimal"
              value={formAmount}
              onChange={event => setFormAmount(event.target.value)}
              placeholder="e.g. 120000.00"
              data-testid="targets-form-amount"
              className="fo-input font-mono"
              autoComplete="off"
            />
          </FormField>
          <FormField id="targets-form-note" label={t('Note (optional)', '备注（可选）')}>
            <textarea
              id="targets-form-note"
              value={formNote}
              onChange={event => setFormNote(event.target.value)}
              maxLength={500}
              rows={2}
              data-testid="targets-form-note"
              className="fo-input min-h-[64px] resize-y"
            />
          </FormField>
          {formError && (
            <InlineAlert tone="danger" live="assertive" testId="targets-form-error">
              {formError}
            </InlineAlert>
          )}
        </form>
      </Modal>
    </div>
  );
};
