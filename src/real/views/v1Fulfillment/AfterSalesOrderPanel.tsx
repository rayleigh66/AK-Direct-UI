/**
 * P28 · After-sales panel for the order drawer (internal) and the public
 * customer view (four languages, no internal liability/notes).
 *
 * Internal: register cases with order lines, confirm liability (manager/admin),
 * advance status, inspect handled vs reported quantities and linked inventory
 * corrections. Actual return-in / replacement-out stock movements happen only
 * through approved inventory corrections (P29); refunds remain a separate
 * finance flow.
 *
 * `scope === 'customer'` renders `CustomerAfterSalesPanel`, which only calls
 * `/api/customer/after-sales*` and shows public status/quantities.
 */
import React, { useMemo, useRef, useState } from 'react';
import { ClipboardList, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { useInternalLanguage } from '../../internalLanguage';
import { useCustomerLanguage } from '../../../i18n/customerLanguage';
import { customerDate } from '../../../i18n/customerMessages';
import { customerErrorMessage } from '../../../i18n/customerErrors';
import { useAsyncData } from '../../components/v1Ops/useAsyncData';
import { SectionCard } from '../../components/v1Ops/SectionCard';
import { ConfirmDialog } from '../../components/v1Ops/ConfirmDialog';
import { FormField } from '../../components/v1Ops/FormField';
import { EmptyState, ErrorState, InlineAlert, LoadingState } from '../../components/v1Ops/states';
import {
  createAfterSalesCase,
  createCustomerAfterSales,
  decideAfterSalesLiability,
  getOrderItems,
  listAfterSalesCases,
  listCorrections,
  listCustomerAfterSales,
  makeIdempotencyKey,
  updateAfterSalesStatus,
  type OrderItemOptionDto,
} from '../../api/v1Finance';
import type {
  AfterSalesCaseDto,
  AfterSalesStatus,
  CorrectionRequestDto,
  IssueType,
  LiabilityOwnerType,
  LiabilityStatus,
  V1FinanceScope,
} from '../../typesV1Finance';
import {
  AccessDenied,
  EmptyBlock,
  FinanceBadge,
  PanelError,
  SubHeading,
  financeErrorMessage,
  afterSalesEventLabel,
  fmtDateTime,
  inputClass,
  usd,
} from '../v1Finance/financeShared';
import { customerTx, customerTxEnum } from '../v1Finance/customerTransactionMessages';

export interface AfterSalesOrderPanelProps {
  orderId: string;
  scope?: 'admin' | 'sales' | 'customer';
  can: (permission: string) => boolean;
  onChanged?: () => void;
}

const ISSUE_TYPES: IssueType[] = ['EXCHANGE', 'RETURN', 'SHORT_SHIPMENT_RESHIP', 'WRONG_ITEM', 'DAMAGED', 'OTHER'];
const LIABILITY_OWNERS: LiabilityOwnerType[] = ['COMPANY', 'CARRIER', 'WAREHOUSE', 'INTERNAL', 'CUSTOMER', 'OTHER'];
const NEXT_STATUSES: Record<string, AfterSalesStatus[]> = {
  OPEN: ['IN_REVIEW', 'CANCELLED'],
  IN_REVIEW: ['LIABILITY_CONFIRMED', 'IN_PROGRESS', 'REJECTED', 'CANCELLED'],
  LIABILITY_CONFIRMED: ['IN_PROGRESS', 'COMPLETED', 'REJECTED', 'CANCELLED'],
  IN_PROGRESS: ['COMPLETED', 'REJECTED', 'CANCELLED'],
  COMPLETED: [],
  REJECTED: [],
  CANCELLED: [],
};

/* -------------------------------------------------------------------------- */
/* Customer public after-sales panel                                           */
/* -------------------------------------------------------------------------- */

interface CustomerLineDraft {
  skuCode: string;
  issueType: IssueType;
  issueQuantity: string;
  description: string;
}

const CustomerAfterSalesPanel: React.FC<{ orderId: string }> = ({ orderId }) => {
  const { locale } = useCustomerLanguage();
  const tx = (en: string, values?: Record<string, string | number>) => customerTx(locale, en, values);
  const state = useAsyncData(() => listCustomerAfterSales(orderId), [orderId]);
  const [formOpen, setFormOpen] = useState(false);
  const [summary, setSummary] = useState('');
  const [lines, setLines] = useState<CustomerLineDraft[]>([{ skuCode: '', issueType: 'DAMAGED', issueQuantity: '1', description: '' }]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const keyRef = useRef(makeIdempotencyKey('customer-after-sales'));

  const submit = async () => {
    if (busy) return;
    if (!summary.trim()) {
      setError(tx('Please describe the issue and add at least one affected item.'));
      return;
    }
    const cleaned = lines
      .filter(line => (line.skuCode.trim() || line.issueQuantity.trim()) && Number(line.issueQuantity) > 0)
      .map(line => ({
        skuCode: line.skuCode.trim(),
        issueType: line.issueType,
        issueQuantity: Math.trunc(Number(line.issueQuantity)),
        ...(line.description.trim() ? { description: line.description.trim() } : {}),
      }));
    if (cleaned.length === 0) {
      setError(tx('Please describe the issue and add at least one affected item.'));
      return;
    }
    setBusy(true);
    setError('');
    try {
      await createCustomerAfterSales(orderId, { summary: summary.trim(), lines: cleaned, idempotencyKey: keyRef.current });
      keyRef.current = makeIdempotencyKey('customer-after-sales');
      setFormOpen(false);
      setSummary('');
      setLines([{ skuCode: '', issueType: 'DAMAGED', issueQuantity: '1', description: '' }]);
      setNotice(tx('Your request has been submitted. Our team will review it and follow up.'));
      state.reload();
    } catch (caught) {
      setError(customerErrorMessage(caught, locale));
    } finally {
      setBusy(false);
    }
  };

  const cases = state.data ?? [];

  return (
    <section data-testid="customer-after-sales-panel" className="space-y-4" aria-label={tx('After-sales service')}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-sm font-bold text-[var(--ink)]">{tx('After-sales service')}</h3>
          <p className="mt-0.5 text-[11px] leading-relaxed text-[var(--muted)]">
            {tx('After-sales requests are reviewed by our team. Returned goods must be received and replacements shipped before a request is completed; any refund follows the separate refund process.')}
          </p>
        </div>
        <button
          type="button"
          className="fo-btn fo-btn-primary min-h-[42px] text-xs"
          data-testid="customer-after-sales-open"
          onClick={() => {
            setError('');
            setNotice('');
            setFormOpen(true);
          }}
        >
          <Plus className="h-3.5 w-3.5" aria-hidden="true" /> {tx('Report an after-sales issue')}
        </button>
      </div>

      {notice && (
        <div role="status" data-testid="customer-after-sales-notice" className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-900">
          {notice}
        </div>
      )}

      {Boolean(state.error) && !state.data ? (
        <div role="alert" data-testid="customer-after-sales-error" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-900">
          <div className="font-bold">{tx('After-sales details could not be loaded.')}</div>
          <div className="mt-1">{customerErrorMessage(state.error, locale)}</div>
          <button type="button" className="fo-btn mt-3 min-h-[42px]" onClick={state.reload} data-testid="customer-after-sales-retry">
            {tx('Retry')}
          </button>
        </div>
      ) : !state.data ? (
        <div role="status" aria-live="polite" className="flex items-center gap-2 py-4 text-xs text-[var(--muted)]">
          <RefreshCw className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
          {tx('Loading…')}
        </div>
      ) : cases.length === 0 ? (
        <p data-testid="customer-after-sales-empty" className="rounded-xl border border-dashed border-[var(--line)] bg-[var(--subtle-bg)]/60 px-3 py-4 text-xs text-[var(--muted)]">
          {tx('No after-sales requests yet.')}
        </p>
      ) : (
        <ul className="space-y-2">
          {cases.map(item => (
            <li key={item.id} data-testid={`customer-after-sales-case-${item.id}`} className="rounded-xl border border-[var(--line)] bg-white p-3 text-xs">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="font-bold">{item.summary || tx('After-sales requests')}</div>
                  <div className="mt-0.5 text-[11px] text-[var(--muted)]">
                    {tx('Submitted on')} {customerDate(locale, item.openedAt, true)}
                  </div>
                </div>
                <span className="inline-flex items-center rounded-full border border-sky-200 bg-sky-50 px-2.5 py-1 text-[10px] font-bold text-sky-800" data-testid={`customer-after-sales-status-${item.id}`}>
                  {customerTxEnum(locale, 'afterSales', item.status, 'After-sales status: updated')}
                </span>
              </div>
              {(item.lines ?? []).length > 0 && (
                <ul className="mt-2 space-y-1">
                  {(item.lines ?? []).map((line, index) => (
                    <li key={index} className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 rounded-lg bg-[var(--subtle-bg)] px-2.5 py-1.5 text-[11px]">
                      <span className="font-semibold">{customerTxEnum(locale, 'issueType', line.issueType, 'Issue: other')}</span>
                      <span className="text-[var(--muted)]">
                        {tx('Reported quantity')}: {line.issueQuantity ?? 0} PCS · {tx('Handled quantity')}: {line.completedQuantity ?? 0} PCS
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>
      )}

      <div>
        <button type="button" className="fo-btn min-h-[42px] text-xs" onClick={state.reload} data-testid="customer-after-sales-refresh">
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" /> {tx('Refresh')}
        </button>
      </div>

      {formOpen && (
        <div className="fixed inset-0 z-[100] flex items-end justify-center bg-black/40 sm:items-center sm:p-4" role="dialog" aria-modal="true" aria-label={tx('Report an after-sales issue')}>
          <div className="relative z-10 flex max-h-[94dvh] w-full max-w-xl flex-col overflow-hidden rounded-t-2xl bg-white shadow-2xl sm:rounded-2xl">
            <div className="flex items-center justify-between border-b border-[var(--line)] px-4 py-3">
              <h3 className="text-sm font-extrabold">{tx('Report an after-sales issue')}</h3>
              <button type="button" className="fo-btn min-h-[36px] text-xs" onClick={() => setFormOpen(false)} disabled={busy}>
                {tx('Close')}
              </button>
            </div>
            <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-4">
              <FormField id="customer-as-summary" label={tx('Describe the issue')} required>
                <textarea
                  id="customer-as-summary"
                  value={summary}
                  onChange={event => setSummary(event.target.value)}
                  rows={3}
                  maxLength={1000}
                  className={inputClass}
                  data-testid="customer-after-sales-summary"
                />
              </FormField>
              <div>
                <div className="mb-1.5 flex items-center justify-between">
                  <span className="text-xs font-semibold">{tx('Affected item')}</span>
                  <button
                    type="button"
                    className="fo-btn min-h-[36px] text-[11px]"
                    onClick={() => setLines(prev => [...prev, { skuCode: '', issueType: 'DAMAGED', issueQuantity: '1', description: '' }])}
                    data-testid="customer-after-sales-add-line"
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" /> {tx('Affected item')}
                  </button>
                </div>
                <ul className="space-y-2">
                  {lines.map((line, index) => (
                    <li key={index} className="grid gap-2 rounded-xl border border-[var(--line)] bg-[var(--subtle-bg)]/40 p-2 sm:grid-cols-[minmax(0,1fr)_140px_90px_auto]">
                      <FormField id={`customer-as-sku-${index}`} label="SKU">
                        <input
                          id={`customer-as-sku-${index}`}
                          value={line.skuCode}
                          onChange={event => setLines(prev => prev.map((item, i) => (i === index ? { ...item, skuCode: event.target.value } : item)))}
                          className={inputClass}
                          data-testid={`customer-after-sales-sku-${index}`}
                        />
                      </FormField>
                      <FormField id={`customer-as-type-${index}`} label={tx('Issue type')}>
                        <select
                          id={`customer-as-type-${index}`}
                          value={line.issueType}
                          onChange={event => setLines(prev => prev.map((item, i) => (i === index ? { ...item, issueType: event.target.value as IssueType } : item)))}
                          className={inputClass}
                          data-testid={`customer-after-sales-type-${index}`}
                        >
                          {ISSUE_TYPES.map(type => (
                            <option key={type} value={type}>
                              {customerTxEnum(locale, 'issueType', type, 'Issue: other')}
                            </option>
                          ))}
                        </select>
                      </FormField>
                      <FormField id={`customer-as-qty-${index}`} label={tx('Affected quantity')}>
                        <input
                          id={`customer-as-qty-${index}`}
                          type="number"
                          min="1"
                          step="1"
                          value={line.issueQuantity}
                          onChange={event => setLines(prev => prev.map((item, i) => (i === index ? { ...item, issueQuantity: event.target.value } : item)))}
                          className={inputClass}
                          data-testid={`customer-after-sales-qty-${index}`}
                        />
                      </FormField>
                      <div className="flex items-end">
                        <button
                          type="button"
                          aria-label={tx('Close')}
                          className="fo-btn min-h-[42px] px-2.5 text-rose-700"
                          disabled={lines.length === 1}
                          onClick={() => setLines(prev => prev.filter((_, i) => i !== index))}
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
              {error && (
                <div role="alert" data-testid="customer-after-sales-form-error" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-900">
                  {error}
                </div>
              )}
            </div>
            <div className="flex items-center justify-end gap-2 border-t border-[var(--line)] bg-[var(--subtle-bg)]/50 px-4 py-3">
              <button type="button" className="fo-btn min-h-[42px] text-xs" onClick={() => setFormOpen(false)} disabled={busy}>
                {tx('Cancel')}
              </button>
              <button type="button" className="fo-btn fo-btn-primary min-h-[42px] text-xs" onClick={() => void submit()} disabled={busy} data-testid="customer-after-sales-submit">
                {busy ? tx('Submitting…') : tx('Submit request')}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
};

/* -------------------------------------------------------------------------- */
/* Internal after-sales panel                                                 */
/* -------------------------------------------------------------------------- */

interface CaseLineDraft {
  orderItemKey: string;
  issueType: IssueType;
  issueQuantity: string;
  description: string;
}

function itemKey(item: OrderItemOptionDto, index: number): string {
  return item.orderItemId ?? item.skuId ?? `item-${index}`;
}

export const AfterSalesOrderPanel: React.FC<AfterSalesOrderPanelProps> = ({ orderId, scope = 'admin', can, onChanged }) => {
  const { t } = useInternalLanguage();
  const customerMode = scope === 'customer';
  const readScope: V1FinanceScope = scope === 'sales' ? 'sales' : 'admin';
  // Read gate mirrors backend AFTER_SALES_READ_PERMISSIONS; writes require their
  // dedicated permission (orders.read_all is read-only).
  const canRead =
    can('after_sales.register') ||
    can('after_sales.liability.confirm') ||
    can('orders.read_all') ||
    can('sales.read_all') ||
    can('sales.read_assigned') ||
    can('analytics.read') ||
    can('after_sales.read');
  const canRegister = can('after_sales.register');
  const canConfirmLiability = can('after_sales.liability.confirm');

  const state = useAsyncData(async () => {
    const [cases, orderItems, corrections] = await Promise.all([
      listAfterSalesCases({ orderId }, readScope),
      getOrderItems(orderId, readScope).catch(() => ({ lines: [] as OrderItemOptionDto[] })),
      listCorrections({ orderId }).catch(() => [] as CorrectionRequestDto[]),
    ]);
    return { cases, lines: orderItems.lines, corrections };
  }, [orderId, scope, canRegister], { enabled: !customerMode && canRead });

  const [notice, setNotice] = useState('');
  const [actionError, setActionError] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const [summary, setSummary] = useState('');
  const [draftLines, setDraftLines] = useState<CaseLineDraft[]>([{ orderItemKey: '', issueType: 'DAMAGED', issueQuantity: '1', description: '' }]);
  const [createBusy, setCreateBusy] = useState(false);
  const [createError, setCreateError] = useState('');
  const createKey = useRef(makeIdempotencyKey('after-sales'));

  const [liabilityCase, setLiabilityCase] = useState<AfterSalesCaseDto | null>(null);
  const [liabilityStatus, setLiabilityStatus] = useState<'CONFIRMED' | 'NOT_APPLICABLE'>('CONFIRMED');
  const [liabilityOwner, setLiabilityOwner] = useState<LiabilityOwnerType>('COMPANY');
  const [liabilityNote, setLiabilityNote] = useState('');
  const [liabilityBusy, setLiabilityBusy] = useState(false);
  const [liabilityError, setLiabilityError] = useState('');
  const liabilityKey = useRef('');

  const [statusCase, setStatusCase] = useState<AfterSalesCaseDto | null>(null);
  const [nextStatus, setNextStatus] = useState<AfterSalesStatus>('IN_REVIEW');
  const [statusNote, setStatusNote] = useState('');
  const [statusBusy, setStatusBusy] = useState(false);
  const [statusError, setStatusError] = useState('');
  const statusKey = useRef('');

  const cases = state.data?.cases ?? [];
  const orderItems = state.data?.lines ?? [];
  const corrections = state.data?.corrections ?? [];

  const itemOptions = useMemo(() => orderItems.map((item, index) => ({ key: itemKey(item, index), item })), [orderItems]);

  const refresh = (message?: string) => {
    if (message) {
      setNotice(message);
      setActionError('');
    }
    state.reload();
    onChanged?.();
  };

  const openCreate = () => {
    createKey.current = makeIdempotencyKey('after-sales');
    setSummary('');
    setDraftLines([{ orderItemKey: itemOptions[0]?.key ?? '', issueType: 'DAMAGED', issueQuantity: '1', description: '' }]);
    setCreateError('');
    setCreateOpen(true);
  };

  const submitCreate = async () => {
    if (createBusy) return;
    if (!summary.trim()) {
      setCreateError(t('Enter a summary of the issue.', '请填写问题说明。'));
      return;
    }
    const cleaned = draftLines
      .map(line => {
        const selected = itemOptions.find(option => option.key === line.orderItemKey);
        return {
          ...(selected?.item.orderItemId ? { orderItemId: selected.item.orderItemId } : {}),
          ...(selected?.item.skuId ? { skuId: selected.item.skuId } : {}),
          ...(selected?.item.skuCode ? { skuCode: selected.item.skuCode } : {}),
          issueType: line.issueType,
          issueQuantity: Math.trunc(Number(line.issueQuantity)),
          ...(line.description.trim() ? { description: line.description.trim() } : {}),
        };
      })
      .filter(line => Number(line.issueQuantity) > 0);
    if (cleaned.length === 0) {
      setCreateError(t('Add at least one line with a positive issue quantity.', '请至少添加一行数量大于 0 的问题明细。'));
      return;
    }
    if (cleaned.some(line => !line.skuId && !line.skuCode)) {
      setCreateError(t('Every line must reference an order item or SKU.', '每行必须关联订单行或 SKU。'));
      return;
    }
    setCreateBusy(true);
    setCreateError('');
    try {
      await createAfterSalesCase({ orderId, summary: summary.trim(), lines: cleaned, idempotencyKey: createKey.current }, readScope);
      setCreateOpen(false);
      refresh(t('After-sales case registered. Inventory and finance are unchanged until corrections/refunds are approved and executed.', '售后单已登记；在更正/退款批准并执行前，库存与财务不变。'));
    } catch (caught) {
      setCreateError(financeErrorMessage(caught, t));
    } finally {
      setCreateBusy(false);
    }
  };

  const openLiability = (caseItem: AfterSalesCaseDto) => {
    liabilityKey.current = makeIdempotencyKey('after-sales-liability');
    setLiabilityStatus(caseItem.liabilityStatus === 'NOT_APPLICABLE' ? 'NOT_APPLICABLE' : 'CONFIRMED');
    setLiabilityOwner(caseItem.liabilityOwnerType ?? 'COMPANY');
    setLiabilityNote(caseItem.liabilityNote ?? '');
    setLiabilityError('');
    setLiabilityCase(caseItem);
  };

  const submitLiability = async () => {
    if (!liabilityCase || liabilityBusy) return;
    setLiabilityBusy(true);
    setLiabilityError('');
    try {
      await decideAfterSalesLiability(liabilityCase.id, {
        liabilityStatus,
        ...(liabilityStatus === 'CONFIRMED' ? { ownerType: liabilityOwner, ownerNote: liabilityNote.trim() || undefined } : {}),
        ...(liabilityNote.trim() ? { note: liabilityNote.trim() } : {}),
        idempotencyKey: liabilityKey.current,
      });
      setLiabilityCase(null);
      refresh(t('Liability decision recorded. Undetermined liability is not treated as a personnel violation.', '责任认定已记录；责任未定不作为人员违规。'));
    } catch (caught) {
      setLiabilityError(financeErrorMessage(caught, t));
    } finally {
      setLiabilityBusy(false);
    }
  };

  const openStatus = (caseItem: AfterSalesCaseDto) => {
    statusKey.current = makeIdempotencyKey('after-sales-status');
    const options = NEXT_STATUSES[caseItem.status] ?? [];
    setNextStatus(options[0] ?? 'IN_REVIEW');
    setStatusNote('');
    setStatusError('');
    setStatusCase(caseItem);
  };

  const submitStatus = async () => {
    if (!statusCase || statusBusy) return;
    if ((nextStatus === 'REJECTED' || nextStatus === 'CANCELLED') && !statusNote.trim()) {
      setStatusError(t('A note is required when rejecting or cancelling a case.', '驳回或取消售后单时必须填写原因。'));
      return;
    }
    setStatusBusy(true);
    setStatusError('');
    try {
      await updateAfterSalesStatus(
        statusCase.id,
        { status: nextStatus, ...(statusNote.trim() ? { note: statusNote.trim() } : {}), idempotencyKey: statusKey.current },
        readScope
      );
      setStatusCase(null);
      refresh(t('After-sales status updated.', '售后状态已更新。'));
    } catch (caught) {
      setStatusError(financeErrorMessage(caught, t));
    } finally {
      setStatusBusy(false);
    }
  };

  if (customerMode) {
    return <CustomerAfterSalesPanel orderId={orderId} />;
  }
  if (!canRead) {
    return <AccessDenied required="after_sales.register / after_sales.liability.confirm / orders.read_all" />;
  }
  if (state.error && !state.data) {
    return (
      <ErrorState
        title={t('After-sales cases could not be loaded', '售后记录加载失败')}
        message={financeErrorMessage(state.error, t)}
        onRetry={state.reload}
        testId="after-sales-order-panel-error"
      />
    );
  }
  if (!state.data) {
    return <LoadingState variant="section" label={t('Loading after-sales cases…', '正在加载售后记录…')} testId="after-sales-order-panel-loading" />;
  }

  return (
    <div data-testid="after-sales-order-panel" className="space-y-4">
      {notice && (
        <InlineAlert tone="success" live="polite" dismissible onDismiss={() => setNotice('')} testId="after-sales-order-notice">
          {notice}
        </InlineAlert>
      )}
      {actionError && (
        <InlineAlert tone="danger" live="assertive" dismissible onDismiss={() => setActionError('')} testId="after-sales-order-action-error">
          {actionError}
        </InlineAlert>
      )}
      {state.error ? <PanelError error={state.error} onRetry={state.reload} testId="after-sales-order-refresh-error" /> : null}

      <SectionCard
        title={t('After-sales cases', '售后记录')}
        description={t(
          'Actual return-in / replacement-out only moves stock through approved inventory corrections (P29); refunds are a separate finance flow. Reported quantity and handled quantity are tracked per line; statistics count completed quantity once per line.',
          '实际退货入库/补发出库仅通过已批准的库存更正（P29）变动库存；退款走独立财务流程。每行分别记录问题数量与实际处理数量；统计按每行完成数量计一次。'
        )}
        actions={
          <div className="flex flex-wrap items-center gap-1.5">
            {canRegister && (
              <button type="button" className="fo-btn fo-btn-primary min-h-[38px] text-[11px]" data-testid="after-sales-create-open" onClick={openCreate}>
                <Plus className="h-3.5 w-3.5" aria-hidden="true" /> {t('Register after-sales case', '登记售后')}
              </button>
            )}
            <button type="button" className="fo-btn min-h-[38px] text-[11px]" onClick={state.reload} data-testid="after-sales-refresh">
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" /> {t('Refresh', '刷新')}
            </button>
          </div>
        }
        testId="after-sales-order-list"
      >
        {cases.length === 0 ? (
          <EmptyBlock testId="after-sales-order-empty">
            {t('No after-sales cases for this order yet.', '该订单暂无售后记录。')}
          </EmptyBlock>
        ) : (
          <ul className="space-y-3">
            {cases.map(caseItem => {
              const linkedCorrections = corrections.filter(
                correction => correction.afterSalesCaseId === caseItem.id || (correction.orderId === orderId && correction.requestType.startsWith('AFTER_SALES'))
              );
              const nextOptions = NEXT_STATUSES[caseItem.status] ?? [];
              return (
                <li key={caseItem.id} data-testid={`after-sales-case-${caseItem.id}`} className="rounded-2xl border border-[var(--line)] bg-white p-3">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <FinanceBadge kind="afterSales" value={caseItem.status} />
                        <FinanceBadge kind="liability" value={caseItem.liabilityStatus} />
                        {caseItem.liabilityOwnerType && <FinanceBadge kind="liabilityOwner" value={caseItem.liabilityOwnerType} />}
                        <span className="text-[10px] text-[var(--muted)]">
                          {caseItem.reportedByType === 'customer' ? t('Reported by customer', '客户登记') : t('Reported internally', '内部登记')}
                          {caseItem.reportedByLabel ? ` · ${caseItem.reportedByLabel}` : ''} · {fmtDateTime(caseItem.openedAt)}
                        </span>
                        {caseItem.openedAt && (
                          <span className="text-[10px] text-[var(--muted)]" data-testid={`after-sales-case-age-${caseItem.id}`}>
                            {(() => {
                              const days = Math.max(0, Math.floor((Date.now() - Date.parse(caseItem.openedAt)) / 86_400_000));
                              return t(`Open for ${days} day(s)`, `已开启 ${days} 天`);
                            })()}
                          </span>
                        )}
                      </div>
                      <div className="mt-1 text-[11px] text-[var(--muted)]">{caseItem.summary}</div>
                      {caseItem.liabilityNote && (
                        <div className="mt-1 text-[11px] text-[var(--muted)]">
                          {t('Liability note', '责任说明')}: {caseItem.liabilityNote}
                          {caseItem.liabilityConfirmedByLabel ? ` · ${caseItem.liabilityConfirmedByLabel}` : ''}
                        </div>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {canConfirmLiability && caseItem.liabilityStatus === 'PENDING' && caseItem.status !== 'COMPLETED' && caseItem.status !== 'CANCELLED' && caseItem.status !== 'REJECTED' && (
                        <button type="button" className="fo-btn fo-btn-primary min-h-[34px] px-2.5 text-[11px]" data-testid={`after-sales-liability-open-${caseItem.id}`} onClick={() => openLiability(caseItem)}>
                          {t('Confirm liability', '责任认定')}
                        </button>
                      )}
                      {nextOptions.length > 0 && (canRegister || canConfirmLiability) && (
                        <button type="button" className="fo-btn min-h-[34px] px-2.5 text-[11px]" data-testid={`after-sales-status-open-${caseItem.id}`} onClick={() => openStatus(caseItem)}>
                          {t('Update status', '推进状态')}
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="mt-2 overflow-x-auto">
                    <table className="fo-table w-full min-w-[620px] text-[11px]">
                      <thead>
                        <tr>
                          <th>{t('SKU', 'SKU')}</th>
                          <th>{t('Issue type', '问题类型')}</th>
                          <th className="text-right">{t('Reported', '问题数量')}</th>
                          <th className="text-right">{t('Returned in', '退货入库')}</th>
                          <th className="text-right">{t('Replacement out', '补发出库')}</th>
                          <th className="text-right">{t('Completed', '完成数量')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {caseItem.lines.map(line => (
                          <tr key={line.id}>
                            <td>
                              <span className="font-mono">{line.skuCode ?? line.skuId}</span>
                              {line.productCode ? <span className="text-[var(--muted)]"> · {line.productCode}</span> : null}
                            </td>
                            <td>
                              <FinanceBadge kind="issueType" value={line.issueType} />
                              {line.description ? <span className="ml-1 text-[var(--muted)]">{line.description}</span> : null}
                            </td>
                            <td className="text-right tabular-nums">{line.issueQuantity}</td>
                            <td className="text-right tabular-nums">{line.returnedQuantity}</td>
                            <td className="text-right tabular-nums">{line.replacementQuantity}</td>
                            <td className="text-right tabular-nums font-bold">{line.completedQuantity}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {linkedCorrections.length > 0 && (
                    <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px]">
                      <span className="font-semibold text-[var(--muted)]">{t('Linked inventory corrections', '关联库存更正')}:</span>
                      {linkedCorrections.map(correction => (
                        <span key={correction.id} data-testid={`after-sales-correction-${correction.id}`} className="inline-flex items-center gap-1 rounded-full border border-[var(--line)] bg-[var(--subtle-bg)] px-2 py-0.5">
                          <FinanceBadge kind="correctionType" value={correction.requestType} />
                          <FinanceBadge kind="correction" value={correction.executedAt ? 'EXECUTED' : correction.status} />
                        </span>
                      ))}
                    </div>
                  )}

                  {(caseItem.events ?? []).length > 0 && (
                    <div className="mt-2">
                      <SubHeading title={t('Case events', '处理记录')} />
                      <ol className="space-y-1">
                        {(caseItem.events ?? []).slice(-8).map(event => {
                          const isSystemOverdue = event.eventType === 'NOTE_ADDED' && event.details?.systemReminder === 'AFTER_SALES_OVERDUE';
                          return (
                            <li
                              key={event.id}
                              className="flex flex-wrap items-baseline gap-x-2 text-[11px]"
                              data-testid={`after-sales-event-${event.id}`}
                              data-event-type={event.eventType}
                            >
                              <span className="font-mono text-[10px] text-[var(--muted)]">{fmtDateTime(event.createdAt)}</span>
                              <span className="font-semibold" title={event.eventType}>
                                {isSystemOverdue ? t('Overdue reminder (system)', '超期提醒（系统）') : afterSalesEventLabel(event.eventType, t)}
                              </span>
                              {typeof event.quantity === 'number' && <span>{event.quantity} PCS</span>}
                              <span className="text-[var(--muted)]">{event.actorLabel ?? event.actorType ?? ''}</span>
                            </li>
                          );
                        })}
                      </ol>
                    </div>
                  )}
                  <div className="mt-2 flex flex-wrap items-center gap-2 text-[10px] text-[var(--muted)]">
                    <ClipboardList className="h-3 w-3" aria-hidden="true" />
                    {t(
                      'Return-in / replacement-out quantities change only when an approved inventory correction executes. Status COMPLETED requires all lines handled or explicitly closed; refunds are independent.',
                      '退货入库/补发出库数量仅在已批准的库存更正执行后变化；COMPLETED 需所有行已处理或明确关闭；退款独立处理。'
                    )}
                  </div>
                  {caseItem.lines.some(line => line.unitPriceCents) && (
                    <div className="mt-1 text-[10px] text-[var(--muted)]">
                      {t('Unit price snapshot total', '单价快照合计')}: {usd(caseItem.lines.reduce((sum, line) => sum + (line.unitPriceCents ?? 0) * line.issueQuantity, 0))}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </SectionCard>

      {createOpen && (
        <div className="fixed inset-0 z-[100] flex items-end justify-center bg-black/40 sm:items-center sm:p-4" role="dialog" aria-modal="true" aria-label={t('Register after-sales case', '登记售后')}>
          <div className="relative z-10 flex max-h-[94dvh] w-full max-w-2xl flex-col overflow-hidden rounded-t-2xl bg-white shadow-2xl sm:rounded-2xl">
            <div className="flex items-center justify-between border-b border-[var(--line)] px-4 py-3">
              <h2 className="text-sm font-extrabold">{t('Register after-sales case', '登记售后')}</h2>
              <button type="button" className="fo-btn min-h-[36px] text-xs" onClick={() => setCreateOpen(false)} disabled={createBusy}>
                {t('Close', '关闭')}
              </button>
            </div>
            <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-4">
              <InlineAlert tone="info">
                {t(
                  'Registration never changes stock or finances directly. Return-in / replacement-out go through inventory corrections (P29); refunds go through the finance refund flow (P20).',
                  '登记不会直接改变库存或财务；退货入库/补发出库走库存更正（P29）；退款走财务退款流程（P20）。'
                )}
              </InlineAlert>
              <FormField id="after-sales-summary" label={t('Issue summary', '问题说明')} required>
                <textarea
                  id="after-sales-summary"
                  value={summary}
                  onChange={event => setSummary(event.target.value)}
                  rows={3}
                  maxLength={1000}
                  className={inputClass}
                  data-testid="after-sales-summary"
                />
              </FormField>
              <div>
                <div className="mb-1.5 flex items-center justify-between">
                  <span className="text-xs font-semibold">{t('Affected order lines', '问题订单行')}</span>
                  <button
                    type="button"
                    className="fo-btn min-h-[34px] px-2.5 text-[11px]"
                    onClick={() => setDraftLines(prev => [...prev, { orderItemKey: '', issueType: 'DAMAGED', issueQuantity: '1', description: '' }])}
                    data-testid="after-sales-add-line"
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" /> {t('Add line', '添加行')}
                  </button>
                </div>
                <ul className="space-y-2">
                  {draftLines.map((line, index) => {
                    const selected = itemOptions.find(option => option.key === line.orderItemKey);
                    return (
                      <li key={index} className="grid gap-2 rounded-xl border border-[var(--line)] bg-[var(--subtle-bg)]/40 p-2 sm:grid-cols-[minmax(0,1.4fr)_140px_90px_minmax(0,1fr)_auto]">
                        <FormField id={`after-sales-item-${index}`} label={t('Order item / SKU', '订单行 / SKU')} required>
                          {itemOptions.length > 0 ? (
                            <select
                              id={`after-sales-item-${index}`}
                              value={line.orderItemKey}
                              onChange={event => setDraftLines(prev => prev.map((item, i) => (i === index ? { ...item, orderItemKey: event.target.value } : item)))}
                              className={inputClass}
                              data-testid={`after-sales-item-${index}`}
                            >
                              <option value="">{t('Select order item…', '请选择订单行…')}</option>
                              {itemOptions.map(option => (
                                <option key={option.key} value={option.key}>
                                  {(option.item.skuCode ?? option.item.skuId) + ` · ${option.item.quantity} PCS`}
                                </option>
                              ))}
                            </select>
                          ) : (
                            <input
                              id={`after-sales-item-${index}`}
                              value={line.orderItemKey}
                              onChange={event => setDraftLines(prev => prev.map((item, i) => (i === index ? { ...item, orderItemKey: event.target.value } : item)))}
                              placeholder={t('SKU or item ID', 'SKU 或订单行 ID')}
                              className={inputClass}
                              data-testid={`after-sales-item-${index}`}
                            />
                          )}
                        </FormField>
                        <FormField id={`after-sales-type-${index}`} label={t('Issue type', '问题类型')} required>
                          <select
                            id={`after-sales-type-${index}`}
                            value={line.issueType}
                            onChange={event => setDraftLines(prev => prev.map((item, i) => (i === index ? { ...item, issueType: event.target.value as IssueType } : item)))}
                            className={inputClass}
                            data-testid={`after-sales-type-${index}`}
                          >
                            {ISSUE_TYPES.map(type => (
                              <option key={type} value={type}>
                                {type}
                              </option>
                            ))}
                          </select>
                        </FormField>
                        <FormField id={`after-sales-qty-${index}`} label={t('Quantity', '数量')} required hint={selected ? t(`max ${selected.item.quantity}`, `最多 ${selected.item.quantity}`) : undefined}>
                          <input
                            id={`after-sales-qty-${index}`}
                            type="number"
                            min="1"
                            step="1"
                            value={line.issueQuantity}
                            onChange={event => setDraftLines(prev => prev.map((item, i) => (i === index ? { ...item, issueQuantity: event.target.value } : item)))}
                            className={inputClass}
                            data-testid={`after-sales-qty-${index}`}
                          />
                        </FormField>
                        <FormField id={`after-sales-desc-${index}`} label={t('Note', '备注')}>
                          <input
                            id={`after-sales-desc-${index}`}
                            value={line.description}
                            onChange={event => setDraftLines(prev => prev.map((item, i) => (i === index ? { ...item, description: event.target.value } : item)))}
                            className={inputClass}
                            data-testid={`after-sales-desc-${index}`}
                          />
                        </FormField>
                        <div className="flex items-end">
                          <button
                            type="button"
                            aria-label={t('Remove line', '移除行')}
                            className="fo-btn min-h-[42px] px-2.5 text-rose-700"
                            disabled={draftLines.length === 1}
                            onClick={() => setDraftLines(prev => prev.filter((_, i) => i !== index))}
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </div>
              {createError && (
                <InlineAlert tone="danger" live="assertive" testId="after-sales-create-error">
                  {createError}
                </InlineAlert>
              )}
            </div>
            <div className="flex items-center justify-end gap-2 border-t border-[var(--line)] bg-[var(--subtle-bg)]/50 px-4 py-3">
              <button type="button" className="fo-btn min-h-[42px]" onClick={() => setCreateOpen(false)} disabled={createBusy}>
                {t('Cancel', '取消')}
              </button>
              <button type="button" className="fo-btn fo-btn-primary min-h-[42px] inline-flex items-center gap-1.5" onClick={() => void submitCreate()} disabled={createBusy} data-testid="after-sales-create-submit">
                {createBusy && <RefreshCw className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />}
                {t('Register case', '登记售后')}
              </button>
            </div>
          </div>
        </div>
      )}

      {liabilityCase && (
        <div className="fixed inset-0 z-[100] flex items-end justify-center bg-black/40 sm:items-center sm:p-4" role="dialog" aria-modal="true" aria-label={t('Confirm liability', '责任认定')}>
          <div className="relative z-10 w-full max-w-lg overflow-hidden rounded-t-2xl bg-white shadow-2xl sm:rounded-2xl">
            <div className="flex items-center justify-between border-b border-[var(--line)] px-4 py-3">
              <h2 className="text-sm font-extrabold">{t('Confirm liability', '责任认定')}</h2>
              <button type="button" className="fo-btn min-h-[36px] text-xs" onClick={() => setLiabilityCase(null)} disabled={liabilityBusy}>
                {t('Close', '关闭')}
              </button>
            </div>
            <div className="space-y-3 px-4 py-4">
              <InlineAlert tone="info">
                {t('Liability is confirmed by a manager/admin; while undetermined it is not counted as a personnel violation.', '责任由经理/管理员确认；责任未定不计人员违规。')}
              </InlineAlert>
              <FormField id="liability-status" label={t('Liability decision', '责任认定结果')} required>
                <select id="liability-status" value={liabilityStatus} onChange={event => setLiabilityStatus(event.target.value as 'CONFIRMED' | 'NOT_APPLICABLE')} className={inputClass} data-testid="after-sales-liability-status">
                  <option value="CONFIRMED">{t('Confirmed — assign an owner', '确认责任 — 指定责任方')}</option>
                  <option value="NOT_APPLICABLE">{t('Not applicable', '不适用')}</option>
                </select>
              </FormField>
              {liabilityStatus === 'CONFIRMED' && (
                <FormField id="liability-owner" label={t('Liability owner', '责任方')} required>
                  <select id="liability-owner" value={liabilityOwner} onChange={event => setLiabilityOwner(event.target.value as LiabilityOwnerType)} className={inputClass} data-testid="after-sales-liability-owner">
                    {LIABILITY_OWNERS.map(owner => (
                      <option key={owner} value={owner}>
                        {owner}
                      </option>
                    ))}
                  </select>
                </FormField>
              )}
              <FormField id="liability-note" label={t('Liability note', '责任说明')}>
                <textarea id="liability-note" value={liabilityNote} onChange={event => setLiabilityNote(event.target.value)} rows={3} maxLength={1000} className={inputClass} data-testid="after-sales-liability-note" />
              </FormField>
              {liabilityError && (
                <InlineAlert tone="danger" live="assertive" testId="after-sales-liability-error">
                  {liabilityError}
                </InlineAlert>
              )}
            </div>
            <div className="flex items-center justify-end gap-2 border-t border-[var(--line)] bg-[var(--subtle-bg)]/50 px-4 py-3">
              <button type="button" className="fo-btn min-h-[42px]" onClick={() => setLiabilityCase(null)} disabled={liabilityBusy}>
                {t('Cancel', '取消')}
              </button>
              <button type="button" className="fo-btn fo-btn-primary min-h-[42px]" onClick={() => void submitLiability()} disabled={liabilityBusy} data-testid="after-sales-liability-submit">
                {t('Save liability decision', '保存责任认定')}
              </button>
            </div>
          </div>
        </div>
      )}

      {statusCase && (
        <ConfirmDialog
          open
          title={t('Update after-sales status', '推进售后状态')}
          description={t('Case status moves forward only through defined transitions. COMPLETED requires all lines handled or explicitly closed by the service.', '售后状态仅可按既定流转推进；COMPLETED 需所有行已处理或明确关闭。')}
          confirmLabel={t('Update status', '更新状态')}
          busy={statusBusy}
          error={statusError}
          onCancel={() => {
            if (!statusBusy) setStatusCase(null);
          }}
          onConfirm={() => void submitStatus()}
          testId="after-sales-status-dialog"
        >
          <div className="space-y-2">
            <FormField id="after-sales-next-status" label={t('Next status', '目标状态')} required>
              <select id="after-sales-next-status" value={nextStatus} onChange={event => setNextStatus(event.target.value as AfterSalesStatus)} className={inputClass} data-testid="after-sales-next-status">
                {(NEXT_STATUSES[statusCase.status] ?? []).map(status => (
                  <option key={status} value={status}>
                    {status}
                  </option>
                ))}
              </select>
            </FormField>
            <FormField id="after-sales-status-note" label={t('Status note', '状态说明')} required={nextStatus === 'REJECTED' || nextStatus === 'CANCELLED'}>
              <textarea id="after-sales-status-note" value={statusNote} onChange={event => setStatusNote(event.target.value)} rows={2} maxLength={1000} className={inputClass} data-testid="after-sales-status-note" />
            </FormField>
          </div>
        </ConfirmDialog>
      )}
    </div>
  );
};

/** Public four-language after-sales panel (re-exported for customer order drawers). */
export { CustomerAfterSalesPanel };
export default AfterSalesOrderPanel;
