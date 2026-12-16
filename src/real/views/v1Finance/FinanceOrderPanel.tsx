/**
 * Finance panel embedded in the unified order drawer (P08 extension point).
 *
 * Exported for the OrderDrawer shell / Lead integration:
 *   <FinanceOrderPanel orderId={id} scope="admin" can={can} onChanged={refresh} />
 *
 * When `scope === 'customer'` it renders the four-language public payment
 * panel instead and never requests internal finance endpoints.
 */
import React, { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CircleDollarSign,
  ClipboardCheck,
  FileText,
  Lock,
  Plus,
  ReceiptText,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Undo2,
} from 'lucide-react';
import { useInternalLanguage } from '../../internalLanguage';
import { useAsyncData } from '../../components/v1Ops/useAsyncData';
import { SectionCard } from '../../components/v1Ops/SectionCard';
import { ConfirmDialog } from '../../components/v1Ops/ConfirmDialog';
import { FormField } from '../../components/v1Ops/FormField';
import { EmptyState, ErrorState, InlineAlert, LoadingState } from '../../components/v1Ops/states';
import {
  closeReview,
  downloadFeeEvidence,
  downloadOfflinePurchaseVoucher,
  downloadReceiptVoucher,
  downloadRefundVoucher,
  getOrderLedger,
  getReconciliation,
  listAnomalies,
  listBankAccounts,
  listFeeApprovals,
  listReviews,
  listRiskFreezes,
  makeIdempotencyKey,
  uploadPrivateAttachment,
} from '../../api/v1Finance';
import type {
  BankAccountDto,
  FeeApprovalDto,
  FinanceAnomalyDto,
  FinanceOrderLedgerDto,
  FinanceReviewDto,
  ReconciliationRowDto,
  RefundRequestDto,
  ReversalDto,
  RiskFreezeDto,
} from '../../typesV1Finance';
import {
  AccessDenied,
  DownloadButton,
  EmptyBlock,
  FinanceBadge,
  PanelError,
  SubHeading,
  SummaryGrid,
  anomalySourceLabel,
  financeErrorMessage,
  financeEventLabel,
  fmtDate,
  fmtDateTime,
  freezeTypeLabel,
  inputClass,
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
  type OrderSelectOption,
} from './financeActions';
import { CustomerOrderFinancePanel } from './CustomerOrderFinancePanel';

export interface OrderPanelProps {
  orderId: string;
  /** `customer` renders the public four-language panel and never calls internal APIs. */
  scope?: 'admin' | 'sales' | 'customer';
  can: (permission: string) => boolean;
  onChanged?: () => void;
}

const FINANCE_PERMISSIONS = [
  'finance.read',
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

interface PanelData {
  ledger: FinanceOrderLedgerDto | null;
  row: ReconciliationRowDto | null;
  fees: FeeApprovalDto[];
  reviews: FinanceReviewDto[];
  anomalies: FinanceAnomalyDto[];
  freezes: RiskFreezeDto[];
  bankAccounts: BankAccountDto[];
}

function settledSum<T>(items: T[], isOk: (item: T) => boolean, amount: (item: T) => number): number {
  return items.filter(isOk).reduce((sum, item) => sum + amount(item), 0);
}

export const FinanceOrderPanel: React.FC<OrderPanelProps> = ({ orderId, scope = 'admin', can, onChanged }) => {
  const { t } = useInternalLanguage();
  const canRead = can('finance.read');
  const canReview = canRead || can('finance.review');
  const canFee = canRead || can('finance.fee.approve');
  const canAnyFinance = FINANCE_PERMISSIONS.some(permission => can(permission));

  const state = useAsyncData<PanelData>(
    async () => {
      const safe = <T,>(promise: Promise<T>, fallback: T): Promise<T> => promise.catch(() => fallback);
      const [ledger, recon, fees, reviews, anomalies, freezes, bankAccounts] = await Promise.all([
        // Detailed finance data requires finance.read; fee approvers without
        // finance.read get the limited fee-approval view instead of a 403 error.
        canRead ? getOrderLedger(orderId) : Promise.resolve(null),
        canRead ? safe(getReconciliation({ orderId }), { rows: [] as ReconciliationRowDto[] }) : Promise.resolve({ rows: [] as ReconciliationRowDto[] }),
        canFee ? safe(listFeeApprovals({ orderId }), [] as FeeApprovalDto[]) : Promise.resolve([] as FeeApprovalDto[]),
        canReview ? safe(listReviews({ orderId }), [] as FinanceReviewDto[]) : Promise.resolve([] as FinanceReviewDto[]),
        canReview ? safe(listAnomalies({ orderId }), [] as FinanceAnomalyDto[]) : Promise.resolve([] as FinanceAnomalyDto[]),
        canReview ? safe(listRiskFreezes({ orderId }), [] as RiskFreezeDto[]) : Promise.resolve([] as RiskFreezeDto[]),
        can('finance.refund.execute') ? safe(listBankAccounts(), [] as BankAccountDto[]) : Promise.resolve([] as BankAccountDto[]),
      ]);
      return {
        ledger,
        row: recon.rows.find(item => item.orderId === orderId) ?? null,
        fees,
        reviews,
        anomalies,
        freezes,
        bankAccounts,
      };
    },
    [orderId, scope, canRead, canReview, canFee],
    { enabled: scope !== 'customer' && canAnyFinance }
  );

  const [settleOpen, setSettleOpen] = useState(false);
  const [receiptOpen, setReceiptOpen] = useState(false);
  const [feeRequestOpen, setFeeRequestOpen] = useState(false);
  const [feeDecision, setFeeDecision] = useState<{ fee: FeeApprovalDto; decision: 'APPROVE' | 'REJECT' | 'CANCEL' } | null>(null);
  const [refundRequest, setRefundRequest] = useState<{ kind?: 'GOODS' | 'OVERPAYMENT'; amountCents?: number } | null>(null);
  const [refundDecision, setRefundDecision] = useState<{ refund: RefundRequestDto; decision: 'APPROVE' | 'REJECT' } | null>(null);
  const [refundExecute, setRefundExecute] = useState<RefundRequestDto | null>(null);
  const [reversalRequestOpen, setReversalRequestOpen] = useState(false);
  const [reversalDecision, setReversalDecision] = useState<{ reversal: ReversalDto; decision: 'APPROVE' | 'REJECT' } | null>(null);
  const [reversalExecute, setReversalExecute] = useState<ReversalDto | null>(null);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [reviewClose, setReviewClose] = useState<FinanceReviewDto | null>(null);
  const [reviewCloseNote, setReviewCloseNote] = useState('');
  const [reviewCloseBusy, setReviewCloseBusy] = useState(false);
  const [reviewCloseError, setReviewCloseError] = useState('');
  const [anomalyCreateOpen, setAnomalyCreateOpen] = useState(false);
  const [anomalyResolve, setAnomalyResolve] = useState<FinanceAnomalyDto | null>(null);
  const [freezeRelease, setFreezeRelease] = useState<RiskFreezeDto | null>(null);
  const [notice, setNotice] = useState('');
  const [actionError, setActionError] = useState('');
  const reviewCloseKey = useRef('');

  const refresh = (message?: string) => {
    if (message) {
      setNotice(message);
      setActionError('');
    }
    state.reload();
    onChanged?.();
  };

  const data = state.data;
  const ledger = data?.ledger;
  const row = data?.row;
  const fees = data?.fees ?? [];
  const reviews = data?.reviews ?? [];
  const anomalies = data?.anomalies ?? [];
  const freezes = data?.freezes ?? [];
  const bankAccounts = data?.bankAccounts ?? [];
  const receipts = ledger?.receipts ?? [];
  const settlements = ledger?.settlements ?? [];
  const refunds = ledger?.refunds ?? [];
  const reversals = ledger?.reversals ?? [];
  const activeSettlement = settlements.find(settlement => settlement.status === 'ACTIVE') ?? null;

  const orderTotalCents =
    row?.orderTotalCents ??
    ledger?.orderTotalCents ??
    (typeof ledger?.summary?.orderTotalCents === 'number' ? ledger.summary.orderTotalCents : 0);
  const receiptGoods = settledSum(receipts, receipt => receipt.status === 'ACTIVE', receipt => receipt.allocation?.goodsAmountCents ?? 0);
  const receiptOverpay = settledSum(receipts, receipt => receipt.status === 'ACTIVE', receipt => receipt.allocation?.overpaymentCents ?? 0);
  const goodsRefunded = settledSum(refunds, refund => refund.status === 'EXECUTED' && refund.refundKind === 'GOODS', refund => refund.amountCents);
  const overpayRefunded = settledSum(refunds, refund => refund.status === 'EXECUTED' && refund.refundKind === 'OVERPAYMENT', refund => refund.amountCents);
  const effectiveGoodsCashCents = row?.effectiveGoodsCashCents ?? Math.max(0, receiptGoods - goodsRefunded);
  const approvedUnappliedFeeCents = row?.approvedUnappliedFeeCents ?? settledSum(fees, fee => fee.status === 'APPROVED' && !fee.appliedSettlementId, fee => fee.amountCents);
  const pendingOverpaymentCents = row?.pendingOverpaymentCents ?? Math.max(0, receiptOverpay - overpayRefunded);
  const coverageCents = effectiveGoodsCashCents + approvedUnappliedFeeCents;
  const outstandingCents = row?.outstandingCents ?? Math.max(0, orderTotalCents - coverageCents);
  const refundedCents = row?.refundedCents ?? goodsRefunded + overpayRefunded;
  const financialState = row?.financialState ?? ledger?.financialState ?? 'UNPAID';
  const riskState = row?.riskState ?? ledger?.riskState ?? 'NORMAL';
  const activeFreezes = freezes.filter(freeze => freeze.status === 'ACTIVE');
  const openAnomalies = anomalies.filter(anomaly => anomaly.status === 'OPEN' || anomaly.status === 'INVESTIGATING');
  const pendingRefunds = refunds.filter(refund => refund.status === 'PENDING');
  const approvedRefunds = refunds.filter(refund => refund.status === 'APPROVED');

  const orderOptions: OrderSelectOption[] = useMemo(
    () => [
      {
        orderId,
        orderNo: row?.orderNo ?? ledger?.orderNo ?? orderId,
        customerName: row?.customerName ?? row?.companyName,
        orderTotalCents,
        effectiveGoodsCashCents,
        approvedUnappliedFeeCents,
        outstandingCents,
        pendingOverpaymentCents,
        refundedCents,
        financialState,
      },
    ],
    [
      orderId,
      row?.orderNo,
      row?.customerName,
      row?.companyName,
      ledger?.orderNo,
      orderTotalCents,
      effectiveGoodsCashCents,
      approvedUnappliedFeeCents,
      outstandingCents,
      pendingOverpaymentCents,
      refundedCents,
      financialState,
    ]
  );

  const settleRow = {
    orderId,
    orderNo: row?.orderNo ?? ledger?.orderNo,
    customerName: row?.customerName ?? row?.companyName,
    companyName: row?.companyName,
    orderTotalCents,
    effectiveGoodsCashCents,
    approvedUnappliedFeeCents,
    coverageCents,
    outstandingCents,
    pendingOverpaymentCents,
    refundedCents,
    financialState,
    riskState,
    activeSettlementId: activeSettlement?.id ?? null,
  };

  const activity = useMemo(() => {
    const entries: Array<{ at: string; label: string; detail: string }> = [];
    const push = (at: string | null | undefined, label: string, detail: string) => {
      if (at) entries.push({ at, label, detail });
    };
    // Prefer the server's append-only event stream when present.
    const serverEvents = ledger?.events ?? [];
    if (serverEvents.length > 0) {
      for (const event of serverEvents) {
        const parts: string[] = [];
        if (typeof event.amountCents === 'number') parts.push(usd(event.amountCents));
        if (event.fromFinancialState || event.toFinancialState) {
          parts.push(`${event.fromFinancialState ?? '—'} → ${event.toFinancialState ?? '—'}`);
        }
        if (event.actorLabel) parts.push(event.actorLabel);
        push(event.createdAt, financeEventLabel(event.eventType, t), parts.join(' · '));
      }
    }
    for (const receipt of receipts) {
      push(receipt.recordedAt ?? receipt.receivedAt, t('Receipt recorded', '登记到账'), `${usd(receipt.amountCents)} · ${receipt.bankReference}`);
      if (receipt.status === 'REVERSED') push(receipt.reversedAt, t('Receipt reversed', '收款冲正'), `${usd(receipt.amountCents)} · ${receipt.bankReference}`);
    }
    for (const fee of fees) {
      push(fee.requestedAt, t('Fee requested', '申请手续费'), `${usd(fee.amountCents)} · ${fee.reason}`);
      if (fee.decidedAt) push(fee.decidedAt, `${t('Fee', '手续费')} ${fee.status}`, `${usd(fee.amountCents)} · ${fee.decidedByLabel ?? ''}`);
    }
    for (const settlement of settlements) {
      push(settlement.settledAt, t('Settlement executed', '执行核销'), `#${settlement.settlementSeq} · ${usd(settlement.totalCoveredCents)}`);
      if (settlement.reversedAt) push(settlement.reversedAt, t('Settlement reversed', '结算冲销'), `#${settlement.settlementSeq}`);
    }
    for (const refund of refunds) {
      push(refund.requestedAt, t('Refund requested', '申请退款'), `${refund.refundKind} · ${usd(refund.amountCents)}`);
      if (refund.decidedAt) push(refund.decidedAt, `${t('Refund', '退款')} ${refund.status}`, `${usd(refund.amountCents)} · ${refund.decidedByLabel ?? ''}`);
      if (refund.executedAt) push(refund.executedAt, t('Refund executed', '实退登记'), `${refund.refundKind} · ${usd(refund.amountCents)}`);
    }
    for (const reversal of reversals) {
      push(reversal.requestedAt, t('Reversal requested', '申请冲销'), `${reversal.targetType} · ${reversal.reason}`);
      if (reversal.decidedAt) push(reversal.decidedAt, `${t('Reversal', '冲销')} ${reversal.status}`, reversal.decidedByLabel ?? '');
      if (reversal.executedAt) push(reversal.executedAt, t('Reversal executed', '执行冲销'), `${reversal.targetType} · ${reversal.executedByLabel ?? ''}`);
    }
    for (const review of reviews) {
      push(review.checkedAt, t('Spot check recorded', '登记抽查'), `${review.status}${review.findings ? ` · ${review.findings}` : ''}`);
      if (review.closedAt) push(review.closedAt, t('Spot check closed', '抽查关闭'), review.closeNote ?? '');
    }
    for (const anomaly of anomalies) {
      push(anomaly.detectedAt, t('Anomaly opened', '创建异常'), `${anomaly.severity} · ${anomaly.title}`);
      if (anomaly.resolvedAt) push(anomaly.resolvedAt, t('Anomaly resolved', '异常处理'), `${anomaly.status} · ${anomaly.resolutionNote ?? ''}`);
    }
    for (const freeze of freezes) {
      push(freeze.createdAt, t('Risk freeze created', '创建风险冻结'), `${freezeTypeLabel(freeze.freezeType, t)} · ${freeze.reason}`);
      if (freeze.releasedAt) push(freeze.releasedAt, t('Risk freeze released', '解除风险冻结'), freeze.releaseNote ?? '');
    }
    return entries.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0)).slice(0, 30);
  }, [ledger?.events, receipts, fees, settlements, refunds, reversals, reviews, anomalies, freezes, t]);

  /* Customer scope: public four-language panel only. */
  if (scope === 'customer') {
    return <CustomerOrderFinancePanel orderId={orderId} />;
  }

  if (!canAnyFinance) {
    return <AccessDenied required="finance.read" />;
  }

  const openReviewClose = (review: FinanceReviewDto) => {
    reviewCloseKey.current = makeIdempotencyKey('review-close');
    setReviewCloseNote('');
    setReviewCloseError('');
    setReviewClose(review);
  };

  const submitReviewClose = async () => {
    if (!reviewClose || reviewCloseBusy) return;
    setReviewCloseBusy(true);
    setReviewCloseError('');
    try {
      await closeReview(reviewClose.id, {
        outcome: 'CLOSED',
        ...(reviewCloseNote.trim() ? { note: reviewCloseNote.trim() } : {}),
        idempotencyKey: reviewCloseKey.current,
      });
      setReviewClose(null);
      refresh(t('Spot check closed.', '抽查已关闭。'));
    } catch (caught) {
      setReviewCloseError(financeErrorMessage(caught, t));
    } finally {
      setReviewCloseBusy(false);
    }
  };

  /* Fee approvers / refund requesters without finance.read: show only the
     actions their dedicated permissions allow; never call read-only endpoints
     (GET /fee-approvals permits finance.fee.approve; POST /refunds permits
     finance.refund.request and validates refundable caps server-side). */
  if (!canRead) {
    const canFeeRequest = can('finance.fee.approve') || can('finance.receipt.write') || can('finance.reconcile');
    const canRefundRequest = can('finance.refund.request');
    if (!canFeeRequest && !canRefundRequest) return <AccessDenied required="finance.read" />;
    if (state.error && !data) {
      return (
        <ErrorState
          title={t('Fee approvals could not be loaded', '手续费审批加载失败')}
          message={financeErrorMessage(state.error, t)}
          onRetry={state.reload}
          testId="finance-order-panel-error"
        />
      );
    }
    if (!data) {
      return <LoadingState variant="section" label={t('Loading fee approvals…', '正在加载手续费申请…')} testId="finance-order-panel-loading" />;
    }
    return (
      <div data-testid="finance-order-panel-limited" className="space-y-4">
        <InlineAlert tone="info" testId="finance-order-limited-note">
          {t(
            'Your account can act on fee approvals and/or refund requests for this order but does not hold finance.read, so receipts, settlement, risk details and refund history are hidden.',
            '当前账户可处理本订单的手续费审批和/或退款申请，但未持有 finance.read 权限，因此不显示到账、核销、风险明细与退款历史。'
          )}
        </InlineAlert>
        {notice && (
          <InlineAlert tone="success" live="polite" dismissible onDismiss={() => setNotice('')} testId="finance-order-notice">
            {notice}
          </InlineAlert>
        )}
        {canRefundRequest && (
          <SectionCard
            title={t('Request a refund for this order', '为本订单申请退款')}
            description={t(
              'Overpayment refunds and goods refunds are separate. Requests are validated server-side against the refundable amount (overpayment due or effective goods cash) and require admin approval + actual execution. Refunds never change stock automatically.',
              '超付退款与商品退款分开；申请金额由服务端按可退额度（待退超付或有效货款到账）校验，需管理员批准并登记实退；退款不自动变更库存。'
            )}
            actions={
              <button type="button" className="fo-btn fo-btn-primary min-h-[38px] text-[11px]" data-testid="finance-order-request-refund" onClick={() => setRefundRequest({})}>
                <Undo2 className="h-3.5 w-3.5" aria-hidden="true" /> {t('Request refund', '申请退款')}
              </button>
            }
            testId="finance-order-limited-refund"
          >
            <div className="text-[11px] leading-relaxed text-[var(--muted)]">
              {t(
                'The refundable amount is checked when you submit; if the amount exceeds what is refundable the server returns the remaining refundable amount. Checking the full payment history requires finance.read.',
                '提交时会校验可退额度；若超过可退金额，服务端会返回剩余可退额度。查看完整收付历史需要 finance.read 权限。'
              )}
            </div>
          </SectionCard>
        )}
        {canFeeRequest && (
        <SectionCard
          title={t('Bank-fee approvals', '手续费审批')}
          description={t('Approval does not settle the order; fees never count toward personal performance.', '批准不会自动核销；手续费不计入个人业绩。')}
          actions={
            canFeeRequest && (
              <button type="button" className="fo-btn min-h-[36px] text-[11px]" data-testid="finance-order-fee-add" onClick={() => setFeeRequestOpen(true)}>
                <Plus className="h-3.5 w-3.5" aria-hidden="true" /> {t('Request fee', '申请手续费')}
              </button>
            )
          }
          testId="finance-order-fees"
        >
          {fees.length === 0 ? (
            <EmptyBlock testId="finance-order-fees-empty">{t('No fee requests for this order.', '该订单暂无手续费申请。')}</EmptyBlock>
          ) : (
            <ul className="space-y-2">
              {fees.map(fee => (
                <li key={fee.id} className="rounded-xl border border-[var(--line)] bg-white p-3" data-testid={`finance-order-fee-${fee.id}`}>
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span className="font-bold tabular-nums">{usd(fee.amountCents)}</span>
                        <FinanceBadge kind="approval" value={fee.status} />
                        <span className="text-[11px] text-[var(--muted)]">{fee.requestedByLabel} · {fmtDateTime(fee.requestedAt)}</span>
                      </div>
                      <div className="mt-1 text-[11px] text-[var(--muted)]">{fee.reason}</div>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {fee.status === 'PENDING' && can('finance.fee.approve') && (
                        <>
                          <button type="button" className="fo-btn fo-btn-primary min-h-[34px] px-2.5 text-[11px]" data-testid={`finance-order-fee-approve-${fee.id}`} onClick={() => setFeeDecision({ fee, decision: 'APPROVE' })}>
                            {t('Approve', '批准')}
                          </button>
                          <button type="button" className="fo-btn min-h-[34px] px-2.5 text-[11px]" data-testid={`finance-order-fee-reject-${fee.id}`} onClick={() => setFeeDecision({ fee, decision: 'REJECT' })}>
                            {t('Reject', '拒绝')}
                          </button>
                        </>
                      )}
                      {fee.status === 'APPROVED' && !fee.appliedSettlementId && can('finance.fee.approve') && (
                        <button type="button" className="fo-btn min-h-[34px] px-2.5 text-[11px]" onClick={() => setFeeDecision({ fee, decision: 'CANCEL' })}>
                          {t('Cancel fee', '取消手续费')}
                        </button>
                      )}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </SectionCard>
        )}
        {refundRequest && (
          <RefundRequestDialog
            orderId={orderId}
            orderOptions={orderOptions}
            defaultKind={refundRequest.kind}
            defaultAmountCents={refundRequest.amountCents}
            scope={scope}
            onClose={() => setRefundRequest(null)}
            onDone={() => {
              setRefundRequest(null);
              refresh(t('Refund request submitted for admin approval.', '退款申请已提交管理员审批。'));
            }}
          />
        )}
        {feeRequestOpen && (
          <FeeRequestDialog
            orderId={orderId}
            orderOptions={orderOptions}
            scope={scope}
            onClose={() => setFeeRequestOpen(false)}
            onDone={() => {
              setFeeRequestOpen(false);
              refresh(t('Fee request submitted.', '手续费申请已提交。'));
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
              refresh(t('Fee decision recorded.', '手续费审批已记录。'));
            }}
          />
        )}
      </div>
    );
  }

  if (state.error && !data) {
    return (
      <ErrorState
        title={t('Finance data could not be loaded', '财务数据加载失败')}
        message={financeErrorMessage(state.error, t)}
        onRetry={state.reload}
        testId="finance-order-panel-error"
      />
    );
  }

  if (!data) {
    return <LoadingState variant="section" label={t('Loading finance details…', '正在加载财务明细…')} testId="finance-order-panel-loading" />;
  }

  return (
    <div data-testid="finance-order-panel" className="space-y-4">
      {/* Header & actions */}
      <section className="fo-card p-4" aria-label={t('Finance overview', '财务概览')}>
        <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-sm font-bold">{row?.orderNo ?? ledger?.orderNo ?? orderId}</span>
              <FinanceBadge kind="financial" value={financialState} />
              <FinanceBadge kind="risk" value={riskState} />
              {ledger?.orderStatus && <FinanceBadge kind="orderStatus" value={ledger.orderStatus} />}
            </div>
            <div className="mt-1 text-[11px] text-[var(--muted)]">
              {row?.customerName ?? row?.companyName ?? '—'}
              {activeSettlement ? ` · ${t('Settlement', '结算')} #${activeSettlement.settlementSeq}` : ''}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {can('finance.receipt.write') && (
              <button type="button" className="fo-btn min-h-[38px] text-[11px]" data-testid="finance-order-record-receipt" onClick={() => setReceiptOpen(true)}>
                <ReceiptText className="h-3.5 w-3.5" aria-hidden="true" /> {t('Record receipt', '登记到账')}
              </button>
            )}
            {(can('finance.fee.approve') || can('finance.receipt.write') || can('finance.reconcile')) && (
              <button type="button" className="fo-btn min-h-[38px] text-[11px]" data-testid="finance-order-request-fee" onClick={() => setFeeRequestOpen(true)}>
                <Plus className="h-3.5 w-3.5" aria-hidden="true" /> {t('Request fee', '申请手续费')}
              </button>
            )}
            {(can('finance.refund.request') || can('finance.refund.approve') || can('finance.reconcile')) && (
              <button type="button" className="fo-btn min-h-[38px] text-[11px]" data-testid="finance-order-request-refund" onClick={() => setRefundRequest({})}>
                <Undo2 className="h-3.5 w-3.5" aria-hidden="true" /> {t('Request refund', '申请退款')}
              </button>
            )}
            {(can('finance.reconcile') || can('finance.reversal.approve')) && (
              <button type="button" className="fo-btn min-h-[38px] text-[11px]" data-testid="finance-order-request-reversal" onClick={() => setReversalRequestOpen(true)}>
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" /> {t('Request reversal', '申请冲销')}
              </button>
            )}
            {can('finance.review') && (
              <button type="button" className="fo-btn min-h-[38px] text-[11px]" data-testid="finance-order-record-review" onClick={() => setReviewOpen(true)}>
                <ClipboardCheck className="h-3.5 w-3.5" aria-hidden="true" /> {t('Spot check', '财务抽查')}
              </button>
            )}
            <button type="button" className="fo-btn min-h-[38px] text-[11px]" onClick={() => state.reload()} data-testid="finance-order-refresh">
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" /> {t('Refresh', '刷新')}
            </button>
          </div>
        </div>

        <SummaryGrid
          testId="finance-order-summary"
          items={[
            { label: t('Receivable', '应收'), value: usd(orderTotalCents), testId: 'finance-sum-order-total' },
            { label: t('Effective goods cash', '有效货款到账'), value: usd(effectiveGoodsCashCents), testId: 'finance-sum-goods-cash' },
            { label: t('Approved unapplied fees', '已批未应用手续费'), value: usd(approvedUnappliedFeeCents), testId: 'finance-sum-fees' },
            { label: t('Coverage', '覆盖合计'), value: usd(coverageCents), hint: t('Goods cash + approved fees', '货款到账 + 已批手续费'), testId: 'finance-sum-coverage' },
            { label: t('Outstanding', '未结清'), value: usd(outstandingCents), tone: outstandingCents > 0 ? 'warning' : 'default', testId: 'finance-sum-outstanding' },
            { label: t('Pending overpayment', '待退超付'), value: usd(pendingOverpaymentCents), tone: pendingOverpaymentCents > 0 ? 'warning' : 'default', testId: 'finance-sum-overpay' },
            { label: t('Refunded', '已退款'), value: usd(refundedCents), testId: 'finance-sum-refunded' },
            {
              label: t('Dispatch gate', '出库门禁'),
              value: financialState === 'SETTLED' && riskState === 'NORMAL' && activeFreezes.length === 0
                ? t('Clear to dispatch', '可出库')
                : t('Blocked', '已阻断'),
              tone: financialState === 'SETTLED' && riskState === 'NORMAL' && activeFreezes.length === 0 ? 'success' : 'danger',
              hint: t('Requires settled, normal risk and no active freeze', '需已结清、风险正常且无生效冻结'),
              testId: 'finance-sum-gate',
            },
          ]}
        />

        {(riskState === 'FROZEN' || activeFreezes.length > 0) && (
          <InlineAlert tone="danger" className="mt-3" title={t('Risk freeze active — dispatch is blocked', '风险冻结生效中 — 出库被阻断')} testId="finance-order-frozen-alert">
            {activeFreezes.length
              ? activeFreezes.map(freeze => `${freezeTypeLabel(freeze.freezeType, t)}: ${freeze.reason}`).join(' · ')
              : t('The order risk state is FROZEN.', '订单风险状态为冻结。')}
          </InlineAlert>
        )}
        {pendingOverpaymentCents > 0 && (
          <InlineAlert tone="warning" className="mt-3" testId="finance-order-overpay-alert">
            {t(
              `Pending overpayment ${usd(pendingOverpaymentCents)}: it is not store credit and counts toward neither performance nor purchase ledger. Dispatch stays blocked until an overpayment refund is executed.`,
              `待退超付 ${usd(pendingOverpaymentCents)}：不形成客户余额，也不计入业绩/采购台账；超付退款实际执行前发货保持阻断。`
            )}
          </InlineAlert>
        )}
        {approvedRefunds.length > 0 && (
          <InlineAlert tone="warning" className="mt-3" testId="finance-order-refund-pending-alert">
            {t(
              'An approved refund is awaiting actual execution. The order is blocked from dispatch (REFUND_PENDING) until the finance operator registers the refund voucher.',
              '存在已批准待实退的退款；在财务登记实际退款凭证前，订单处于“退款待执行”并阻断发货。'
            )}
          </InlineAlert>
        )}
      </section>

      {notice && (
        <InlineAlert tone="success" live="polite" dismissible onDismiss={() => setNotice('')} testId="finance-order-notice">
          {notice}
        </InlineAlert>
      )}
      {actionError && (
        <InlineAlert tone="danger" live="assertive" dismissible onDismiss={() => setActionError('')} testId="finance-order-action-error">
          {actionError}
        </InlineAlert>
      )}

      {/* Settlement */}
      <SectionCard
        title={t('Settlement & fulfilment lock', '核销与履约锁定')}
        description={t(
          'Settlement requires effective goods cash + approved unapplied fees = receivable, no active settlement and no dispatch. Reversal appends correcting entries; it never edits the original settlement.',
          '核销需满足：有效货款到账 + 已批未应用手续费 = 应收，且无生效结算、无出库。冲销只追加反向分录，不修改原始结算。'
        )}
        actions={
          can('finance.reconcile') && !activeSettlement ? (
            <button
              type="button"
              className="fo-btn fo-btn-primary min-h-[38px] text-[11px]"
              data-testid="finance-order-settle-open"
              onClick={() => {
                setActionError('');
                setSettleOpen(true);
              }}
            >
              <CircleDollarSign className="h-3.5 w-3.5" aria-hidden="true" /> {t('Settle order', '整单核销')}
            </button>
          ) : undefined
        }
        testId="finance-order-settlement"
      >
        {activeSettlement ? (
          <div className="space-y-2" data-testid="finance-order-active-settlement">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <FinanceBadge kind="receipt" value={activeSettlement.status} />
              <span className="font-mono font-bold">#{activeSettlement.settlementSeq}</span>
              <span className="text-[var(--muted)]">{fmtDateTime(activeSettlement.settledAt)}</span>
              {activeSettlement.settledByLabel && <span className="text-[var(--muted)]">· {activeSettlement.settledByLabel}</span>}
            </div>
            <div className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
              <div className="rounded-lg border border-[var(--line)] bg-white px-2.5 py-2">
                <div className="text-[10px] text-[var(--muted)]">{t('Order total', '订单应收')}</div>
                <div className="font-bold tabular-nums">{usd(activeSettlement.orderTotalCents)}</div>
              </div>
              <div className="rounded-lg border border-[var(--line)] bg-white px-2.5 py-2">
                <div className="text-[10px] text-[var(--muted)]">{t('Goods cash', '货款到账')}</div>
                <div className="font-bold tabular-nums">{usd(activeSettlement.goodsCashCents)}</div>
              </div>
              <div className="rounded-lg border border-[var(--line)] bg-white px-2.5 py-2">
                <div className="text-[10px] text-[var(--muted)]">{t('Approved fees', '已批手续费')}</div>
                <div className="font-bold tabular-nums">{usd(activeSettlement.approvedFeeCents)}</div>
              </div>
              <div className="rounded-lg border border-[var(--line)] bg-white px-2.5 py-2">
                <div className="text-[10px] text-[var(--muted)]">{t('Overpayment at settlement', '核销时超付')}</div>
                <div className="font-bold tabular-nums">{usd(activeSettlement.overpaymentPendingCents)}</div>
              </div>
            </div>
          </div>
        ) : (
          <EmptyBlock testId="finance-order-no-settlement">
            {t('This order has no active settlement yet.', '该订单尚未核销。')}
            {can('finance.reconcile') && (
              <span className="mt-1 block text-[11px]">
                {outstandingCents > 0
                  ? t(`Outstanding ${usd(outstandingCents)} must be covered before settlement.`, `仍需覆盖未结清 ${usd(outstandingCents)} 后才可核销。`)
                  : effectiveGoodsCashCents <= 0
                    ? t('At least some goods cash must be received before settlement.', '核销前必须至少收到部分货款。')
                    : t('You can settle this order now.', '当前可执行整单核销。')}
              </span>
            )}
          </EmptyBlock>
        )}
        {settlements.length > 1 && (
          <div className="mt-3 space-y-1.5">
            <SubHeading title={t('Settlement history', '结算历史')} />
            <ul className="space-y-1 text-[11px]">
              {settlements.map(settlement => (
                <li key={settlement.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-[var(--line)] bg-white px-2.5 py-1.5">
                  <span className="font-mono font-bold">#{settlement.settlementSeq}</span>
                  <FinanceBadge kind="receipt" value={settlement.status} />
                  <span>{usd(settlement.totalCoveredCents)}</span>
                  <span className="text-[var(--muted)]">{fmtDateTime(settlement.settledAt)}</span>
                  {settlement.reversedAt && <span className="text-rose-700">{t('reversed', '已冲销')} {fmtDateTime(settlement.reversedAt)}</span>}
                </li>
              ))}
            </ul>
          </div>
        )}
      </SectionCard>

      {/* Receipts */}
      <SectionCard
        title={t('Receipts & allocations', '收款与分配')}
        description={t(
          'Each receipt belongs to exactly one order. Reversed receipts keep their original row; the allocation reference chain stays traceable.',
          '每笔收款仅归属一个订单；冲正记录保留原始行，分配与引用链可追溯。'
        )}
        testId="finance-order-receipts"
      >
        {receipts.length === 0 ? (
          <EmptyBlock testId="finance-order-receipts-empty">{t('No receipts recorded yet.', '暂无到账记录。')}</EmptyBlock>
        ) : (
          <div className="overflow-x-auto">
            <table className="fo-table w-full min-w-[640px] text-xs">
              <thead>
                <tr>
                  <th>{t('Received', '到账时间')}</th>
                  <th>{t('Bank reference', '银行流水号')}</th>
                  <th>{t('Payer', '付款方')}</th>
                  <th className="text-right">{t('Amount', '金额')}</th>
                  <th className="text-right">{t('Goods / Overpay', '货款 / 超付')}</th>
                  <th>{t('Status', '状态')}</th>
                  <th>{t('Voucher', '凭证')}</th>
                </tr>
              </thead>
              <tbody>
                {receipts.map(receipt => (
                  <tr key={receipt.id} data-testid={`finance-order-receipt-${receipt.id}`}>
                    <td>{fmtDateTime(receipt.recordedAt ?? receipt.receivedAt)}</td>
                    <td className="font-mono">{receipt.bankReference}</td>
                    <td>{receipt.payerName}</td>
                    <td className="text-right tabular-nums">{usd(receipt.amountCents)}</td>
                    <td className="text-right tabular-nums">
                      {usd(receipt.allocation?.goodsAmountCents ?? 0)} / {usd(receipt.allocation?.overpaymentCents ?? 0)}
                    </td>
                    <td>
                      <FinanceBadge kind="receipt" value={receipt.status} />
                      {receipt.allocation?.appliedSettlementId && (
                        <span className="ml-1 inline-flex items-center gap-1 text-[10px] text-[var(--muted)]">
                          <Lock className="h-3 w-3" aria-hidden="true" /> {t('applied', '已应用')}
                        </span>
                      )}
                    </td>
                    <td>
                      {receipt.voucher ? (
                        <DownloadButton compact label={t('Voucher', '凭证')} onClick={() => downloadReceiptVoucher(receipt.id)} testId={`finance-order-receipt-voucher-${receipt.id}`} />
                      ) : (
                        <span className="text-[10px] text-[var(--muted)]">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </SectionCard>

      {/* Fee approvals */}
      <SectionCard
        title={t('Bank-fee approvals', '手续费审批')}
        description={t('Fees count toward coverage only after approval and are excluded from personal performance. Approval does not settle the order.', '手续费批准后才计入覆盖，且不计入个人业绩；批准不会自动核销。')}
        actions={
          (can('finance.receipt.write') || can('finance.fee.approve') || can('finance.reconcile')) && (
            <button type="button" className="fo-btn min-h-[36px] text-[11px]" data-testid="finance-order-fee-add" onClick={() => setFeeRequestOpen(true)}>
              <Plus className="h-3.5 w-3.5" aria-hidden="true" /> {t('Request fee', '申请手续费')}
            </button>
          )
        }
        testId="finance-order-fees"
      >
        {fees.length === 0 ? (
          <EmptyBlock testId="finance-order-fees-empty">{t('No fee requests for this order.', '该订单暂无手续费申请。')}</EmptyBlock>
        ) : (
          <ul className="space-y-2">
            {fees.map(fee => (
              <li key={fee.id} className="rounded-xl border border-[var(--line)] bg-white p-3" data-testid={`finance-order-fee-${fee.id}`}>
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="font-bold tabular-nums">{usd(fee.amountCents)}</span>
                      <FinanceBadge kind="approval" value={fee.status} />
                      {fee.appliedSettlementId && <span className="text-[10px] text-[var(--muted)]">{t('applied to settlement', '已应用于结算')}</span>}
                      <span className="text-[11px] text-[var(--muted)]">{fee.requestedByLabel} · {fmtDateTime(fee.requestedAt)}</span>
                    </div>
                    <div className="mt-1 text-[11px] text-[var(--muted)]">{fee.reason}</div>
                    {fee.bankReference && <div className="mt-0.5 font-mono text-[10px] text-[var(--muted)]">ref: {fee.bankReference}</div>}
                    {fee.decisionNote && <div className="mt-1 text-[11px] text-[var(--muted)]">{t('Note', '备注')}: {fee.decisionNote}</div>}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {fee.evidence && (
                      <DownloadButton compact label={t('Evidence', '证明材料')} onClick={() => downloadFeeEvidence(fee.id)} testId={`finance-order-fee-evidence-${fee.id}`} />
                    )}
                    {fee.status === 'PENDING' && can('finance.fee.approve') && (
                      <>
                        <button type="button" className="fo-btn fo-btn-primary min-h-[34px] px-2.5 text-[11px]" data-testid={`finance-order-fee-approve-${fee.id}`} onClick={() => setFeeDecision({ fee, decision: 'APPROVE' })}>
                          {t('Approve', '批准')}
                        </button>
                        <button type="button" className="fo-btn min-h-[34px] px-2.5 text-[11px]" data-testid={`finance-order-fee-reject-${fee.id}`} onClick={() => setFeeDecision({ fee, decision: 'REJECT' })}>
                          {t('Reject', '拒绝')}
                        </button>
                      </>
                    )}
                    {fee.status === 'APPROVED' && !fee.appliedSettlementId && can('finance.fee.approve') && (
                      <button type="button" className="fo-btn min-h-[34px] px-2.5 text-[11px]" data-testid={`finance-order-fee-cancel-${fee.id}`} onClick={() => setFeeDecision({ fee, decision: 'CANCEL' })}>
                        {t('Cancel fee', '取消手续费')}
                      </button>
                    )}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </SectionCard>

      {/* Refunds */}
      <SectionCard
        title={t('Refunds', '退款')}
        description={t(
          'Overpayment and goods refunds are separate. Approval requires admin re-authentication; execution registers the actual refund voucher and only then reduces ledgers/state.',
          '超付退款与商品退款分开；批准需管理员再次认证；登记实际退款凭证后才冲减台账与重算状态。'
        )}
        actions={
          (can('finance.refund.request') || can('finance.refund.approve')) && (
            <button type="button" className="fo-btn min-h-[36px] text-[11px]" data-testid="finance-order-refund-add" onClick={() => setRefundRequest({})}>
              <Plus className="h-3.5 w-3.5" aria-hidden="true" /> {t('Request refund', '申请退款')}
            </button>
          )
        }
        testId="finance-order-refunds"
      >
        {refunds.length === 0 ? (
          <EmptyBlock testId="finance-order-refunds-empty">{t('No refund requests for this order.', '该订单暂无退款申请。')}</EmptyBlock>
        ) : (
          <ul className="space-y-2">
            {refunds.map(refund => (
              <li key={refund.id} className="rounded-xl border border-[var(--line)] bg-white p-3" data-testid={`finance-order-refund-${refund.id}`}>
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="font-bold tabular-nums">{usd(refund.amountCents)}</span>
                      <FinanceBadge kind="refund" value={refund.status} />
                      <span className="rounded-md bg-[var(--subtle-bg)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--muted)]">
                        {refund.refundKind === 'GOODS' ? t('Goods refund', '商品退款') : t('Overpayment refund', '超付退款')}
                      </span>
                      <span className="text-[11px] text-[var(--muted)]">{refund.requestedByLabel} · {fmtDateTime(refund.requestedAt)}</span>
                    </div>
                    <div className="mt-1 text-[11px] text-[var(--muted)]">{refund.reason}</div>
                    {refund.decisionNote && <div className="mt-1 text-[11px] text-[var(--muted)]">{t('Decision note', '审批备注')}: {refund.decisionNote}</div>}
                    {refund.execution && (
                      <div className="mt-1 text-[11px] text-[var(--muted)]">
                        {t('Executed', '实退')} {fmtDateTime(refund.execution.paidAt)} · ref {refund.execution.bankReference ?? '—'} · {refund.execution.recordedByLabel ?? ''}
                      </div>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {refund.execution?.id && (
                      <DownloadButton compact label={t('Refund voucher', '退款凭证')} onClick={() => downloadRefundVoucher(refund.execution!.id!)} testId={`finance-order-refund-voucher-${refund.id}`} />
                    )}
                    {refund.status === 'PENDING' && can('finance.refund.approve') && (
                      <>
                        <button type="button" className="fo-btn fo-btn-primary min-h-[34px] px-2.5 text-[11px]" data-testid={`finance-order-refund-approve-${refund.id}`} onClick={() => setRefundDecision({ refund, decision: 'APPROVE' })}>
                          {t('Approve', '批准')}
                        </button>
                        <button type="button" className="fo-btn min-h-[34px] px-2.5 text-[11px]" data-testid={`finance-order-refund-reject-${refund.id}`} onClick={() => setRefundDecision({ refund, decision: 'REJECT' })}>
                          {t('Reject', '拒绝')}
                        </button>
                      </>
                    )}
                    {refund.status === 'APPROVED' && can('finance.refund.execute') && (
                      <button type="button" className="fo-btn fo-btn-primary min-h-[34px] px-2.5 text-[11px]" data-testid={`finance-order-refund-execute-${refund.id}`} onClick={() => setRefundExecute(refund)}>
                        {t('Register actual refund', '登记实退')}
                      </button>
                    )}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </SectionCard>

      {/* Reversals */}
      <SectionCard
        title={t('Reversals (write-offs)', '冲销')}
        description={t(
          'Reversals append negative entries and keep the original record. Approval is admin + step-up; execution is a separate reconcile action with its own step-up.',
          '冲销只追加负向分录并保留原始记录；批准需管理员 + 再次认证；执行是独立核销动作，也需再次认证。'
        )}
        actions={
          (can('finance.reconcile') || can('finance.reversal.approve')) && (
            <button type="button" className="fo-btn min-h-[36px] text-[11px]" data-testid="finance-order-reversal-add" onClick={() => setReversalRequestOpen(true)}>
              <Plus className="h-3.5 w-3.5" aria-hidden="true" /> {t('Request reversal', '申请冲销')}
            </button>
          )
        }
        testId="finance-order-reversals"
      >
        {reversals.length === 0 ? (
          <EmptyBlock testId="finance-order-reversals-empty">{t('No reversal requests for this order.', '该订单暂无冲销申请。')}</EmptyBlock>
        ) : (
          <ul className="space-y-2">
            {reversals.map(reversal => (
              <li key={reversal.id} className="rounded-xl border border-[var(--line)] bg-white p-3" data-testid={`finance-order-reversal-${reversal.id}`}>
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="font-bold">{reversal.targetType === 'SETTLEMENT' ? t('Settlement', '结算') : t('Receipt', '收款')}</span>
                      <FinanceBadge kind="reversal" value={reversal.status} />
                      <span className="font-mono text-[10px] text-[var(--muted)]">target {reversal.targetId.slice(0, 8)}…</span>
                      <span className="text-[11px] text-[var(--muted)]">{reversal.requestedByLabel} · {fmtDateTime(reversal.requestedAt)}</span>
                    </div>
                    <div className="mt-1 text-[11px] text-[var(--muted)]">{reversal.reason}</div>
                    {reversal.decisionNote && <div className="mt-1 text-[11px] text-[var(--muted)]">{t('Decision note', '审批备注')}: {reversal.decisionNote}</div>}
                    {reversal.executedAt && (
                      <div className="mt-1 text-[11px] text-[var(--muted)]">
                        {t('Executed', '执行')} {fmtDateTime(reversal.executedAt)} · {reversal.executedByLabel ?? ''}
                        {reversal.executionNote ? ` · ${reversal.executionNote}` : ''}
                      </div>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {reversal.status === 'PENDING' && can('finance.reversal.approve') && (
                      <>
                        <button type="button" className="fo-btn fo-btn-primary min-h-[34px] px-2.5 text-[11px]" data-testid={`finance-order-reversal-approve-${reversal.id}`} onClick={() => setReversalDecision({ reversal, decision: 'APPROVE' })}>
                          {t('Approve', '批准')}
                        </button>
                        <button type="button" className="fo-btn min-h-[34px] px-2.5 text-[11px]" data-testid={`finance-order-reversal-reject-${reversal.id}`} onClick={() => setReversalDecision({ reversal, decision: 'REJECT' })}>
                          {t('Reject', '拒绝')}
                        </button>
                      </>
                    )}
                    {reversal.status === 'APPROVED' && can('finance.reconcile') && (
                      <button type="button" className="fo-btn fo-btn-primary min-h-[34px] px-2.5 text-[11px]" data-testid={`finance-order-reversal-execute-${reversal.id}`} onClick={() => setReversalExecute(reversal)}>
                        {t('Execute reversal', '执行冲销')}
                      </button>
                    )}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </SectionCard>

      {/* Reviews, anomalies, risk freezes */}
      <SectionCard
        title={t('Spot checks, anomalies & risk freezes', '抽查、异常与风险冻结')}
        description={t(
          'Spot checks are independent from dispatch. An exception freezes only un-dispatched goods; dispatched facts stay and enter the anomaly queue. Resolving releases the freeze.',
          '抽查独立于发货；异常仅冻结未出库部分，已出库事实保留并进入异常队列；解决异常后释放冻结。'
        )}
        actions={
          can('finance.review') && (
            <>
              <button type="button" className="fo-btn min-h-[36px] text-[11px]" data-testid="finance-order-review-add" onClick={() => setReviewOpen(true)}>
                <ClipboardCheck className="h-3.5 w-3.5" aria-hidden="true" /> {t('Record spot check', '登记抽查')}
              </button>
              <button type="button" className="fo-btn min-h-[36px] text-[11px]" data-testid="finance-order-anomaly-add" onClick={() => setAnomalyCreateOpen(true)}>
                <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" /> {t('Record anomaly', '登记异常')}
              </button>
            </>
          )
        }
        testId="finance-order-risk"
      >
        <div className="space-y-4">
          <div>
            <SubHeading title={t('Anomalies', '异常')} hint={t('At most one open/investigating anomaly per order.', '同一订单最多一个待处理/调查中的异常。')} />
            {anomalies.length === 0 ? (
              <EmptyBlock testId="finance-order-anomalies-empty">{t('No anomalies recorded.', '暂无异常记录。')}</EmptyBlock>
            ) : (
              <ul className="space-y-2">
                {anomalies.map(anomaly => (
                  <li key={anomaly.id} className="rounded-xl border border-[var(--line)] bg-white p-3" data-testid={`finance-order-anomaly-${anomaly.id}`}>
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2 text-xs">
                          <span className="font-bold">{anomaly.title}</span>
                          <FinanceBadge kind="severity" value={anomaly.severity} />
                          <FinanceBadge kind="anomaly" value={anomaly.status} />
                          <FinanceBadge kind="anomalySource" value={anomaly.sourceType} />
                          <span className="text-[10px] text-[var(--muted)]" title={anomalySourceLabel(anomaly.sourceType, t)}>{fmtDateTime(anomaly.detectedAt)}</span>
                        </div>
                        <div className="mt-1 text-[11px] text-[var(--muted)]">{anomaly.description}</div>
                        {anomaly.resolutionNote && <div className="mt-1 text-[11px] text-[var(--muted)]">{t('Resolution', '处理')}: {anomaly.resolutionNote}</div>}
                      </div>
                      {(anomaly.status === 'OPEN' || anomaly.status === 'INVESTIGATING') && can('finance.review') && (
                        <button type="button" className="fo-btn fo-btn-primary min-h-[34px] px-2.5 text-[11px]" data-testid={`finance-order-anomaly-resolve-${anomaly.id}`} onClick={() => setAnomalyResolve(anomaly)}>
                          {t('Resolve', '处理异常')}
                        </button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div>
            <SubHeading title={t('Risk freezes', '风险冻结')} hint={t('Freeze records are never deleted; release requires a reason.', '冻结记录不删除；解除需填写原因。')} />
            {freezes.length === 0 ? (
              <EmptyBlock testId="finance-order-freezes-empty">{t('No risk freezes recorded.', '暂无风险冻结记录。')}</EmptyBlock>
            ) : (
              <ul className="space-y-2">
                {freezes.map(freeze => (
                  <li key={freeze.id} className="rounded-xl border border-[var(--line)] bg-white p-3" data-testid={`finance-order-freeze-${freeze.id}`}>
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2 text-xs">
                          <FinanceBadge kind="freezeType" value={freeze.freezeType} />
                          <FinanceBadge kind="freeze" value={freeze.status} />
                          <span className="text-[10px] text-[var(--muted)]">{freeze.createdByLabel} · {fmtDateTime(freeze.createdAt)}</span>
                        </div>
                        <div className="mt-1 text-[11px] text-[var(--muted)]">{freeze.reason}</div>
                        {freeze.releaseNote && <div className="mt-1 text-[11px] text-[var(--muted)]">{t('Released', '解除')}: {freeze.releaseNote} · {freeze.releasedByLabel}</div>}
                      </div>
                      {freeze.status === 'ACTIVE' && can('finance.review') && (
                        <button type="button" className="fo-btn min-h-[34px] px-2.5 text-[11px]" data-testid={`finance-order-freeze-release-${freeze.id}`} onClick={() => setFreezeRelease(freeze)}>
                          {t('Release freeze', '解除冻结')}
                        </button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div>
            <SubHeading title={t('Spot-check records', '抽查记录')} />
            {reviews.length === 0 ? (
              <EmptyBlock testId="finance-order-reviews-empty">{t('No spot checks recorded.', '暂无抽查记录。')}</EmptyBlock>
            ) : (
              <ul className="space-y-2">
                {reviews.map(review => (
                  <li key={review.id} className="rounded-xl border border-[var(--line)] bg-white p-3" data-testid={`finance-order-review-${review.id}`}>
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2 text-xs">
                          <FinanceBadge kind="review" value={review.status} />
                          <span className="text-[10px] text-[var(--muted)]">{review.reviewType} · {review.checkedByLabel} · {fmtDateTime(review.checkedAt)}</span>
                        </div>
                        {review.findings && <div className="mt-1 text-[11px] text-[var(--muted)]">{review.findings}</div>}
                        {review.closeNote && <div className="mt-1 text-[11px] text-[var(--muted)]">{t('Close note', '关闭备注')}: {review.closeNote}</div>}
                      </div>
                      {review.status !== 'CLOSED' && can('finance.review') && (
                        <button type="button" className="fo-btn min-h-[34px] px-2.5 text-[11px]" data-testid={`finance-order-review-close-${review.id}`} onClick={() => openReviewClose(review)}>
                          {t('Close review', '关闭抽查')}
                        </button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </SectionCard>

      {/* Ledger */}
      <SectionCard
        title={t('Purchase & performance ledger', '采购与业绩台账')}
        description={t(
          'Purchase ledger recognizes the order purchase on settlement (and offline purchases/refunds/reversals). Performance counts only effective goods cash; fees and overpayment never count. Refunds and reversals are attributed to the original salesperson at the actual event date.',
          '采购台账按核销（及线下采购/退款/冲销）确认；业绩仅计有效货款到账，手续费与超付不计；退款/冲销按实际发生日归属原业务员。'
        )}
        testId="finance-order-ledger"
      >
        {ledger && (ledger.purchaseEntries.length > 0 || ledger.performanceEntries.length > 0) ? (
          <div className="grid gap-4 lg:grid-cols-2">
            <div>
              <SubHeading title={t('Purchase ledger (customer effective purchase)', '采购台账（客户有效采购额）')} />
              {ledger.purchaseEntries.length === 0 ? (
                <EmptyBlock>{t('No purchase entries.', '暂无采购台账分录。')}</EmptyBlock>
              ) : (
                <div className="overflow-x-auto">
                  <table className="fo-table w-full text-[11px]">
                    <thead>
                      <tr>
                        <th>{t('Kind', '类型')}</th>
                        <th className="text-right">{t('Amount', '金额')}</th>
                        <th>{t('Effective at', '入账时间')}</th>
                        <th>{t('Source', '来源')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {ledger.purchaseEntries.map(entry => (
                        <tr key={entry.id}>
                          <td>{entry.entryKind}</td>
                          <td className={`text-right tabular-nums ${entry.amountCents < 0 ? 'text-rose-700' : ''}`}>{usd(entry.amountCents)}</td>
                          <td>{fmtDate(entry.effectiveAt)}</td>
                          <td className="font-mono text-[10px]">{entry.sourceType ?? '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
            <div>
              <SubHeading title={t('Performance ledger (salesperson net receipts)', '业绩台账（业务员净到账）')} />
              {ledger.performanceEntries.length === 0 ? (
                <EmptyBlock>{t('No performance entries.', '暂无业绩台账分录。')}</EmptyBlock>
              ) : (
                <div className="overflow-x-auto">
                  <table className="fo-table w-full text-[11px]">
                    <thead>
                      <tr>
                        <th>{t('Kind', '类型')}</th>
                        <th className="text-right">{t('Amount', '金额')}</th>
                        <th>{t('Effective at', '入账时间')}</th>
                        <th>{t('Salesperson', '业务员')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {ledger.performanceEntries.map(entry => (
                        <tr key={entry.id}>
                          <td>{entry.entryKind}</td>
                          <td className={`text-right tabular-nums ${entry.amountCents < 0 ? 'text-rose-700' : ''}`}>{usd(entry.amountCents)}</td>
                          <td>{fmtDate(entry.effectiveAt)}</td>
                          <td>{entry.salesUserName ?? entry.salesUserId ?? '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        ) : (
          <EmptyBlock testId="finance-order-ledger-empty">
            {t(
              'No ledger entries yet. Purchase and performance entries appear only after settlement, offline purchase approval, refund execution or reversal execution.',
              '暂无台账分录。仅核销、线下采购审批、实退登记或冲销执行后才写入台账。'
            )}
          </EmptyBlock>
        )}
      </SectionCard>

      {/* Activity */}
      <SectionCard
        title={t('Finance activity', '财务动态')}
        description={t('Derived from receipts, fee decisions, settlements, refunds, reversals, reviews, anomalies and freezes. Read-only audit trail; user-entered notes stay verbatim.', '由到账、手续费审批、核销、退款、冲销、抽查、异常与冻结记录汇总而成；只读留痕，用户填写备注保留原文。')}
        testId="finance-order-activity"
      >
        {activity.length === 0 ? (
          <EmptyBlock>{t('No finance activity yet.', '暂无财务动态。')}</EmptyBlock>
        ) : (
          <ol className="space-y-1.5">
            {activity.map((entry, index) => (
              <li key={`${entry.at}-${index}`} className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 rounded-lg border border-[var(--line)] bg-white px-2.5 py-1.5 text-[11px]">
                <span className="shrink-0 font-mono text-[10px] text-[var(--muted)]">{fmtDateTime(entry.at)}</span>
                <span className="font-semibold">{entry.label}</span>
                {entry.detail && <span className="min-w-0 break-words text-[var(--muted)]">{entry.detail}</span>}
              </li>
            ))}
          </ol>
        )}
      </SectionCard>

      {/* Dialogs */}
      {settleOpen && (
        <SettleDialog
          row={settleRow}
          scope={scope}
          onClose={() => setSettleOpen(false)}
          onDone={() => {
            setSettleOpen(false);
            refresh(t('Order settled; reservation locked for fulfilment.', '订单已核销；预留已转为履约锁定。'));
          }}
        />
      )}
      {receiptOpen && (
        <ReceiptRecordDialog
          orderId={orderId}
          orderOptions={orderOptions}
          bankAccounts={bankAccounts}
          scope={scope}
          onClose={() => setReceiptOpen(false)}
          onDone={() => {
            setReceiptOpen(false);
            refresh(t('Receipt recorded.', '收款已登记。'));
          }}
        />
      )}
      {feeRequestOpen && (
        <FeeRequestDialog
          orderId={orderId}
          orderOptions={orderOptions}
          scope={scope}
          onClose={() => setFeeRequestOpen(false)}
          onDone={() => {
            setFeeRequestOpen(false);
            refresh(t('Fee request submitted.', '手续费申请已提交。'));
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
            refresh(t('Fee decision recorded.', '手续费审批已记录。'));
          }}
        />
      )}
      {refundRequest && (
        <RefundRequestDialog
          orderId={orderId}
          orderOptions={orderOptions}
          defaultKind={refundRequest.kind}
          defaultAmountCents={refundRequest.amountCents}
          scope={scope}
          onClose={() => setRefundRequest(null)}
          onDone={() => {
            setRefundRequest(null);
            refresh(t('Refund request submitted.', '退款申请已提交。'));
          }}
        />
      )}
      {refundDecision && (
        <RefundDecisionDialog
          refund={refundDecision.refund}
          decision={refundDecision.decision}
          onClose={() => setRefundDecision(null)}
          onDone={() => {
            setRefundDecision(null);
            refresh(t('Refund decision recorded.', '退款审批已记录。'));
          }}
        />
      )}
      {refundExecute && (
        <RefundExecuteDialog
          refund={refundExecute}
          bankAccounts={bankAccounts}
          onClose={() => setRefundExecute(null)}
          onDone={() => {
            setRefundExecute(null);
            refresh(t('Actual refund registered.', '实退已登记。'));
          }}
        />
      )}
      {reversalRequestOpen && (
        <ReversalRequestDialog
          orderId={orderId}
          orderOptions={orderOptions}
          loadTargets={async id => {
            const targetLedger = id === orderId ? ledger : await getOrderLedger(id);
            return {
              settlements: (targetLedger?.settlements ?? [])
                .filter(settlement => settlement.status === 'ACTIVE')
                .map(settlement => ({
                  id: settlement.id,
                  label: `${t('Settlement', '结算')} #${settlement.settlementSeq} · ${usd(settlement.totalCoveredCents)} · ${fmtDate(settlement.settledAt)}`,
                })),
              receipts: (targetLedger?.receipts ?? [])
                .filter(receipt => receipt.status === 'ACTIVE')
                .map(receipt => ({
                  id: receipt.id,
                  label: `${receipt.bankReference} · ${usd(receipt.amountCents)} · ${fmtDate(receipt.receivedAt)}`,
                })),
            };
          }}
          onClose={() => setReversalRequestOpen(false)}
          onDone={() => {
            setReversalRequestOpen(false);
            refresh(t('Reversal request submitted.', '冲销申请已提交。'));
          }}
        />
      )}
      {reversalDecision && (
        <ReversalDecisionDialog
          reversal={reversalDecision.reversal}
          decision={reversalDecision.decision}
          onClose={() => setReversalDecision(null)}
          onDone={() => {
            setReversalDecision(null);
            refresh(t('Reversal decision recorded.', '冲销审批已记录。'));
          }}
        />
      )}
      {reversalExecute && (
        <ReversalExecuteDialog
          reversal={reversalExecute}
          onClose={() => setReversalExecute(null)}
          onDone={() => {
            setReversalExecute(null);
            refresh(t('Reversal executed.', '冲销已执行。'));
          }}
        />
      )}
      {reviewOpen && (
        <ReviewCreateDialog
          orderId={orderId}
          orderOptions={orderOptions}
          onClose={() => setReviewOpen(false)}
          onDone={() => {
            setReviewOpen(false);
            refresh(t('Spot check recorded.', '抽查已登记。'));
          }}
        />
      )}
      {anomalyCreateOpen && (
        <AnomalyCreateDialog
          orderId={orderId}
          orderOptions={orderOptions}
          onClose={() => setAnomalyCreateOpen(false)}
          onDone={() => {
            setAnomalyCreateOpen(false);
            refresh(t('Anomaly recorded; remaining dispatch is frozen.', '异常已登记；未出库部分已冻结。'));
          }}
        />
      )}
      {anomalyResolve && (
        <AnomalyResolveDialog
          anomaly={anomalyResolve}
          onClose={() => setAnomalyResolve(null)}
          onDone={() => {
            setAnomalyResolve(null);
            refresh(t('Anomaly resolved; risk freeze released.', '异常已处理；风险冻结已释放。'));
          }}
        />
      )}
      {freezeRelease && (
        <FreezeReleaseDialog
          freeze={freezeRelease}
          onClose={() => setFreezeRelease(null)}
          onDone={() => {
            setFreezeRelease(null);
            refresh(t('Risk freeze released.', '风险冻结已解除。'));
          }}
        />
      )}
      {reviewClose && (
        <ConfirmDialog
          open
          title={t('Close spot-check record', '关闭抽查记录')}
          description={t('Closing a review keeps the findings and marks the check as closed. It does not change the anomaly or risk state.', '关闭抽查将保留发现内容并标记为已关闭，不会改变异常或风险状态。')}
          confirmLabel={t('Close review', '关闭抽查')}
          busy={reviewCloseBusy}
          error={reviewCloseError}
          onCancel={() => {
            if (!reviewCloseBusy) setReviewClose(null);
          }}
          onConfirm={() => void submitReviewClose()}
          testId="finance-order-review-close-dialog"
        >
          <FormField id="review-close-note" label={t('Close note (optional)', '关闭备注（可选）')}>
            <textarea
              id="review-close-note"
              value={reviewCloseNote}
              onChange={event => setReviewCloseNote(event.target.value)}
              rows={2}
              maxLength={500}
              className={inputClass}
              data-testid="finance-order-review-close-note"
            />
          </FormField>
        </ConfirmDialog>
      )}
    </div>
  );
};

/** Convenience re-exports so Lead/OrderDrawer can import panels from one place. */
export { CustomerOrderFinancePanel };
export { FinanceWorkbenchView } from './FinanceWorkbenchView';
