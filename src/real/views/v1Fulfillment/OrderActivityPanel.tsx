/**
 * Unified order activity panel (finance + fulfilment + after-sales logs).
 *
 * Internal scope merges the append-only records available to the viewer:
 * finance receipts/fees/settlements/refunds/reversals, fulfilment dispatches,
 * documents, packing, logistics history, delivery evidence, after-sales case
 * events and inventory corrections. Sections the viewer cannot read are
 * skipped (no request is made for them).
 *
 * Customer scope renders the public four-language timeline only.
 */
import React, { useMemo } from 'react';
import { Clock, RefreshCw } from 'lucide-react';
import { useCustomerLanguage } from '../../../i18n/customerLanguage';
import { customerTx } from '../v1Finance/customerTransactionMessages';
import { useInternalLanguage } from '../../internalLanguage';
import { useAsyncData } from '../../components/v1Ops/useAsyncData';
import { SectionCard } from '../../components/v1Ops/SectionCard';
import { ErrorState, LoadingState } from '../../components/v1Ops/states';
import {
  getOrderFulfillment,
  getOrderLedger,
  listAfterSalesCases,
  listCorrections,
} from '../../api/v1Finance';
import type {
  AfterSalesCaseDto,
  CorrectionRequestDto,
  FinanceOrderLedgerDto,
  OrderFulfillmentDetailDto,
  V1FinanceScope,
} from '../../typesV1Finance';
import {
  EmptyBlock,
  PanelError,
  SubHeading,
  afterSalesEventLabel,
  financeErrorMessage,
  financeEventLabel,
  fmtDateTime,
  fulfillmentEventLabel,
  usd,
} from '../v1Finance/financeShared';
import { CustomerTimeline } from './CustomerOrderFulfillmentPanel';

export interface OrderActivityPanelProps {
  orderId: string;
  scope?: 'admin' | 'sales' | 'customer';
  can: (permission: string) => boolean;
  onChanged?: () => void;
}

interface ActivityEntry {
  at: string;
  group: 'finance' | 'fulfilment' | 'after-sales';
  label: string;
  detail: string;
}

const FINANCE_READ_PERMISSIONS = ['finance.read', 'finance.reconcile', 'finance.review', 'finance.fee.approve', 'finance.receipt.write', 'finance.refund.approve', 'finance.refund.execute', 'finance.reversal.approve'];
const FULFILMENT_READ_PERMISSIONS = ['fulfillment.dispatch', 'fulfillment.pack', 'fulfillment.document.write', 'fulfillment.logistics.write', 'orders.read_all', 'sales.read_assigned'];
const AFTER_SALES_READ_PERMISSIONS = ['after_sales.register', 'after_sales.liability.confirm', 'orders.read_all', 'sales.read_assigned', 'after_sales.read'];

const CustomerActivity: React.FC<{ orderId: string }> = ({ orderId }) => {
  const { locale } = useCustomerLanguage();
  const tx = (en: string, values?: Record<string, string | number>) => customerTx(locale, en, values);
  const [retryTick, setRetryTick] = React.useState(0);
  return (
    <section data-testid="customer-order-activity" className="fo-card space-y-3 p-4">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-bold text-[var(--ink)]">{tx('Order progress')}</h3>
        <button type="button" className="fo-btn min-h-[42px] text-xs" onClick={() => setRetryTick(value => value + 1)} data-testid="customer-activity-refresh">
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" /> {tx('Refresh')}
        </button>
      </div>
      <CustomerTimeline key={retryTick} orderId={orderId} />
    </section>
  );
};

export const OrderActivityPanel: React.FC<OrderActivityPanelProps> = ({ orderId, scope = 'admin', can }) => {
  const { t } = useInternalLanguage();
  const customerMode = scope === 'customer';
  const readScope: V1FinanceScope = scope === 'sales' ? 'sales' : 'admin';
  const canFinance = FINANCE_READ_PERMISSIONS.some(permission => can(permission));
  const canFulfilment = FULFILMENT_READ_PERMISSIONS.some(permission => can(permission));
  const canAfterSales = AFTER_SALES_READ_PERMISSIONS.some(permission => can(permission));

  const state = useAsyncData(
    async () => {
      const safe = <T,>(promise: Promise<T>, fallback: T) => promise.catch(() => fallback);
      const [ledger, detail, cases, corrections] = await Promise.all([
        canFinance ? safe(getOrderLedger(orderId), null as FinanceOrderLedgerDto | null) : Promise.resolve(null),
        canFulfilment ? safe(getOrderFulfillment(orderId, readScope), null as OrderFulfillmentDetailDto | null) : Promise.resolve(null),
        canAfterSales ? safe(listAfterSalesCases({ orderId }, readScope), [] as AfterSalesCaseDto[]) : Promise.resolve([] as AfterSalesCaseDto[]),
        canAfterSales ? safe(listCorrections({ orderId }), [] as CorrectionRequestDto[]) : Promise.resolve([] as CorrectionRequestDto[]),
      ]);
      return { ledger, detail, cases, corrections };
    },
    [orderId, scope, canFinance, canFulfilment, canAfterSales],
    { enabled: !customerMode && (canFinance || canFulfilment || canAfterSales) }
  );

  const entries = useMemo<ActivityEntry[]>(() => {
    const list: ActivityEntry[] = [];
    const push = (at: string | null | undefined, group: ActivityEntry['group'], label: string, detail = '') => {
      if (at) list.push({ at, group, label, detail });
    };
    const ledger = state.data?.ledger;
    if (ledger?.events && ledger.events.length > 0) {
      for (const event of ledger.events) {
        const parts: string[] = [];
        if (typeof event.amountCents === 'number') parts.push(usd(event.amountCents));
        if (event.toFinancialState) parts.push(`→ ${event.toFinancialState}`);
        if (event.actorLabel) parts.push(event.actorLabel);
        push(event.createdAt, 'finance', financeEventLabel(event.eventType, t), parts.join(' · '));
      }
    } else if (ledger) {
      for (const receipt of ledger.receipts ?? []) {
        push(receipt.recordedAt ?? receipt.receivedAt, 'finance', t('Receipt recorded', '登记到账'), `${usd(receipt.amountCents)} · ${receipt.bankReference}`);
        if (receipt.status === 'REVERSED') push(receipt.reversedAt, 'finance', t('Receipt reversed', '收款冲正'), usd(receipt.amountCents));
      }
      for (const settlement of ledger.settlements ?? []) {
        push(settlement.settledAt, 'finance', t('Settlement executed', '执行核销'), `#${settlement.settlementSeq} · ${usd(settlement.totalCoveredCents)}`);
        if (settlement.reversedAt) push(settlement.reversedAt, 'finance', t('Settlement reversed', '结算冲销'), `#${settlement.settlementSeq}`);
      }
      for (const refund of ledger.refunds ?? []) {
        push(refund.requestedAt, 'finance', t('Refund requested', '申请退款'), `${refund.refundKind} · ${usd(refund.amountCents)}`);
        if (refund.decidedAt) push(refund.decidedAt, 'finance', t('Refund decided', '退款审批'), `${refund.status} · ${usd(refund.amountCents)}`);
        if (refund.executedAt) push(refund.executedAt, 'finance', t('Refund executed', '实退登记'), `${refund.refundKind} · ${usd(refund.amountCents)}`);
      }
      for (const reversal of ledger.reversals ?? []) {
        push(reversal.requestedAt, 'finance', t('Reversal requested', '申请冲销'), `${reversal.targetType} · ${reversal.reason}`);
        if (reversal.decidedAt) push(reversal.decidedAt, 'finance', t('Reversal decided', '冲销审批'), reversal.status);
        if (reversal.executedAt) push(reversal.executedAt, 'finance', t('Reversal executed', '执行冲销'), reversal.targetType);
      }
    }
    const detail = state.data?.detail;
    if (detail) {
      for (const event of detail.events ?? []) {
        const details = event.details ?? {};
        const extra: string[] = [];
        if (typeof details.estimatedLossCents === 'number') extra.push(`${t('Est. loss', '预估损失')} ${usd(details.estimatedLossCents)}`);
        push(event.createdAt, 'fulfilment', fulfillmentEventLabel(event.eventType, t), [event.warehouseName, event.actorLabel, ...extra].filter(Boolean).join(' · '));
      }
      for (const dispatch of detail.dispatches) {
        push(dispatch.postedAt, 'fulfilment', t('Dispatch posted', '登记出库'), `${dispatch.warehouseCode ?? dispatch.warehouseId} · ${(dispatch.lines ?? []).reduce((sum, line) => sum + line.quantity, 0)} PCS`);
      }
      for (const doc of detail.documents) {
        if (doc.issuedAt) push(doc.issuedAt, 'fulfilment', t('Document issued', '单据出具'), `${doc.docType} v${doc.version} · ${doc.documentNo}`);
        if (doc.publishedAt) push(doc.publishedAt, 'fulfilment', t('Document published', '单据发布'), `${doc.docType} v${doc.version}`);
      }
      for (const history of detail.logisticsHistory) {
        push(history.createdAt, 'fulfilment', t('Logistics updated', '物流更新'), `v${history.version}${history.changedFields.length ? ` · ${history.changedFields.join(', ')}` : ''}`);
      }
      for (const evidence of detail.deliveryEvidence) {
        push(evidence.capturedAt ?? evidence.createdAt, 'fulfilment', t('Delivery evidence recorded', '登记签收证据'), `${evidence.evidenceType} · ${evidence.actorLabel ?? ''}`);
      }
      if (detail.shippedAt) push(detail.shippedAt, 'fulfilment', t('Order shipped', '订单发货'), '');
      if (detail.completedAt) push(detail.completedAt, 'fulfilment', t('Order completed', '订单完成'), '');
    }
    for (const caseItem of state.data?.cases ?? []) {
      push(caseItem.openedAt, 'after-sales', t('After-sales case registered', '登记售后'), caseItem.summary);
      for (const event of caseItem.events ?? []) {
        const isSystemOverdue = event.eventType === 'NOTE_ADDED' && event.details?.systemReminder === 'AFTER_SALES_OVERDUE';
        push(
          event.createdAt,
          'after-sales',
          isSystemOverdue ? t('Overdue reminder (system)', '超期提醒（系统）') : afterSalesEventLabel(event.eventType, t),
          [event.quantity ? `${event.quantity} PCS` : '', event.actorLabel].filter(Boolean).join(' · ')
        );
      }
    }
    for (const correction of state.data?.corrections ?? []) {
      push(correction.requestedAt, 'after-sales', t('Inventory correction requested', '申请库存更正'), `${correction.requestType} · ${correction.reason}`);
      if (correction.decidedAt) push(correction.decidedAt, 'after-sales', t('Inventory correction decided', '库存更正审批'), correction.status);
      if (correction.executedAt) push(correction.executedAt, 'after-sales', t('Inventory correction executed', '库存更正执行'), correction.requestType);
    }
    return list.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  }, [state.data, t]);

  if (customerMode) {
    return <CustomerActivity orderId={orderId} />;
  }

  if (!canFinance && !canFulfilment && !canAfterSales) {
    return (
      <div data-testid="order-activity-denied" className="fo-card p-4 text-xs text-[var(--muted)]">
        {t('You do not have permission to view order activity for this order.', '当前账户无权查看该订单的动态记录。')}
      </div>
    );
  }

  if (state.error && !state.data) {
    return (
      <ErrorState
        title={t('Order activity could not be loaded', '订单动态加载失败')}
        message={financeErrorMessage(state.error, t)}
        onRetry={state.reload}
        testId="order-activity-error"
      />
    );
  }
  if (!state.data) {
    return <LoadingState variant="section" label={t('Loading order activity…', '正在加载订单动态…')} testId="order-activity-loading" />;
  }

  const sections: Array<{ key: ActivityEntry['group']; title: string; hint: string }> = [
    { key: 'finance', title: t('Finance activity', '财务动态'), hint: t('Receipts, fees, settlements, refunds, reversals.', '到账、手续费、核销、退款、冲销。') },
    { key: 'fulfilment', title: t('Fulfilment activity', '履约动态'), hint: t('Dispatches, documents, logistics, delivery evidence.', '出库、单据、物流、签收证据。') },
    { key: 'after-sales', title: t('After-sales & corrections', '售后与库存更正'), hint: t('Cases, liability/status events, inventory corrections.', '售后单、责任/状态事件、库存更正。') },
  ];

  return (
    <div data-testid="order-activity-panel" className="space-y-4">
      {state.error ? <PanelError error={state.error} onRetry={state.reload} testId="order-activity-refresh-error" /> : null}
      <SectionCard
        title={t('Order activity log', '订单动态日志')}
        description={t(
          'Read-only merged view of append-only records. User-entered notes stay verbatim; internal approval details remain restricted to the finance/after-sales panels.',
          '只追加记录的只读汇总视图；用户填写的备注保留原文；内部审批细节仍限于财务/售后面板查看。'
        )}
        actions={
          <button type="button" className="fo-btn min-h-[38px] text-[11px]" onClick={state.reload} data-testid="order-activity-refresh">
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" /> {t('Refresh', '刷新')}
          </button>
        }
        testId="order-activity"
      >
        {entries.length === 0 ? (
          <EmptyBlock testId="order-activity-empty">{t('No activity recorded yet.', '暂无动态记录。')}</EmptyBlock>
        ) : (
          <div className="space-y-4">
            {sections.map(section => {
              const items = entries.filter(entry => entry.group === section.key);
              if (items.length === 0) return null;
              return (
                <div key={section.key}>
                  <SubHeading title={section.title} hint={section.hint} />
                  <ol className="space-y-1">
                    {items.map((entry, index) => (
                      <li key={`${entry.at}-${index}`} className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 rounded-lg border border-[var(--line)] bg-white px-2.5 py-1.5 text-[11px]">
                        <Clock className="h-3 w-3 shrink-0 text-[var(--muted)]" aria-hidden="true" />
                        <span className="shrink-0 font-mono text-[10px] text-[var(--muted)]">{fmtDateTime(entry.at)}</span>
                        <span className="font-semibold">{entry.label}</span>
                        {entry.detail && <span className="min-w-0 break-words text-[var(--muted)]">{entry.detail}</span>}
                      </li>
                    ))}
                  </ol>
                </div>
              );
            })}
          </div>
        )}
      </SectionCard>
    </div>
  );
};

export default OrderActivityPanel;
