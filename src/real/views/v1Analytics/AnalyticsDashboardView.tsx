import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  BarChart3,
  Boxes,
  CalendarRange,
  ClipboardList,
  Download,
  FileWarning,
  PackageSearch,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Target,
  TrendingDown,
  TrendingUp,
  Truck,
  Users,
  Wallet,
} from 'lucide-react';
import type { AuthUserDto } from '../../../auth/api';
import { useInternalLanguage } from '../../internalLanguage';
import {
  createAnalyticsExport,
  getAnalyticsAfterSales,
  getAnalyticsCustomers,
  getAnalyticsInventory,
  getAnalyticsOrders,
  getAnalyticsOverview,
  getAnalyticsPerformance,
  getAnalyticsSkus,
} from '../../api/v1Analytics';
import { listAdminWarehousesForAllocation, listCustomerBrands, listAdminBrands, listSalesUsers } from '../../api';
import type {
  AfterSalesReportResponse,
  AnalyticsListQuery,
  AnalyticsOverviewDto,
  CustomerReportRowDto,
  CustomersReportResponse,
  InventoryReportResponse,
  OrderReportRowDto,
  PerformanceResponseDto,
  ReportEnvelope,
  SkuReportRowDto,
} from '../../typesV1Analytics';
import type { AnalyticsScope } from '../../typesV1Analytics';
import { PageHeader } from '../../components/v1Ops/PageHeader';
import { SectionCard } from '../../components/v1Ops/SectionCard';
import { Tabs } from '../../components/v1Ops/Tabs';
import { DataTable } from '../../components/v1Ops/DataTable';
import { FilterBar } from '../../components/v1Ops/FilterBar';
import { StatusBadge, type StatusTone } from '../../components/v1Ops/StatusBadge';
import { KpiCard } from '../../components/v1Ops/KpiCard';
import { EmptyState, ErrorState, InlineAlert, PermissionNotice } from '../../components/v1Ops/states';
import { useAsyncData } from '../../components/v1Ops/useAsyncData';
import { useDebouncedValue } from '../../components/v1Ops/useAsyncData';
import { errorTechnical, opsErrorMessage } from '../../components/v1Ops/errors';
import { buildV1DeepLink } from '../../components/v1Ops/deepLink';
import { ExportBar } from './ExportBar';
import { PaginationBar } from './PaginationBar';
import {
  defaultMonthRange,
  formatCents,
  formatDateOnly,
  formatHours,
  formatInt,
  formatPercent,
  formatUtcDateTime,
  periodPresetRange,
  validateCustomRange,
  type PeriodPreset,
} from './period';

export interface AnalyticsDashboardViewProps {
  user: AuthUserDto;
  /** Shell navigation callback receiving an ID-only deep link (e.g. `/?tab=orders&order=…`). */
  onNavigate?: (link: string) => void;
  /** Optional initial analytics tab (defaults: overview for admin/manager, performance for sales). */
  initialTab?: AnalyticsTabKey;
}

type AnalyticsTabKey = 'overview' | 'orders' | 'customers' | 'skus' | 'inventory' | 'after_sales' | 'performance';

const PAGE_SIZE_DEFAULT = 25;
const PERIOD_PRESETS: Array<{ key: Exclude<PeriodPreset, 'custom'>; en: string; zh: string }> = [
  { key: 'this_month', en: 'This month', zh: '本月' },
  { key: 'last_month', en: 'Last month', zh: '上月' },
  { key: 'this_quarter', en: 'This quarter', zh: '本季度' },
  { key: 'this_year', en: 'This year', zh: '本年' },
  { key: 'last_30_days', en: 'Last 30 days', zh: '近 30 天' },
];

const ORDER_STATUSES = ['PENDING_CONFIRMATION', 'CONFIRMED', 'SHIPPED', 'COMPLETED', 'CANCELLED'];
const AFTER_SALES_STATUSES = ['OPEN', 'IN_REVIEW', 'LIABILITY_CONFIRMED', 'IN_PROGRESS', 'COMPLETED', 'REJECTED', 'CANCELLED'];
const ISSUE_TYPES = ['EXCHANGE', 'RETURN', 'SHORT_SHIPMENT_RESHIP', 'WRONG_ITEM', 'DAMAGED', 'OTHER'];
const ACTIVITY_VALUES = ['NEW', 'ACTIVE', 'AT_RISK', 'DORMANT'];

function navigate(link: string, onNavigate?: (link: string) => void) {
  if (onNavigate) onNavigate(link);
  else window.location.assign(link);
}

/**
 * P30 business analytics dashboard (admin / manager / sales view isolation).
 *
 * - admin / manager (`orders.read_all` or `sales.read_all`): all-scope reports
 *   from `/api/admin/analytics/*`; sales: self scope + team ranking from
 *   `/api/sales/analytics/*` (never another salesperson's customers/orders).
 * - Overview KPIs, then drill-down tabs for orders, customers (activity),
 *   SKUs, inventory, after-sales and performance/team ranking; each with
 *   filters, server pagination, definitions (`notes[]`), N/A for unavailable
 *   metrics and CSV/XLSX export (permission `analytics.export`).
 * - Metrics that the backend does not aggregate yet (per-order outstanding,
 *   approval/confirmation/fulfilment durations, inventory turnover, after-sales
 *   SKU totals) are shown explicitly as N/A with an explanation — never faked.
 */
export const AnalyticsDashboardView: React.FC<AnalyticsDashboardViewProps> = ({
  user,
  onNavigate,
  initialTab,
}) => {
  const { t: ti, language } = useInternalLanguage();
  const zh = language === 'zh';
  const t = (en: string, cn: string) => ti(en, cn);
  const can = (permission: string) => user.permissions.includes(permission);
  const canRead = can('analytics.read');
  const canExport = can('analytics.export');
  const allScope = can('orders.read_all') || can('sales.read_all');
  const scope: AnalyticsScope = allScope ? 'all' : 'self';
  const canFinance = can('finance.read');
  const canAfterSalesView = can('analytics.read');

  const defaultTab: AnalyticsTabKey = initialTab ?? (allScope ? 'overview' : 'performance');
  const [tab, setTab] = useState<AnalyticsTabKey>(defaultTab);
  const [preset, setPreset] = useState<PeriodPreset>('this_month');
  const initialRange = defaultMonthRange();
  const [from, setFrom] = useState(initialRange.from);
  const [to, setTo] = useState(initialRange.to);
  const [customFrom, setCustomFrom] = useState(initialRange.from);
  const [customTo, setCustomTo] = useState(initialRange.to);
  const [periodError, setPeriodError] = useState('');
  const [notice, setNotice] = useState('');

  // Shared filter state; only the keys relevant to the active tab are sent.
  const [q, setQ] = useState('');
  const debouncedQ = useDebouncedValue(q, 350);
  const [statusFilter, setStatusFilter] = useState('');
  const [activityFilter, setActivityFilter] = useState('');
  const [salesFilter, setSalesFilter] = useState('');
  const [brandFilter, setBrandFilter] = useState('');
  const [warehouseFilter, setWarehouseFilter] = useState('');
  const [frozenFilter, setFrozenFilter] = useState('');
  const [issueTypeFilter, setIssueTypeFilter] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(PAGE_SIZE_DEFAULT);

  // Filter option lookups (non-blocking: failure simply hides that dropdown).
  const [salesOptions, setSalesOptions] = useState<Array<{ id: string; name: string; email: string }>>([]);
  const [brandOptions, setBrandOptions] = useState<Array<{ id: string; name: string }>>([]);
  const [warehouseOptions, setWarehouseOptions] = useState<Array<{ id: string; code: string; name: string }>>([]);

  useEffect(() => {
    if (!canRead) return;
    let cancelled = false;
    if (allScope) {
      listSalesUsers()
        .then(rows => {
          if (!cancelled) setSalesOptions(rows.map(row => ({ id: row.id, name: row.name, email: row.email })));
        })
        .catch(() => undefined);
      listAdminBrands()
        .then(rows => {
          if (!cancelled) setBrandOptions(rows.map(row => ({ id: row.id, name: row.nameEn || row.name || row.id })));
        })
        .catch(() => undefined);
    }
    listCustomerBrands()
      .then(rows => {
        if (!cancelled && !allScope) setBrandOptions(rows.map(row => ({ id: row.id, name: row.nameEn || row.id })));
      })
      .catch(() => undefined);
    listAdminWarehousesForAllocation()
      .then(rows => {
        if (!cancelled) setWarehouseOptions(rows.map(row => ({ id: row.id, code: row.code, name: row.nameEn || row.name })));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [canRead, allScope]);

  // Reset pagination whenever the period, tab or a filter changes.
  useEffect(() => {
    setPage(1);
  }, [tab, from, to, debouncedQ, statusFilter, activityFilter, salesFilter, brandFilter, warehouseFilter, frozenFilter, issueTypeFilter, pageSize]);

  const baseQuery: AnalyticsListQuery = useMemo(() => {
    const query: AnalyticsListQuery = { from, to, page, pageSize };
    if (debouncedQ.trim()) query.q = debouncedQ.trim();
    if (allScope && salesFilter) query.salesUserId = salesFilter;
    if (tab === 'orders' || tab === 'after_sales') {
      if (statusFilter) query.status = statusFilter;
    }
    if (tab === 'customers' && activityFilter) query.activity = activityFilter;
    if ((tab === 'skus' || tab === 'inventory') && brandFilter) query.brandId = brandFilter;
    if (tab === 'inventory') {
      if (warehouseFilter) query.warehouseId = warehouseFilter;
      if (frozenFilter) query.frozen = frozenFilter;
    }
    if (tab === 'after_sales' && issueTypeFilter) query.issueType = issueTypeFilter;
    return query;
  }, [
    from,
    to,
    page,
    pageSize,
    debouncedQ,
    allScope,
    salesFilter,
    tab,
    statusFilter,
    activityFilter,
    brandFilter,
    warehouseFilter,
    frozenFilter,
    issueTypeFilter,
  ]);

  const overviewState = useAsyncData<AnalyticsOverviewDto>(
    () => getAnalyticsOverview(scope, { from, to }),
    [scope, from, to],
    { enabled: canRead && tab === 'overview' }
  );
  const ordersState = useAsyncData<ReportEnvelope<OrderReportRowDto>>(
    () => getAnalyticsOrders(scope, baseQuery),
    [scope, baseQuery],
    { enabled: canRead && tab === 'orders' }
  );
  const customersState = useAsyncData<CustomersReportResponse>(
    () => getAnalyticsCustomers(scope, baseQuery),
    [scope, baseQuery],
    { enabled: canRead && tab === 'customers' }
  );
  const skusState = useAsyncData<ReportEnvelope<SkuReportRowDto>>(
    () => getAnalyticsSkus(scope, baseQuery),
    [scope, baseQuery],
    { enabled: canRead && tab === 'skus' }
  );
  const inventoryState = useAsyncData<InventoryReportResponse>(
    () => getAnalyticsInventory(scope, baseQuery),
    [scope, baseQuery],
    { enabled: canRead && tab === 'inventory' }
  );
  const afterSalesState = useAsyncData<AfterSalesReportResponse>(
    () => getAnalyticsAfterSales(scope, baseQuery),
    [scope, baseQuery],
    { enabled: canRead && tab === 'after_sales' }
  );
  const performanceState = useAsyncData<PerformanceResponseDto>(
    () => getAnalyticsPerformance(scope, { from, to, limit: 200 }),
    [scope, from, to],
    { enabled: canRead && tab === 'performance' }
  );

  /* ------------------------------ period controls ------------------------ */
  const applyPreset = (key: Exclude<PeriodPreset, 'custom'>) => {
    const range = periodPresetRange(key);
    setPreset(key);
    setFrom(range.from);
    setTo(range.to);
    setCustomFrom(range.from);
    setCustomTo(range.to);
    setPeriodError('');
    setNotice('');
  };
  const applyCustom = () => {
    const invalid = validateCustomRange(customFrom, customTo);
    if (invalid) {
      setPeriodError(
        invalid === 'to_before_from'
          ? t('The end date must be after the start date.', '结束日期必须晚于开始日期。')
          : invalid === 'too_large'
            ? t('The range is too large (max 3 years).', '时间范围过大（最多 3 年）。')
            : t('Enter valid start and end dates.', '请输入有效的开始与结束日期。')
      );
      return;
    }
    setPreset('custom');
    setFrom(customFrom);
    setTo(customTo);
    setPeriodError('');
    setNotice('');
  };

  const activeState = useMemo(() => {
    switch (tab) {
      case 'overview':
        return { loading: overviewState.loading, error: overviewState.error, reload: overviewState.reload };
      case 'orders':
        return { loading: ordersState.loading, error: ordersState.error, reload: ordersState.reload };
      case 'customers':
        return { loading: customersState.loading, error: customersState.error, reload: customersState.reload };
      case 'skus':
        return { loading: skusState.loading, error: skusState.error, reload: skusState.reload };
      case 'inventory':
        return { loading: inventoryState.loading, error: inventoryState.error, reload: inventoryState.reload };
      case 'after_sales':
        return { loading: afterSalesState.loading, error: afterSalesState.error, reload: afterSalesState.reload };
      default:
        return { loading: performanceState.loading, error: performanceState.error, reload: performanceState.reload };
    }
  }, [tab, overviewState, ordersState, customersState, skusState, inventoryState, afterSalesState, performanceState]);

  const refreshActive = () => {
    setNotice('');
    activeState.reload();
  };

  /* ------------------------------ labels/maps ---------------------------- */
  const orderStatusMeta = (value: string): { label: string; tone: StatusTone } => {
    switch (value) {
      case 'PENDING_CONFIRMATION':
        return { label: t('Pending confirmation', '待确认'), tone: 'warning' };
      case 'CONFIRMED':
        return { label: t('Confirmed', '已确认'), tone: 'info' };
      case 'SHIPPED':
        return { label: t('Shipped', '已发货'), tone: 'success' };
      case 'COMPLETED':
        return { label: t('Completed', '已完成'), tone: 'success' };
      case 'CANCELLED':
        return { label: t('Cancelled', '已取消'), tone: 'neutral' };
      default:
        return { label: value, tone: 'neutral' };
    }
  };
  const activityMeta = (value: string): { label: string; tone: StatusTone } => {
    switch (value) {
      case 'NEW':
        return { label: t('New (no confirmed purchase)', '新客户（暂无确认采购）'), tone: 'info' };
      case 'ACTIVE':
        return { label: t('Active', '活跃'), tone: 'success' };
      case 'AT_RISK':
        return { label: t('At risk', '有流失风险'), tone: 'warning' };
      case 'DORMANT':
        return { label: t('Dormant', '沉睡'), tone: 'danger' };
      default:
        return { label: value, tone: 'neutral' };
    }
  };
  const afterSalesStatusMeta = (value: string): { label: string; tone: StatusTone } => {
    switch (value) {
      case 'OPEN':
        return { label: t('Open', '待处理'), tone: 'warning' };
      case 'IN_REVIEW':
        return { label: t('In review', '处理中'), tone: 'info' };
      case 'LIABILITY_CONFIRMED':
        return { label: t('Liability confirmed', '责任已确认'), tone: 'info' };
      case 'IN_PROGRESS':
        return { label: t('In progress', '处理中'), tone: 'info' };
      case 'COMPLETED':
        return { label: t('Completed', '已完成'), tone: 'success' };
      case 'REJECTED':
        return { label: t('Rejected', '已拒绝'), tone: 'danger' };
      case 'CANCELLED':
        return { label: t('Cancelled', '已取消'), tone: 'neutral' };
      default:
        return { label: value, tone: 'neutral' };
    }
  };
  const issueTypeLabel = (value: string): string => {
    switch (value) {
      case 'EXCHANGE':
        return t('Exchange', '换货');
      case 'RETURN':
        return t('Return', '退货');
      case 'SHORT_SHIPMENT_RESHIP':
        return t('Short-shipment reship', '缺货补发');
      case 'WRONG_ITEM':
        return t('Wrong item', '错发');
      case 'DAMAGED':
        return t('Damaged', '破损');
      case 'OTHER':
        return t('Other', '其他');
      default:
        return value;
    }
  };
  const liabilityLabel = (value: string | null, owner: string | null): string => {
    const status =
      value === 'CONFIRMED'
        ? t('Liability confirmed', '责任已认定')
        : value === 'NOT_APPLICABLE'
          ? t('Not applicable', '不适用')
          : t('Pending', '待认定');
    return owner ? `${status} · ${owner}` : status;
  };

  /* ------------------------------ export helpers ------------------------- */
  const exportParams = (reportTab: AnalyticsTabKey): Record<string, unknown> => {
    const params: Record<string, unknown> = {};
    const timeBased = reportTab !== 'inventory';
    if (timeBased) {
      params.from = from;
      params.to = to;
    }
    if (debouncedQ.trim()) params.q = debouncedQ.trim();
    if (allScope && salesFilter && (reportTab === 'orders' || reportTab === 'customers')) params.salesUserId = salesFilter;
    if (reportTab === 'orders' && statusFilter) params.status = statusFilter;
    if (reportTab === 'customers' && activityFilter) params.activity = activityFilter;
    if ((reportTab === 'skus' || reportTab === 'inventory') && brandFilter) params.brandId = brandFilter;
    if (reportTab === 'inventory') {
      if (warehouseFilter) params.warehouseId = warehouseFilter;
      if (frozenFilter) params.frozen = frozenFilter;
    }
    if (reportTab === 'after_sales') {
      if (statusFilter) params.status = statusFilter;
      if (issueTypeFilter) params.issueType = issueTypeFilter;
    }
    return params;
  };

  const renderExport = (
    reportTab: AnalyticsTabKey,
    reportType: Parameters<typeof createAnalyticsExport>[1]['reportType'],
    reportLabelEn: string,
    reportLabelZh: string
  ) => (
    <ExportBar
      canExport={canExport}
      reportLabel={zh ? reportLabelZh : reportLabelEn}
      reportType={reportType}
      testId={`export-${reportTab}`}
      create={(format, idempotencyKey) =>
        createAnalyticsExport(scope, { reportType, format, idempotencyKey, params: exportParams(reportTab) })
      }
    />
  );

  /* ------------------------------ shared UI bits ------------------------- */
  const notesPanel = (notes: string[] | undefined, testId: string) => {
    if (!notes || notes.length === 0) return null;
    return (
      <details className="mt-3 rounded-xl border border-[var(--line)] bg-[var(--subtle-bg)]/60 p-3 text-[11px] leading-relaxed text-[var(--muted)]" data-testid={testId}>
        <summary className="cursor-pointer font-semibold text-[var(--ink-soft)]">
          {t('Definitions & calculation notes', '口径与计算说明')}
        </summary>
        <ul className="mt-1.5 list-disc space-y-1 pl-5">
          {notes.map((note, index) => (
            <li key={index}>{note}</li>
          ))}
        </ul>
      </details>
    );
  };

  const clearFilters = () => {
    setQ('');
    setStatusFilter('');
    setActivityFilter('');
    setSalesFilter('');
    setBrandFilter('');
    setWarehouseFilter('');
    setFrozenFilter('');
    setIssueTypeFilter('');
  };

  const filtersActive = Boolean(
    q || statusFilter || activityFilter || salesFilter || brandFilter || warehouseFilter || frozenFilter || issueTypeFilter
  );

  const renderFilters = (forTab: AnalyticsTabKey) => {
    const controls: React.ReactNode[] = [];
    if (forTab === 'orders' || forTab === 'after_sales') {
      controls.push(
        <label key="status" className="block text-[11px] font-semibold text-[var(--muted)]">
          {t('Status', '状态')}
          <select
            value={statusFilter}
            onChange={event => setStatusFilter(event.target.value)}
            data-testid="analytics-filter-status"
            className="fo-input mt-1 !w-auto min-w-[140px]"
          >
            <option value="">{t('All statuses', '全部状态')}</option>
            {(forTab === 'orders' ? ORDER_STATUSES : AFTER_SALES_STATUSES).map(value => (
              <option key={value} value={value}>
                {forTab === 'orders'
                  ? orderStatusMeta(value).label
                  : afterSalesStatusMeta(value).label}
              </option>
            ))}
          </select>
        </label>
      );
    }
    if (forTab === 'customers') {
      controls.push(
        <label key="activity" className="block text-[11px] font-semibold text-[var(--muted)]">
          {t('Activity', '活跃度')}
          <select
            value={activityFilter}
            onChange={event => setActivityFilter(event.target.value)}
            data-testid="analytics-filter-activity"
            className="fo-input mt-1 !w-auto min-w-[140px]"
          >
            <option value="">{t('All activity', '全部活跃度')}</option>
            {ACTIVITY_VALUES.map(value => (
              <option key={value} value={value}>
                {activityMeta(value).label}
              </option>
            ))}
          </select>
        </label>
      );
    }
    if ((forTab === 'skus' || forTab === 'inventory') && brandOptions.length > 0) {
      controls.push(
        <label key="brand" className="block text-[11px] font-semibold text-[var(--muted)]">
          {t('Brand', '品牌')}
          <select
            value={brandFilter}
            onChange={event => setBrandFilter(event.target.value)}
            data-testid="analytics-filter-brand"
            className="fo-input mt-1 !w-auto min-w-[130px]"
          >
            <option value="">{t('All brands', '全部品牌')}</option>
            {brandOptions.map(brand => (
              <option key={brand.id} value={brand.id}>
                {brand.name}
              </option>
            ))}
          </select>
        </label>
      );
    }
    if (forTab === 'inventory') {
      if (warehouseOptions.length > 0) {
        controls.push(
          <label key="warehouse" className="block text-[11px] font-semibold text-[var(--muted)]">
            {t('Warehouse', '仓库')}
            <select
              value={warehouseFilter}
              onChange={event => setWarehouseFilter(event.target.value)}
              data-testid="analytics-filter-warehouse"
              className="fo-input mt-1 !w-auto min-w-[130px]"
            >
              <option value="">{t('All warehouses', '全部仓库')}</option>
              {warehouseOptions.map(warehouse => (
                <option key={warehouse.id} value={warehouse.id}>
                  {warehouse.code} · {warehouse.name}
                </option>
              ))}
            </select>
          </label>
        );
      }
      controls.push(
        <label key="frozen" className="block text-[11px] font-semibold text-[var(--muted)]">
          {t('Freeze', '冻结')}
          <select
            value={frozenFilter}
            onChange={event => setFrozenFilter(event.target.value)}
            data-testid="analytics-filter-frozen"
            className="fo-input mt-1 !w-auto min-w-[120px]"
          >
            <option value="">{t('All', '全部')}</option>
            <option value="true">{t('Frozen only', '仅冻结')}</option>
            <option value="false">{t('Not frozen', '未冻结')}</option>
          </select>
        </label>
      );
    }
    if (forTab === 'after_sales') {
      controls.push(
        <label key="issue" className="block text-[11px] font-semibold text-[var(--muted)]">
          {t('Issue type', '问题类型')}
          <select
            value={issueTypeFilter}
            onChange={event => setIssueTypeFilter(event.target.value)}
            data-testid="analytics-filter-issue-type"
            className="fo-input mt-1 !w-auto min-w-[130px]"
          >
            <option value="">{t('All issue types', '全部问题类型')}</option>
            {ISSUE_TYPES.map(value => (
              <option key={value} value={value}>
                {issueTypeLabel(value)}
              </option>
            ))}
          </select>
        </label>
      );
    }
    if (allScope && (forTab === 'orders' || forTab === 'customers') && salesOptions.length > 0) {
      controls.push(
        <label key="sales" className="block text-[11px] font-semibold text-[var(--muted)]">
          {t('Salesperson', '业务员')}
          <select
            value={salesFilter}
            onChange={event => setSalesFilter(event.target.value)}
            data-testid="analytics-filter-sales"
            className="fo-input mt-1 !w-auto min-w-[140px]"
          >
            <option value="">{t('All salespeople', '全部业务员')}</option>
            {salesOptions.map(person => (
              <option key={person.id} value={person.id}>
                {person.name}
              </option>
            ))}
          </select>
        </label>
      );
    }
    return controls;
  };

  const renderFilterBar = (forTab: AnalyticsTabKey, total: number, visibleNote?: string) => (
    <FilterBar
      testId={`analytics-filter-${forTab}`}
      search={{
        value: q,
        onChange: setQ,
        placeholder:
          forTab === 'orders'
            ? t('Search order number, customer or salesperson', '搜索订单号、客户或业务员')
            : forTab === 'customers'
              ? t('Search customer code, name or salesperson', '搜索客户编码、名称或业务员')
              : forTab === 'skus'
                ? t('Search SKU, product or brand', '搜索 SKU、商品或品牌')
                : forTab === 'inventory'
                  ? t('Search SKU, product, brand or warehouse', '搜索 SKU、商品、品牌或仓库')
                  : t('Search case, order or customer', '搜索售后案件、订单或客户'),
        ariaLabel: t('Search report rows', '搜索报表行'),
        testId: 'analytics-filter-search',
      }}
      filters={renderFilters(forTab)}
      active={
        filtersActive
          ? [
              ...(q ? [{ key: 'q', label: `${t('Search', '搜索')}: ${q}`, onRemove: () => setQ('') }] : []),
              ...(statusFilter ? [{ key: 'status', label: statusFilter, onRemove: () => setStatusFilter('') }] : []),
              ...(activityFilter ? [{ key: 'activity', label: activityFilter, onRemove: () => setActivityFilter('') }] : []),
              ...(salesFilter ? [{ key: 'sales', label: salesOptions.find(person => person.id === salesFilter)?.name ?? salesFilter, onRemove: () => setSalesFilter('') }] : []),
              ...(brandFilter ? [{ key: 'brand', label: brandOptions.find(brand => brand.id === brandFilter)?.name ?? brandFilter, onRemove: () => setBrandFilter('') }] : []),
              ...(warehouseFilter ? [{ key: 'wh', label: warehouseOptions.find(w => w.id === warehouseFilter)?.code ?? warehouseFilter, onRemove: () => setWarehouseFilter('') }] : []),
              ...(frozenFilter ? [{ key: 'frozen', label: `${t('Freeze', '冻结')}: ${frozenFilter}`, onRemove: () => setFrozenFilter('') }] : []),
              ...(issueTypeFilter ? [{ key: 'issue', label: issueTypeLabel(issueTypeFilter), onRemove: () => setIssueTypeFilter('') }] : []),
            ]
          : []
      }
      onClear={clearFilters}
      resultCount={{
        visible: visibleNote ? 0 : total,
        total,
        label: () => visibleNote ?? t(`${total} rows`, `共 ${total} 条`),
      }}
    />
  );

  const renderError = (state: { error: unknown; reload: () => void }, testId: string) => (
    <ErrorState
      title={t('The report could not be loaded', '报表加载失败')}
      message={opsErrorMessage(state.error, ti)}
      technicalDetail={errorTechnical(state.error)}
      onRetry={state.reload}
      testId={testId}
    />
  );

  const paginationFor = (envelope: { page: number; pageSize: number; total: number; hasMore: boolean } | null) =>
    envelope && envelope.total > 0 ? (
      <PaginationBar
        testId="analytics-pagination"
        page={envelope.page}
        pageSize={envelope.pageSize}
        total={envelope.total}
        hasMore={envelope.hasMore}
        onPageChange={setPage}
        onPageSizeChange={next => {
          setPageSize(next);
          setPage(1);
        }}
      />
    ) : null;

  /* ------------------------------ permission gate ------------------------ */
  if (!canRead) {
    return (
      <PermissionNotice
        required="analytics.read"
        testId="analytics-permission-notice"
        message={t(
          'Business analytics require the analytics.read permission. Sales see only their own scope and team ranking; managers and the highest administrator see the business-wide scope.',
          '经营分析需要 analytics.read 权限。业务员仅可查看本人范围与团队排名；业务经理与最高管理员可查看业务范围。'
        )}
        back={undefined}
      />
    );
  }

  const scopeLabel = allScope
    ? t('Business-wide scope (manager / highest administrator)', '业务全范围（经理 / 最高管理员）')
    : t('Own scope only (current customers and own performance)', '仅本人范围（当前归属客户与本人业绩）');
  const periodLabel = `${from} → ${to}`;

  const tabs = [
    { key: 'overview' as const, label: t('Overview', '总览'), testId: 'analytics-tab-overview' },
    ...(allScope || true
      ? [
          { key: 'orders' as const, label: t('Orders', '订单'), testId: 'analytics-tab-orders' },
          { key: 'customers' as const, label: t('Customers', '客户'), testId: 'analytics-tab-customers' },
          { key: 'skus' as const, label: t('SKUs', 'SKU'), testId: 'analytics-tab-skus' },
          { key: 'inventory' as const, label: t('Inventory', '库存'), testId: 'analytics-tab-inventory' },
          { key: 'after_sales' as const, label: t('After-sales', '售后'), testId: 'analytics-tab-after-sales' },
        ]
      : []),
    { key: 'performance' as const, label: t('Performance & ranking', '业绩与排名'), testId: 'analytics-tab-performance' },
  ];

  return (
    <div data-testid="analytics-dashboard" className="space-y-4">
      <PageHeader
        title={t('Business analytics', '经营分析')}
        eyebrow={t('P30 · Manager dashboard', 'P30 · 经营看板')}
        description={t(
          'Confirmed order value and counts, receipts, net performance, refunds, customers activity, SKU sales, inventory reservation estimates and after-sales — aggregated by the server inside your data scope. Amounts are USD; confirmed order amount is not accounting revenue; performance follows the settlement/refund ledger period.',
          '确认订单额与数量、实收、净业绩、退款、客户活跃度、SKU 销售、库存预留估算与售后——均由服务端在您的数据范围内真实聚合。金额单位为 USD；确认订单额不是会计收入；业绩按核销/退款入账期统计。'
        )}
        meta={
          <>
            <span data-testid="analytics-scope-note" className="inline-flex items-center gap-1 font-semibold">
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
              {scopeLabel}
            </span>
            <span data-testid="analytics-period-label" className="inline-flex items-center gap-1">
              <CalendarRange className="h-3.5 w-3.5" aria-hidden="true" />
              {t('Period', '期间')}: {periodLabel} {t('(UTC, [from, to))', '（UTC，半开区间 [from, to)）')}
            </span>
            {overviewState.data?.generatedAt && tab === 'overview' && (
              <span data-testid="analytics-asof">
                {t('Data as of', '数据截至')} {formatUtcDateTime(overviewState.data.generatedAt, zh)}
              </span>
            )}
          </>
        }
        actions={
          <>
            <button
              type="button"
              onClick={refreshActive}
              disabled={activeState.loading}
              data-testid="analytics-refresh"
              className="fo-btn inline-flex min-h-[42px] items-center gap-1.5 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${activeState.loading ? 'animate-spin motion-reduce:animate-none' : ''}`} aria-hidden="true" />
              {t('Refresh', '刷新')}
            </button>
            {onNavigate && (
              <>
                <button
                  type="button"
                  onClick={() => navigate(buildV1DeepLink({ tab: 'performance' }), onNavigate)}
                  data-testid="analytics-open-performance"
                  className="fo-btn inline-flex min-h-[42px] items-center gap-1.5"
                >
                  <Target className="h-4 w-4" aria-hidden="true" />
                  {t('Targets & performance', '目标与业绩')}
                </button>
                <button
                  type="button"
                  onClick={() => navigate(buildV1DeepLink({ tab: 'audit-ops' }), onNavigate)}
                  data-testid="analytics-open-audit-ops"
                  className="fo-btn inline-flex min-h-[42px] items-center gap-1.5"
                >
                  <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                  {t('Audit & ops', '审计与运维')}
                </button>
              </>
            )}
          </>
        }
      />

      {!allScope && (
        <InlineAlert tone="info" testId="analytics-sales-scope-banner">
          {t(
            'Sales view: you can only see your own scope (current customers, own orders and performance) and the team ranking aggregate (rank, name, net performance). Other salespeople’s customers and order details are never shown.',
            '销售视角：仅展示本人范围（当前归属客户、本人订单与业绩）以及团队排名聚合（名次、姓名、净业绩）；不会显示他人的客户与订单明细。'
          )}
        </InlineAlert>
      )}

      {notice && (
        <InlineAlert tone="info" live="polite" testId="analytics-notice">
          {notice}
        </InlineAlert>
      )}

      {/* Period selector (UTC business days) */}
      <section className="fo-card p-3 sm:p-4" data-testid="analytics-period-bar" aria-label={t('Reporting period', '统计期间')}>
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 text-xs font-bold text-[var(--ink-soft)]">
            <CalendarRange className="h-4 w-4 text-[var(--orange-deep)]" aria-hidden="true" />
            {t('Period (UTC)', '统计期间（UTC）')}
          </span>
          {PERIOD_PRESETS.map(item => (
            <button
              key={item.key}
              type="button"
              onClick={() => applyPreset(item.key)}
              aria-pressed={preset === item.key}
              data-testid={`analytics-period-${item.key}`}
              className={`min-h-[38px] rounded-lg border px-3 text-[11px] font-bold transition-colors ${
                preset === item.key
                  ? 'border-[var(--ink)] bg-[var(--nav-active-bg)] text-white'
                  : 'border-[var(--line)] bg-white text-[var(--muted)] hover:border-[var(--muted)]'
              }`}
            >
              {zh ? item.zh : item.en}
            </button>
          ))}
          <div className="flex flex-wrap items-end gap-2">
            <label className="block text-[10px] font-semibold text-[var(--muted)]">
              {t('From (UTC)', '开始日期（UTC）')}
              <input
                type="date"
                value={customFrom}
                onChange={event => setCustomFrom(event.target.value)}
                data-testid="analytics-period-from"
                className="fo-input mt-0.5 !h-9 !min-h-[36px] !w-auto !py-1 !text-[11px]"
              />
            </label>
            <label className="block text-[10px] font-semibold text-[var(--muted)]">
              {t('To (exclusive, UTC)', '结束日期（不含，UTC）')}
              <input
                type="date"
                value={customTo}
                onChange={event => setCustomTo(event.target.value)}
                data-testid="analytics-period-to"
                className="fo-input mt-0.5 !h-9 !min-h-[36px] !w-auto !py-1 !text-[11px]"
              />
            </label>
            <button
              type="button"
              onClick={applyCustom}
              data-testid="analytics-period-apply"
              className="fo-btn min-h-[38px] !px-3 !text-[11px]"
            >
              {t('Apply custom range', '应用自定义期间')}
            </button>
          </div>
        </div>
        {periodError && (
          <div role="alert" data-testid="analytics-period-error" className="mt-2 text-[11px] font-semibold text-rose-700">
            {periodError}
          </div>
        )}
        <p className="mt-2 text-[10px] leading-relaxed text-[var(--muted)]">
          {t(
            'Periods use UTC business days as a half-open range [from, to); the default is the current UTC month. Inventory is a live snapshot (no period filter). The business timezone follows the order-number timezone convention; all stored timestamps are UTC.',
            '期间按 UTC 业务日半开区间 [from, to) 计算，默认当前 UTC 月。库存为实时快照（不受期间筛选）。业务时区沿用订单编号时区约定；存储时间均为 UTC。'
          )}
        </p>
      </section>

      <Tabs
        tabs={tabs}
        active={tab}
        onChange={next => {
          setTab(next);
          setNotice('');
        }}
        ariaLabel={t('Analytics sections', '经营分析分区')}
        testId="analytics-tabs"
      />

      {/* ------------------------------- Overview --------------------------- */}
      {tab === 'overview' && (
        <div role="tabpanel" id="v1ops-panel-overview" aria-labelledby="v1ops-tab-overview" className="space-y-4" data-testid="analytics-overview">
          {overviewState.error ? (
            renderError(overviewState, 'analytics-overview-error')
          ) : (
            <>
              {overviewState.loading && !overviewState.data ? (
                <div className="fo-card py-10 text-center text-xs text-[var(--muted)]" data-testid="analytics-overview-loading">
                  {t('Loading overview…', '正在加载总览…')}
                </div>
              ) : overviewState.data ? (
                <>
                  <SectionCard
                    title={t('Orders & confirmed value', '订单与确认金额')}
                    description={t(
                      'Confirmed order amount is the confirmed goods value in the period — it is NOT accounting revenue. “Receipts recorded” follows the actual receipt date; “net performance” follows the settlement/refund ledger period.',
                      '确认订单额为期间内确认的货品金额，不是会计收入。“已登记到账”按实际到账日期统计；“净业绩”按核销/退款台账入账期统计。'
                    )}
                    testId="analytics-overview-orders-card"
                  >
                    <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 xl:grid-cols-4" data-testid="analytics-kpi-grid">
                      <KpiCard
                        label={t('Confirmed order value', '确认订单额')}
                        value={formatCents(overviewState.data.orders.confirmedTotalCents)}
                        icon={<ClipboardList className="h-4 w-4" />}
                        hint={t('Confirmed goods total (not accounting revenue)', '已确认订单货品总额（非会计收入）')}
                        definition="SUM(order_confirmations.total_cents) of orders confirmed in [from,to). Not accounting revenue."
                        testId="analytics-kpi-confirmedTotal"
                        tone="orange"
                      />
                      <KpiCard
                        label={t('Confirmed orders', '确认订单数')}
                        value={formatInt(overviewState.data.orders.confirmed)}
                        icon={<ClipboardList className="h-4 w-4" />}
                        hint={t('Orders confirmed in the period', '期间内确认的订单数')}
                        testId="analytics-kpi-confirmedOrders"
                      />
                      <KpiCard
                        label={t('Receipts recorded', '已登记到账')}
                        value={formatCents(overviewState.data.finance.receiptsRecordedCents)}
                        icon={<Wallet className="h-4 w-4" />}
                        hint={t('Active receipts by received date (gross)', '按到账日期统计的有效收款（总额）')}
                        testId="analytics-kpi-receipts"
                      />
                      <KpiCard
                        label={t('Net performance', '净业绩')}
                        value={formatCents(overviewState.data.finance.netPerformanceCents, { signed: true })}
                        icon={<TrendingUp className="h-4 w-4" />}
                        hint={t('Actual net goods receipts: order net + offline purchases − refunds/reversals; fees/overpay excluded', '实际净到账货款：订单净到账 + 已批线下采购 − 退款/冲销；不含手续费与超付')}
                        testId="analytics-kpi-netPerformance"
                        tone="success"
                      />
                      <KpiCard
                        label={t('Order net receipts', '订单净到账')}
                        value={formatCents(overviewState.data.finance.orderNetReceiptCents)}
                        icon={<Wallet className="h-4 w-4" />}
                        hint={t('Settled order goods receipts in the ledger period', '台账期间内已核销订单的货品到账')}
                        testId="analytics-kpi-orderNetReceipt"
                      />
                      <KpiCard
                        label={t('Offline purchases', '线下采购')}
                        value={formatCents(overviewState.data.finance.offlinePurchaseCents)}
                        icon={<Wallet className="h-4 w-4" />}
                        hint={t('Approved offline purchases credited to the original owner', '已批准线下采购，计入原归属业务员')}
                        testId="analytics-kpi-offline"
                      />
                      <KpiCard
                        label={t('Refunds / reversals', '退款 / 冲销')}
                        value={formatCents(overviewState.data.finance.refundReversalCents, { signed: true })}
                        icon={<TrendingDown className="h-4 w-4" />}
                        hint={t('Actual refunds and approved reversals charged to the original owner in the period', '期间内实际退款与已批准冲销，扣减原归属业务员')}
                        testId="analytics-kpi-refunds"
                        tone="danger"
                      />
                      <KpiCard
                        label={t('Confirmed goods amount', '确认货品金额')}
                        value={formatCents(overviewState.data.orders.confirmedOrderAmountCents)}
                        icon={<Boxes className="h-4 w-4" />}
                        hint={t('Final order-line goods amount (matches SKU/customer reports)', '确认订单最终行货品金额（与 SKU/客户报表同口径）')}
                        testId="analytics-kpi-confirmedGoods"
                      />
                    </div>
                  </SectionCard>

                  <SectionCard
                    title={t('Order status counts', '订单状态分布')}
                    description={t('Orders submitted in the period by current main status (logically deleted/archived orders excluded).', '按提交时间在期间内的订单当前主状态统计（不含已逻辑删除/归档订单）。')}
                    testId="analytics-overview-status-card"
                  >
                    <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 xl:grid-cols-5">
                      <KpiCard label={t('Pending confirmation', '待确认')} value={formatInt(overviewState.data.orders.pendingConfirmation)} tone="warning" testId="analytics-kpi-pendingConfirmation" />
                      <KpiCard label={t('Confirmed', '已确认')} value={formatInt(overviewState.data.orders.confirmed)} tone="info" testId="analytics-kpi-confirmedCount" />
                      <KpiCard label={t('Shipped', '已发货')} value={formatInt(overviewState.data.orders.shipped)} tone="success" testId="analytics-kpi-shipped" />
                      <KpiCard label={t('Completed', '已完成')} value={formatInt(overviewState.data.orders.completed)} tone="success" testId="analytics-kpi-completed" />
                      <KpiCard label={t('Cancelled', '已取消')} value={formatInt(overviewState.data.orders.cancelled)} testId="analytics-kpi-cancelled" />
                    </div>
                  </SectionCard>

                  <SectionCard
                    title={t('Metrics not yet aggregated (shown as N/A)', '暂未聚合的指标（显示为 N/A）')}
                    description={t(
                      'These metrics are not provided by the current server aggregation. They are shown as N/A rather than an invented zero; per-order outstanding balances are available in the finance workbench, and settlement/fulfilment durations will be added when the backend exposes them.',
                      '以下指标当前服务端尚未提供聚合结果，统一显示 N/A，不以 0 冒充；逐单未结清余额可在财务工作台查看；审批/确认/履约耗时待后端提供聚合后展示。'
                    )}
                    tone="warning"
                    testId="analytics-overview-na-card"
                  >
                    <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                      <KpiCard
                        label={t('Per-order outstanding balance', '逐单未结清余额')}
                        value={null}
                        hint={canFinance ? t('View per-order balances in the finance workbench', '请在财务工作台查看逐单未结清余额') : t('Finance access required', '需要财务权限')}
                        testId="analytics-kpi-outstanding-na"
                      />
                      <KpiCard
                        label={t('Avg. confirmation / fulfilment lead time', '平均确认 / 履约耗时')}
                        value={null}
                        hint={t('Not yet aggregated by the server', '服务端尚未提供聚合')}
                        testId="analytics-kpi-durations-na"
                      />
                      <KpiCard
                        label={t('Inventory turnover', '库存周转')}
                        value={null}
                        hint={t('Requires historical average inventory; shown as N/A', '需历史平均库存；暂显示 N/A')}
                        testId="analytics-kpi-turnover-na"
                      />
                    </div>
                    <div className="mt-3 flex flex-wrap gap-2">
                      {canFinance && onNavigate && (
                        <button type="button" onClick={() => navigate(buildV1DeepLink({ tab: 'finance' }), onNavigate)} data-testid="analytics-open-finance" className="fo-btn min-h-[40px]">
                          {t('Open finance workbench', '打开财务工作台')}
                        </button>
                      )}
                      {onNavigate && (
                        <button type="button" onClick={() => navigate(buildV1DeepLink({ tab: 'performance' }), onNavigate)} data-testid="analytics-open-targets" className="fo-btn min-h-[40px]">
                          {t('Open targets & achievement', '打开目标与达成')}
                        </button>
                      )}
                    </div>
                  </SectionCard>

                  {notesPanel(overviewState.data.notes, 'analytics-overview-notes')}
                </>
              ) : (
                <EmptyState
                  title={t('No overview data for the selected period', '所选期间暂无总览数据')}
                  description={t('Adjust the period or clear the filters, then refresh.', '请调整统计期间后刷新。')}
                  action={{ label: t('Refresh', '刷新'), onClick: overviewState.reload }}
                  testId="analytics-overview-empty"
                />
              )}
            </>
          )}
        </div>
      )}

      {/* ------------------------------- Orders ----------------------------- */}
      {tab === 'orders' && (
        <div role="tabpanel" id="v1ops-panel-orders" aria-labelledby="v1ops-tab-orders" className="space-y-3" data-testid="analytics-orders-panel">
          {renderFilterBar('orders', ordersState.data?.total ?? 0)}
          {renderExport('orders', 'ANALYTICS_ORDERS', 'Orders', '订单分析')}
          {ordersState.error ? (
            renderError(ordersState, 'analytics-orders-error')
          ) : (
            <DataTable<OrderReportRowDto>
              testId="analytics-orders-table"
              caption={t('Orders in the selected period', '所选期间订单')}
              loading={ordersState.loading && !ordersState.data}
              columns={[
                {
                  key: 'order',
                  header: t('Order', '订单'),
                  render: row => (
                    <button
                      type="button"
                      onClick={() => navigate(buildV1DeepLink({ tab: 'orders', order: row.orderId }), onNavigate)}
                      data-testid={`analytics-order-open-${row.orderId}`}
                      className="inline-flex min-h-[32px] items-center gap-1 font-mono text-xs font-bold underline underline-offset-2 hover:text-[var(--orange-deep)]"
                    >
                      {row.orderNo}
                      <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
                    </button>
                  ),
                },
                {
                  key: 'customer',
                  header: t('Customer', '客户'),
                  render: row => (
                    <div className="min-w-0">
                      <div className="truncate font-semibold">{row.customerName}</div>
                      <div className="font-mono text-[10px] text-[var(--muted)]">{row.customerCode}</div>
                    </div>
                  ),
                },
                {
                  key: 'status',
                  header: t('Status', '状态'),
                  render: row => {
                    const meta = orderStatusMeta(row.status);
                    return <StatusBadge value={row.status} label={meta.label} tone={meta.tone} />;
                  },
                },
                {
                  key: 'sales',
                  header: t('Salesperson', '业务员'),
                  hideOnMobile: true,
                  render: row => <span className="text-[11px]">{row.salesName ?? '—'}</span>,
                },
                {
                  key: 'submitted',
                  header: t('Submitted', '提交时间'),
                  hideOnMobile: true,
                  render: row => <span className="text-[11px]">{formatUtcDateTime(row.submittedAt, zh)}</span>,
                },
                {
                  key: 'confirmedAt',
                  header: t('Confirmed at', '确认时间'),
                  hideOnMobile: true,
                  render: row => <span className="text-[11px]">{formatUtcDateTime(row.confirmedAt, zh)}</span>,
                },
                {
                  key: 'confirmedTotal',
                  header: t('Confirmed total', '确认总额'),
                  align: 'right',
                  render: row => <span className="tabular-nums text-[11px] font-semibold">{formatCents(row.confirmedTotalCents)}</span>,
                },
                {
                  key: 'goods',
                  header: t('Goods amount', '货品金额'),
                  align: 'right',
                  render: row => <span className="tabular-nums text-[11px]">{formatCents(row.goodsAmountCents)}</span>,
                },
                {
                  key: 'net',
                  header: t('Net receipts', '净到账'),
                  align: 'right',
                  render: row => <span className="tabular-nums text-[11px]">{formatCents(row.netReceiptCents)}</span>,
                },
              ]}
              rows={ordersState.data?.rows ?? []}
              rowKey={row => row.orderId}
              rowTestId={row => `analytics-order-${row.orderId}`}
              footer={paginationFor(ordersState.data)}
              empty={
                <EmptyState
                  icon={<ClipboardList className="h-5 w-5" />}
                  title={t('No orders match the selected period and filters', '所选期间与筛选条件下暂无订单')}
                  description={t('Adjust the period or clear the filters. Submitted orders appear here even before confirmation.', '请调整期间或清除筛选。已提交订单即使尚未确认也会显示在这里。')}
                  action={filtersActive ? { label: t('Clear filters', '清除筛选'), onClick: clearFilters } : { label: t('Refresh', '刷新'), onClick: ordersState.reload }}
                  testId="analytics-orders-empty"
                />
              }
            />
          )}
          {notesPanel(ordersState.data?.notes, 'analytics-orders-notes')}
        </div>
      )}

      {/* ------------------------------ Customers --------------------------- */}
      {tab === 'customers' && (
        <div role="tabpanel" id="v1ops-panel-customers" aria-labelledby="v1ops-tab-customers" className="space-y-3" data-testid="analytics-customers-panel">
          {customersState.data && (
            <div className="fo-card p-3" data-testid="analytics-activity-summary">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-bold text-[var(--ink-soft)]">
                  {t('Customer activity', '客户活跃度')}
                </span>
                {ACTIVITY_VALUES.map(value => {
                  const meta = activityMeta(value);
                  return (
                    <button
                      key={value}
                      type="button"
                      onClick={() => setActivityFilter(current => (current === value ? '' : value))}
                      aria-pressed={activityFilter === value}
                      data-testid={`analytics-activity-count-${value}`}
                      className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border px-2.5 text-[11px] font-bold ${
                        activityFilter === value ? 'border-[var(--ink)] bg-[var(--nav-active-bg)] text-white' : 'border-[var(--line)] bg-white text-[var(--ink-soft)]'
                      }`}
                    >
                      {meta.label}
                      <span className="tabular-nums">{formatInt(customersState.data?.activityCounts?.[value] ?? 0)}</span>
                    </button>
                  );
                })}
              </div>
              <p className="mt-2 text-[10px] leading-relaxed text-[var(--muted)]">
                {t(
                  `Activity thresholds: ACTIVE within ${customersState.data.thresholds?.activeDays ?? 'N/A'} days; DORMANT after ${customersState.data.thresholds?.dormantDays ?? 'N/A'} days without a confirmed purchase; in between = at risk; no confirmed purchase = new. Classification only — it never changes the customer tier. Thresholds are configured by managers in thresholds settings.`,
                  `活跃阈值：最近确认采购在 ${customersState.data.thresholds?.activeDays ?? 'N/A'} 天内为活跃；超过 ${customersState.data.thresholds?.dormantDays ?? 'N/A'} 天无确认采购为沉睡；之间为有流失风险；无确认采购为新客户。仅用于分类，不改变客户等级。阈值由经理在阈值设置中配置。`
                )}
              </p>
            </div>
          )}
          {renderFilterBar('customers', customersState.data?.total ?? 0)}
          {renderExport('customers', 'ANALYTICS_CUSTOMERS', 'Customers', '客户分析')}
          {customersState.error ? (
            renderError(customersState, 'analytics-customers-error')
          ) : (
            <DataTable<CustomerReportRowDto>
              testId="analytics-customers-table"
              caption={t('Customer analysis', '客户分析')}
              loading={customersState.loading && !customersState.data}
              columns={[
                {
                  key: 'customer',
                  header: t('Customer', '客户'),
                  render: row => (
                    <div className="min-w-0">
                      <div className="truncate font-semibold">{row.customerName}</div>
                      <div className="font-mono text-[10px] text-[var(--muted)]">
                        {row.customerCode} · {row.countryAlpha3}
                      </div>
                    </div>
                  ),
                },
                {
                  key: 'owner',
                  header: t('Owner', '归属业务员'),
                  hideOnMobile: true,
                  render: row => <span className="text-[11px]">{row.salesName ?? '—'}</span>,
                },
                {
                  key: 'activity',
                  header: t('Activity', '活跃度'),
                  render: row => {
                    const meta = activityMeta(row.activityStatus);
                    return <StatusBadge value={row.activityStatus} label={meta.label} tone={meta.tone} testId={`analytics-activity-${row.customerId}`} />;
                  },
                },
                {
                  key: 'lastPurchase',
                  header: t('Last purchase', '最近采购'),
                  render: row => (
                    <div className="text-[11px]">
                      <div>{formatDateOnly(row.lastPurchaseAt)}</div>
                      <div className="text-[10px] text-[var(--muted)]">
                        {row.daysSinceLastPurchase === null ? 'N/A' : t(`${row.daysSinceLastPurchase} days ago`, `${row.daysSinceLastPurchase} 天前`)}
                      </div>
                    </div>
                  ),
                },
                {
                  key: 'orders',
                  header: t('Orders in period', '期间订单'),
                  align: 'right',
                  render: row => <span className="tabular-nums text-[11px]">{formatInt(row.ordersInPeriod)}</span>,
                },
                {
                  key: 'confirmed',
                  header: t('Confirmed in period', '期间确认额'),
                  align: 'right',
                  render: row => <span className="tabular-nums text-[11px] font-semibold">{formatCents(row.confirmedAmountInPeriodCents)}</span>,
                },
                {
                  key: 'purchase12m',
                  header: t('Effective purchase (12m)', '近12月有效采购额'),
                  align: 'right',
                  hideOnMobile: true,
                  render: row => <span className="tabular-nums text-[11px]">{formatCents(row.purchase12mCents)}</span>,
                },
                {
                  key: 'net',
                  header: t('Net performance in period', '期间净业绩'),
                  align: 'right',
                  render: row => <span className="tabular-nums text-[11px]">{formatCents(row.netPerformanceInPeriodCents)}</span>,
                },
              ]}
              rows={customersState.data?.rows ?? []}
              rowKey={row => row.customerId}
              rowTestId={row => `analytics-customer-${row.customerId}`}
              footer={paginationFor(customersState.data)}
              empty={
                <EmptyState
                  icon={<Users className="h-5 w-5" />}
                  title={t('No customers match the selected period and filters', '所选期间与筛选条件下暂无客户')}
                  description={t('Try another activity filter, clear filters or choose a wider period.', '可切换活跃度筛选、清除筛选或选择更长期间。')}
                  action={filtersActive ? { label: t('Clear filters', '清除筛选'), onClick: clearFilters } : { label: t('Refresh', '刷新'), onClick: customersState.reload }}
                  testId="analytics-customers-empty"
                />
              }
            />
          )}
          {notesPanel(customersState.data?.notes, 'analytics-customers-notes')}
        </div>
      )}

      {/* -------------------------------- SKUs ------------------------------ */}
      {tab === 'skus' && (
        <div role="tabpanel" id="v1ops-panel-skus" aria-labelledby="v1ops-tab-skus" className="space-y-3" data-testid="analytics-skus-panel">
          {renderFilterBar('skus', skusState.data?.total ?? 0)}
          {renderExport('skus', 'ANALYTICS_SKU', 'SKU sales', 'SKU 销售分析')}
          {skusState.error ? (
            renderError(skusState, 'analytics-skus-error')
          ) : (
            <DataTable<SkuReportRowDto>
              testId="analytics-skus-table"
              caption={t('SKU sales analysis', 'SKU 销售分析')}
              loading={skusState.loading && !skusState.data}
              columns={[
                {
                  key: 'sku',
                  header: t('SKU', 'SKU'),
                  render: row => (
                    <div className="min-w-0">
                      <div className="font-mono text-[11px] font-bold">{row.skuCode}</div>
                      <div className="text-[10px] text-[var(--muted)]">{row.productCode}</div>
                    </div>
                  ),
                },
                {
                  key: 'product',
                  header: t('Product', '商品'),
                  render: row => (
                    <div className="min-w-0">
                      <div className="truncate text-[11px] font-semibold">{row.productTitle}</div>
                      <div className="text-[10px] text-[var(--muted)]">{row.brandName}</div>
                    </div>
                  ),
                },
                {
                  key: 'qty',
                  header: t('Quantity sold', '销量（件）'),
                  align: 'right',
                  render: row => <span className="tabular-nums text-[11px] font-semibold">{formatInt(row.quantity)}</span>,
                },
                {
                  key: 'amount',
                  header: t('Amount', '金额'),
                  align: 'right',
                  render: row => <span className="tabular-nums text-[11px]">{formatCents(row.amountCents)}</span>,
                },
                {
                  key: 'orders',
                  header: t('Orders', '订单数'),
                  align: 'right',
                  render: row => <span className="tabular-nums text-[11px]">{formatInt(row.ordersCount)}</span>,
                },
              ]}
              rows={skusState.data?.rows ?? []}
              rowKey={row => row.skuId}
              rowTestId={row => `analytics-sku-${row.skuId}`}
              footer={paginationFor(skusState.data)}
              empty={
                <EmptyState
                  icon={<PackageSearch className="h-5 w-5" />}
                  title={t('No SKU sales in the selected period', '所选期间暂无 SKU 销售数据')}
                  description={t('SKU sales are counted from confirmed order final lines (not dispatch quantity).', 'SKU 销量按确认订单最终行统计（非出库数量）。')}
                  action={filtersActive ? { label: t('Clear filters', '清除筛选'), onClick: clearFilters } : { label: t('Refresh', '刷新'), onClick: skusState.reload }}
                  testId="analytics-skus-empty"
                />
              }
            />
          )}
          {notesPanel(skusState.data?.notes, 'analytics-skus-notes')}
        </div>
      )}

      {/* ------------------------------ Inventory --------------------------- */}
      {tab === 'inventory' && (
        <div role="tabpanel" id="v1ops-panel-inventory" aria-labelledby="v1ops-tab-inventory" className="space-y-3" data-testid="analytics-inventory-panel">
          {inventoryState.data && (
            <SectionCard
              title={t('Inventory snapshot (live)', '库存快照（实时）')}
              description={t(
                'Reserved / fulfilment-locked value is estimated at the last confirmed unit price or base price — it is NOT cost or asset value. The estimate total below covers the current page only; other totals cover the filtered scope reported by the server.',
                '预留/履约锁定金额按最近确认成交单价或基础价估算，并非成本或资产价值。下方估算合计仅统计当前页；其余合计为服务端按筛选范围返回的汇总。'
              )}
              testId="analytics-inventory-totals"
            >
              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 xl:grid-cols-6">
                <KpiCard label={t('On hand', '在手')} value={formatInt(inventoryState.data.totals?.onHand as number | undefined)} testId="analytics-inv-onhand" />
                <KpiCard label={t('Reserved', '预占')} value={formatInt(inventoryState.data.totals?.reserved as number | undefined)} testId="analytics-inv-reserved" />
                <KpiCard label={t('Unsellable', '不可售')} value={formatInt(inventoryState.data.totals?.unsellable as number | undefined)} testId="analytics-inv-unsellable" />
                <KpiCard label={t('Available', '可用')} value={formatInt(inventoryState.data.totals?.available as number | undefined)} tone="success" testId="analytics-inv-available" />
                <KpiCard label={t('Frozen rows', '冻结行数')} value={formatInt(inventoryState.data.totals?.frozenRows as number | undefined)} tone="danger" testId="analytics-inv-frozen" />
                <KpiCard
                  label={t('Reserved value estimate (current page)', '预留估值（当前页）')}
                  value={formatCents(inventoryState.data.totals?.reservedValueEstimateCurrentPageCents as number | undefined)}
                  hint={t('Estimated, not cost/asset value', '估算值，非成本/资产价值')}
                  testId="analytics-inv-estimate"
                />
              </div>
              {inventoryState.data.asOf && (
                <div className="mt-2 text-[10px] text-[var(--muted)]" data-testid="analytics-inventory-asof">
                  {t('Snapshot as of', '快照时间')}: {formatUtcDateTime(inventoryState.data.asOf, zh)}
                </div>
              )}
            </SectionCard>
          )}
          {renderFilterBar('inventory', inventoryState.data?.total ?? 0)}
          {renderExport('inventory', 'ANALYTICS_INVENTORY', 'Inventory', '库存分析')}
          {inventoryState.error ? (
            renderError(inventoryState, 'analytics-inventory-error')
          ) : (
            <DataTable<InventoryReportResponse['rows'][number]>
              testId="analytics-inventory-table"
              caption={t('Inventory analysis', '库存分析')}
              loading={inventoryState.loading && !inventoryState.data}
              columns={[
                {
                  key: 'sku',
                  header: t('SKU', 'SKU'),
                  render: row => (
                    <div className="min-w-0">
                      <div className="font-mono text-[11px] font-bold">{row.skuCode}</div>
                      <div className="truncate text-[10px] text-[var(--muted)]">{row.productTitle}</div>
                    </div>
                  ),
                },
                {
                  key: 'warehouse',
                  header: t('Warehouse', '仓库'),
                  render: row => (
                    <div className="text-[11px]">
                      <div className="font-mono font-semibold">{row.warehouseCode}</div>
                      <div className="text-[10px] text-[var(--muted)]">{row.warehouseName}</div>
                    </div>
                  ),
                },
                {
                  key: 'onHand',
                  header: t('On hand', '在手'),
                  align: 'right',
                  render: row => <span className="tabular-nums text-[11px]">{formatInt(row.onHand)}</span>,
                },
                {
                  key: 'reserved',
                  header: t('Reserved', '预占'),
                  align: 'right',
                  render: row => <span className="tabular-nums text-[11px]">{formatInt(row.reserved)}</span>,
                },
                {
                  key: 'unsellable',
                  header: t('Unsellable', '不可售'),
                  align: 'right',
                  hideOnMobile: true,
                  render: row => <span className="tabular-nums text-[11px]">{formatInt(row.unsellable)}</span>,
                },
                {
                  key: 'available',
                  header: t('Available', '可用'),
                  align: 'right',
                  render: row => <span className="tabular-nums text-[11px] font-semibold">{formatInt(row.available)}</span>,
                },
                {
                  key: 'frozen',
                  header: t('Freeze', '冻结'),
                  render: row => (row.frozen ? <StatusBadge value="mandatory" label={t('Frozen', '已冻结')} tone="danger" /> : <span className="text-[11px] text-[var(--muted)]">—</span>),
                },
                {
                  key: 'estimate',
                  header: t('Reserved value estimate', '预留估值'),
                  align: 'right',
                  render: row => (
                    <div className="text-right">
                      <div className="tabular-nums text-[11px]">{formatCents(row.reservedValueEstimateCents)}</div>
                      <div className="text-[9px] text-[var(--muted)]">
                        {row.estimatePriceSource === 'last_confirmed_unit_price' ? t('last confirmed price', '最近成交价') : t('base price', '基础价')}
                      </div>
                    </div>
                  ),
                },
              ]}
              rows={inventoryState.data?.rows ?? []}
              rowKey={row => `${row.skuId}:${row.warehouseId}`}
              rowTestId={row => `analytics-inventory-${row.skuId}-${row.warehouseId}`}
              footer={paginationFor(inventoryState.data)}
              empty={
                <EmptyState
                  icon={<Boxes className="h-5 w-5" />}
                  title={t('No inventory rows match the filters', '筛选条件下暂无库存记录')}
                  description={t('Inventory is a live snapshot; clear filters or refresh to see current stock.', '库存为实时快照；清除筛选或刷新可查看当前库存。')}
                  action={filtersActive ? { label: t('Clear filters', '清除筛选'), onClick: clearFilters } : { label: t('Refresh', '刷新'), onClick: inventoryState.reload }}
                  testId="analytics-inventory-empty"
                />
              }
            />
          )}
          {notesPanel(inventoryState.data?.notes, 'analytics-inventory-notes')}
        </div>
      )}

      {/* ------------------------------ After-sales ------------------------- */}
      {tab === 'after_sales' && (
        <div role="tabpanel" id="v1ops-panel-after_sales" aria-labelledby="v1ops-tab-after_sales" className="space-y-3" data-testid="analytics-after-sales-panel">
          {afterSalesState.data && (
            <SectionCard
              title={t('After-sales summary', '售后汇总')}
              description={t(
                'After-sales cases opened in the period within your scope. Average handling days use completed cases only (N/A when none). SKU-level exchange/return/reship totals are not aggregated by the server yet and are shown as N/A rather than estimated.',
                '所选期间内您范围内的售后案件。平均处理天数仅按已完成案件计算（无已完成案件时为 N/A）。SKU 维度的换货/退货/补发数量汇总服务端尚未提供，显示 N/A，不做估算。'
              )}
              testId="analytics-after-sales-summary"
            >
              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 xl:grid-cols-7">
                <KpiCard label={t('Total cases', '案件总数')} value={formatInt(afterSalesState.data.summary.total)} testId="analytics-as-total" />
                <KpiCard label={t('Open', '待处理')} value={formatInt(afterSalesState.data.summary.open)} tone="warning" testId="analytics-as-open" />
                <KpiCard label={t('In progress', '处理中')} value={formatInt(afterSalesState.data.summary.inProgress)} tone="info" testId="analytics-as-inprogress" />
                <KpiCard label={t('Completed', '已完成')} value={formatInt(afterSalesState.data.summary.completed)} tone="success" testId="analytics-as-completed" />
                <KpiCard label={t('Rejected / cancelled', '已拒绝/取消')} value={formatInt(afterSalesState.data.summary.rejectedOrCancelled)} testId="analytics-as-rejected" />
                <KpiCard label={t('Liability confirmed', '责任已认定')} value={formatInt(afterSalesState.data.summary.liabilityConfirmed)} testId="analytics-as-liability" />
                <KpiCard label={t('Avg. handling days', '平均处理天数')} value={afterSalesState.data.summary.avgHandlingDays === null || afterSalesState.data.summary.avgHandlingDays === undefined ? 'N/A' : `${Number(afterSalesState.data.summary.avgHandlingDays).toFixed(1)} d`} testId="analytics-as-avgdays" />
              </div>
              <div className="mt-3">
                <InlineAlert tone="warning" testId="analytics-after-sales-sku-na">
                  {t(
                    'SKU-level exchange / return / short-shipment reship totals are not yet aggregated by the server (N/A). Case rows below show issue types and reported quantities.',
                    'SKU 维度的换货/退货/缺货补发数量汇总服务端尚未提供（N/A）。下方案件行展示问题类型与问题数量。'
                  )}
                </InlineAlert>
              </div>
            </SectionCard>
          )}
          {renderFilterBar('after_sales', afterSalesState.data?.total ?? 0)}
          {renderExport('after_sales', 'AFTER_SALES_STATS', 'After-sales', '售后分析')}
          {afterSalesState.error ? (
            renderError(afterSalesState, 'analytics-after-sales-error')
          ) : (
            <DataTable<AfterSalesReportResponse['rows'][number]>
              testId="analytics-after-sales-table"
              caption={t('After-sales cases', '售后案件')}
              loading={afterSalesState.loading && !afterSalesState.data}
              columns={[
                {
                  key: 'case',
                  header: t('Case / order', '案件 / 订单'),
                  render: row => (
                    <div className="min-w-0">
                      <div className="font-mono text-[11px] font-bold">{row.orderNo}</div>
                      <div className="truncate text-[10px] text-[var(--muted)]">{row.summary}</div>
                    </div>
                  ),
                },
                {
                  key: 'customer',
                  header: t('Customer', '客户'),
                  render: row => (
                    <div className="min-w-0">
                      <div className="truncate text-[11px] font-semibold">{row.customerName}</div>
                      <div className="font-mono text-[10px] text-[var(--muted)]">{row.customerCode}</div>
                    </div>
                  ),
                },
                {
                  key: 'status',
                  header: t('Status', '状态'),
                  render: row => {
                    const meta = afterSalesStatusMeta(row.status);
                    return <StatusBadge value={row.status} label={meta.label} tone={meta.tone} />;
                  },
                },
                {
                  key: 'liability',
                  header: t('Liability', '责任认定'),
                  render: row => <span className="text-[11px]">{liabilityLabel(row.liabilityStatus, row.liabilityOwnerType)}</span>,
                  hideOnMobile: true,
                },
                {
                  key: 'issue',
                  header: t('Issues', '问题类型'),
                  render: row => (
                    <div className="flex flex-wrap gap-1">
                      {row.issueTypes.map(type => (
                        <span key={type} className="rounded bg-[var(--subtle-bg)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--ink-soft)]">
                          {issueTypeLabel(type)}
                        </span>
                      ))}
                      <span className="text-[10px] text-[var(--muted)]">× {formatInt(row.issueQuantity)}</span>
                    </div>
                  ),
                },
                {
                  key: 'sales',
                  header: t('Salesperson', '业务员'),
                  hideOnMobile: true,
                  render: row => <span className="text-[11px]">{row.salesName ?? '—'}</span>,
                },
                {
                  key: 'opened',
                  header: t('Opened', '登记时间'),
                  render: row => <span className="text-[11px]">{formatUtcDateTime(row.openedAt, zh)}</span>,
                },
                {
                  key: 'handling',
                  header: t('Handling days', '处理天数'),
                  align: 'right',
                  render: row => <span className="tabular-nums text-[11px]">{row.handlingDays === null ? 'N/A' : `${row.handlingDays} d`}</span>,
                },
              ]}
              rows={afterSalesState.data?.rows ?? []}
              rowKey={row => row.caseId}
              rowTestId={row => `analytics-after-sales-${row.caseId}`}
              footer={paginationFor(afterSalesState.data)}
              empty={
                <EmptyState
                  icon={<AlertTriangle className="h-5 w-5" />}
                  title={t('No after-sales cases in the selected period', '所选期间暂无售后案件')}
                  description={t('Cases opened in the period within your scope appear here. Adjust the period or filters.', '期间内您范围内的售后案件会显示在这里；可调整期间或筛选。')}
                  action={filtersActive ? { label: t('Clear filters', '清除筛选'), onClick: clearFilters } : { label: t('Refresh', '刷新'), onClick: afterSalesState.reload }}
                  testId="analytics-after-sales-empty"
                />
              }
            />
          )}
          {notesPanel(afterSalesState.data?.notes, 'analytics-after-sales-notes')}
        </div>
      )}

      {/* ----------------------------- Performance -------------------------- */}
      {tab === 'performance' && (
        <div role="tabpanel" id="v1ops-panel-performance" aria-labelledby="v1ops-tab-performance" className="space-y-3" data-testid="analytics-performance-panel">
          {performanceState.error ? (
            renderError(performanceState, 'analytics-performance-error')
          ) : performanceState.loading && !performanceState.data ? (
            <div className="fo-card py-10 text-center text-xs text-[var(--muted)]" data-testid="analytics-performance-loading">
              {t('Loading performance…', '正在加载业绩…')}
            </div>
          ) : performanceState.data ? (
            <>
              {(() => {
                const data = performanceState.data;
                const own = data.rows.find(row => row.salesUserId === user.id) ?? (data.scope === 'self' ? data.rows[0] : undefined);
                return own ? (
                  <SectionCard
                    title={t('My performance in the period', '本人在所选期间的业绩')}
                    description={t(
                      'Performance counts only actual net goods receipts: settled order net receipts + approved offline purchases − actual refunds/reversals. Approved bank fees, overpayments and non-goods amounts are excluded; cross-month refunds are deducted from the original owner in the refund period; no salary or commission is calculated.',
                      '业绩仅计实际净到账货款：已核销订单净到账 + 已批线下采购 − 实际退款/冲销。已批准手续费、超付与非货品款不计入；跨月退款在退款当期扣减原归属业务员；不计算工资提成。'
                    )}
                    testId="analytics-my-performance"
                  >
                    <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 xl:grid-cols-5">
                      <KpiCard label={t('Net performance', '净业绩')} value={formatCents(own.netPerformanceCents, { signed: true })} tone="success" testId="analytics-my-net" />
                      <KpiCard label={t('Order net receipts', '订单净到账')} value={formatCents(own.orderNetReceiptCents)} testId="analytics-my-order-net" />
                      <KpiCard label={t('Offline purchases', '线下采购')} value={formatCents(own.offlinePurchaseCents)} testId="analytics-my-offline" />
                      <KpiCard label={t('Refunds / reversals', '退款 / 冲销')} value={formatCents(own.refundReversalCents, { signed: true })} tone="danger" testId="analytics-my-refunds" />
                      <KpiCard label={t('Team rank', '团队排名')} value={`#${own.rank}`} testId="analytics-my-rank" />
                    </div>
                  </SectionCard>
                ) : null;
              })()}

              {allScope && (
                <SectionCard
                  title={t('Sales performance (business scope)', '业务员业绩（业务范围）')}
                  description={t('All salespeople inside the business scope, ordered by net performance. Amounts are integer USD cents; missing figures are N/A.', '业务范围内全部业务员，按净业绩排序；金额为整数 USD 分；缺失值显示 N/A。')}
                  testId="analytics-performance-all-card"
                >
                  <DataTable
                    testId="analytics-performance-table"
                    caption={t('Sales performance', '业务员业绩')}
                    columns={[
                      { key: 'rank', header: t('Rank', '名次'), render: row => <span className="tabular-nums font-bold">#{row.rank}</span> },
                      { key: 'name', header: t('Salesperson', '业务员'), render: row => <span className="font-semibold">{row.salesName}</span> },
                      { key: 'net', header: t('Net performance', '净业绩'), align: 'right', render: row => <span className="tabular-nums font-semibold">{formatCents(row.netPerformanceCents, { signed: true })}</span> },
                      { key: 'orderNet', header: t('Order net receipts', '订单净到账'), align: 'right', hideOnMobile: true, render: row => <span className="tabular-nums">{formatCents(row.orderNetReceiptCents)}</span> },
                      { key: 'offline', header: t('Offline purchases', '线下采购'), align: 'right', hideOnMobile: true, render: row => <span className="tabular-nums">{formatCents(row.offlinePurchaseCents)}</span> },
                      { key: 'refund', header: t('Refunds / reversals', '退款 / 冲销'), align: 'right', render: row => <span className="tabular-nums">{formatCents(row.refundReversalCents, { signed: true })}</span> },
                    ]}
                    rows={[...performanceState.data.rows].sort((a, b) => a.rank - b.rank)}
                    rowKey={row => row.salesUserId}
                    rowTestId={row => `analytics-performance-${row.salesUserId}`}
                    empty={<EmptyState title={t('No settled performance in the selected period', '所选期间暂无已结清业绩')} description={t('Performance is recognised only when an order is fully settled (or an offline purchase is approved).', '仅在订单整单结清（或线下采购批准）后才计入业绩。')} testId="analytics-performance-empty" />}
                  />
                </SectionCard>
              )}

              <SectionCard
                title={t('Team ranking', '团队排名')}
                description={t(
                  'Team ranking shows only rank, display name and net performance. It never contains another salesperson’s customers or order details. Achievement against targets is shown on the “Targets & performance” page.',
                  '团队排名仅显示名次、姓名与净业绩，不包含他人的客户或订单明细。目标达成率请在“目标与业绩”页面查看。'
                )}
                testId="analytics-team-ranking-card"
                actions={
                  onNavigate ? (
                    <button type="button" onClick={() => navigate(buildV1DeepLink({ tab: 'performance' }), onNavigate)} data-testid="analytics-open-targets-2" className="fo-btn min-h-[40px]">
                      {t('Open targets & achievement', '查看目标与达成')}
                    </button>
                  ) : undefined
                }
              >
                {performanceState.data.teamRanking.length === 0 ? (
                  <EmptyState title={t('No ranking data for the selected period', '所选期间暂无排名数据')} description={t('Ranking appears when settled performance exists in the period.', '期间内存在已结清业绩后才会显示排名。')} testId="analytics-ranking-empty" />
                ) : (
                  <DataTable
                    testId="analytics-ranking-table"
                    caption={t('Team ranking', '团队排名')}
                    columns={[
                      { key: 'rank', header: t('Rank', '名次'), render: row => <span className="tabular-nums font-bold">#{row.rank}</span> },
                      {
                        key: 'name',
                        header: t('Member', '成员'),
                        render: row => (
                          <span className="inline-flex flex-wrap items-center gap-1.5 font-semibold">
                            {row.salesName}
                            {row.isSelf && <StatusBadge value="active" label={t('You', '本人')} tone="orange" testId="analytics-ranking-self" />}
                          </span>
                        ),
                      },
                      { key: 'net', header: t('Net performance', '净业绩'), align: 'right', render: row => <span className="tabular-nums font-semibold">{formatCents(row.netPerformanceCents, { signed: true })}</span> },
                    ]}
                    rows={[...performanceState.data.teamRanking].sort((a, b) => a.rank - b.rank)}
                    rowKey={row => `${row.rank}:${row.salesName}`}
                    rowTestId={row => `analytics-ranking-${row.rank}`}
                    empty={<EmptyState title={t('No ranking data', '暂无排名数据')} />}
                  />
                )}
                {notesPanel(performanceState.data.notes, 'analytics-performance-notes')}
              </SectionCard>
            </>
          ) : (
            <EmptyState title={t('No performance data for the selected period', '所选期间暂无业绩数据')} action={{ label: t('Refresh', '刷新'), onClick: performanceState.reload }} testId="analytics-performance-empty-state" />
          )}
          {renderExport('performance', 'ANALYTICS_PERFORMANCE', 'Performance', '业绩')}
        </div>
      )}
    </div>
  );
};
