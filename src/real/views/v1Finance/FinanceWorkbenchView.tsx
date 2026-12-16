/**
 * P18–P23 · Finance workbench (admin / finance-authorised users).
 *
 * Mounted by Lead as the top-level `finance` tab:
 *   import { FinanceWorkbenchView, FINANCE_VIEW_PERMISSIONS } from './views/v1Finance';
 *   <FinanceWorkbenchView can={can} scope={isSales ? 'sales' : 'admin'} />
 *
 * Internal sub-tabs (filtered by permission): Settlement · Receipts · Refunds ·
 * Reversals · Reviews & risk · Offline purchases · Reconciliation · Exports.
 * Heavy detail/action flows are shared with `FinanceOrderPanel` (order drawer)
 * and the dialogs in `financeActions.tsx`, which carry the step-up bindings.
 */
import React, { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Building2,
  ClipboardCheck,
  Download,
  FileSpreadsheet,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  Undo2,
} from 'lucide-react';
import { useInternalLanguage } from '../../internalLanguage';
import { PageHeader } from '../../components/v1Ops/PageHeader';
import { SectionCard } from '../../components/v1Ops/SectionCard';
import { DataTable, type DataTableColumn } from '../../components/v1Ops/DataTable';
import { Tabs, TabPanel } from '../../components/v1Ops/Tabs';
import { ConfirmDialog } from '../../components/v1Ops/ConfirmDialog';
import { FormField } from '../../components/v1Ops/FormField';
import { EmptyState, ErrorState, InlineAlert, LoadingState } from '../../components/v1Ops/states';
import { useAsyncData } from '../../components/v1Ops/useAsyncData';
import {
  createBankAccount,
  createFinanceExport,
  financeErrorInfo,
  createOfflinePurchase,
  decideOfflinePurchase,
  downloadFinanceExport,
  downloadOfflinePurchaseVoucher,
  downloadReceiptVoucher,
  downloadRefundVoucher,
  getOrderLedger,
  getReconciliation,
  listBankAccounts,
  listCompanyOptions,
  listFeeApprovals,
  listFinanceExports,
  listOfflinePurchases,
  listReceipts,
  listRefunds,
  listReversals,
  listReviews,
  listAnomalies,
  listRiskFreezes,
  listSalesUserOptions,
  updateBankAccount,
  closeReview,
  makeIdempotencyKey,
  uploadPrivateAttachment,
  type CompanyOptionDto,
  type SalesUserOptionDto,
} from '../../api/v1Finance';
import type {
  BankAccountDto,
  FeeApprovalDto,
  FinanceAnomalyDto,
  FinanceExportDto,
  FinanceReviewDto,
  FinanceTabKey,
  OfflinePurchaseDto,
  ReceiptDto,
  ReconciliationRowDto,
  ReconciliationTotalsDto,
  RefundRequestDto,
  ReversalDto,
  RiskFreezeDto,
  V1FinanceScope,
} from '../../typesV1Finance';
import {
  AccessDenied,
  DownloadButton,
  EmptyBlock,
  FinanceBadge,
  PanelError,
  SubHeading,
  SummaryGrid,
  VoucherField,
  centsToUsdInput,
  financeErrorMessage,
  fmtDate,
  fmtDateTime,
  inputClass,
  parseUsdToCents,
  todayInput,
  usd,
} from './financeShared';
import {
  AnomalyCreateDialog,
  AnomalyResolveDialog,
  FeeDecisionDialog,
  FeeRequestDialog,
  FreezeReleaseDialog,
  ReceiptRecordDialog,
  RefundDecisionDialog,
  RefundExecuteDialog,
  RefundRequestDialog,
  ReversalDecisionDialog,
  ReversalExecuteDialog,
  ReversalRequestDialog,
  ReviewCreateDialog,
  SettleDialog,
  optionsFromRows,
  type OrderSelectOption,
} from './financeActions';
import { FinanceOrderPanel } from './FinanceOrderPanel';
import type { AttachmentRefDto } from '../../typesV1Finance';

/* -------------------------------------------------------------------------- */
/* Tab / permission metadata (for Lead's tab gating)                         */
/* -------------------------------------------------------------------------- */

export const FINANCE_VIEW_PERMISSIONS: string[] = [
  'finance.read',
  'finance.bank_accounts.manage',
  'finance.receipt.write',
  'finance.reconcile',
  'finance.fee.approve',
  'finance.refund.request',
  'finance.refund.approve',
  'finance.refund.execute',
  'finance.reversal.approve',
  'finance.review',
  'finance.export',
  'offline_purchase.request',
  'offline_purchase.approve',
];

export const FINANCE_TAB_PERMISSIONS: Record<FinanceTabKey, string[]> = {
  overview: ['finance.read'],
  reconcile: ['finance.read', 'finance.reconcile', 'finance.fee.approve'],
  receipts: ['finance.read', 'finance.receipt.write', 'finance.bank_accounts.manage'],
  refunds: ['finance.read', 'finance.refund.request', 'finance.refund.approve', 'finance.refund.execute'],
  reversals: ['finance.read', 'finance.reversal.approve', 'finance.reconcile'],
  reviews: ['finance.read', 'finance.review'],
  offline: ['finance.read', 'offline_purchase.request', 'offline_purchase.approve'],
  ledger: ['finance.read'],
  exports: ['finance.export', 'finance.read'],
};

const TAB_ORDER: FinanceTabKey[] = ['reconcile', 'receipts', 'refunds', 'reversals', 'reviews', 'offline', 'ledger', 'exports'];

export function financeVisibleTabs(can: (permission: string) => boolean): FinanceTabKey[] {
  return TAB_ORDER.filter(tab => FINANCE_TAB_PERMISSIONS[tab].some(permission => can(permission)));
}

export interface FinanceWorkbenchViewProps {
  can: (permission: string) => boolean;
  scope?: V1FinanceScope;
  initialTab?: FinanceTabKey;
}

/* -------------------------------------------------------------------------- */
/* Shared helpers                                                             */
/* -------------------------------------------------------------------------- */

interface Notice {
  tone: 'success' | 'danger' | 'info' | 'warning';
  message: string;
}

const OrderFinanceModal: React.FC<{
  orderId: string | null;
  scope: V1FinanceScope;
  can: (permission: string) => boolean;
  onClose: () => void;
  onChanged: () => void;
}> = ({ orderId, scope, can, onClose, onChanged }) => {
  const { t } = useInternalLanguage();
  if (!orderId) return null;
  return (
    <div className="fixed inset-0 z-[95] flex items-end justify-center bg-black/40 sm:items-center sm:p-4" role="presentation">
      <div className="relative z-10 flex max-h-[94dvh] w-full max-w-4xl flex-col overflow-hidden rounded-t-2xl bg-[var(--bg)] shadow-2xl sm:rounded-2xl">
        <div className="flex items-center justify-between gap-2 border-b border-[var(--line)] bg-white px-4 py-3">
          <div>
            <h2 className="text-sm font-extrabold text-[var(--ink)]">{t('Order finance detail', '订单财务明细')}</h2>
            <div className="mt-0.5 font-mono text-[11px] text-[var(--muted)]">{orderId}</div>
          </div>
          <button type="button" onClick={onClose} data-testid="finance-order-modal-close" className="fo-btn min-h-[38px] text-xs">
            {t('Close', '关闭')}
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-3 sm:p-4">
          <FinanceOrderPanel orderId={orderId} scope={scope} can={can} onChanged={onChanged} />
        </div>
      </div>
    </div>
  );
};

/* -------------------------------------------------------------------------- */
/* Settlement queue + fee approvals                                           */
/* -------------------------------------------------------------------------- */

function reconcileGroup(row: ReconciliationRowDto): 'ready' | 'partial' | 'attention' | 'settled' {
  const state = row.financialState;
  if (
    ['OVERPAID_PENDING_REFUND', 'REFUND_PENDING', 'PARTIALLY_REFUNDED', 'FULLY_REFUNDED', 'REVERSED'].includes(state) ||
    row.riskState === 'FROZEN'
  ) {
    return 'attention';
  }
  if (state === 'SETTLED' || row.activeSettlementId || row.settlementStatus === 'ACTIVE') return 'settled';
  if (row.outstandingCents <= 0) return 'ready';
  return 'partial';
}

function canSettleRow(row: ReconciliationRowDto): boolean {
  return (
    reconcileGroup(row) === 'ready' &&
    row.outstandingCents <= 0 &&
    row.effectiveGoodsCashCents > 0 &&
    row.riskState !== 'FROZEN' &&
    !row.activeSettlementId &&
    row.financialState !== 'SETTLED'
  );
}

const ReconcilePanel: React.FC<{
  can: (permission: string) => boolean;
  scope: V1FinanceScope;
  onOpenOrder: (orderId: string) => void;
}> = ({ can, scope, onOpenOrder }) => {
  const { t } = useInternalLanguage();
  const canRead = can('finance.read');
  const state = useAsyncData(async () => {
    const [recon, fees] = await Promise.all([
      canRead ? getReconciliation({}).catch(() => null) : Promise.resolve(null),
      listFeeApprovals({}).catch(() => null),
    ]);
    if (recon === null && fees === null) throw new Error('Both reconciliation and fee lists failed.');
    return {
      rows: recon?.rows ?? [],
      totals: recon?.totals,
      fees: fees ?? [],
    };
  }, [canRead]);

  const [search, setSearch] = useState('');
  const [group, setGroup] = useState<'' | 'ready' | 'partial' | 'attention' | 'settled'>('');
  const [notice, setNotice] = useState<Notice | null>(null);
  const [settleRow, setSettleRow] = useState<ReconciliationRowDto | null>(null);
  const [feeRequest, setFeeRequest] = useState<{ orderId?: string } | null>(null);
  const [feeDecision, setFeeDecision] = useState<{ fee: FeeApprovalDto; decision: 'APPROVE' | 'REJECT' | 'CANCEL' } | null>(null);

  const rows = state.data?.rows ?? [];
  const fees = state.data?.fees ?? [];
  const orderOptions = useMemo(() => optionsFromRows(rows), [rows]);

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    return rows.filter(row => {
      if (group && reconcileGroup(row) !== group) return false;
      if (!term) return true;
      return (
        row.orderNo.toLowerCase().includes(term) ||
        (row.customerName ?? '').toLowerCase().includes(term) ||
        (row.companyName ?? '').toLowerCase().includes(term)
      );
    });
  }, [rows, search, group]);

  const feeColumns: DataTableColumn<FeeApprovalDto>[] = [
    {
      key: 'order',
      header: t('Order', '订单'),
      render: fee => (
        <button type="button" className="text-left font-mono text-[11px] font-bold underline underline-offset-2" onClick={() => onOpenOrder(fee.orderId)}>
          {fee.orderNo || fee.orderId}
        </button>
      ),
    },
    {
      key: 'amount',
      header: t('Amount', '金额'),
      align: 'right',
      render: fee => <span className="font-bold tabular-nums">{usd(fee.amountCents)}</span>,
    },
    { key: 'reason', header: t('Reason', '原因'), render: fee => <span className="text-[11px]">{fee.reason}</span> },
    {
      key: 'status',
      header: t('Status', '状态'),
      render: fee => (
        <div className="flex flex-wrap items-center gap-1">
          <FinanceBadge kind="approval" value={fee.status} />
          {fee.appliedSettlementId && <span className="text-[10px] text-[var(--muted)]">{t('applied', '已应用')}</span>}
        </div>
      ),
    },
    {
      key: 'requested',
      header: t('Requested', '申请'),
      render: fee => (
        <span className="text-[11px] text-[var(--muted)]">
          {fee.requestedByLabel ?? '—'} · {fmtDate(fee.requestedAt)}
        </span>
      ),
    },
    {
      key: 'actions',
      header: t('Actions', '操作'),
      render: fee => (
        <div className="flex flex-wrap gap-1.5">
          {fee.status === 'PENDING' && can('finance.fee.approve') && (
            <>
              <button type="button" className="fo-btn fo-btn-primary min-h-[34px] px-2.5 text-[11px]" data-testid={`finance-fee-approve-${fee.id}`} onClick={() => setFeeDecision({ fee, decision: 'APPROVE' })}>
                {t('Approve', '批准')}
              </button>
              <button type="button" className="fo-btn min-h-[34px] px-2.5 text-[11px]" data-testid={`finance-fee-reject-${fee.id}`} onClick={() => setFeeDecision({ fee, decision: 'REJECT' })}>
                {t('Reject', '拒绝')}
              </button>
            </>
          )}
          {fee.status === 'APPROVED' && !fee.appliedSettlementId && can('finance.fee.approve') && (
            <button type="button" className="fo-btn min-h-[34px] px-2.5 text-[11px]" data-testid={`finance-fee-cancel-${fee.id}`} onClick={() => setFeeDecision({ fee, decision: 'CANCEL' })}>
              {t('Cancel fee', '取消')}
            </button>
          )}
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-4" data-testid="finance-reconcile-panel">
      {notice && (
        <InlineAlert tone={notice.tone} live="polite" dismissible onDismiss={() => setNotice(null)} testId="finance-reconcile-notice">
          {notice.message}
        </InlineAlert>
      )}
      {state.error ? <PanelError error={state.error} onRetry={state.reload} testId="finance-reconcile-error" /> : null}

      <SectionCard
        title={t('Orders to settle', '待核销订单')}
        description={t(
          'Receivable = confirmed order goods total. Coverage = effective goods cash + approved unapplied fees. Settle only when coverage equals receivable, no active settlement exists and no goods were dispatched.',
          '应收 = 已确认订单货品金额；覆盖 = 有效货款到账 + 已批未应用手续费。仅在覆盖等于应收、无生效结算且未出库时可核销。'
        )}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted)]" aria-hidden="true" />
              <input
                type="search"
                value={search}
                onChange={event => setSearch(event.target.value)}
                placeholder={t('Search order or customer', '搜索订单号/客户')}
                aria-label={t('Search orders', '搜索订单')}
                data-testid="finance-reconcile-search"
                className="fo-input min-h-[38px] !pl-8 text-xs"
              />
            </div>
            <select
              value={group}
              onChange={event => setGroup(event.target.value as typeof group)}
              aria-label={t('Filter by settlement stage', '按核销阶段筛选')}
              data-testid="finance-reconcile-group"
              className="fo-input min-h-[38px] w-auto text-xs"
            >
              <option value="">{t('All stages', '全部阶段')}</option>
              <option value="ready">{t('Ready to settle', '待核销')}</option>
              <option value="partial">{t('Partially paid', '部分到账')}</option>
              <option value="attention">{t('Overpaid / refund / reversed / frozen', '超付/退款/冲销/冻结')}</option>
              <option value="settled">{t('Settled', '已结清')}</option>
            </select>
            <button type="button" className="fo-btn min-h-[38px] text-[11px]" onClick={state.reload} data-testid="finance-reconcile-refresh">
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" /> {t('Refresh', '刷新')}
            </button>
          </div>
        }
        testId="finance-reconcile-orders"
      >
        {!canRead && (
          <InlineAlert tone="info" className="mb-3" testId="finance-reconcile-read-hint">
            {t(
              'Order finance rows require finance.read. You can still review and approve fee requests below.',
              '订单财务列表需要 finance.read 权限；你仍可在下方查看与审批手续费申请。'
            )}
          </InlineAlert>
        )}
        {canRead && state.data?.totals && (
          <div className="mb-3">
            <SummaryGrid
              columns={4}
              testId="finance-reconcile-totals"
              items={[
                { label: t('Orders in scope', '范围内订单'), value: state.data.totals.orderCount ?? rows.length },
                { label: t('Receivable total', '应收合计'), value: usd(state.data.totals.orderTotalCents ?? 0) },
                { label: t('Goods cash total', '货款到账合计'), value: usd(state.data.totals.effectiveGoodsCashCents ?? 0) },
                { label: t('Outstanding total', '未结清合计'), value: usd(state.data.totals.outstandingCents ?? 0), tone: (state.data.totals.outstandingCents ?? 0) > 0 ? 'warning' : 'default' },
              ]}
            />
          </div>
        )}
        {state.loading && !state.data ? (
          <LoadingState variant="table" label={t('Loading settlement queue…', '正在加载待核销队列…')} testId="finance-reconcile-loading" />
        ) : filtered.length === 0 ? (
          <EmptyBlock testId="finance-reconcile-empty">
            {search || group
              ? t('No orders match the current filters.', '没有符合筛选条件的订单。')
              : t('No orders in the finance scope yet.', '当前财务范围内暂无订单。')}
          </EmptyBlock>
        ) : (
          <div className="overflow-x-auto">
            <table className="fo-table w-full min-w-[960px] text-xs" data-testid="finance-reconcile-table">
              <thead>
                <tr>
                  <th>{t('Order / customer', '订单 / 客户')}</th>
                  <th className="text-right">{t('Receivable', '应收')}</th>
                  <th className="text-right">{t('Goods cash', '货款到账')}</th>
                  <th className="text-right">{t('Approved fees', '已批手续费')}</th>
                  <th className="text-right">{t('Outstanding', '未结清')}</th>
                  <th className="text-right">{t('Overpay', '超付')}</th>
                  <th>{t('Financial state', '财务状态')}</th>
                  <th>{t('Risk', '风险')}</th>
                  <th>{t('Actions', '操作')}</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map(row => {
                  const eligible = can('finance.reconcile') && canSettleRow(row);
                  return (
                    <tr key={row.orderId} data-testid={`finance-reconcile-row-${row.orderId}`}>
                      <td>
                        <button type="button" className="text-left font-mono text-[11px] font-bold underline underline-offset-2" onClick={() => onOpenOrder(row.orderId)} data-testid={`finance-reconcile-open-${row.orderId}`}>
                          {row.orderNo}
                        </button>
                        <div className="text-[11px] text-[var(--muted)]">{row.customerName ?? row.companyName ?? '—'}</div>
                      </td>
                      <td className="text-right tabular-nums">{usd(row.orderTotalCents)}</td>
                      <td className="text-right tabular-nums">{usd(row.effectiveGoodsCashCents)}</td>
                      <td className="text-right tabular-nums">{usd(row.approvedUnappliedFeeCents)}</td>
                      <td className={`text-right tabular-nums ${row.outstandingCents > 0 ? 'font-bold text-amber-800' : ''}`}>{usd(row.outstandingCents)}</td>
                      <td className={`text-right tabular-nums ${row.pendingOverpaymentCents > 0 ? 'font-bold text-amber-800' : ''}`}>{usd(row.pendingOverpaymentCents)}</td>
                      <td><FinanceBadge kind="financial" value={row.financialState} /></td>
                      <td><FinanceBadge kind="risk" value={row.riskState} /></td>
                      <td>
                        <div className="flex flex-wrap gap-1.5">
                          {eligible && (
                            <button
                              type="button"
                              className="fo-btn fo-btn-primary min-h-[34px] px-2.5 text-[11px]"
                              data-testid={`finance-settle-open-${row.orderId}`}
                              onClick={() => setSettleRow(row)}
                            >
                              {t('Settle', '核销')}
                            </button>
                          )}
                          {row.pendingOverpaymentCents > 0 && can('finance.refund.request') && (
                            <button type="button" className="fo-btn min-h-[34px] px-2.5 text-[11px]" onClick={() => onOpenOrder(row.orderId)}>
                              {t('Refund overpay', '退超付')}
                            </button>
                          )}
                          <button type="button" className="fo-btn min-h-[34px] px-2.5 text-[11px]" onClick={() => onOpenOrder(row.orderId)}>
                            {t('Detail', '详情')}
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <div className="mt-3 text-[11px] leading-relaxed text-[var(--muted)]">
          {t(
            'Unsettled orders cannot be dispatched. Settlement writes the purchase/performance ledgers and moves reserved stock to fulfilment lock in one transaction; fees count toward coverage but not performance; overpayment is listed separately and blocks dispatch until refunded.',
            '未结清订单不可出库。核销将在同一事务写入采购/业绩台账并把预留转为履约锁定；手续费计入覆盖但不计业绩；超付单列应退，实际退款前阻断发货。'
          )}
        </div>
      </SectionCard>

      <SectionCard
        title={t('Bank-fee approvals', '手续费审批')}
        description={t('A manager (or admin) approves a bank-fee difference; finance applies it during settlement. Approval never settles the order.', '手续费差额由经理（或管理员）审批，财务在核销时应用；批准不会自动核销。')}
        actions={
          (can('finance.fee.approve') || can('finance.receipt.write') || can('finance.reconcile')) && (
            <button type="button" className="fo-btn min-h-[38px] text-[11px]" data-testid="finance-fee-request-open" onClick={() => setFeeRequest({})}>
              <Plus className="h-3.5 w-3.5" aria-hidden="true" /> {t('Request fee', '申请手续费')}
            </button>
          )
        }
        testId="finance-fee-approvals"
      >
        <DataTable
          columns={feeColumns}
          rows={fees}
          rowKey={fee => fee.id}
          caption={t('Fee approval queue', '手续费审批队列')}
          loading={state.loading && !state.data}
          loadingLabel={t('Loading fee approvals…', '正在加载手续费申请…')}
          empty={<EmptyBlock testId="finance-fee-empty">{t('No fee approvals yet.', '暂无手续费申请。')}</EmptyBlock>}
          testId="finance-fee-table"
        />
      </SectionCard>

      {settleRow && (
        <SettleDialog
          row={{
            orderId: settleRow.orderId,
            orderNo: settleRow.orderNo,
            customerName: settleRow.customerName ?? settleRow.companyName,
            companyName: settleRow.companyName,
            orderTotalCents: settleRow.orderTotalCents,
            effectiveGoodsCashCents: settleRow.effectiveGoodsCashCents,
            approvedUnappliedFeeCents: settleRow.approvedUnappliedFeeCents,
            coverageCents: settleRow.coverageCents,
            outstandingCents: settleRow.outstandingCents,
            pendingOverpaymentCents: settleRow.pendingOverpaymentCents,
            refundedCents: settleRow.refundedCents,
            financialState: settleRow.financialState,
            riskState: settleRow.riskState,
            activeSettlementId: settleRow.activeSettlementId,
          }}
          scope={scope}
          onClose={() => setSettleRow(null)}
          onDone={() => {
            setSettleRow(null);
            setNotice({ tone: 'success', message: t('Order settled; reservation is now locked for fulfilment.', '订单已核销；预留已转为履约锁定。') });
            state.reload();
          }}
        />
      )}
      {feeRequest && (
        <FeeRequestDialog
          orderId={feeRequest.orderId}
          orderOptions={orderOptions}
          scope={scope}
          onClose={() => setFeeRequest(null)}
          onDone={() => {
            setFeeRequest(null);
            setNotice({ tone: 'success', message: t('Fee request submitted for approval.', '手续费申请已提交审批。') });
            state.reload();
          }}
        />
      )}
      {feeDecision && (
        <FeeDecisionDialog
          fee={feeDecision.fee}
          decision={feeDecision.decision}
          onClose={() => setFeeDecision(null)}
          onDone={() => {
            setFeeDecision(null);
            setNotice({ tone: 'success', message: t('Fee decision recorded.', '手续费审批已记录。') });
            state.reload();
          }}
        />
      )}
    </div>
  );
};

/* -------------------------------------------------------------------------- */
/* Receipts & bank accounts                                                   */
/* -------------------------------------------------------------------------- */

const ReceiptsPanel: React.FC<{
  can: (permission: string) => boolean;
  scope: V1FinanceScope;
  onOpenOrder: (orderId: string) => void;
}> = ({ can, scope, onOpenOrder }) => {
  const { t } = useInternalLanguage();
  const canRead = can('finance.read');
  const state = useAsyncData(async () => {
    const safe = <T,>(promise: Promise<T>, fallback: T) => promise.catch(() => fallback);
    const [receipts, accounts, recon] = await Promise.all([
      safe(listReceipts({}), null as ReceiptDto[] | null),
      safe(listBankAccounts(), null as BankAccountDto[] | null),
      canRead ? safe(getReconciliation({}), null as Awaited<ReturnType<typeof getReconciliation>> | null) : Promise.resolve(null),
    ]);
    if (receipts === null && accounts === null) throw new Error('Receipt and bank account lists failed.');
    return {
      receipts: receipts ?? [],
      accounts: accounts ?? [],
      orderOptions: recon ? optionsFromRows(recon.rows) : [],
    };
  }, [canRead]);

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [notice, setNotice] = useState<Notice | null>(null);
  const [recordOpen, setRecordOpen] = useState(false);
  const [accountForm, setAccountForm] = useState<{ account?: BankAccountDto } | null>(null);
  const [accountBusy, setAccountBusy] = useState(false);
  const [accountError, setAccountError] = useState('');
  const [accountCode, setAccountCode] = useState('');
  const [accountDisplay, setAccountDisplay] = useState('');
  const [accountBank, setAccountBank] = useState('');
  const [accountLast4, setAccountLast4] = useState('');
  const [accountActive, setAccountActive] = useState(true);
  const accountKey = useRef(makeIdempotencyKey('bank-account'));

  const receipts = state.data?.receipts ?? [];
  const accounts = state.data?.accounts ?? [];
  const orderOptions = state.data?.orderOptions ?? [];

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    return receipts.filter(receipt => {
      if (statusFilter && receipt.status !== statusFilter) return false;
      if (!term) return true;
      return (
        receipt.bankReference.toLowerCase().includes(term) ||
        receipt.payerName.toLowerCase().includes(term) ||
        (receipt.orderNo ?? '').toLowerCase().includes(term) ||
        (receipt.customerName ?? '').toLowerCase().includes(term)
      );
    });
  }, [receipts, search, statusFilter]);

  const openAccountForm = (account?: BankAccountDto) => {
    accountKey.current = makeIdempotencyKey(account ? 'bank-account-update' : 'bank-account');
    setAccountError('');
    setAccountCode(account?.code ?? '');
    setAccountDisplay(account?.displayName ?? '');
    setAccountBank(account?.bankName ?? '');
    setAccountLast4(account?.accountLast4 ?? '');
    setAccountActive(account?.active ?? true);
    setAccountForm({ account });
  };

  const submitAccount = async () => {
    if (accountBusy || !accountForm) return;
    const code = accountCode.trim().toUpperCase();
    if (!accountForm.account && !/^[A-Z0-9][A-Z0-9_-]{1,31}$/.test(code)) {
      setAccountError(t('Code must be 2–32 characters: A–Z, 0–9, underscore or hyphen.', '编码须为 2–32 位，仅限 A–Z、0–9、下划线或连字符。'));
      return;
    }
    if (!accountDisplay.trim() || !accountBank.trim()) {
      setAccountError(t('Display name and bank name are required.', '账户名称与银行名称必填。'));
      return;
    }
    if (!/^\d{4}$/.test(accountLast4.trim())) {
      setAccountError(t('Enter exactly the last 4 digits of the account number. Full account numbers are never stored.', '请填写账号后 4 位数字；系统不保存完整账号。'));
      return;
    }
    setAccountBusy(true);
    setAccountError('');
    try {
      if (accountForm.account) {
        await updateBankAccount(accountForm.account.id, {
          displayName: accountDisplay.trim(),
          bankName: accountBank.trim(),
          accountLast4: accountLast4.trim(),
          active: accountActive,
          idempotencyKey: accountKey.current,
        });
      } else {
        await createBankAccount({
          code,
          displayName: accountDisplay.trim(),
          bankName: accountBank.trim(),
          accountLast4: accountLast4.trim(),
          active: accountActive,
          idempotencyKey: accountKey.current,
        });
      }
      setAccountForm(null);
      setNotice({ tone: 'success', message: t('Bank account saved.', '银行账户已保存。') });
      state.reload();
    } catch (caught) {
      setAccountError(financeErrorMessage(caught, t));
    } finally {
      setAccountBusy(false);
    }
  };

  const columns: DataTableColumn<ReceiptDto>[] = [
    {
      key: 'received',
      header: t('Received', '到账时间'),
      render: receipt => (
        <div>
          <div className="text-[11px] font-semibold">{fmtDate(receipt.receivedAt)}</div>
          <div className="font-mono text-[10px] text-[var(--muted)]">{receipt.bankReference}</div>
        </div>
      ),
    },
    {
      key: 'order',
      header: t('Order / customer', '订单 / 客户'),
      render: receipt => (
        <div>
          <button type="button" className="font-mono text-[11px] font-bold underline underline-offset-2" onClick={() => onOpenOrder(receipt.orderId)} data-testid={`finance-receipt-open-${receipt.id}`}>
            {receipt.orderNo || receipt.orderId}
          </button>
          <div className="text-[11px] text-[var(--muted)]">{receipt.customerName ?? '—'} · {receipt.payerName}</div>
        </div>
      ),
    },
    {
      key: 'amount',
      header: t('Amount', '金额'),
      align: 'right',
      render: receipt => (
        <div>
          <div className="font-bold tabular-nums">{usd(receipt.amountCents)}</div>
          <div className="text-[10px] text-[var(--muted)]">
            {t('goods', '货款')} {usd(receipt.allocation?.goodsAmountCents ?? 0)} · {t('overpay', '超付')} {usd(receipt.allocation?.overpaymentCents ?? 0)}
          </div>
        </div>
      ),
    },
    {
      key: 'bank',
      header: t('Bank account', '收款账户'),
      render: receipt => (
        <div className="text-[11px]">
          <div>{receipt.bankAccount?.displayName ?? '—'}</div>
          <div className="font-mono text-[10px] text-[var(--muted)]">
            {receipt.bankAccount?.bankName ?? ''} {receipt.bankAccount?.accountMasked ?? (receipt.bankAccount?.accountLast4 ? `•••• ${receipt.bankAccount.accountLast4}` : '')}
          </div>
        </div>
      ),
    },
    {
      key: 'status',
      header: t('Status', '状态'),
      render: receipt => (
        <div className="flex flex-wrap items-center gap-1">
          <FinanceBadge kind="receipt" value={receipt.status} />
          {receipt.allocation?.appliedSettlementId && <span className="text-[10px] text-[var(--muted)]">{t('applied', '已应用')}</span>}
        </div>
      ),
    },
    {
      key: 'voucher',
      header: t('Voucher', '凭证'),
      render: receipt =>
        receipt.voucher ? (
          <DownloadButton compact label={t('Voucher', '凭证')} onClick={() => downloadReceiptVoucher(receipt.id)} testId={`finance-receipt-voucher-${receipt.id}`} />
        ) : (
          <span className="text-[10px] text-[var(--muted)]">—</span>
        ),
    },
    {
      key: 'recorded',
      header: t('Recorded by', '登记人'),
      render: receipt => (
        <span className="text-[11px] text-[var(--muted)]">
          {receipt.recordedByLabel ?? '—'}
          {receipt.reversedAt ? ` · ${t('reversed', '已冲正')} ${fmtDate(receipt.reversedAt)}` : ''}
        </span>
      ),
    },
  ];

  return (
    <div className="space-y-4" data-testid="finance-receipts-panel">
      {notice && (
        <InlineAlert tone={notice.tone} live="polite" dismissible onDismiss={() => setNotice(null)} testId="finance-receipts-notice">
          {notice.message}
        </InlineAlert>
      )}
      {state.error ? <PanelError error={state.error} onRetry={state.reload} testId="finance-receipts-error" /> : null}

      <SectionCard
        title={t('Receiving bank accounts', '收款银行账户')}
        description={t('Only masked account digits are stored (last 4). Full account numbers and credentials never enter the system or logs.', '仅保存掩码账号（后 4 位）；完整账号与凭据不会进入系统或日志。')}
        actions={
          can('finance.bank_accounts.manage') && (
            <button type="button" className="fo-btn min-h-[38px] text-[11px]" data-testid="finance-bank-account-add" onClick={() => openAccountForm()}>
              <Plus className="h-3.5 w-3.5" aria-hidden="true" /> {t('Add bank account', '新增银行账户')}
            </button>
          )
        }
        testId="finance-bank-accounts"
      >
        {accounts.length === 0 ? (
          <EmptyBlock testId="finance-bank-accounts-empty">
            {t('No receiving bank accounts yet.', '暂无收款银行账户。')}
            {can('finance.bank_accounts.manage') && <span className="mt-1 block">{t('Add one before recording receipts.', '登记到账前请先新增银行账户。')}</span>}
          </EmptyBlock>
        ) : (
          <ul className="grid gap-2 sm:grid-cols-2">
            {accounts.map(account => (
              <li key={account.id} data-testid={`finance-bank-account-${account.id}`} className="flex flex-wrap items-start justify-between gap-2 rounded-xl border border-[var(--line)] bg-white p-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5 text-xs">
                    <span className="font-mono text-[10px] font-bold text-[var(--muted)]">{account.code}</span>
                    <span className="font-bold">{account.displayName}</span>
                    <span className={`rounded-full border px-1.5 py-0.5 text-[10px] font-bold ${account.active ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : 'border-slate-200 bg-slate-100 text-slate-600'}`}>
                      {account.active ? t('Active', '启用') : t('Inactive', '停用')}
                    </span>
                  </div>
                  <div className="mt-0.5 text-[11px] text-[var(--muted)]">
                    {account.bankName} · <span className="font-mono">{account.accountMasked ?? `•••• ${account.accountLast4}`}</span> · {account.currency}
                  </div>
                </div>
                {can('finance.bank_accounts.manage') && (
                  <button type="button" className="fo-btn min-h-[34px] px-2.5 text-[11px]" data-testid={`finance-bank-account-edit-${account.id}`} onClick={() => openAccountForm(account)}>
                    {t('Edit', '编辑')}
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </SectionCard>

      <SectionCard
        title={t('Payment receipts', '收款流水')}
        description={t('One receipt belongs to one order. The (bank account, bank reference) pair is unique; duplicate real transactions are rejected. Cross-order payments are never auto-split.', '一笔收款仅归属一个订单；（银行账户、流水号）唯一，重复真实流水会被拒绝；跨单付款不会自动拆分。')}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted)]" aria-hidden="true" />
              <input
                type="search"
                value={search}
                onChange={event => setSearch(event.target.value)}
                placeholder={t('Search reference, payer, order', '搜索流水号、付款方、订单')}
                aria-label={t('Search receipts', '搜索收款流水')}
                data-testid="finance-receipts-search"
                className="fo-input min-h-[38px] !pl-8 text-xs"
              />
            </div>
            <select value={statusFilter} onChange={event => setStatusFilter(event.target.value)} aria-label={t('Receipt status', '收款状态')} data-testid="finance-receipts-status" className="fo-input min-h-[38px] w-auto text-xs">
              <option value="">{t('All statuses', '全部状态')}</option>
              <option value="ACTIVE">{t('Active', '有效')}</option>
              <option value="REVERSED">{t('Reversed', '已冲正')}</option>
            </select>
            {can('finance.receipt.write') && (
              <button type="button" className="fo-btn fo-btn-primary min-h-[38px] text-[11px]" data-testid="finance-receipt-record-open" onClick={() => setRecordOpen(true)}>
                <Plus className="h-3.5 w-3.5" aria-hidden="true" /> {t('Record receipt', '登记到账')}
              </button>
            )}
            <button type="button" className="fo-btn min-h-[38px] text-[11px]" onClick={state.reload} data-testid="finance-receipts-refresh">
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" /> {t('Refresh', '刷新')}
            </button>
          </div>
        }
        testId="finance-receipts-list"
      >
        {can('finance.receipt.write') && orderOptions.length === 0 && !canRead && (
          <InlineAlert tone="info" className="mb-3" testId="finance-receipts-order-hint">
            {t(
              'Finding an order to allocate requires finance.read; open the order from Orders and record the receipt in its Finance panel instead.',
              '选择分配订单需要 finance.read 权限；请从订单列表打开订单，在财务面板中登记到账。'
            )}
          </InlineAlert>
        )}
        <DataTable
          columns={columns}
          rows={filtered}
          rowKey={receipt => receipt.id}
          caption={t('Receipt list', '收款流水列表')}
          loading={state.loading && !state.data}
          loadingLabel={t('Loading receipts…', '正在加载收款流水…')}
          empty={
            <EmptyState
              title={search || statusFilter ? t('No receipts match the filters.', '没有符合筛选条件的收款流水。') : t('No receipts recorded yet.', '暂无收款流水。')}
              description={t('Record a real bank receipt with its private voucher to allocate it to an order.', '登记真实到账并上传私有凭证后即可分配到订单。')}
              testId="finance-receipts-empty"
            />
          }
          testId="finance-receipts-table"
        />
      </SectionCard>

      {recordOpen && (
        <ReceiptRecordDialog
          orderOptions={orderOptions}
          bankAccounts={accounts}
          scope={scope}
          onClose={() => setRecordOpen(false)}
          onDone={() => {
            setRecordOpen(false);
            setNotice({ tone: 'success', message: t('Receipt recorded. If the order is fully covered it can now be settled.', '到账已登记；若订单已足额覆盖，现在可执行核销。') });
            state.reload();
          }}
        />
      )}
      {accountForm && (
        <div className="fixed inset-0 z-[100] flex items-end justify-center bg-black/40 sm:items-center sm:p-4" role="dialog" aria-modal="true" aria-label={accountForm.account ? t('Edit bank account', '编辑银行账户') : t('Add bank account', '新增银行账户')}>
          <div className="relative z-10 w-full max-w-lg overflow-hidden rounded-t-2xl bg-white shadow-2xl sm:rounded-2xl">
            <div className="flex items-center justify-between border-b border-[var(--line)] px-4 py-3">
              <h2 className="text-sm font-extrabold">{accountForm.account ? t('Edit bank account', '编辑银行账户') : t('Add bank account', '新增银行账户')}</h2>
              <button type="button" className="fo-btn min-h-[36px] text-xs" onClick={() => setAccountForm(null)} disabled={accountBusy}>
                {t('Close', '关闭')}
              </button>
            </div>
            <div className="space-y-3 px-4 py-4">
              {!accountForm.account && (
                <FormField id="bank-code" label={t('Code', '编码')} required hint={t('2–32 chars, A–Z, 0–9, underscore or hyphen.', '2–32 位，A–Z、0–9、下划线或连字符。')}>
                  <input id="bank-code" value={accountCode} onChange={event => setAccountCode(event.target.value.toUpperCase())} className={inputClass} data-testid="finance-bank-code" />
                </FormField>
              )}
              <FormField id="bank-display" label={t('Display name', '账户名称')} required>
                <input id="bank-display" value={accountDisplay} onChange={event => setAccountDisplay(event.target.value)} className={inputClass} data-testid="finance-bank-display" />
              </FormField>
              <FormField id="bank-name" label={t('Bank name', '银行名称')} required>
                <input id="bank-name" value={accountBank} onChange={event => setAccountBank(event.target.value)} className={inputClass} data-testid="finance-bank-name" />
              </FormField>
              <FormField id="bank-last4" label={t('Last 4 digits', '账号后 4 位')} required hint={t('Masked only; full account numbers are never stored.', '仅保存掩码；不保存完整账号。')}>
                <input id="bank-last4" value={accountLast4} onChange={event => setAccountLast4(event.target.value.replace(/\D/g, '').slice(0, 4))} inputMode="numeric" className={inputClass} data-testid="finance-bank-last4" />
              </FormField>
              <label className="inline-flex items-center gap-2 text-xs font-semibold">
                <input type="checkbox" checked={accountActive} onChange={event => setAccountActive(event.target.checked)} data-testid="finance-bank-active" />
                {t('Active (available for receipts and refunds)', '启用（可用于收款与退款）')}
              </label>
              {accountError && (
                <InlineAlert tone="danger" live="assertive" testId="finance-bank-error">
                  {accountError}
                </InlineAlert>
              )}
            </div>
            <div className="flex items-center justify-end gap-2 border-t border-[var(--line)] bg-[var(--subtle-bg)]/50 px-4 py-3">
              <button type="button" className="fo-btn min-h-[42px]" onClick={() => setAccountForm(null)} disabled={accountBusy}>
                {t('Cancel', '取消')}
              </button>
              <button type="button" className="fo-btn fo-btn-primary min-h-[42px] inline-flex items-center gap-1.5" onClick={() => void submitAccount()} disabled={accountBusy} data-testid="finance-bank-submit">
                {accountBusy && <RefreshCw className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />}
                {t('Save bank account', '保存银行账户')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

/* -------------------------------------------------------------------------- */
/* Refunds                                                                    */
/* -------------------------------------------------------------------------- */

const RefundsPanel: React.FC<{
  can: (permission: string) => boolean;
  scope: V1FinanceScope;
  onOpenOrder: (orderId: string) => void;
}> = ({ can, scope, onOpenOrder }) => {
  const { t } = useInternalLanguage();
  const canRead = can('finance.read');
  const state = useAsyncData(async () => {
    const safe = <T,>(promise: Promise<T>, fallback: T) => promise.catch(() => fallback);
    const canRequest = can('finance.refund.request');
    const [refunds, accounts, recon] = await Promise.all([
      // Listing refunds requires finance.read; a requester-only user may still
      // submit a new request (caps are validated server-side).
      canRead ? listRefunds({}).catch(() => null as RefundRequestDto[] | null) : Promise.resolve(null),
      can('finance.refund.execute') ? safe(listBankAccounts(), [] as BankAccountDto[]) : Promise.resolve([] as BankAccountDto[]),
      canRead ? safe(getReconciliation({}), null as Awaited<ReturnType<typeof getReconciliation>> | null) : Promise.resolve(null),
    ]);
    if (refunds === null && !canRequest) throw new Error('Refund list failed.');
    return { refunds: refunds ?? [], listFailed: refunds === null, accounts, orderOptions: recon ? optionsFromRows(recon.rows) : [] };
  }, [canRead]);

  const [statusFilter, setStatusFilter] = useState('');
  const [notice, setNotice] = useState<Notice | null>(null);
  const [requestOpen, setRequestOpen] = useState(false);
  const [decision, setDecision] = useState<{ refund: RefundRequestDto; decision: 'APPROVE' | 'REJECT' } | null>(null);
  const [execute, setExecute] = useState<RefundRequestDto | null>(null);

  const refunds = state.data?.refunds ?? [];
  const accounts = state.data?.accounts ?? [];
  const orderOptions = state.data?.orderOptions ?? [];
  const filtered = statusFilter ? refunds.filter(refund => refund.status === statusFilter) : refunds;
  const pendingCount = refunds.filter(refund => refund.status === 'PENDING').length;
  const approvedCount = refunds.filter(refund => refund.status === 'APPROVED').length;

  const columns: DataTableColumn<RefundRequestDto>[] = [
    {
      key: 'order',
      header: t('Order', '订单'),
      render: refund => (
        <div>
          <button type="button" className="font-mono text-[11px] font-bold underline underline-offset-2" onClick={() => onOpenOrder(refund.orderId)} data-testid={`finance-refund-open-${refund.id}`}>
            {refund.orderNo || refund.orderId}
          </button>
          <div className="text-[11px] text-[var(--muted)]">{refund.companyName ?? '—'}</div>
        </div>
      ),
    },
    {
      key: 'kind',
      header: t('Kind', '类型'),
      render: refund => (
        <span className="rounded-md bg-[var(--subtle-bg)] px-1.5 py-0.5 text-[10px] font-semibold">
          {refund.refundKind === 'GOODS' ? t('Goods refund', '商品退款') : t('Overpayment refund', '超付退款')}
        </span>
      ),
    },
    { key: 'amount', header: t('Amount', '金额'), align: 'right', render: refund => <span className="font-bold tabular-nums">{usd(refund.amountCents)}</span> },
    { key: 'reason', header: t('Reason', '原因'), render: refund => <span className="text-[11px]">{refund.reason}</span> },
    { key: 'status', header: t('Status', '状态'), render: refund => <FinanceBadge kind="refund" value={refund.status} /> },
    {
      key: 'requested',
      header: t('Requested', '申请'),
      render: refund => (
        <span className="text-[11px] text-[var(--muted)]">
          {refund.requestedByLabel ?? '—'} · {fmtDate(refund.requestedAt)}
        </span>
      ),
    },
    {
      key: 'actions',
      header: t('Actions', '操作'),
      render: refund => (
        <div className="flex flex-wrap gap-1.5">
          {refund.status === 'PENDING' && can('finance.refund.approve') && (
            <>
              <button type="button" className="fo-btn fo-btn-primary min-h-[34px] px-2.5 text-[11px]" data-testid={`finance-refund-approve-${refund.id}`} onClick={() => setDecision({ refund, decision: 'APPROVE' })}>
                {t('Approve', '批准')}
              </button>
              <button type="button" className="fo-btn min-h-[34px] px-2.5 text-[11px]" data-testid={`finance-refund-reject-${refund.id}`} onClick={() => setDecision({ refund, decision: 'REJECT' })}>
                {t('Reject', '拒绝')}
              </button>
            </>
          )}
          {refund.status === 'APPROVED' && can('finance.refund.execute') && (
            <button type="button" className="fo-btn fo-btn-primary min-h-[34px] px-2.5 text-[11px]" data-testid={`finance-refund-execute-${refund.id}`} onClick={() => setExecute(refund)}>
              {t('Register actual refund', '登记实退')}
            </button>
          )}
          {refund.execution?.id && (
            <DownloadButton compact label={t('Voucher', '凭证')} onClick={() => downloadRefundVoucher(refund.execution!.id!)} testId={`finance-refund-voucher-${refund.id}`} />
          )}
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-4" data-testid="finance-refunds-panel">
      {notice && (
        <InlineAlert tone={notice.tone} live="polite" dismissible onDismiss={() => setNotice(null)} testId="finance-refunds-notice">
          {notice.message}
        </InlineAlert>
      )}
      {state.error ? <PanelError error={state.error} onRetry={state.reload} testId="finance-refunds-error" /> : null}
      {state.data?.listFailed && (
        <InlineAlert tone="info" testId="finance-refunds-list-limited">
          {t(
            'Listing refund requests requires finance.read. You can still submit a new refund request; when no order list is available, open the order in Orders and request the refund from its Finance panel.',
            '查看退款申请列表需要 finance.read 权限；你仍可提交新的退款申请；若无法选择订单，请从订单列表打开订单，在其财务面板中申请退款。'
          )}
        </InlineAlert>
      )}

      <SectionCard
        title={t('Refund requests', '退款申请与实退')}
        description={t(
          'Overpayment and goods refunds are separate. Admin approval requires re-authentication; only registering the actual refund voucher executes the refund and recalculates state/ledgers. Duplicate execution and amount mismatch are rejected.',
          '超付退款与商品退款分开；管理员批准需再次认证；仅登记实际退款凭证才执行退款并重算状态/台账；重复执行与金额不符会被拒绝。'
        )}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {pendingCount > 0 && <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-900">{t(`${pendingCount} awaiting approval`, `${pendingCount} 笔待审批`)}</span>}
            {approvedCount > 0 && <span className="rounded-full bg-sky-100 px-2 py-0.5 text-[10px] font-bold text-sky-900">{t(`${approvedCount} awaiting execution`, `${approvedCount} 笔待实退`)}</span>}
            <select value={statusFilter} onChange={event => setStatusFilter(event.target.value)} aria-label={t('Refund status', '退款状态')} data-testid="finance-refunds-status" className="fo-input min-h-[38px] w-auto text-xs">
              <option value="">{t('All statuses', '全部状态')}</option>
              <option value="PENDING">{t('Pending approval', '待审批')}</option>
              <option value="APPROVED">{t('Approved · awaiting execution', '已批准待实退')}</option>
              <option value="EXECUTED">{t('Executed', '已实退')}</option>
              <option value="REJECTED">{t('Rejected', '已拒绝')}</option>
              <option value="CANCELLED">{t('Cancelled', '已取消')}</option>
            </select>
            {can('finance.refund.request') && (
              <button type="button" className="fo-btn fo-btn-primary min-h-[38px] text-[11px]" data-testid="finance-refund-request-open" onClick={() => setRequestOpen(true)}>
                <Plus className="h-3.5 w-3.5" aria-hidden="true" /> {t('Request refund', '申请退款')}
              </button>
            )}
            <button type="button" className="fo-btn min-h-[38px] text-[11px]" onClick={state.reload} data-testid="finance-refunds-refresh">
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" /> {t('Refresh', '刷新')}
            </button>
          </div>
        }
        testId="finance-refunds-list"
      >
        <InlineAlert tone="info" className="mb-3">
          {t(
            'Approval requires the admin refund.approve permission + step-up; execution requires refund.execute + step-up. Goods refunds post negative purchase/performance entries at the actual refund date; overpayment refunds never touch ledgers. Refunds never change stock automatically.',
            '批准需管理员 refund.approve 权限 + 再次认证；执行需 refund.execute + 再次认证。商品退款按实际退款日写负向采购/业绩；超付退款不冲减台账；退款不自动变更库存。'
          )}
        </InlineAlert>
        {state.data?.listFailed ? (
          <EmptyBlock testId="finance-refunds-list-hidden">
            {t('Refund history is hidden without finance.read; the request form is still available above.', '未持有 finance.read 时不显示退款历史；上方仍可提交退款申请。')}
          </EmptyBlock>
        ) : (
          <DataTable
            columns={columns}
            rows={filtered}
            rowKey={refund => refund.id}
            caption={t('Refund list', '退款列表')}
            loading={state.loading && !state.data}
            loadingLabel={t('Loading refunds…', '正在加载退款申请…')}
            empty={<EmptyState title={statusFilter ? t('No refunds match the filter.', '没有符合筛选条件的退款。') : t('No refund requests yet.', '暂无退款申请。')} testId="finance-refunds-empty" />}
            testId="finance-refunds-table"
          />
        )}
      </SectionCard>

      {requestOpen && (
        <RefundRequestDialog
          orderOptions={orderOptions}
          scope={scope}
          onClose={() => setRequestOpen(false)}
          onDone={() => {
            setRequestOpen(false);
            setNotice({ tone: 'success', message: t('Refund request submitted for admin approval.', '退款申请已提交管理员审批。') });
            state.reload();
          }}
        />
      )}
      {decision && (
        <RefundDecisionDialog
          refund={decision.refund}
          decision={decision.decision}
          onClose={() => setDecision(null)}
          onDone={() => {
            setDecision(null);
            setNotice({ tone: 'success', message: t('Refund decision recorded.', '退款审批已记录。') });
            state.reload();
          }}
        />
      )}
      {execute && (
        <RefundExecuteDialog
          refund={execute}
          bankAccounts={accounts}
          onClose={() => setExecute(null)}
          onDone={() => {
            setExecute(null);
            setNotice({ tone: 'success', message: t('Actual refund registered; ledgers and order state recalculated.', '实退已登记；台账与订单状态已重算。') });
            state.reload();
          }}
        />
      )}
    </div>
  );
};

/* -------------------------------------------------------------------------- */
/* Reversals                                                                  */
/* -------------------------------------------------------------------------- */

const ReversalsPanel: React.FC<{
  can: (permission: string) => boolean;
  onOpenOrder: (orderId: string) => void;
}> = ({ can, onOpenOrder }) => {
  const { t } = useInternalLanguage();
  const canRead = can('finance.read');
  const state = useAsyncData(async () => {
    const [reversals, recon] = await Promise.all([
      listReversals({}),
      canRead ? getReconciliation({}).catch(() => null) : Promise.resolve(null),
    ]);
    return { reversals, orderOptions: recon ? optionsFromRows(recon.rows) : [] };
  }, [canRead]);

  const [statusFilter, setStatusFilter] = useState('');
  const [notice, setNotice] = useState<Notice | null>(null);
  const [requestOpen, setRequestOpen] = useState(false);
  const [decision, setDecision] = useState<{ reversal: ReversalDto; decision: 'APPROVE' | 'REJECT' } | null>(null);
  const [execute, setExecute] = useState<ReversalDto | null>(null);

  const reversals = state.data?.reversals ?? [];
  const orderOptions = state.data?.orderOptions ?? [];
  const filtered = statusFilter ? reversals.filter(reversal => reversal.status === statusFilter) : reversals;

  const columns: DataTableColumn<ReversalDto>[] = [
    {
      key: 'order',
      header: t('Order', '订单'),
      render: reversal => (
        <div>
          <button type="button" className="font-mono text-[11px] font-bold underline underline-offset-2" onClick={() => onOpenOrder(reversal.orderId)} data-testid={`finance-reversal-open-${reversal.id}`}>
            {reversal.orderNo || reversal.orderId}
          </button>
          <div className="text-[11px] text-[var(--muted)]">{reversal.companyName ?? '—'}</div>
        </div>
      ),
    },
    {
      key: 'target',
      header: t('Target', '冲销对象'),
      render: reversal => (
        <div className="text-[11px]">
          <span className="font-bold">{reversal.targetType === 'SETTLEMENT' ? t('Settlement', '结算') : t('Receipt', '收款')}</span>
          <div className="font-mono text-[10px] text-[var(--muted)]">{reversal.targetId.slice(0, 8)}…</div>
        </div>
      ),
    },
    { key: 'reason', header: t('Reason', '原因'), render: reversal => <span className="text-[11px]">{reversal.reason}</span> },
    { key: 'status', header: t('Status', '状态'), render: reversal => <FinanceBadge kind="reversal" value={reversal.status} /> },
    {
      key: 'requested',
      header: t('Requested', '申请'),
      render: reversal => (
        <span className="text-[11px] text-[var(--muted)]">
          {reversal.requestedByLabel ?? '—'} · {fmtDate(reversal.requestedAt)}
        </span>
      ),
    },
    {
      key: 'actions',
      header: t('Actions', '操作'),
      render: reversal => (
        <div className="flex flex-wrap gap-1.5">
          {reversal.status === 'PENDING' && can('finance.reversal.approve') && (
            <>
              <button type="button" className="fo-btn fo-btn-primary min-h-[34px] px-2.5 text-[11px]" data-testid={`finance-reversal-approve-${reversal.id}`} onClick={() => setDecision({ reversal, decision: 'APPROVE' })}>
                {t('Approve', '批准')}
              </button>
              <button type="button" className="fo-btn min-h-[34px] px-2.5 text-[11px]" data-testid={`finance-reversal-reject-${reversal.id}`} onClick={() => setDecision({ reversal, decision: 'REJECT' })}>
                {t('Reject', '拒绝')}
              </button>
            </>
          )}
          {reversal.status === 'APPROVED' && can('finance.reconcile') && (
            <button type="button" className="fo-btn fo-btn-primary min-h-[34px] px-2.5 text-[11px]" data-testid={`finance-reversal-execute-${reversal.id}`} onClick={() => setExecute(reversal)}>
              {t('Execute', '执行')}
            </button>
          )}
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-4" data-testid="finance-reversals-panel">
      {notice && (
        <InlineAlert tone={notice.tone} live="polite" dismissible onDismiss={() => setNotice(null)} testId="finance-reversals-notice">
          {notice.message}
        </InlineAlert>
      )}
      {state.error ? <PanelError error={state.error} onRetry={state.reload} testId="finance-reversals-error" /> : null}

      <SectionCard
        title={t('Reversals (write-offs)', '冲销')}
        description={t(
          'Reversing a settlement appends negative purchase/performance entries, sets the order to REVERSED, freezes remaining dispatch and opens an anomaly; the original settlement/receipt is never edited. Reversal execution is separate from approval and needs its own step-up.',
          '冲销结算会追加负向采购/业绩分录、订单置为“已冲销”、冻结剩余出库并生成异常；原始结算/收款不被修改。执行与批准分离且各自需要再次认证。'
        )}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <select value={statusFilter} onChange={event => setStatusFilter(event.target.value)} aria-label={t('Reversal status', '冲销状态')} data-testid="finance-reversals-status" className="fo-input min-h-[38px] w-auto text-xs">
              <option value="">{t('All statuses', '全部状态')}</option>
              <option value="PENDING">{t('Pending approval', '待审批')}</option>
              <option value="APPROVED">{t('Approved · awaiting execution', '已批准待执行')}</option>
              <option value="EXECUTED">{t('Executed', '已执行')}</option>
              <option value="REJECTED">{t('Rejected', '已拒绝')}</option>
              <option value="CANCELLED">{t('Cancelled', '已取消')}</option>
            </select>
            {(can('finance.reconcile') || can('finance.reversal.approve')) && (
              <button type="button" className="fo-btn fo-btn-primary min-h-[38px] text-[11px]" data-testid="finance-reversal-request-open" onClick={() => setRequestOpen(true)}>
                <Plus className="h-3.5 w-3.5" aria-hidden="true" /> {t('Request reversal', '申请冲销')}
              </button>
            )}
            <button type="button" className="fo-btn min-h-[38px] text-[11px]" onClick={state.reload} data-testid="finance-reversals-refresh">
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" /> {t('Refresh', '刷新')}
            </button>
          </div>
        }
        testId="finance-reversals-list"
      >
        <InlineAlert tone="warning" className="mb-3">
          {t(
            'A settlement reversal only freezes un-dispatched goods. Goods already dispatched stay as facts and enter the anomaly queue. A receipt that is applied to an active settlement must first be un-applied by reversing that settlement.',
            '冲销结算仅冻结未出库货物；已出库事实保留并进入异常队列；已应用于生效结算的收款需先冲销结算解绑。'
          )}
        </InlineAlert>
        <DataTable
          columns={columns}
          rows={filtered}
          rowKey={reversal => reversal.id}
          caption={t('Reversal list', '冲销列表')}
          loading={state.loading && !state.data}
          loadingLabel={t('Loading reversals…', '正在加载冲销申请…')}
          empty={<EmptyState title={statusFilter ? t('No reversals match the filter.', '没有符合筛选条件的冲销。') : t('No reversal requests yet.', '暂无冲销申请。')} testId="finance-reversals-empty" />}
          testId="finance-reversals-table"
        />
      </SectionCard>

      {requestOpen && (
        <ReversalRequestDialog
          orderOptions={orderOptions}
          loadTargets={async orderId => {
            const ledger = await getOrderLedger(orderId);
            return {
              settlements: (ledger.settlements ?? [])
                .filter(settlement => settlement.status === 'ACTIVE')
                .map(settlement => ({
                  id: settlement.id,
                  label: `${t('Settlement', '结算')} #${settlement.settlementSeq} · ${usd(settlement.totalCoveredCents)} · ${fmtDate(settlement.settledAt)}`,
                })),
              receipts: (ledger.receipts ?? [])
                .filter(receipt => receipt.status === 'ACTIVE')
                .map(receipt => ({
                  id: receipt.id,
                  label: `${receipt.bankReference} · ${usd(receipt.amountCents)} · ${fmtDate(receipt.receivedAt)}`,
                })),
            };
          }}
          onClose={() => setRequestOpen(false)}
          onDone={() => {
            setRequestOpen(false);
            setNotice({ tone: 'success', message: t('Reversal request submitted for admin approval.', '冲销申请已提交管理员审批。') });
            state.reload();
          }}
        />
      )}
      {decision && (
        <ReversalDecisionDialog
          reversal={decision.reversal}
          decision={decision.decision}
          onClose={() => setDecision(null)}
          onDone={() => {
            setDecision(null);
            setNotice({ tone: 'success', message: t('Reversal decision recorded.', '冲销审批已记录。') });
            state.reload();
          }}
        />
      )}
      {execute && (
        <ReversalExecuteDialog
          reversal={execute}
          onClose={() => setExecute(null)}
          onDone={() => {
            setExecute(null);
            setNotice({ tone: 'success', message: t('Reversal executed; correcting entries appended and the order is frozen for review.', '冲销已执行；已追加更正分录，订单进入冻结待处理。') });
            state.reload();
          }}
        />
      )}
    </div>
  );
};

/* -------------------------------------------------------------------------- */
/* Reviews, anomalies, risk freezes                                           */
/* -------------------------------------------------------------------------- */

type RiskSubTab = 'anomalies' | 'freezes' | 'reviews';

const ReviewsPanel: React.FC<{
  can: (permission: string) => boolean;
  onOpenOrder: (orderId: string) => void;
}> = ({ can, onOpenOrder }) => {
  const { t } = useInternalLanguage();
  const canRead = can('finance.read');
  const state = useAsyncData(async () => {
    const safe = <T,>(promise: Promise<T>, fallback: T) => promise.catch(() => fallback);
    const [reviews, anomalies, freezes, recon] = await Promise.all([
      safe(listReviews({}), [] as FinanceReviewDto[]),
      safe(listAnomalies({}), [] as FinanceAnomalyDto[]),
      safe(listRiskFreezes({}), [] as RiskFreezeDto[]),
      canRead ? safe(getReconciliation({}), null as Awaited<ReturnType<typeof getReconciliation>> | null) : Promise.resolve(null),
    ]);
    return { reviews, anomalies, freezes, orderOptions: recon ? optionsFromRows(recon.rows) : [] };
  }, [canRead]);

  const [sub, setSub] = useState<RiskSubTab>('anomalies');
  const [notice, setNotice] = useState<Notice | null>(null);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [anomalyCreateOpen, setAnomalyCreateOpen] = useState(false);
  const [anomalyResolve, setAnomalyResolve] = useState<FinanceAnomalyDto | null>(null);
  const [freezeRelease, setFreezeRelease] = useState<RiskFreezeDto | null>(null);
  const [closeTarget, setCloseTarget] = useState<FinanceReviewDto | null>(null);
  const [closeNote, setCloseNote] = useState('');
  const [closeBusy, setCloseBusy] = useState(false);
  const [closeError, setCloseError] = useState('');
  const closeKey = useRef('');

  const reviews = state.data?.reviews ?? [];
  const anomalies = state.data?.anomalies ?? [];
  const freezes = state.data?.freezes ?? [];
  const orderOptions = state.data?.orderOptions ?? [];
  const openAnomalies = anomalies.filter(anomaly => anomaly.status === 'OPEN' || anomaly.status === 'INVESTIGATING');
  const activeFreezes = freezes.filter(freeze => freeze.status === 'ACTIVE');

  const openClose = (review: FinanceReviewDto) => {
    closeKey.current = makeIdempotencyKey('review-close');
    setCloseNote('');
    setCloseError('');
    setCloseTarget(review);
  };

  const submitClose = async () => {
    if (!closeTarget || closeBusy) return;
    setCloseBusy(true);
    setCloseError('');
    try {
      await closeReview(closeTarget.id, {
        outcome: 'CLOSED',
        ...(closeNote.trim() ? { note: closeNote.trim() } : {}),
        idempotencyKey: closeKey.current,
      });
      setCloseTarget(null);
      setNotice({ tone: 'success', message: t('Spot-check record closed.', '抽查记录已关闭。') });
      state.reload();
    } catch (caught) {
      setCloseError(financeErrorMessage(caught, t));
    } finally {
      setCloseBusy(false);
    }
  };

  const anomalyColumns: DataTableColumn<FinanceAnomalyDto>[] = [
    {
      key: 'order',
      header: t('Order', '订单'),
      render: anomaly => (
        <div>
          <button type="button" className="font-mono text-[11px] font-bold underline underline-offset-2" onClick={() => onOpenOrder(anomaly.orderId)} data-testid={`finance-anomaly-open-${anomaly.id}`}>
            {anomaly.orderNo || anomaly.orderId}
          </button>
          <div className="text-[11px] text-[var(--muted)]">{fmtDateTime(anomaly.detectedAt)}</div>
        </div>
      ),
    },
    {
      key: 'title',
      header: t('Anomaly', '异常'),
      render: anomaly => (
        <div>
          <div className="text-[11px] font-semibold">{anomaly.title}</div>
          <div className="text-[11px] text-[var(--muted)]">{anomaly.description}</div>
        </div>
      ),
    },
    { key: 'severity', header: t('Severity', '级别'), render: anomaly => <FinanceBadge kind="severity" value={anomaly.severity} /> },
    { key: 'source', header: t('Source', '来源'), render: anomaly => <FinanceBadge kind="anomalySource" value={anomaly.sourceType} /> },
    { key: 'status', header: t('Status', '状态'), render: anomaly => <FinanceBadge kind="anomaly" value={anomaly.status} /> },
    {
      key: 'actions',
      header: t('Actions', '操作'),
      render: anomaly => (
        <div className="flex flex-wrap gap-1.5">
          {(anomaly.status === 'OPEN' || anomaly.status === 'INVESTIGATING') && can('finance.review') && (
            <button type="button" className="fo-btn fo-btn-primary min-h-[34px] px-2.5 text-[11px]" data-testid={`finance-anomaly-resolve-${anomaly.id}`} onClick={() => setAnomalyResolve(anomaly)}>
              {t('Resolve', '处理')}
            </button>
          )}
          <button type="button" className="fo-btn min-h-[34px] px-2.5 text-[11px]" onClick={() => onOpenOrder(anomaly.orderId)}>
            {t('Detail', '详情')}
          </button>
        </div>
      ),
    },
  ];

  const freezeColumns: DataTableColumn<RiskFreezeDto>[] = [
    {
      key: 'order',
      header: t('Order', '订单'),
      render: freeze => (
        <div>
          <button type="button" className="font-mono text-[11px] font-bold underline underline-offset-2" onClick={() => onOpenOrder(freeze.orderId)}>
            {freeze.orderNo || freeze.orderId}
          </button>
          <div className="text-[11px] text-[var(--muted)]">{fmtDateTime(freeze.createdAt)} · {freeze.createdByLabel ?? '—'}</div>
        </div>
      ),
    },
    { key: 'type', header: t('Type', '类型'), render: freeze => <FinanceBadge kind="freezeType" value={freeze.freezeType} /> },
    { key: 'reason', header: t('Reason', '原因'), render: freeze => <span className="text-[11px]">{freeze.reason}</span> },
    { key: 'status', header: t('Status', '状态'), render: freeze => <FinanceBadge kind="freeze" value={freeze.status} /> },
    {
      key: 'actions',
      header: t('Actions', '操作'),
      render: freeze => (
        <div className="flex flex-wrap gap-1.5">
          {freeze.status === 'ACTIVE' && can('finance.review') && (
            <button type="button" className="fo-btn min-h-[34px] px-2.5 text-[11px]" data-testid={`finance-freeze-release-${freeze.id}`} onClick={() => setFreezeRelease(freeze)}>
              {t('Release freeze', '解除冻结')}
            </button>
          )}
          {freeze.releasedAt && <span className="text-[10px] text-[var(--muted)]">{t('released', '已解除')} {fmtDate(freeze.releasedAt)}</span>}
        </div>
      ),
    },
  ];

  const reviewColumns: DataTableColumn<FinanceReviewDto>[] = [
    {
      key: 'order',
      header: t('Order', '订单'),
      render: review => (
        <div>
          <button type="button" className="font-mono text-[11px] font-bold underline underline-offset-2" onClick={() => onOpenOrder(review.orderId)}>
            {review.orderNo || review.orderId}
          </button>
          <div className="text-[11px] text-[var(--muted)]">{review.checkedByLabel ?? '—'} · {fmtDateTime(review.checkedAt)}</div>
        </div>
      ),
    },
    {
      key: 'type',
      header: t('Review type', '抽查类型'),
      render: review => <span className="text-[11px]">{review.reviewType === 'POST_SETTLEMENT_SPOT_CHECK' ? t('Post-settlement spot check', '结清后抽查') : t('Anomaly follow-up', '异常跟进')}</span>,
    },
    { key: 'status', header: t('Status', '状态'), render: review => <FinanceBadge kind="review" value={review.status} /> },
    { key: 'findings', header: t('Findings', '发现'), render: review => <span className="text-[11px]">{review.findings || '—'}</span> },
    {
      key: 'actions',
      header: t('Actions', '操作'),
      render: review => (
        <div className="flex flex-wrap gap-1.5">
          {review.status !== 'CLOSED' && can('finance.review') && (
            <button type="button" className="fo-btn min-h-[34px] px-2.5 text-[11px]" data-testid={`finance-review-close-${review.id}`} onClick={() => openClose(review)}>
              {t('Close review', '关闭')}
            </button>
          )}
          {review.status === 'CLOSED' && review.closeNote && <span className="text-[10px] text-[var(--muted)]">{review.closeNote}</span>}
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-4" data-testid="finance-reviews-panel">
      {notice && (
        <InlineAlert tone={notice.tone} live="polite" dismissible onDismiss={() => setNotice(null)} testId="finance-reviews-notice">
          {notice.message}
        </InlineAlert>
      )}
      {state.error ? <PanelError error={state.error} onRetry={state.reload} testId="finance-reviews-error" /> : null}

      <SectionCard
        title={t('Reviews, anomalies & risk freezes', '抽查、异常与风险冻结')}
        description={t(
          'Spot checks never block normal dispatch; only an exception freezes un-dispatched goods. Already-dispatched goods stay as facts and enter the anomaly queue. Resolving an anomaly releases the linked freeze (unless another active freeze exists).',
          '抽查不作为发货前置；仅异常会冻结未出库货物；已出库事实保留并进入异常队列；解决异常释放关联冻结（如无其他生效冻结）。'
        )}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {can('finance.review') && (
              <>
                <button type="button" className="fo-btn min-h-[38px] text-[11px]" data-testid="finance-review-open" onClick={() => setReviewOpen(true)}>
                  <ClipboardCheck className="h-3.5 w-3.5" aria-hidden="true" /> {t('Record spot check', '登记抽查')}
                </button>
                <button type="button" className="fo-btn min-h-[38px] text-[11px]" data-testid="finance-anomaly-open-create" onClick={() => setAnomalyCreateOpen(true)}>
                  <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" /> {t('Record anomaly', '登记异常')}
                </button>
              </>
            )}
            <button type="button" className="fo-btn min-h-[38px] text-[11px]" onClick={state.reload} data-testid="finance-reviews-refresh">
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" /> {t('Refresh', '刷新')}
            </button>
          </div>
        }
        testId="finance-risk-panel"
      >
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <Tabs<RiskSubTab>
            tabs={[
              { key: 'anomalies', label: t('Anomalies', '异常'), count: openAnomalies.length, testId: 'finance-risk-tab-anomalies' },
              { key: 'freezes', label: t('Risk freezes', '风险冻结'), count: activeFreezes.length, testId: 'finance-risk-tab-freezes' },
              { key: 'reviews', label: t('Spot checks', '抽查记录'), testId: 'finance-risk-tab-reviews' },
            ]}
            active={sub}
            onChange={setSub}
            ariaLabel={t('Finance risk sections', '财务风险分区')}
            testId="finance-risk-tabs"
          />
        </div>
        {sub === 'anomalies' && (
          <TabPanel tabKey="anomalies" testId="finance-risk-panel-anomalies">
            <InlineAlert tone="warning" className="mb-3">
              {t(
                'Anomaly creation freezes remaining un-dispatched stock immediately. At most one open/investigating anomaly per order. Resolving requires a note and releases the linked freeze.',
                '创建异常会立即冻结未出库剩余库存；同一订单最多一个待处理/调查中的异常；解决异常需填写说明并释放关联冻结。'
              )}
            </InlineAlert>
            <DataTable
              columns={anomalyColumns}
              rows={anomalies}
              rowKey={anomaly => anomaly.id}
              caption={t('Anomaly queue', '异常队列')}
              loading={state.loading && !state.data}
              empty={<EmptyState title={t('No anomalies recorded.', '暂无异常记录。')} testId="finance-anomalies-empty" />}
              testId="finance-anomalies-table"
            />
          </TabPanel>
        )}
        {sub === 'freezes' && (
          <TabPanel tabKey="freezes" testId="finance-risk-panel-freezes">
            <InlineAlert tone="warning" className="mb-3">
              {t(
                'Freeze records are kept forever (released, never deleted). Release needs a reason; a linked unresolved anomaly rejects the release. Already-dispatched facts are never rolled back.',
                '冻结记录永久保留（仅标记解除，不删除）；解除需填写原因；关联异常未解决时会被拒绝；已出库事实不回滚。'
              )}
            </InlineAlert>
            <DataTable
              columns={freezeColumns}
              rows={freezes}
              rowKey={freeze => freeze.id}
              caption={t('Risk freeze list', '风险冻结列表')}
              loading={state.loading && !state.data}
              empty={<EmptyState title={t('No risk freezes recorded.', '暂无风险冻结记录。')} testId="finance-freezes-empty" />}
              testId="finance-freezes-table"
            />
          </TabPanel>
        )}
        {sub === 'reviews' && (
          <TabPanel tabKey="reviews" testId="finance-risk-panel-reviews">
            <InlineAlert tone="info" className="mb-3">
              {t(
                'Spot checks can be recorded at any time and do not block normal orders. Outcome PASSED / OPEN does not freeze anything; EXCEPTION_FOUND opens an anomaly and freezes remaining dispatch.',
                '抽查可随时登记，不阻断正常订单；PASSED/OPEN 不会冻结；EXCEPTION_FOUND 会创建异常并冻结剩余出库。'
              )}
            </InlineAlert>
            <DataTable
              columns={reviewColumns}
              rows={reviews}
              rowKey={review => review.id}
              caption={t('Finance spot-check records', '财务抽查记录')}
              loading={state.loading && !state.data}
              empty={<EmptyState title={t('No spot checks recorded.', '暂无抽查记录。')} testId="finance-reviews-empty" />}
              testId="finance-reviews-table"
            />
          </TabPanel>
        )}
      </SectionCard>

      {reviewOpen && (
        <ReviewCreateDialog
          orderOptions={orderOptions}
          onClose={() => setReviewOpen(false)}
          onDone={() => {
            setReviewOpen(false);
            setNotice({ tone: 'success', message: t('Spot check recorded.', '抽查已登记。') });
            state.reload();
          }}
        />
      )}
      {anomalyCreateOpen && (
        <AnomalyCreateDialog
          orderOptions={orderOptions}
          onClose={() => setAnomalyCreateOpen(false)}
          onDone={() => {
            setAnomalyCreateOpen(false);
            setNotice({ tone: 'success', message: t('Anomaly recorded; remaining dispatch frozen.', '异常已登记；剩余出库已冻结。') });
            state.reload();
          }}
        />
      )}
      {anomalyResolve && (
        <AnomalyResolveDialog
          anomaly={anomalyResolve}
          onClose={() => setAnomalyResolve(null)}
          onDone={() => {
            setAnomalyResolve(null);
            setNotice({ tone: 'success', message: t('Anomaly resolved; linked risk freeze released.', '异常已处理；关联风险冻结已释放。') });
            state.reload();
          }}
        />
      )}
      {freezeRelease && (
        <FreezeReleaseDialog
          freeze={freezeRelease}
          onClose={() => setFreezeRelease(null)}
          onDone={() => {
            setFreezeRelease(null);
            setNotice({ tone: 'success', message: t('Risk freeze released.', '风险冻结已解除。') });
            state.reload();
          }}
        />
      )}
      {closeTarget && (
        <ConfirmDialog
          open
          title={t('Close spot-check record', '关闭抽查记录')}
          description={t('Closing keeps the findings and marks the record closed. It does not change anomaly or risk state.', '关闭后保留发现内容并标记为已关闭，不改变异常或风险状态。')}
          confirmLabel={t('Close review', '关闭抽查')}
          busy={closeBusy}
          error={closeError}
          onCancel={() => {
            if (!closeBusy) setCloseTarget(null);
          }}
          onConfirm={() => void submitClose()}
          testId="finance-review-close-dialog"
        >
          <FormField id="review-close-note" label={t('Close note (optional)', '关闭备注（可选）')}>
            <textarea
              id="review-close-note"
              value={closeNote}
              onChange={event => setCloseNote(event.target.value)}
              rows={2}
              maxLength={500}
              className={inputClass}
              data-testid="finance-review-close-note"
            />
          </FormField>
        </ConfirmDialog>
      )}
    </div>
  );
};

/* -------------------------------------------------------------------------- */
/* Offline purchases                                                          */
/* -------------------------------------------------------------------------- */

const OfflinePurchasesPanel: React.FC<{
  can: (permission: string) => boolean;
  scope: V1FinanceScope;
}> = ({ can, scope }) => {
  const { t } = useInternalLanguage();
  const state = useAsyncData(async () => {
    const safe = <T,>(promise: Promise<T>, fallback: T) => promise.catch(() => fallback);
    const [purchases, companies, salesUsers] = await Promise.all([
      listOfflinePurchases({}).catch(() => null as OfflinePurchaseDto[] | null),
      safe(listCompanyOptions(), [] as CompanyOptionDto[]),
      safe(listSalesUserOptions(), [] as SalesUserOptionDto[]),
    ]);
    // A request-only salesperson may not hold finance.read / approve, which
    // the list endpoint requires; still allow submitting a new request.
    if (purchases === null && !can('offline_purchase.request')) throw new Error('Offline purchase list failed.');
    return { purchases: purchases ?? [], listFailed: purchases === null, companies, salesUsers };
  }, [can]);

  const [statusFilter, setStatusFilter] = useState('');
  const [notice, setNotice] = useState<Notice | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [decision, setDecision] = useState<{ purchase: OfflinePurchaseDto; decision: 'APPROVE' | 'REJECT' } | null>(null);
  const [decisionNote, setDecisionNote] = useState('');
  const [decisionBusy, setDecisionBusy] = useState(false);
  const [decisionError, setDecisionError] = useState('');
  const decisionKey = useRef('');

  // Request form state
  const [companyId, setCompanyId] = useState('');
  const [salesUserId, setSalesUserId] = useState('');
  const [purchaseDate, setPurchaseDate] = useState(todayInput());
  const [amount, setAmount] = useState('');
  const [invoiceNo, setInvoiceNo] = useState('');
  const [description, setDescription] = useState('');
  const [voucher, setVoucher] = useState<AttachmentRefDto | null>(null);
  const [formBusy, setFormBusy] = useState(false);
  const [formError, setFormError] = useState('');
  const formKey = useRef('');

  const purchases = state.data?.purchases ?? [];
  const companies = state.data?.companies ?? [];
  const salesUsers = state.data?.salesUsers ?? [];
  const filtered = statusFilter ? purchases.filter(purchase => purchase.status === statusFilter) : purchases;

  const openForm = () => {
    formKey.current = makeIdempotencyKey('offline-purchase');
    setCompanyId('');
    setSalesUserId('');
    setPurchaseDate(todayInput());
    setAmount('');
    setInvoiceNo('');
    setDescription('');
    setVoucher(null);
    setFormError('');
    setFormOpen(true);
  };

  const submitForm = async () => {
    if (formBusy) return;
    const cents = parseUsdToCents(amount);
    if (!companyId.trim()) {
      setFormError(t('Select or enter the customer company.', '请选择或填写客户企业。'));
      return;
    }
    if (cents === null) {
      setFormError(t('Enter a valid purchase amount greater than zero.', '请输入大于 0 的有效采购金额。'));
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(purchaseDate)) {
      setFormError(t('Enter a valid purchase date.', '请填写有效的采购日期。'));
      return;
    }
    if (purchaseDate > todayInput()) {
      setFormError(t('The purchase date cannot be later than today (UTC).', '采购日期不能晚于今天（UTC）。'));
      return;
    }
    if (!invoiceNo.trim()) {
      setFormError(t('Enter the unique invoice/source number.', '请填写唯一发票/来源号。'));
      return;
    }
    if (!voucher) {
      setFormError(t('Upload the purchase voucher.', '请上传采购凭证。'));
      return;
    }
    setFormBusy(true);
    setFormError('');
    try {
      await createOfflinePurchase(
        {
          companyId: companyId.trim(),
          purchaseDate,
          amountCents: cents,
          invoiceNo: invoiceNo.trim(),
          ...(description.trim() ? { description: description.trim() } : {}),
          ...(salesUserId ? { salesUserId } : {}),
          voucher,
          idempotencyKey: formKey.current,
        },
        scope
      );
      setFormOpen(false);
      setNotice({
        tone: 'success',
        message: t(
          'Offline purchase submitted. A manager different from the requester must approve it; approval writes purchase and performance ledgers.',
          '线下采购申请已提交；需由非申请人的经理审批，批准后写入采购与业绩台账。'
        ),
      });
      state.reload();
    } catch (caught) {
      setFormError(financeErrorMessage(caught, t));
    } finally {
      setFormBusy(false);
    }
  };

  const openDecision = (purchase: OfflinePurchaseDto, next: 'APPROVE' | 'REJECT') => {
    decisionKey.current = makeIdempotencyKey('offline-decision');
    setDecisionNote('');
    setDecisionError('');
    setDecision({ purchase, decision: next });
  };

  const submitDecision = async () => {
    if (!decision || decisionBusy) return;
    if (decision.decision === 'REJECT' && !decisionNote.trim()) {
      setDecisionError(t('A note is required when rejecting.', '拒绝时必须填写原因。'));
      return;
    }
    setDecisionBusy(true);
    setDecisionError('');
    try {
      await decideOfflinePurchase(decision.purchase.id, decision.decision, decisionNote.trim() || undefined, decisionKey.current);
      setDecision(null);
      setNotice({ tone: 'success', message: t('Offline purchase decision recorded.', '线下采购审批已记录。') });
      state.reload();
    } catch (caught) {
      setDecisionError(financeErrorMessage(caught, t));
    } finally {
      setDecisionBusy(false);
    }
  };

  const columns: DataTableColumn<OfflinePurchaseDto>[] = [
    {
      key: 'customer',
      header: t('Customer', '客户'),
      render: purchase => (
        <div>
          <div className="text-[11px] font-bold">{purchase.companyName ?? purchase.companyId}</div>
          <div className="text-[11px] text-[var(--muted)]">{t('Salesperson', '业务员')}: {purchase.salesUserName ?? '—'}</div>
        </div>
      ),
    },
    { key: 'date', header: t('Purchase date', '采购日期'), render: purchase => <span className="text-[11px]">{fmtDate(purchase.purchaseDate)}</span> },
    { key: 'amount', header: t('Amount', '金额'), align: 'right', render: purchase => <span className="font-bold tabular-nums">{usd(purchase.amountCents)}</span> },
    {
      key: 'invoice',
      header: t('Invoice / source', '发票 / 来源号'),
      render: purchase => (
        <div>
          <div className="font-mono text-[11px]">{purchase.invoiceNo}</div>
          {purchase.description && <div className="text-[11px] text-[var(--muted)]">{purchase.description}</div>}
        </div>
      ),
    },
    { key: 'status', header: t('Status', '状态'), render: purchase => <FinanceBadge kind="offline" value={purchase.status} /> },
    {
      key: 'requested',
      header: t('Requested', '申请'),
      render: purchase => (
        <span className="text-[11px] text-[var(--muted)]">
          {purchase.requestedByLabel ?? '—'} · {fmtDate(purchase.requestedAt)}
        </span>
      ),
    },
    {
      key: 'actions',
      header: t('Actions', '操作'),
      render: purchase => (
        <div className="flex flex-wrap gap-1.5">
          {purchase.status === 'PENDING' && can('offline_purchase.approve') && (
            <>
              <button type="button" className="fo-btn fo-btn-primary min-h-[34px] px-2.5 text-[11px]" data-testid={`finance-offline-approve-${purchase.id}`} onClick={() => openDecision(purchase, 'APPROVE')}>
                {t('Approve', '批准')}
              </button>
              <button type="button" className="fo-btn min-h-[34px] px-2.5 text-[11px]" data-testid={`finance-offline-reject-${purchase.id}`} onClick={() => openDecision(purchase, 'REJECT')}>
                {t('Reject', '拒绝')}
              </button>
            </>
          )}
          {purchase.voucher && (
            <DownloadButton compact label={t('Voucher', '凭证')} onClick={() => downloadOfflinePurchaseVoucher(purchase.id)} testId={`finance-offline-voucher-${purchase.id}`} />
          )}
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-4" data-testid="finance-offline-panel">
      {notice && (
        <InlineAlert tone={notice.tone} live="polite" dismissible onDismiss={() => setNotice(null)} testId="finance-offline-notice">
          {notice.message}
        </InlineAlert>
      )}
      {state.error ? <PanelError error={state.error} onRetry={state.reload} testId="finance-offline-error" /> : null}
      {state.data?.listFailed && (
        <InlineAlert tone="info" testId="finance-offline-list-limited">
          {t(
            'Listing offline purchases requires finance.read or offline_purchase.approve. You can still submit a new offline purchase request below; approval by another manager will record it.',
            '查看线下采购列表需要 finance.read 或 offline_purchase.approve 权限；你仍可在下方提交新的线下采购申请，由其他经理审批入账。'
          )}
        </InlineAlert>
      )}

      <SectionCard
        title={t('Offline purchase approvals', '线下采购审批')}
        description={t(
          'Offline purchases are credited to the current owner salesperson, never create platform orders/receipts/settlements, and are deduplicated by (customer, invoice no) and voucher checksum. The requester cannot approve their own request.',
          '线下采购计入当前归属业务员，不产生平台订单/收款/结算；按（客户、发票号）与凭证校验值去重；申请人不能自批。'
        )}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <select value={statusFilter} onChange={event => setStatusFilter(event.target.value)} aria-label={t('Offline purchase status', '线下采购状态')} data-testid="finance-offline-status" className="fo-input min-h-[38px] w-auto text-xs">
              <option value="">{t('All statuses', '全部状态')}</option>
              <option value="PENDING">{t('Pending approval', '待审批')}</option>
              <option value="APPROVED">{t('Approved', '已批准')}</option>
              <option value="REJECTED">{t('Rejected', '已拒绝')}</option>
              <option value="CANCELLED">{t('Cancelled', '已取消')}</option>
            </select>
            {can('offline_purchase.request') && (
              <button type="button" className="fo-btn fo-btn-primary min-h-[38px] text-[11px]" data-testid="finance-offline-request-open" onClick={openForm}>
                <Plus className="h-3.5 w-3.5" aria-hidden="true" /> {t('Request offline purchase', '申请线下采购')}
              </button>
            )}
            <button type="button" className="fo-btn min-h-[38px] text-[11px]" onClick={state.reload} data-testid="finance-offline-refresh">
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" /> {t('Refresh', '刷新')}
            </button>
          </div>
        }
        testId="finance-offline-list"
      >
        <InlineAlert tone="info" className="mb-3">
          {t(
            'Approval writes purchase_ledger (OFFLINE_PURCHASE, +amount) and sales_performance_ledger (+amount, attributed salesperson) plus tier recalculation in one transaction. It does not create any order, receipt, settlement or stock movement.',
            '批准将在同一事务写入采购台账（OFFLINE_PURCHASE +amount）、业绩台账（归属业务员 +amount）并重算等级；不会生成订单、收款、结算或库存变动。'
          )}
        </InlineAlert>
        <DataTable
          columns={columns}
          rows={filtered}
          rowKey={purchase => purchase.id}
          caption={t('Offline purchase list', '线下采购列表')}
          loading={state.loading && !state.data}
          loadingLabel={t('Loading offline purchases…', '正在加载线下采购…')}
          empty={<EmptyState title={statusFilter ? t('No offline purchases match the filter.', '没有符合筛选条件的线下采购。') : t('No offline purchases yet.', '暂无线下采购申请。')} testId="finance-offline-empty" />}
          testId="finance-offline-table"
        />
      </SectionCard>

      {formOpen && (
        <div className="fixed inset-0 z-[100] flex items-end justify-center bg-black/40 sm:items-center sm:p-4" role="dialog" aria-modal="true" aria-label={t('Request offline purchase', '申请线下采购')}>
          <div className="relative z-10 flex max-h-[94dvh] w-full max-w-2xl flex-col overflow-hidden rounded-t-2xl bg-white shadow-2xl sm:rounded-2xl">
            <div className="flex items-center justify-between border-b border-[var(--line)] px-4 py-3">
              <div>
                <h2 className="text-sm font-extrabold">{t('Request offline purchase', '申请线下采购')}</h2>
                <p className="mt-0.5 text-[11px] text-[var(--muted)]">
                  {t('Approval by a different manager credits the current owner salesperson and the customer purchase ledger.', '需由其他经理审批；批准后计入当前归属业务员与客户采购台账。')}
                </p>
              </div>
              <button type="button" className="fo-btn min-h-[36px] text-xs" onClick={() => setFormOpen(false)} disabled={formBusy}>
                {t('Close', '关闭')}
              </button>
            </div>
            <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-4">
              <div className="grid gap-3 sm:grid-cols-2">
                <FormField id="offline-company" label={t('Customer company', '客户企业')} required hint={companies.length ? undefined : t('No company list available; enter the company ID from the customer record.', '无法加载企业列表；请填写客户档案中的企业 ID。')}>
                  {companies.length > 0 ? (
                    <select id="offline-company" value={companyId} onChange={event => setCompanyId(event.target.value)} className={inputClass} data-testid="finance-offline-company">
                      <option value="">{t('Select company…', '请选择企业…')}</option>
                      {companies.map(company => (
                        <option key={company.id} value={company.id}>
                          {company.name}{company.code ? ` (${company.code})` : ''}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input id="offline-company" value={companyId} onChange={event => setCompanyId(event.target.value)} className={inputClass} data-testid="finance-offline-company" placeholder="company UUID" />
                  )}
                </FormField>
                {salesUsers.length > 0 && (
                  <FormField id="offline-sales" label={t('Attributed salesperson (optional)', '归属业务员（可选）')} hint={t('Defaults to the current owner of the customer.', '默认取客户当前归属业务员。')}>
                    <select id="offline-sales" value={salesUserId} onChange={event => setSalesUserId(event.target.value)} className={inputClass} data-testid="finance-offline-sales">
                      <option value="">{t('Current owner (default)', '当前归属（默认）')}</option>
                      {salesUsers.map(user => (
                        <option key={user.id} value={user.id}>
                          {user.name}{user.username ? ` · ${user.username}` : ''}
                        </option>
                      ))}
                    </select>
                  </FormField>
                )}
                <FormField id="offline-date" label={t('Purchase date', '采购日期')} required>
                  <input id="offline-date" type="date" value={purchaseDate} onChange={event => setPurchaseDate(event.target.value)} className={inputClass} data-testid="finance-offline-date" />
                </FormField>
                <FormField id="offline-amount" label={t('Amount (USD)', '金额（USD）')} required>
                  <input id="offline-amount" type="text" inputMode="decimal" value={amount} onChange={event => setAmount(event.target.value)} placeholder="0.00" className={inputClass} data-testid="finance-offline-amount" />
                </FormField>
                <FormField id="offline-invoice" label={t('Invoice / source number', '发票号 / 来源号')} required hint={t('Unique per customer; duplicates are rejected.', '同一客户内唯一；重复会被拒绝。')}>
                  <input id="offline-invoice" value={invoiceNo} onChange={event => setInvoiceNo(event.target.value)} maxLength={80} className={inputClass} data-testid="finance-offline-invoice" />
                </FormField>
                <FormField id="offline-desc" label={t('Description (optional)', '说明（可选）')}>
                  <input id="offline-desc" value={description} onChange={event => setDescription(event.target.value)} maxLength={500} className={inputClass} data-testid="finance-offline-desc" />
                </FormField>
              </div>
              <VoucherField
                id="offline-voucher"
                label={t('Purchase voucher', '采购凭证')}
                hint={t('Duplicate voucher checksums are rejected across offline purchases.', '相同凭证校验值会在线下采购间去重。')}
                value={voucher}
                onChange={setVoucher}
                upload={file => uploadPrivateAttachment(file, 'offline_purchase_voucher')}
                testId="finance-offline-voucher"
              />
              {formError && (
                <InlineAlert tone="danger" live="assertive" testId="finance-offline-form-error">
                  {formError}
                </InlineAlert>
              )}
            </div>
            <div className="flex items-center justify-end gap-2 border-t border-[var(--line)] bg-[var(--subtle-bg)]/50 px-4 py-3">
              <button type="button" className="fo-btn min-h-[42px]" onClick={() => setFormOpen(false)} disabled={formBusy}>
                {t('Cancel', '取消')}
              </button>
              <button type="button" className="fo-btn fo-btn-primary min-h-[42px] inline-flex items-center gap-1.5" onClick={() => void submitForm()} disabled={formBusy} data-testid="finance-offline-submit">
                {formBusy && <RefreshCw className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />}
                {t('Submit offline purchase', '提交线下采购')}
              </button>
            </div>
          </div>
        </div>
      )}

      {decision && (
        <ConfirmDialog
          open
          title={decision.decision === 'REJECT' ? t('Reject offline purchase', '拒绝线下采购') : t('Approve offline purchase', '批准线下采购')}
          description={
            <>
              {decision.purchase.companyName ?? decision.purchase.companyId} · {decision.purchase.invoiceNo} · {usd(decision.purchase.amountCents)}
            </>
          }
          confirmLabel={decision.decision === 'REJECT' ? t('Reject purchase', '拒绝') : t('Approve purchase', '批准')}
          tone={decision.decision === 'REJECT' ? 'danger' : 'default'}
          busy={decisionBusy}
          error={decisionError}
          onCancel={() => {
            if (!decisionBusy) setDecision(null);
          }}
          onConfirm={() => void submitDecision()}
          testId="finance-offline-decision-dialog"
        >
          <div className="space-y-2">
            <InlineAlert tone={decision.decision === 'REJECT' ? 'warning' : 'info'}>
              {decision.decision === 'REJECT'
                ? t('A note is required. Rejecting writes nothing to the ledgers; the requester can submit a corrected request.', '拒绝必须填写原因；不会写入台账；申请人可修正后重新提交。')
                : t(
                    'Approval credits the original/attributed salesperson and customer purchase ledger, recalculates tier, and sends notification. It cannot be approved by the requester.',
                    '批准将计入归属业务员与客户采购台账并重算等级、发送通知；申请人不能自批。'
                  )}
            </InlineAlert>
            <FormField id="offline-decision-note" label={t('Decision note', '审批备注')} required={decision.decision === 'REJECT'}>
              <textarea
                id="offline-decision-note"
                value={decisionNote}
                onChange={event => setDecisionNote(event.target.value)}
                rows={2}
                maxLength={1000}
                className={inputClass}
                data-testid="finance-offline-decision-note"
              />
            </FormField>
          </div>
        </ConfirmDialog>
      )}
    </div>
  );
};

/* -------------------------------------------------------------------------- */
/* Reconciliation (ledger)                                                    */
/* -------------------------------------------------------------------------- */

const LedgerPanel: React.FC<{
  can: (permission: string) => boolean;
  onOpenOrder: (orderId: string) => void;
}> = ({ onOpenOrder }) => {
  const { t } = useInternalLanguage();
  const state = useAsyncData(async () => getReconciliation({}), []);
  const [search, setSearch] = useState('');
  const [stateFilter, setStateFilter] = useState('');
  const rows = state.data?.rows ?? [];
  const totals: ReconciliationTotalsDto | undefined = state.data?.totals;

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    return rows.filter(row => {
      if (stateFilter && row.financialState !== stateFilter) return false;
      if (!term) return true;
      return (
        row.orderNo.toLowerCase().includes(term) ||
        (row.customerName ?? '').toLowerCase().includes(term) ||
        (row.companyName ?? '').toLowerCase().includes(term)
      );
    });
  }, [rows, search, stateFilter]);

  return (
    <div className="space-y-4" data-testid="finance-ledger-panel">
      {state.error ? <PanelError error={state.error} onRetry={state.reload} testId="finance-ledger-error" /> : null}
      <SectionCard
        title={t('Reconciliation by order', '逐单对账')}
        description={t(
          'Receivable vs effective goods cash, approved unapplied fees, outstanding balance, pending overpayment, refunds and reversals. Confirmed order value is not accounting revenue; receipts/refunds follow actual dates and performance follows settlement/refund posting periods.',
          '按订单核对：应收、有效货款到账、已批未应用手续费、未结清、待退超付、已退款与冲销。确认订单额不等于会计收入；实收/退款按实际日期，业绩按核销/退款入账期。'
        )}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted)]" aria-hidden="true" />
              <input
                type="search"
                value={search}
                onChange={event => setSearch(event.target.value)}
                placeholder={t('Search order or customer', '搜索订单号/客户')}
                aria-label={t('Search reconciliation', '搜索对账')}
                data-testid="finance-ledger-search"
                className="fo-input min-h-[38px] !pl-8 text-xs"
              />
            </div>
            <select value={stateFilter} onChange={event => setStateFilter(event.target.value)} aria-label={t('Financial state', '财务状态')} data-testid="finance-ledger-state" className="fo-input min-h-[38px] w-auto text-xs">
              <option value="">{t('All financial states', '全部财务状态')}</option>
              {['UNPAID', 'PARTIALLY_PAID', 'PAID_PENDING_RECONCILE', 'SETTLED', 'OVERPAID_PENDING_REFUND', 'REFUND_PENDING', 'PARTIALLY_REFUNDED', 'FULLY_REFUNDED', 'REVERSED'].map(value => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
            <button type="button" className="fo-btn min-h-[38px] text-[11px]" onClick={state.reload} data-testid="finance-ledger-refresh">
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" /> {t('Refresh', '刷新')}
            </button>
          </div>
        }
        testId="finance-ledger"
      >
        {totals && (
          <div className="mb-3">
            <SummaryGrid
              columns={4}
              testId="finance-ledger-totals"
              items={[
                { label: t('Orders', '订单数'), value: totals.orderCount ?? rows.length },
                { label: t('Receivable total', '应收合计'), value: usd(totals.orderTotalCents ?? 0) },
                { label: t('Goods cash total', '货款到账合计'), value: usd(totals.effectiveGoodsCashCents ?? 0) },
                { label: t('Outstanding total', '未结清合计'), value: usd(totals.outstandingCents ?? 0), tone: (totals.outstandingCents ?? 0) > 0 ? 'warning' : 'default' },
              ]}
            />
          </div>
        )}
        {state.loading && !state.data ? (
          <LoadingState variant="table" label={t('Loading reconciliation…', '正在加载对账数据…')} testId="finance-ledger-loading" />
        ) : filtered.length === 0 ? (
          <EmptyBlock testId="finance-ledger-empty">
            {search || stateFilter ? t('No orders match the current filters.', '没有符合筛选条件的订单。') : t('No reconciliation rows yet.', '暂无对账数据。')}
          </EmptyBlock>
        ) : (
          <div className="overflow-x-auto">
            <table className="fo-table w-full min-w-[1080px] text-xs" data-testid="finance-ledger-table">
              <thead>
                <tr>
                  <th>{t('Order / customer', '订单 / 客户')}</th>
                  <th className="text-right">{t('Receivable', '应收')}</th>
                  <th className="text-right">{t('Goods cash', '货款到账')}</th>
                  <th className="text-right">{t('Approved fees', '已批手续费')}</th>
                  <th className="text-right">{t('Coverage', '覆盖')}</th>
                  <th className="text-right">{t('Outstanding', '未结清')}</th>
                  <th className="text-right">{t('Overpay', '超付')}</th>
                  <th className="text-right">{t('Refunded', '已退款')}</th>
                  <th>{t('State', '状态')}</th>
                  <th>{t('Risk', '风险')}</th>
                  <th>{t('Settlement', '结算')}</th>
                  <th>{t('Actions', '操作')}</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map(row => (
                  <tr key={row.orderId} data-testid={`finance-ledger-row-${row.orderId}`}>
                    <td>
                      <button type="button" className="font-mono text-[11px] font-bold underline underline-offset-2" onClick={() => onOpenOrder(row.orderId)} data-testid={`finance-ledger-open-${row.orderId}`}>
                        {row.orderNo}
                      </button>
                      <div className="text-[11px] text-[var(--muted)]">{row.customerName ?? row.companyName ?? '—'}</div>
                    </td>
                    <td className="text-right tabular-nums">{usd(row.orderTotalCents)}</td>
                    <td className="text-right tabular-nums">{usd(row.effectiveGoodsCashCents)}</td>
                    <td className="text-right tabular-nums">{usd(row.approvedUnappliedFeeCents)}</td>
                    <td className="text-right tabular-nums">{usd(row.coverageCents)}</td>
                    <td className={`text-right tabular-nums ${row.outstandingCents > 0 ? 'font-bold text-amber-800' : ''}`}>{usd(row.outstandingCents)}</td>
                    <td className={`text-right tabular-nums ${row.pendingOverpaymentCents > 0 ? 'font-bold text-amber-800' : ''}`}>{usd(row.pendingOverpaymentCents)}</td>
                    <td className="text-right tabular-nums">{usd(row.refundedCents)}</td>
                    <td><FinanceBadge kind="financial" value={row.financialState} /></td>
                    <td><FinanceBadge kind="risk" value={row.riskState} /></td>
                    <td>
                      {row.settlementStatus === 'ACTIVE' || row.activeSettlementId ? (
                        <span className="text-[11px] font-semibold text-emerald-800">
                          {row.settlementSeq ? `#${row.settlementSeq}` : t('Active', '生效中')}
                        </span>
                      ) : row.settlementStatus === 'REVERSED' ? (
                        <span className="text-[11px] font-semibold text-rose-700">{t('Reversed', '已冲销')}</span>
                      ) : (
                        <span className="text-[11px] text-[var(--muted)]">—</span>
                      )}
                    </td>
                    <td>
                      <button type="button" className="fo-btn min-h-[34px] px-2.5 text-[11px]" onClick={() => onOpenOrder(row.orderId)}>
                        {t('Trace', '追溯')}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </SectionCard>
    </div>
  );
};

/* -------------------------------------------------------------------------- */
/* Exports                                                                    */
/* -------------------------------------------------------------------------- */

const ExportsPanel: React.FC<{ can: (permission: string) => boolean }> = ({ can }) => {
  const { t } = useInternalLanguage();
  const state = useAsyncData(async () => {
    const [exports, recon] = await Promise.all([
      listFinanceExports().catch(() => null as FinanceExportDto[] | null),
      can('finance.read') ? getReconciliation({}).catch(() => null) : Promise.resolve(null),
    ]);
    return {
      exports: exports ?? [],
      listFailed: exports === null,
      companies: recon
        ? [...new Map(recon.rows.filter(row => row.companyId).map(row => [row.companyId!, { id: row.companyId!, name: row.customerName ?? row.companyName ?? row.orderNo }])).values()]
        : [],
    };
  }, []);

  const [reportType, setReportType] = useState<'FINANCE_DETAIL' | 'FINANCE_RECONCILIATION'>('FINANCE_RECONCILIATION');
  const [format, setFormat] = useState<'CSV' | 'XLSX'>('CSV');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [companyId, setCompanyId] = useState('');
  const [notice, setNotice] = useState<Notice | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const keyRef = useRef(makeIdempotencyKey('finance-export'));

  const exports = state.data?.exports ?? [];
  const companies = state.data?.companies ?? [];
  const canExport = can('finance.export');

  // P23 runtime fix: the backend derives a deterministic fileName
  // (`finance-<report>-<id8>.<csv|xlsx>`) from report_type/format/id instead of
  // mutating params during completion (the runtime role may not UPDATE
  // report_exports.params). Legacy rows keep params.fileName. Mirror the same
  // fallback so the UI never shows an empty name.
  const exportFileName = (item: FinanceExportDto): string =>
    item.fileName?.trim() ||
    `finance-${String(item.reportType).toLowerCase().replace(/_/g, '-')}-${item.id.slice(0, 8)}.${item.format === 'CSV' ? 'csv' : 'xlsx'}`;
  const exportExpired = (item: FinanceExportDto): boolean => {
    if (item.status === 'expired') return true;
    if (item.status !== 'completed' || !item.expiresAt) return false;
    const at = Date.parse(item.expiresAt);
    return Number.isFinite(at) && at <= Date.now();
  };
  const downloadExport = async (item: FinanceExportDto): Promise<void> => {
    try {
      await downloadFinanceExport(item.id, item.downloadPath);
    } catch (caught) {
      // Expired / scope-changed exports need a fresh list (status/expiry) so the
      // row stops offering a download; the error itself is shown by the button.
      const info = financeErrorInfo(caught);
      if (info.code === 'export_expired' || info.code === 'export_scope_changed' || info.code === 'export_not_ready') {
        state.reload();
      }
      throw caught;
    }
  };

  const submit = async () => {
    if (busy || !canExport) return;
    if (from && to && from > to) {
      setError(t('The start date must not be after the end date.', '开始日期不能晚于结束日期。'));
      return;
    }
    setBusy(true);
    setError('');
    try {
      const filters: Record<string, unknown> = {};
      if (from) filters.from = from;
      if (to) filters.to = to;
      if (companyId) filters.companyId = companyId;
      const result = await createFinanceExport({
        reportType,
        format,
        ...(Object.keys(filters).length ? { filters } : {}),
        idempotencyKey: keyRef.current,
      });
      keyRef.current = makeIdempotencyKey('finance-export');
      const createdName = exportFileName(result);
      setNotice({
        tone: 'success',
        message: t(
          `Export ${result.status} · ${result.rowCount ?? 0} rows · ${createdName}. Download from the list below before it expires.`,
          `导出任务${result.status === 'completed' ? '已完成' : '已创建'} · ${result.rowCount ?? 0} 行 · ${createdName}；请在过期前从下方列表下载。`
        ),
      });
      state.reload();
    } catch (caught) {
      setError(financeErrorMessage(caught, t));
    } finally {
      setBusy(false);
    }
  };

  const columns: DataTableColumn<FinanceExportDto>[] = [
    {
      key: 'created',
      header: t('Created', '创建时间'),
      render: item => (
        <div>
          <div className="text-[11px] font-semibold">{fmtDateTime(item.createdAt)}</div>
          <div className="font-mono text-[10px] text-[var(--muted)]">{item.id.slice(0, 8)}…</div>
        </div>
      ),
    },
    {
      key: 'report',
      header: t('Report', '报表'),
      render: item => (
        <div>
          <div className="text-[11px] font-bold">
            {item.reportType === 'FINANCE_DETAIL' ? t('Finance detail', '财务明细') : item.reportType === 'FINANCE_RECONCILIATION' ? t('Finance reconciliation', '财务对账') : item.reportType}
          </div>
          <div className="text-[10px] text-[var(--muted)]">
            {item.format} · {item.scope ?? '—'}
          </div>
        </div>
      ),
    },
    {
      key: 'file',
      header: t('File', '文件'),
      render: item => (
        <div>
          <div className="break-all font-mono text-[10px] text-[var(--ink)]" data-testid={`finance-export-file-${item.id}`}>
            {exportFileName(item)}
          </div>
          <div className="text-[10px] text-[var(--muted)]">{item.format === 'CSV' ? 'CSV' : 'XLSX'}</div>
        </div>
      ),
    },
    {
      key: 'status',
      header: t('Status', '状态'),
      render: item =>
        exportExpired(item) ? <FinanceBadge kind="export" value="expired" /> : <FinanceBadge kind="export" value={item.status} />,
    },
    {
      key: 'rows',
      header: t('Rows / size', '行数 / 大小'),
      align: 'right',
      render: item => (
        <span className="text-[11px] tabular-nums">
          {typeof item.rowCount === 'number' ? item.rowCount : '—'}
          {typeof item.byteSize === 'number' ? ` · ${(item.byteSize / 1024).toFixed(1)} KB` : ''}
        </span>
      ),
    },
    { key: 'expires', header: t('Expires', '过期时间'), render: item => <span className="text-[11px] text-[var(--muted)]">{fmtDateTime(item.expiresAt)}</span> },
    {
      key: 'actions',
      header: t('Actions', '操作'),
      render: item => (
        <div className="flex flex-wrap items-center gap-1.5">
          {exportExpired(item) ? (
            <span className="text-[10px] font-semibold text-amber-800" data-testid={`finance-export-expired-${item.id}`}>
              {t('Expired — create a new export', '已过期 — 请重新创建导出')}
            </span>
          ) : item.status === 'completed' && canExport ? (
            <DownloadButton
              compact
              label={t('Download', '下载')}
              title={t(`Download ${exportFileName(item)}`, `下载 ${exportFileName(item)}`)}
              onClick={() => downloadExport(item)}
              testId={`finance-export-download-${item.id}`}
            />
          ) : item.status === 'completed' ? (
            <span className="text-[10px] text-[var(--muted)]">{t('finance.export required', '需要 finance.export 权限')}</span>
          ) : item.status === 'pending' || item.status === 'running' ? (
            <span className="text-[10px] text-[var(--muted)]">{t('Generating…', '生成中…')}</span>
          ) : (
            <span className="text-[10px] text-rose-700">{item.errorMessage ?? item.status}</span>
          )}
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-4" data-testid="finance-exports-panel">
      {notice && (
        <InlineAlert tone={notice.tone} live="polite" dismissible onDismiss={() => setNotice(null)} testId="finance-exports-notice">
          {notice.message}
        </InlineAlert>
      )}
      {state.error ? <PanelError error={state.error} onRetry={state.reload} testId="finance-exports-error" /> : null}
      {state.data?.listFailed && !canExport && (
        <InlineAlert tone="info" testId="finance-exports-list-limited">
          {t(
            'Export history requires finance.export. You can view this page but cannot list, create or download exports.',
            '查看导出记录需要 finance.export 权限；当前可查看页面，但不能查看列表、创建或下载导出。'
          )}
        </InlineAlert>
      )}

      {canExport && (
        <InlineAlert tone="info" testId="finance-export-file-name-note">
          {t(
            'Download names are deterministic (`finance-<report>-<id8>.<csv|xlsx>`) and identical in create, list and download responses. Expired exports return 410 export_expired and a changed data scope returns 403 export_scope_changed — create a new export in both cases; downloads never reveal storage paths.',
            '下载文件名由后端确定性生成（`finance-<报表>-<id8>.<csv|xlsx>`），创建、列表与下载响应一致；过期导出返回 410 export_expired，数据范围变化返回 403 export_scope_changed——两种情况请重新创建导出；下载不暴露存储路径。'
          )}
        </InlineAlert>
      )}

      <SectionCard
        title={t('Finance export', '财务导出')}
        description={t(
          'Exports require the independent finance.export permission (never implied by reconcile or read). Columns and row scope are filtered server-side by role; files are private, expiring downloads and the export action is audited.',
          '导出需要独立的 finance.export 权限（核销/查看权限不隐含导出）；导出列与数据范围由服务端按角色过滤；文件为私有、有有效期并记录审计。'
        )}
        testId="finance-export-form"
      >
        {!canExport && (
          <InlineAlert tone="warning" className="mb-3" testId="finance-export-no-permission">
            {t(
              'Your account can view the export history but cannot create exports. Ask a highest administrator for the independent finance.export permission.',
              '当前账户可查看导出记录，但不能创建导出；如需导出请联系最高管理员授予独立的 finance.export 权限。'
            )}
          </InlineAlert>
        )}
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <FormField id="export-report" label={t('Report type', '报表类型')} required>
            <select id="export-report" value={reportType} onChange={event => setReportType(event.target.value as typeof reportType)} className={inputClass} data-testid="finance-export-report">
              <option value="FINANCE_RECONCILIATION">{t('Finance reconciliation (order balances)', '财务对账（逐单余额）')}</option>
              <option value="FINANCE_DETAIL">{t('Finance detail (receipts/refunds/reversals)', '财务明细（到账/退款/冲销）')}</option>
            </select>
          </FormField>
          <FormField id="export-format" label={t('Format', '格式')} required>
            <select id="export-format" value={format} onChange={event => setFormat(event.target.value as typeof format)} className={inputClass} data-testid="finance-export-format">
              <option value="CSV">CSV</option>
              <option value="XLSX">XLSX</option>
            </select>
          </FormField>
          <FormField id="export-company" label={t('Customer (optional)', '客户（可选）')}>
            <select id="export-company" value={companyId} onChange={event => setCompanyId(event.target.value)} className={inputClass} data-testid="finance-export-company">
              <option value="">{t('All customers in scope', '范围内全部客户')}</option>
              {companies.map(company => (
                <option key={company.id} value={company.id}>
                  {company.name}
                </option>
              ))}
            </select>
          </FormField>
          <FormField id="export-from" label={t('From date (optional)', '开始日期（可选）')}>
            <input id="export-from" type="date" value={from} onChange={event => setFrom(event.target.value)} className={inputClass} data-testid="finance-export-from" />
          </FormField>
          <FormField id="export-to" label={t('To date (optional)', '结束日期（可选）')}>
            <input id="export-to" type="date" value={to} onChange={event => setTo(event.target.value)} className={inputClass} data-testid="finance-export-to" />
          </FormField>
          <div className="flex items-end">
            <button
              type="button"
              onClick={() => void submit()}
              disabled={busy || !canExport}
              data-testid="finance-export-submit"
              className="fo-btn fo-btn-primary min-h-[42px] inline-flex w-full items-center justify-center gap-1.5 disabled:opacity-50 sm:w-auto"
            >
              {busy ? <RefreshCw className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <FileSpreadsheet className="h-3.5 w-3.5" aria-hidden="true" />}
              {t('Create export', '创建导出')}
            </button>
          </div>
        </div>
        {error && (
          <InlineAlert tone="danger" live="assertive" className="mt-3" testId="finance-export-error">
            {error}
          </InlineAlert>
        )}
        <div className="mt-3 text-[11px] leading-relaxed text-[var(--muted)]">
          {t(
            'Export output matches the current filters and the server-side scope. Cell values are escaped against spreadsheet formula injection; sensitive internal notes are only included for authorised roles.',
            '导出内容与当前筛选及服务端数据范围一致；单元格已做公式注入防护；敏感内部备注仅对授权角色包含。'
          )}
        </div>
      </SectionCard>

      <SectionCard
        title={t('Export history', '导出记录')}
        actions={
          <button type="button" className="fo-btn min-h-[38px] text-[11px]" onClick={state.reload} data-testid="finance-exports-refresh">
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" /> {t('Refresh', '刷新')}
          </button>
        }
        testId="finance-exports-list"
      >
        <DataTable
          columns={columns}
          rows={exports}
          rowKey={item => item.id}
          caption={t('Finance export history', '财务导出记录')}
          loading={state.loading && !state.data}
          loadingLabel={t('Loading exports…', '正在加载导出记录…')}
          empty={<EmptyState icon={<Download className="h-5 w-5" />} title={t('No finance exports yet.', '暂无财务导出记录。')} testId="finance-exports-empty" />}
          testId="finance-exports-table"
        />
      </SectionCard>
    </div>
  );
};

/* -------------------------------------------------------------------------- */
/* Workbench shell                                                            */
/* -------------------------------------------------------------------------- */

const TAB_LABELS: Record<FinanceTabKey, { en: string; zh: string }> = {
  overview: { en: 'Overview', zh: '概览' },
  reconcile: { en: 'Settlement & fees', zh: '核销与手续费' },
  receipts: { en: 'Receipts & banks', zh: '收款与账户' },
  refunds: { en: 'Refunds', zh: '退款' },
  reversals: { en: 'Reversals', zh: '冲销' },
  reviews: { en: 'Reviews & risk', zh: '抽查与风险' },
  offline: { en: 'Offline purchases', zh: '线下采购' },
  ledger: { en: 'Reconciliation', zh: '对账' },
  exports: { en: 'Exports', zh: '导出' },
};

export const FinanceWorkbenchView: React.FC<FinanceWorkbenchViewProps> = ({ can, scope = 'admin', initialTab }) => {
  const { t } = useInternalLanguage();
  const visibleTabs = useMemo(() => financeVisibleTabs(can), [can]);
  const [activeTab, setActiveTab] = useState<FinanceTabKey>(() => {
    if (initialTab && visibleTabs.includes(initialTab)) return initialTab;
    return visibleTabs[0] ?? 'reconcile';
  });
  const [orderModalId, setOrderModalId] = useState<string | null>(null);
  const [orderRevision, setOrderRevision] = useState(0);

  const openOrder = (orderId: string) => {
    setOrderRevision(value => value + 1);
    setOrderModalId(orderId);
  };

  if (visibleTabs.length === 0) {
    return (
      <div data-testid="finance-workbench-denied">
        <PageHeader title={t('Finance workbench', '财务工作台')} eyebrow="P18–P23" />
        <AccessDenied required="finance.read / finance.receipt.write / finance.reconcile" />
      </div>
    );
  }

  const effectiveTab = visibleTabs.includes(activeTab) ? activeTab : visibleTabs[0];

  return (
    <div data-testid="finance-workbench" data-scope={scope}>
      <PageHeader
        eyebrow="P18–P23 · Finance"
        title={t('Finance workbench', '财务工作台')}
        description={t(
          'Real payment receipts and private vouchers, bank-fee approvals, whole-order settlement, overpayment/goods refunds, reversals, spot checks, anomalies, risk freezes, offline purchases, reconciliation and controlled exports.',
          '真实到账与私有凭证、手续费审批、整单核销、超付/商品退款、冲销、抽查、异常与风险冻结、线下采购、逐单对账与受控导出。'
        )}
        meta={
          <>
            <span>{t('All amounts in USD (integer cents)', '所有金额以美元整数分计算')}</span>
            <span>·</span>
            <span>{t('Receipts/refunds by actual date · performance by posting period', '实收/退款按实际日期 · 业绩按入账期')}</span>
            <span>·</span>
            <span>{t('Confirmed order value ≠ accounting revenue', '确认订单额 ≠ 会计收入')}</span>
          </>
        }
      />
      <Tabs<FinanceTabKey>
        tabs={visibleTabs.map(tab => ({
          key: tab,
          label: t(TAB_LABELS[tab].en, TAB_LABELS[tab].zh),
          testId: `finance-subtab-${tab}`,
        }))}
        active={effectiveTab}
        onChange={setActiveTab}
        ariaLabel={t('Finance sections', '财务工作台分区')}
        testId="finance-subtabs"
        className="mb-4"
      />
      <div role="tabpanel" id={`v1ops-panel-${effectiveTab}`} aria-labelledby={`v1ops-tab-${effectiveTab}`}>
        {effectiveTab === 'reconcile' && <ReconcilePanel can={can} scope={scope} onOpenOrder={openOrder} />}
        {effectiveTab === 'receipts' && <ReceiptsPanel can={can} scope={scope} onOpenOrder={openOrder} />}
        {effectiveTab === 'refunds' && <RefundsPanel can={can} scope={scope} onOpenOrder={openOrder} />}
        {effectiveTab === 'reversals' && <ReversalsPanel can={can} onOpenOrder={openOrder} />}
        {effectiveTab === 'reviews' && <ReviewsPanel can={can} onOpenOrder={openOrder} />}
        {effectiveTab === 'offline' && <OfflinePurchasesPanel can={can} scope={scope} />}
        {effectiveTab === 'ledger' && <LedgerPanel can={can} onOpenOrder={openOrder} />}
        {effectiveTab === 'exports' && <ExportsPanel can={can} />}
      </div>
      {orderModalId && (
        <OrderFinanceModal
          key={`${orderModalId}-${orderRevision}`}
          orderId={orderModalId}
          scope={scope}
          can={can}
          onClose={() => setOrderModalId(null)}
          onChanged={() => setOrderRevision(value => value + 1)}
        />
      )}
    </div>
  );
};

export default FinanceWorkbenchView;
