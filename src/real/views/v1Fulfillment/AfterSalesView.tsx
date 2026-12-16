/**
 * P28 · After-sales workbench (top-level `after-sales` tab).
 *
 * Sub-tabs: Cases (queue + register) and Statistics (by SKU / issue type /
 * salesperson / liability / date). Case detail, liability confirmation and
 * status progression reuse `AfterSalesOrderPanel` inside an order modal, so
 * the same rules apply in the order drawer and the workbench.
 */
import React, { useMemo, useRef, useState } from 'react';
import { BarChart3, ClipboardList, Plus, RefreshCw, Search, Trash2, X } from 'lucide-react';
import { useInternalLanguage } from '../../internalLanguage';
import { PageHeader } from '../../components/v1Ops/PageHeader';
import { SectionCard } from '../../components/v1Ops/SectionCard';
import { DataTable, type DataTableColumn } from '../../components/v1Ops/DataTable';
import { Tabs, TabPanel } from '../../components/v1Ops/Tabs';
import { FormField } from '../../components/v1Ops/FormField';
import { EmptyState, InlineAlert, LoadingState } from '../../components/v1Ops/states';
import { useAsyncData } from '../../components/v1Ops/useAsyncData';
import {
  createAfterSalesCase,
  getAfterSalesStats,
  getOrderItems,
  listAfterSalesCases,
  makeIdempotencyKey,
  type OrderItemOptionDto,
} from '../../api/v1Finance';
import type {
  AfterSalesCaseDto,
  AfterSalesStatsDto,
  AfterSalesStatus,
  IssueType,
  V1FinanceScope,
} from '../../typesV1Finance';
import {
  AccessDenied,
  EmptyBlock,
  FinanceBadge,
  PanelError,
  SummaryGrid,
  financeErrorMessage,
  fmtDate,
  inputClass,
} from '../v1Finance/financeShared';
import { AfterSalesOrderPanel } from './AfterSalesOrderPanel';
import { AfterSalesOverdueScanCard } from './OverdueScanCards';

export const AFTER_SALES_VIEW_PERMISSIONS: string[] = [
  'after_sales.register',
  'after_sales.liability.confirm',
  'after_sales.read',
  'analytics.read',
  'orders.read_all',
  'sales.read_all',
  'sales.read_assigned',
];

export interface AfterSalesViewProps {
  can: (permission: string) => boolean;
  scope?: V1FinanceScope;
  initialTab?: 'cases' | 'stats';
}

const ISSUE_TYPES: IssueType[] = ['EXCHANGE', 'RETURN', 'SHORT_SHIPMENT_RESHIP', 'WRONG_ITEM', 'DAMAGED', 'OTHER'];
const STATUS_FILTERS: Array<{ value: string; en: string; zh: string }> = [
  { value: '', en: 'All statuses', zh: '全部状态' },
  { value: 'OPEN', en: 'Open', zh: '待处理' },
  { value: 'IN_REVIEW', en: 'In review', zh: '审核中' },
  { value: 'LIABILITY_CONFIRMED', en: 'Liability confirmed', zh: '责任已确认' },
  { value: 'IN_PROGRESS', en: 'In progress', zh: '处理中' },
  { value: 'COMPLETED', en: 'Completed', zh: '已完成' },
  { value: 'REJECTED', en: 'Rejected', zh: '已驳回' },
  { value: 'CANCELLED', en: 'Cancelled', zh: '已取消' },
];

interface DraftLine {
  itemKey: string;
  issueType: IssueType;
  issueQuantity: string;
  description: string;
}

const AfterSalesView: React.FC<AfterSalesViewProps> = ({ can, scope = 'admin', initialTab = 'cases' }) => {
  const { t } = useInternalLanguage();
  const readScope: V1FinanceScope = scope === 'sales' ? 'sales' : 'admin';
  // Writes require their dedicated permission; reads mirror backend
  // AFTER_SALES_READ_PERMISSIONS (plus legacy sales.read_assigned).
  const canRegister = can('after_sales.register');
  const canConfirm = can('after_sales.liability.confirm');
  const canRead =
    canRegister ||
    canConfirm ||
    can('after_sales.read') ||
    can('orders.read_all') ||
    can('sales.read_all') ||
    can('sales.read_assigned') ||
    can('analytics.read');
  const canStats = can('analytics.read') || can('orders.read_all') || can('sales.read_all') || can('after_sales.read') || canConfirm;

  const [tab, setTab] = useState<'cases' | 'stats'>(initialTab);
  const [notice, setNotice] = useState('');
  const listState = useAsyncData(() => listAfterSalesCases({}, readScope), [readScope], { enabled: canRead && tab === 'cases' });
  const statsState = useAsyncData(() => getAfterSalesStats({}), [], { enabled: canStats && tab === 'stats' });

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [openCaseOrderId, setOpenCaseOrderId] = useState<string | null>(null);
  // P28 overdue reminder scan results: caseId -> ageDays (internal hint only).
  const [overdueCases, setOverdueCases] = useState<Record<string, number>>({});
  const [registerOpen, setRegisterOpen] = useState(false);
  const [registerOrderId, setRegisterOrderId] = useState('');
  const [registerItems, setRegisterItems] = useState<OrderItemOptionDto[] | null>(null);
  const [registerLoadingItems, setRegisterLoadingItems] = useState(false);
  const [registerSummary, setRegisterSummary] = useState('');
  const [registerLines, setRegisterLines] = useState<DraftLine[]>([{ itemKey: '', issueType: 'DAMAGED', issueQuantity: '1', description: '' }]);
  const [registerBusy, setRegisterBusy] = useState(false);
  const [registerError, setRegisterError] = useState('');
  const registerKey = useRef(makeIdempotencyKey('after-sales'));

  const cases = listState.data ?? [];
  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    return cases.filter(item => {
      if (statusFilter && item.status !== statusFilter) return false;
      if (!term) return true;
      return (
        (item.orderNo ?? '').toLowerCase().includes(term) ||
        (item.companyName ?? '').toLowerCase().includes(term) ||
        item.summary.toLowerCase().includes(term) ||
        (item.salesUserName ?? '').toLowerCase().includes(term)
      );
    });
  }, [cases, search, statusFilter]);

  const openRegister = () => {
    registerKey.current = makeIdempotencyKey('after-sales');
    setRegisterOrderId('');
    setRegisterItems(null);
    setRegisterSummary('');
    setRegisterLines([{ itemKey: '', issueType: 'DAMAGED', issueQuantity: '1', description: '' }]);
    setRegisterError('');
    setRegisterOpen(true);
  };

  const loadRegisterItems = async () => {
    const orderId = registerOrderId.trim();
    if (!orderId || registerLoadingItems) return;
    setRegisterLoadingItems(true);
    setRegisterError('');
    try {
      const result = await getOrderItems(orderId, readScope);
      setRegisterItems(result.lines);
      if (result.lines.length === 0) {
        setRegisterError(t('No order lines were returned for this order. Check the order ID or register from the order drawer.', '未查询到该订单的商品行，请核对订单 ID 或从订单详情中登记。'));
      } else {
        setRegisterLines([{ itemKey: result.lines[0].orderItemId ?? result.lines[0].skuId, issueType: 'DAMAGED', issueQuantity: '1', description: '' }]);
      }
    } catch (caught) {
      setRegisterItems(null);
      setRegisterError(financeErrorMessage(caught, t));
    } finally {
      setRegisterLoadingItems(false);
    }
  };

  const submitRegister = async () => {
    if (registerBusy) return;
    if (!registerOrderId.trim()) {
      setRegisterError(t('Enter the order ID.', '请填写订单 ID。'));
      return;
    }
    if (!registerSummary.trim()) {
      setRegisterError(t('Enter the issue summary.', '请填写问题说明。'));
      return;
    }
    if (!registerItems || registerItems.length === 0) {
      setRegisterError(t('Load the order lines first so every after-sales line references a real order item.', '请先加载订单行，确保售后行关联真实订单商品。'));
      return;
    }
    const cleaned = registerLines
      .map(line => {
        const item = registerItems.find((entry, index) => (entry.orderItemId ?? entry.skuId ?? `item-${index}`) === line.itemKey);
        return {
          ...(item?.orderItemId ? { orderItemId: item.orderItemId } : {}),
          ...(item?.skuId ? { skuId: item.skuId } : {}),
          ...(item?.skuCode ? { skuCode: item.skuCode } : {}),
          issueType: line.issueType,
          issueQuantity: Math.trunc(Number(line.issueQuantity)),
          ...(line.description.trim() ? { description: line.description.trim() } : {}),
        };
      })
      .filter(line => (line.skuId || line.skuCode) && Number(line.issueQuantity) > 0);
    if (cleaned.length === 0) {
      setRegisterError(t('Add at least one line with a positive issue quantity.', '请至少添加一行数量大于 0 的问题明细。'));
      return;
    }
    setRegisterBusy(true);
    setRegisterError('');
    try {
      const created = await createAfterSalesCase(
        { orderId: registerOrderId.trim(), summary: registerSummary.trim(), lines: cleaned, idempotencyKey: registerKey.current },
        readScope
      );
      setRegisterOpen(false);
      setNotice(t('After-sales case registered; inventory and finance stay unchanged until corrections/refunds are executed.', '售后单已登记；在更正/退款执行前，库存与财务不变。'));
      listState.reload();
      setOpenCaseOrderId(created.orderId || registerOrderId.trim());
    } catch (caught) {
      setRegisterError(financeErrorMessage(caught, t));
    } finally {
      setRegisterBusy(false);
    }
  };

  const columns: DataTableColumn<AfterSalesCaseDto>[] = [
    {
      key: 'case',
      header: t('Case', '售后单'),
      render: item => (
        <div>
          <button type="button" className="font-mono text-[11px] font-bold underline underline-offset-2" onClick={() => setOpenCaseOrderId(item.orderId)} data-testid={`after-sales-open-${item.id}`}>
            {item.orderNo ?? item.orderId}
          </button>
          <div className="text-[11px] text-[var(--muted)]">{item.companyName ?? '—'}</div>
          {overdueCases[item.id] ? (
            <div className="mt-1">
              <span
                className="inline-flex items-center rounded-full border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[10px] font-bold text-amber-900"
                data-testid={`after-sales-overdue-badge-${item.id}`}
                title={t('Open beyond the overdue-reminder threshold (from the last scan)', '超过逾期提醒阈值（来自最近一次扫描）')}
              >
                {t('Overdue', '超期')} {overdueCases[item.id]}d
              </span>
            </div>
          ) : null}
        </div>
      ),
    },
    {
      key: 'summary',
      header: t('Issue', '问题'),
      render: item => (
        <div>
          <div className="text-[11px]">{item.summary}</div>
          <div className="mt-0.5 flex flex-wrap gap-1">
            {item.lines.map(line => (
              <span key={line.id} className="rounded-full border border-[var(--line)] bg-[var(--subtle-bg)] px-1.5 py-0.5 text-[10px]">
                {line.skuCode ?? line.skuId} · {line.issueType} × {line.issueQuantity}
              </span>
            ))}
          </div>
        </div>
      ),
    },
    { key: 'status', header: t('Status', '状态'), render: item => <FinanceBadge kind="afterSales" value={item.status} /> },
    {
      key: 'liability',
      header: t('Liability', '责任'),
      render: item => (
        <div className="flex flex-wrap items-center gap-1">
          <FinanceBadge kind="liability" value={item.liabilityStatus} />
          {item.liabilityOwnerType && <FinanceBadge kind="liabilityOwner" value={item.liabilityOwnerType} />}
        </div>
      ),
    },
    {
      key: 'reported',
      header: t('Reported / owner', '登记 / 归属'),
      render: item => (
        <div className="text-[11px] text-[var(--muted)]">
          <div>{item.reportedByType === 'customer' ? t('Customer', '客户') : t('Internal', '内部')} · {fmtDate(item.openedAt)}</div>
          <div>{item.salesUserName ?? '—'}</div>
        </div>
      ),
    },
    {
      key: 'actions',
      header: t('Actions', '操作'),
      render: item => (
        <button type="button" className="fo-btn min-h-[34px] px-2.5 text-[11px]" onClick={() => setOpenCaseOrderId(item.orderId)} data-testid={`after-sales-detail-${item.id}`}>
          {t('Open case', '查看处理')}
        </button>
      ),
    },
  ];

  const renderStatsGroup = (title: string, hint: string, rows: AfterSalesStatsDto['bySku'], emptyText: string) => (
    <div>
      <h3 className="mb-1.5 text-xs font-bold">{title}</h3>
      <p className="mb-2 text-[11px] text-[var(--muted)]">{hint}</p>
      {!rows || rows.length === 0 ? (
        <EmptyBlock>{emptyText}</EmptyBlock>
      ) : (
        <div className="overflow-x-auto">
          <table className="fo-table w-full min-w-[560px] text-[11px]">
            <thead>
              <tr>
                <th>{t('Group', '分组')}</th>
                <th className="text-right">{t('Cases', '售后单')}</th>
                <th className="text-right">{t('Reported qty', '问题数量')}</th>
                <th className="text-right">{t('Returned in', '退货入库')}</th>
                <th className="text-right">{t('Replacement out', '补发出库')}</th>
                <th className="text-right">{t('Completed', '完成数量')}</th>
              </tr>
            </thead>
            <tbody>
              {(rows ?? []).map((row, index) => (
                <tr key={row.key ?? row.skuId ?? row.issueType ?? row.salesUserId ?? row.date ?? index}>
                  <td className="font-semibold">
                    {row.skuCode ??
                      row.salesUserName ??
                      row.issueType ??
                      row.liabilityOwnerType ??
                      row.liabilityStatus ??
                      row.date ??
                      row.label ??
                      row.key ??
                      '—'}
                    {row.productCode ? <span className="ml-1 text-[var(--muted)]">· {row.productCode}</span> : null}
                  </td>
                  <td className="text-right tabular-nums">{row.caseCount ?? '—'}</td>
                  <td className="text-right tabular-nums">{row.issueQuantity ?? '—'}</td>
                  <td className="text-right tabular-nums">{row.returnedQuantity ?? '—'}</td>
                  <td className="text-right tabular-nums">{row.replacementQuantity ?? '—'}</td>
                  <td className="text-right tabular-nums font-bold">{row.completedQuantity}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );

  if (!canRead && !canStats) {
    return (
      <div data-testid="after-sales-view-denied">
        <PageHeader eyebrow="P28" title={t('After-sales', '售后工作台')} />
        <AccessDenied required="after_sales.register / after_sales.liability.confirm / analytics.read" />
      </div>
    );
  }

  return (
    <div data-testid="after-sales-view" data-scope={scope}>
      <PageHeader
        eyebrow="P28 · After-sales"
        title={t('After-sales workbench', '售后工作台')}
        description={t(
          'Register after-sales events, confirm liability (manager/admin), progress cases and review per-SKU / per-salesperson statistics. Inventory movements and refunds stay independent and require approved corrections / refund flow.',
          '登记售后事件、责任认定（经理/管理员）、推进处理与按 SKU/业务员统计。库存变动与退款相互独立，须走已批准更正/退款流程。'
        )}
        meta={
          <>
            <span>{t('Completed quantity counts once per line (not additive events)', '完成数量按每行计一次（不累加事件）')}</span>
            <span>·</span>
            <span>{t('Liability undetermined ≠ personnel violation', '责任未定 ≠ 人员违规')}</span>
          </>
        }
        actions={
          canRegister ? (
            <button type="button" className="fo-btn fo-btn-primary min-h-[42px] text-xs" data-testid="after-sales-register-open" onClick={openRegister}>
              <Plus className="h-3.5 w-3.5" aria-hidden="true" /> {t('Register after-sales case', '登记售后')}
            </button>
          ) : undefined
        }
      />
      <Tabs<'cases' | 'stats'>
        tabs={[
          { key: 'cases', label: t('Cases', '售后单'), testId: 'after-sales-tab-cases' },
          ...(canStats ? [{ key: 'stats' as const, label: t('Statistics', '统计'), testId: 'after-sales-tab-stats' }] : []),
        ]}
        active={tab}
        onChange={setTab}
        ariaLabel={t('After-sales sections', '售后工作台分区')}
        testId="after-sales-tabs"
        className="mb-4"
      />

      {notice && (
        <InlineAlert tone="success" live="polite" dismissible onDismiss={() => setNotice('')} className="mb-3" testId="after-sales-view-notice">
          {notice}
        </InlineAlert>
      )}

      {tab === 'cases' && (
        <TabPanel tabKey="cases" testId="after-sales-panel-cases">
          <div className="mb-4">
            <AfterSalesOverdueScanCard
              can={can}
              onScanned={result => setOverdueCases(Object.fromEntries(result.cases.map(item => [item.caseId, item.ageDays])))}
            />
          </div>
          {listState.error ? <PanelError error={listState.error} onRetry={listState.reload} testId="after-sales-list-error" /> : null}
          <SectionCard
            title={t('After-sales cases', '售后单队列')}
            description={t('Cases are visible by current assignment/scope. Actual return-in and replacement-out only move stock through approved inventory corrections.', '售后单按当前归属/范围可见；实际退货入库与补发出库仅通过已批准的库存更正变动库存。')}
            actions={
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted)]" aria-hidden="true" />
                  <input
                    type="search"
                    value={search}
                    onChange={event => setSearch(event.target.value)}
                    placeholder={t('Search order, customer, issue', '搜索订单、客户、问题')}
                    aria-label={t('Search after-sales cases', '搜索售后单')}
                    data-testid="after-sales-search"
                    className="fo-input min-h-[38px] !pl-8 text-xs"
                  />
                </div>
                <select value={statusFilter} onChange={event => setStatusFilter(event.target.value)} aria-label={t('Case status', '售后状态')} data-testid="after-sales-status-filter" className="fo-input min-h-[38px] w-auto text-xs">
                  {STATUS_FILTERS.map(option => (
                    <option key={option.value} value={option.value}>
                      {t(option.en, option.zh)}
                    </option>
                  ))}
                </select>
                <button type="button" className="fo-btn min-h-[38px] text-[11px]" onClick={listState.reload} data-testid="after-sales-list-refresh">
                  <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" /> {t('Refresh', '刷新')}
                </button>
              </div>
            }
            testId="after-sales-list"
          >
            <DataTable
              columns={columns}
              rows={filtered}
              rowKey={item => item.id}
              caption={t('After-sales case queue', '售后单队列')}
              loading={listState.loading && !listState.data}
              loadingLabel={t('Loading after-sales cases…', '正在加载售后单…')}
              empty={
                <EmptyState
                  icon={<ClipboardList className="h-5 w-5" />}
                  title={search || statusFilter ? t('No cases match the filters.', '没有符合筛选条件的售后单。') : t('No after-sales cases yet.', '暂无售后单。')}
                  description={t('Register a case from an order or from the button above.', '可从订单详情或上方按钮登记售后。')}
                  testId="after-sales-empty"
                />
              }
              testId="after-sales-table"
            />
          </SectionCard>
        </TabPanel>
      )}

      {tab === 'stats' && (
        <TabPanel tabKey="stats" testId="after-sales-panel-stats">
          {statsState.error ? <PanelError error={statsState.error} onRetry={statsState.reload} testId="after-sales-stats-error" /> : null}
          <SectionCard
            title={t('After-sales statistics', '售后统计')}
            description={t(
              'Aggregated from completed_quantity once per after-sales line (never summed from events). Scope: admin all, manager business scope, sales own scope. Counts are handled quantities, not deduplicated problem units.',
              '按每行 completed_quantity 聚合（不累加事件）；范围：管理员全部、经理业务范围、业务员本人范围；统计为处理数量，不等于去重问题件。'
            )}
            actions={
              <button type="button" className="fo-btn min-h-[38px] text-[11px]" onClick={statsState.reload} data-testid="after-sales-stats-refresh">
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" /> {t('Refresh', '刷新')}
              </button>
            }
            testId="after-sales-stats"
          >
            {statsState.loading && !statsState.data ? (
              <LoadingState variant="table" label={t('Loading after-sales statistics…', '正在加载售后统计…')} testId="after-sales-stats-loading" />
            ) : !statsState.data ? (
              <EmptyBlock testId="after-sales-stats-empty">{t('No statistics available yet.', '暂无统计数据。')}</EmptyBlock>
            ) : (
              <div className="space-y-5">
                <SummaryGrid
                  columns={4}
                  testId="after-sales-stats-totals"
                  items={[
                    { label: t('Cases', '售后单'), value: statsState.data.totals?.caseCount ?? '—' },
                    { label: t('Reported quantity', '问题数量'), value: statsState.data.totals?.issueQuantity ?? '—' },
                    { label: t('Returned in', '退货入库'), value: statsState.data.totals?.returnedQuantity ?? '—' },
                    { label: t('Replacement out', '补发出库'), value: statsState.data.totals?.replacementQuantity ?? '—' },
                    { label: t('Completed quantity', '完成数量'), value: statsState.data.totals?.completedQuantity ?? '—', tone: 'success' },
                  ]}
                />
                {renderStatsGroup(
                  t('By SKU', '按 SKU'),
                  t('Handled quantity per SKU (completed once per line).', '按 SKU 统计处理数量（每行完成数量计一次）。'),
                  statsState.data.bySku,
                  t('No SKU rows.', '暂无 SKU 数据。')
                )}
                {renderStatsGroup(
                  t('By issue type', '按问题类型'),
                  t('Exchange, return, short-shipment reship, wrong item, damaged, other.', '换货、退货、缺货补发、错发、破损、其他。'),
                  statsState.data.byType,
                  t('No issue-type rows.', '暂无问题类型数据。')
                )}
                {renderStatsGroup(
                  t('By salesperson', '按业务员'),
                  t('Attribution uses the current owner snapshot at registration. This is not a personnel violation record.', '归属按登记时当前负责人快照；不作为人员违规记录。'),
                  statsState.data.bySales,
                  t('No salesperson rows.', '暂无业务员数据。')
                )}
                {renderStatsGroup(
                  t('By liability owner', '按责任方'),
                  t('Only confirmed liability is grouped; undetermined liability is not counted as a violation.', '仅统计已确认责任；责任未定不计人员违规。'),
                  statsState.data.byLiability,
                  t('No liability rows.', '暂无责任方数据。')
                )}
                {statsState.data.rows && statsState.data.rows.length > 0 && renderStatsGroup(t('Detailed rows', '明细行'), t('Raw aggregated rows returned by the server.', '服务端返回的原始聚合行。'), statsState.data.rows, t('No rows.', '暂无明细。'))}
                <InlineAlert tone="info">
                  {t(
                    'After-sales does not automatically create refunds, returns or replacements. Execute inventory corrections for actual stock movements and the finance refund flow for money movements.',
                    '售后不会自动触发退款、退货入库或补发；实际库存变动走库存更正执行，资金变动走财务退款流程。'
                  )}
                </InlineAlert>
              </div>
            )}
          </SectionCard>
        </TabPanel>
      )}

      {/* Case detail modal reusing the order-drawer panel */}
      {openCaseOrderId && (
        <div className="fixed inset-0 z-[95] flex items-end justify-center bg-black/40 sm:items-center sm:p-4" role="presentation">
          <div className="relative z-10 flex max-h-[94dvh] w-full max-w-4xl flex-col overflow-hidden rounded-t-2xl bg-[var(--bg)] shadow-2xl sm:rounded-2xl">
            <div className="flex items-center justify-between gap-2 border-b border-[var(--line)] bg-white px-4 py-3">
              <div>
                <h2 className="text-sm font-extrabold">{t('After-sales case detail', '售后单详情')}</h2>
                <div className="mt-0.5 font-mono text-[11px] text-[var(--muted)]">{openCaseOrderId}</div>
              </div>
              <button type="button" className="fo-btn min-h-[38px] text-xs" onClick={() => setOpenCaseOrderId(null)} data-testid="after-sales-modal-close">
                <X className="h-3.5 w-3.5" aria-hidden="true" /> {t('Close', '关闭')}
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-3 sm:p-4">
              <AfterSalesOrderPanel
                orderId={openCaseOrderId}
                scope={scope}
                can={can}
                onChanged={() => {
                  listState.reload();
                  if (tab === 'stats') statsState.reload();
                }}
              />
            </div>
          </div>
        </div>
      )}

      {/* Register modal */}
      {registerOpen && (
        <div className="fixed inset-0 z-[100] flex items-end justify-center bg-black/40 sm:items-center sm:p-4" role="dialog" aria-modal="true" aria-label={t('Register after-sales case', '登记售后')}>
          <div className="relative z-10 flex max-h-[94dvh] w-full max-w-2xl flex-col overflow-hidden rounded-t-2xl bg-white shadow-2xl sm:rounded-2xl">
            <div className="flex items-center justify-between border-b border-[var(--line)] px-4 py-3">
              <h2 className="text-sm font-extrabold">{t('Register after-sales case', '登记售后')}</h2>
              <button type="button" className="fo-btn min-h-[36px] text-xs" onClick={() => setRegisterOpen(false)} disabled={registerBusy}>
                {t('Close', '关闭')}
              </button>
            </div>
            <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-4">
              <InlineAlert tone="info">
                {t(
                  'Registration never changes stock or finance directly. Prefer opening the order for full context; this quick form loads the order lines to reference them.',
                  '登记不会直接改变库存或财务；建议从订单详情登记以获得完整上下文；此快捷表单会加载订单行以关联商品。'
                )}
              </InlineAlert>
              <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto]">
                <FormField id="after-sales-register-order" label={t('Order ID', '订单 ID')} required hint={t('Use the order drawer to register from an order list; here the order UUID is required.', '此处需填写订单 UUID；亦可从订单详情中登记。')}>
                  <input
                    id="after-sales-register-order"
                    value={registerOrderId}
                    onChange={event => {
                      setRegisterOrderId(event.target.value);
                      setRegisterItems(null);
                    }}
                    className={`${inputClass} font-mono text-xs`}
                    placeholder="order UUID"
                    data-testid="after-sales-register-order"
                  />
                </FormField>
                <div className="flex items-end">
                  <button
                    type="button"
                    className="fo-btn min-h-[42px] text-[11px]"
                    onClick={() => void loadRegisterItems()}
                    disabled={!registerOrderId.trim() || registerLoadingItems}
                    data-testid="after-sales-register-load"
                  >
                    {registerLoadingItems ? t('Loading…', '加载中…') : t('Load order lines', '加载订单行')}
                  </button>
                </div>
              </div>
              <FormField id="after-sales-register-summary" label={t('Issue summary', '问题说明')} required>
                <textarea
                  id="after-sales-register-summary"
                  value={registerSummary}
                  onChange={event => setRegisterSummary(event.target.value)}
                  rows={2}
                  maxLength={1000}
                  className={inputClass}
                  data-testid="after-sales-register-summary"
                />
              </FormField>
              {registerItems && registerItems.length > 0 && (
                <div>
                  <div className="mb-1.5 flex items-center justify-between">
                    <span className="text-xs font-semibold">{t('Affected order lines', '问题订单行')}</span>
                    <button
                      type="button"
                      className="fo-btn min-h-[34px] px-2.5 text-[11px]"
                      onClick={() => setRegisterLines(prev => [...prev, { itemKey: '', issueType: 'DAMAGED', issueQuantity: '1', description: '' }])}
                      data-testid="after-sales-register-add-line"
                    >
                      <Plus className="h-3.5 w-3.5" aria-hidden="true" /> {t('Add line', '添加行')}
                    </button>
                  </div>
                  <ul className="space-y-2">
                    {registerLines.map((line, index) => (
                      <li key={index} className="grid gap-2 rounded-xl border border-[var(--line)] bg-[var(--subtle-bg)]/40 p-2 sm:grid-cols-[minmax(0,1.4fr)_140px_90px_minmax(0,1fr)_auto]">
                        <FormField id={`as-work-item-${index}`} label={t('Order item', '订单行')} required>
                          <select
                            id={`as-work-item-${index}`}
                            value={line.itemKey}
                            onChange={event => setRegisterLines(prev => prev.map((item, i) => (i === index ? { ...item, itemKey: event.target.value } : item)))}
                            className={inputClass}
                            data-testid={`after-sales-register-item-${index}`}
                          >
                            <option value="">{t('Select order item…', '请选择订单行…')}</option>
                            {registerItems.map((item, itemIndex) => {
                              const key = item.orderItemId ?? item.skuId ?? `item-${itemIndex}`;
                              return (
                                <option key={key} value={key}>
                                  {(item.skuCode ?? item.skuId) + ` · ${item.quantity} PCS`}
                                </option>
                              );
                            })}
                          </select>
                        </FormField>
                        <FormField id={`as-work-type-${index}`} label={t('Issue type', '问题类型')} required>
                          <select
                            id={`as-work-type-${index}`}
                            value={line.issueType}
                            onChange={event => setRegisterLines(prev => prev.map((item, i) => (i === index ? { ...item, issueType: event.target.value as IssueType } : item)))}
                            className={inputClass}
                            data-testid={`after-sales-register-type-${index}`}
                          >
                            {ISSUE_TYPES.map(type => (
                              <option key={type} value={type}>
                                {type}
                              </option>
                            ))}
                          </select>
                        </FormField>
                        <FormField id={`as-work-qty-${index}`} label={t('Quantity', '数量')} required>
                          <input
                            id={`as-work-qty-${index}`}
                            type="number"
                            min="1"
                            step="1"
                            value={line.issueQuantity}
                            onChange={event => setRegisterLines(prev => prev.map((item, i) => (i === index ? { ...item, issueQuantity: event.target.value } : item)))}
                            className={inputClass}
                            data-testid={`after-sales-register-qty-${index}`}
                          />
                        </FormField>
                        <FormField id={`as-work-desc-${index}`} label={t('Note', '备注')}>
                          <input
                            id={`as-work-desc-${index}`}
                            value={line.description}
                            onChange={event => setRegisterLines(prev => prev.map((item, i) => (i === index ? { ...item, description: event.target.value } : item)))}
                            className={inputClass}
                            data-testid={`after-sales-register-desc-${index}`}
                          />
                        </FormField>
                        <div className="flex items-end">
                          <button
                            type="button"
                            aria-label={t('Remove line', '移除行')}
                            className="fo-btn min-h-[42px] px-2.5 text-rose-700"
                            disabled={registerLines.length === 1}
                            onClick={() => setRegisterLines(prev => prev.filter((_, i) => i !== index))}
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {registerError && (
                <InlineAlert tone="danger" live="assertive" testId="after-sales-register-error">
                  {registerError}
                </InlineAlert>
              )}
            </div>
            <div className="flex items-center justify-end gap-2 border-t border-[var(--line)] bg-[var(--subtle-bg)]/50 px-4 py-3">
              <button type="button" className="fo-btn min-h-[42px]" onClick={() => setRegisterOpen(false)} disabled={registerBusy}>
                {t('Cancel', '取消')}
              </button>
              <button type="button" className="fo-btn fo-btn-primary min-h-[42px] inline-flex items-center gap-1.5" onClick={() => void submitRegister()} disabled={registerBusy} data-testid="after-sales-register-submit">
                {registerBusy && <RefreshCw className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />}
                {t('Register case', '登记售后')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export { AfterSalesView };
export default AfterSalesView;
