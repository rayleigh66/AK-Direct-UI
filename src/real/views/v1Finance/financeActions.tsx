/**
 * Finance action dialogs reused by the finance workbench, the order-drawer
 * panel and the reconciliation views. High-risk operations (refund approval /
 * execution, reversal approval / execution) go through the shared
 * `StepUpProvider` with the exact action/target/params bindings from
 * backend-finance's contract. The form dialog unmounts while the step-up
 * dialog is open, then remounts with any resulting error.
 */
import React, { useMemo, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { useInternalLanguage } from '../../internalLanguage';
import { useStepUp } from '../../components/v1Ops/StepUpProvider';
import { Modal } from '../../components/v1Ops/Modal';
import { ConfirmDialog } from '../../components/v1Ops/ConfirmDialog';
import { FormField } from '../../components/v1Ops/FormField';
import { InlineAlert } from '../../components/v1Ops/states';
import {
  decideFeeApproval,
  decideRefund,
  decideReversal,
  createFeeApproval,
  createRefund,
  createReversal,
  createReview,
  createAnomaly,
  executeRefund,
  executeReversal,
  financeStepUp,
  makeIdempotencyKey,
  recordReceipt,
  releaseRiskFreeze,
  resolveAnomaly,
  settleOrder,
  uploadPrivateAttachment,
} from '../../api/v1Finance';
import type {
  AttachmentRefDto,
  BankAccountDto,
  FeeApprovalDto,
  FinanceAnomalyDto,
  FinanceReviewDto,
  ReceiptDto,
  ReconciliationRowDto,
  RefundRequestDto,
  ReversalDto,
  RiskFreezeDto,
  SettlementDto,
  V1FinanceScope,
} from '../../typesV1Finance';
import {
  FinanceBadge,
  VoucherField,
  centsToUsdInput,
  financeErrorMessage,
  fmtDate,
  inputClass,
  isStepUpCancelled,
  parseUsdToCents,
  toLocalDateTimeInput,
  localDateTimeToIso,
  usd,
  type Translate,
} from './financeShared';

/* -------------------------------------------------------------------------- */
/* Shared helpers                                                             */
/* -------------------------------------------------------------------------- */

export interface OrderSelectOption {
  orderId: string;
  orderNo: string;
  customerName?: string;
  orderTotalCents?: number;
  effectiveGoodsCashCents?: number;
  approvedUnappliedFeeCents?: number;
  outstandingCents?: number;
  pendingOverpaymentCents?: number;
  refundedCents?: number;
  financialState?: string;
}

export function optionsFromRows(rows: ReconciliationRowDto[]): OrderSelectOption[] {
  return rows.map(row => ({
    orderId: row.orderId,
    orderNo: row.orderNo,
    customerName: row.customerName ?? row.companyName,
    orderTotalCents: row.orderTotalCents,
    effectiveGoodsCashCents: row.effectiveGoodsCashCents,
    approvedUnappliedFeeCents: row.approvedUnappliedFeeCents,
    outstandingCents: row.outstandingCents,
    pendingOverpaymentCents: row.pendingOverpaymentCents,
    refundedCents: row.refundedCents,
    financialState: row.financialState,
  }));
}

function orderOptionLabel(option: OrderSelectOption): string {
  const parts = [option.orderNo || option.orderId];
  if (option.customerName) parts.push(option.customerName);
  if (typeof option.outstandingCents === 'number') parts.push(`outstanding ${usd(option.outstandingCents)}`);
  return parts.join(' · ');
}

const OrderSelect: React.FC<{
  id: string;
  value: string;
  onChange: (orderId: string) => void;
  options: OrderSelectOption[];
  label: string;
  required?: boolean;
  disabled?: boolean;
}> = ({ id, value, onChange, options, label, required = true, disabled }) => {
  const { t } = useInternalLanguage();
  return (
    <FormField id={id} label={label} required={required}>
      <select
        id={id}
        value={value}
        disabled={disabled}
        onChange={event => onChange(event.target.value)}
        className={inputClass}
        data-testid={`${id}-select`}
      >
        <option value="">{t('Select an order…', '请选择订单…')}</option>
        {options.map(option => (
          <option key={option.orderId} value={option.orderId}>
            {orderOptionLabel(option)}
          </option>
        ))}
      </select>
    </FormField>
  );
};

/* -------------------------------------------------------------------------- */
/* Settle (P19)                                                               */
/* -------------------------------------------------------------------------- */

export interface SettleDialogProps {
  row: Omit<
    Pick<
      ReconciliationRowDto,
      | 'orderId'
      | 'orderNo'
      | 'customerName'
      | 'companyName'
      | 'orderTotalCents'
    | 'effectiveGoodsCashCents'
    | 'approvedUnappliedFeeCents'
    | 'coverageCents'
    | 'outstandingCents'
    | 'pendingOverpaymentCents'
    | 'refundedCents'
      | 'financialState'
      | 'riskState'
      | 'activeSettlementId'
    >,
    'orderNo' | 'customerName' | 'companyName'
  > & { orderNo?: string; customerName?: string; companyName?: string };
  scope?: V1FinanceScope;
  onClose: () => void;
  onDone: (settlement: SettlementDto) => void;
}

export const SettleDialog: React.FC<SettleDialogProps> = ({ row, scope = 'admin', onClose, onDone }) => {
  const { t } = useInternalLanguage();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const keyRef = useRef(makeIdempotencyKey('settle'));

  const coverage = row.effectiveGoodsCashCents + row.approvedUnappliedFeeCents;
  const outstanding = Math.max(0, row.orderTotalCents - coverage);
  const reasons: string[] = [];
  if (row.activeSettlementId) reasons.push(t('An active settlement already exists.', '已存在生效中的结算。'));
  if (outstanding > 0) {
    reasons.push(
      t(
        `Coverage is ${usd(coverage)}; ${usd(outstanding)} is still outstanding.`,
        `当前覆盖 ${usd(coverage)}，仍差 ${usd(outstanding)}。`
      )
    );
  }
  if (row.effectiveGoodsCashCents <= 0) {
    reasons.push(
      t(
        'At least some goods cash must be received; fees alone cannot settle an order.',
        '核销前必须至少收到部分货款；仅凭手续费不能结清订单。'
      )
    );
  }
  if (row.riskState === 'FROZEN') {
    reasons.push(t('The order is risk-frozen. Resolve the freeze first.', '订单处于风险冻结状态，请先处理冻结。'));
  }
  const blocked = reasons.length > 0;

  const submit = async () => {
    if (busy || blocked) return;
    setBusy(true);
    setError('');
    try {
      const settlement = await settleOrder(row.orderId, { idempotencyKey: keyRef.current, ...(note.trim() ? { note: note.trim() } : {}) }, scope);
      onDone(settlement);
    } catch (caught) {
      setError(financeErrorMessage(caught, t));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      onClose={() => {
        if (!busy) onClose();
      }}
      title={t('Settle order in full', '整单核销')}
      description={t(
        'Settlement applies effective goods cash and approved unapplied fees, writes the purchase/performance ledgers and moves the reservation to fulfilment lock. It does not dispatch any goods.',
        '核销将应用有效货款与已批未应用手续费，写入采购/业绩台账，并把预留转为履约锁定；不会触发任何出库。'
      )}
      size="md"
      busy={busy}
      testId="finance-settle-dialog"
      footer={
        <>
          <button type="button" onClick={onClose} disabled={busy} className="fo-btn min-h-[42px]">
            {t('Cancel', '取消')}
          </button>
          <button
            type="button"
            onClick={() => void submit()}
            disabled={busy || blocked}
            data-testid="finance-settle-confirm"
            className="fo-btn fo-btn-primary inline-flex min-h-[42px] items-center gap-1.5 disabled:opacity-50"
          >
            {busy && <RefreshCw className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />}
            {t('Confirm settlement', '确认核销')}
          </button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-3">
          <div className="rounded-xl border border-[var(--line)] bg-white p-2.5">
            <div className="text-[10px] font-bold uppercase text-[var(--muted)]">{t('Order', '订单')}</div>
            <div className="mt-0.5 font-mono font-bold">{row.orderNo || row.orderId}</div>
            <div className="text-[11px] text-[var(--muted)]">{row.customerName ?? row.companyName ?? '—'}</div>
          </div>
          <div className="rounded-xl border border-[var(--line)] bg-white p-2.5">
            <div className="text-[10px] font-bold uppercase text-[var(--muted)]">{t('Receivable', '应收')}</div>
            <div className="mt-0.5 font-bold tabular-nums">{usd(row.orderTotalCents)}</div>
          </div>
          <div className="rounded-xl border border-[var(--line)] bg-white p-2.5">
            <div className="text-[10px] font-bold uppercase text-[var(--muted)]">{t('Effective goods cash', '有效货款到账')}</div>
            <div className="mt-0.5 font-bold tabular-nums">{usd(row.effectiveGoodsCashCents)}</div>
          </div>
          <div className="rounded-xl border border-[var(--line)] bg-white p-2.5">
            <div className="text-[10px] font-bold uppercase text-[var(--muted)]">{t('Approved unapplied fees', '已批未应用手续费')}</div>
            <div className="mt-0.5 font-bold tabular-nums">{usd(row.approvedUnappliedFeeCents)}</div>
          </div>
          <div className="rounded-xl border border-[var(--line)] bg-white p-2.5">
            <div className="text-[10px] font-bold uppercase text-[var(--muted)]">{t('Coverage', '覆盖合计')}</div>
            <div className="mt-0.5 font-bold tabular-nums">{usd(coverage)}</div>
          </div>
          <div className="rounded-xl border border-[var(--line)] bg-white p-2.5">
            <div className="text-[10px] font-bold uppercase text-[var(--muted)]">{t('Outstanding', '未结清')}</div>
            <div className="mt-0.5 font-bold tabular-nums">{usd(outstanding)}</div>
          </div>
        </div>

        {row.pendingOverpaymentCents > 0 && (
          <InlineAlert tone="warning" testId="finance-settle-overpay-note">
            {t(
              `This order has ${usd(row.pendingOverpaymentCents)} pending overpayment. Settlement is allowed, but the order becomes OVERPAID_PENDING_REFUND and dispatch stays blocked until the overpayment refund is approved and actually executed.`,
              `本单存在待退超付 ${usd(row.pendingOverpaymentCents)}。可以核销，但核销后订单为“超付待退”，在超付退款批准并实际登记退款前仍不能出库。`
            )}
          </InlineAlert>
        )}
        <InlineAlert tone="info">
          {t(
            'Settlement writes purchase ledger + order total, performance + goods cash (fees and overpayment excluded), recalculates tier, locks the reservation for fulfilment and sends mandatory notifications in one transaction. Goods must not have been dispatched.',
            '核销将在同一事务内写入采购台账（订单应收）、业绩台账（仅货款到账，手续费与超付不计）、重算等级、锁定预留为履约并发送必达通知；已发生出库的订单不可核销。'
          )}
        </InlineAlert>

        {blocked && (
          <InlineAlert tone="danger" title={t('Settlement is not available yet', '暂不可核销')} testId="finance-settle-blocked">
            <ul className="list-disc space-y-0.5 pl-4">
              {reasons.map(reason => (
                <li key={reason}>{reason}</li>
              ))}
            </ul>
          </InlineAlert>
        )}

        <FormField id="settle-note" label={t('Settlement note (optional)', '核销备注（可选）')}>
          <textarea
            id="settle-note"
            value={note}
            onChange={event => setNote(event.target.value)}
            rows={2}
            maxLength={500}
            className={inputClass}
          />
        </FormField>
        {error && (
          <InlineAlert tone="danger" live="assertive" testId="finance-settle-error">
            {error}
          </InlineAlert>
        )}
      </div>
    </Modal>
  );
};

/* -------------------------------------------------------------------------- */
/* Fee approvals (P19)                                                        */
/* -------------------------------------------------------------------------- */

export interface FeeRequestDialogProps {
  orderId?: string;
  orderOptions?: OrderSelectOption[];
  scope?: V1FinanceScope;
  onClose: () => void;
  onDone: (fee: FeeApprovalDto) => void;
}

export const FeeRequestDialog: React.FC<FeeRequestDialogProps> = ({ orderId, orderOptions = [], scope = 'admin', onClose, onDone }) => {
  const { t, language } = useInternalLanguage();
  const [selectedOrderId, setSelectedOrderId] = useState(orderId ?? '');
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [bankReference, setBankReference] = useState('');
  const [evidence, setEvidence] = useState<AttachmentRefDto | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const keyRef = useRef(makeIdempotencyKey('fee'));
  const selected = orderOptions.find(option => option.orderId === selectedOrderId);

  const submit = async () => {
    if (busy) return;
    const cents = parseUsdToCents(amount);
    if (!selectedOrderId) {
      setError(t('Select an order.', '请选择订单。'));
      return;
    }
    if (cents === null) {
      setError(t('Enter a valid fee amount greater than zero.', '请输入大于 0 的有效手续费金额。'));
      return;
    }
    if (!reason.trim()) {
      setError(t('Enter the reason for this fee request.', '请填写手续费申请原因。'));
      return;
    }
    setBusy(true);
    setError('');
    try {
      const fee = await createFeeApproval(
        {
          orderId: selectedOrderId,
          amountCents: cents,
          reason: reason.trim(),
          ...(bankReference.trim() ? { bankReference: bankReference.trim() } : {}),
          ...(evidence ? { evidence } : {}),
          idempotencyKey: keyRef.current,
        },
        scope
      );
      onDone(fee);
    } catch (caught) {
      setError(financeErrorMessage(caught, t));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      onClose={() => {
        if (!busy) onClose();
      }}
      title={t('Request bank-fee approval', '申请手续费审批')}
      description={t(
        'Fees cover a bank-fee difference toward the order total. They never count toward personal performance, and approval alone does not settle the order.',
        '手续费用于覆盖银行手续费差额，计入订单覆盖但不计入个人业绩；批准手续费不会自动核销订单。'
      )}
      size="md"
      busy={busy}
      testId="finance-fee-request-dialog"
      footer={
        <>
          <button type="button" onClick={onClose} disabled={busy} className="fo-btn min-h-[42px]">
            {t('Cancel', '取消')}
          </button>
          <button
            type="button"
            onClick={() => void submit()}
            disabled={busy}
            data-testid="finance-fee-request-submit"
            className="fo-btn fo-btn-primary inline-flex min-h-[42px] items-center gap-1.5 disabled:opacity-50"
          >
            {busy && <RefreshCw className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />}
            {t('Submit fee request', '提交手续费申请')}
          </button>
        </>
      }
    >
      <div className="space-y-3">
        {!orderId && (
          <>
            <OrderSelect
              id="fee-order"
              label={t('Order', '订单')}
              value={selectedOrderId}
              onChange={setSelectedOrderId}
              options={orderOptions}
            />
            {orderOptions.length === 0 && (
              <InlineAlert tone="info" testId="finance-fee-request-no-orders">
                {t(
                  'No selectable orders are available here (listing orders requires finance.read). Open the order in Orders and request the fee from its Finance panel.',
                  '此处暂无可选订单（订单列表需要 finance.read 权限）；请从订单列表打开订单，在其财务面板中申请手续费。'
                )}
              </InlineAlert>
            )}
          </>
        )}
        {selected && (
          <div className="flex flex-wrap items-center gap-2 rounded-xl bg-[var(--subtle-bg)] px-3 py-2 text-[11px] text-[var(--muted)]">
            <FinanceBadge kind="financial" value={selected.financialState} />
            <span>
              {t('Receivable', '应收')} {usd(selected.orderTotalCents ?? 0)} · {t('outstanding', '未结清')}{' '}
              {usd(selected.outstandingCents ?? 0)}
            </span>
          </div>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <FormField id="fee-amount" label={t('Fee amount (USD)', '手续费金额（USD）')} required hint={t('Integer cents are stored; enter up to 2 decimals.', '金额按整数分存储；最多两位小数。')}>
            <input
              id="fee-amount"
              type="text"
              inputMode="decimal"
              value={amount}
              onChange={event => setAmount(event.target.value)}
              placeholder="0.00"
              className={inputClass}
              data-testid="finance-fee-amount"
            />
          </FormField>
          <FormField id="fee-bank-ref" label={t('Bank reference (optional)', '银行流水号（可选）')}>
            <input
              id="fee-bank-ref"
              type="text"
              value={bankReference}
              onChange={event => setBankReference(event.target.value)}
              maxLength={128}
              className={inputClass}
              data-testid="finance-fee-bank-ref"
            />
          </FormField>
        </div>
        <FormField id="fee-reason" label={t('Reason', '原因')} required>
          <textarea
            id="fee-reason"
            value={reason}
            onChange={event => setReason(event.target.value)}
            rows={3}
            maxLength={1000}
            className={inputClass}
            data-testid="finance-fee-reason"
          />
        </FormField>
        <VoucherField
          id="fee-evidence"
          label={t('Supporting evidence (optional)', '证明材料（可选）')}
          value={evidence}
          onChange={setEvidence}
          upload={file => uploadPrivateAttachment(file, 'fee_evidence')}
          testId="finance-fee-evidence"
        />
        {language === 'zh' && (
          <p className="text-[11px] leading-relaxed text-[var(--muted)]">
            仅财务授权/审批人可查看手续费明细；客户侧不显示手续费与审批备注。
          </p>
        )}
        {error && (
          <InlineAlert tone="danger" live="assertive" testId="finance-fee-request-error">
            {error}
          </InlineAlert>
        )}
      </div>
    </Modal>
  );
};

export interface FeeDecisionDialogProps {
  fee: FeeApprovalDto;
  decision: 'APPROVE' | 'REJECT' | 'CANCEL';
  onClose: () => void;
  onDone: (fee: FeeApprovalDto) => void;
}

export const FeeDecisionDialog: React.FC<FeeDecisionDialogProps> = ({ fee, decision, onClose, onDone }) => {
  const { t } = useInternalLanguage();
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const keyRef = useRef(makeIdempotencyKey('fee-decision'));
  const reject = decision === 'REJECT';
  const cancel = decision === 'CANCEL';

  const submit = async () => {
    if (busy) return;
    if (reject && !note.trim()) {
      setError(t('A reason is required when rejecting.', '拒绝时必须填写原因。'));
      return;
    }
    setBusy(true);
    setError('');
    try {
      const updated = await decideFeeApproval(fee.id, decision, note.trim() || undefined, keyRef.current);
      onDone(updated);
    } catch (caught) {
      setError(financeErrorMessage(caught, t));
    } finally {
      setBusy(false);
    }
  };

  return (
    <ConfirmDialog
      open
      title={
        cancel
          ? t('Cancel approved fee', '取消已批准手续费')
          : reject
            ? t('Reject fee request', '拒绝手续费申请')
            : t('Approve fee request', '批准手续费申请')
      }
      description={
        <>
          {fee.orderNo ?? fee.orderId} · {usd(fee.amountCents)} · {fee.reason}
        </>
      }
      confirmLabel={
        cancel
          ? t('Cancel fee', '取消手续费')
          : reject
            ? t('Reject fee', '拒绝手续费')
            : t('Approve fee', '批准手续费')
      }
      tone={reject || cancel ? 'danger' : 'default'}
      busy={busy}
      error={error}
      onCancel={() => {
        if (!busy) onClose();
      }}
      onConfirm={() => void submit()}
      testId="finance-fee-decision-dialog"
    >
      <div className="space-y-2">
        <InlineAlert tone={reject || cancel ? 'warning' : 'info'}>
          {reject
            ? t('Rejecting stops this fee from being applied at settlement. A note is required and recorded in the audit log.', '拒绝后该手续费不可用于核销；必须填写原因并记录审计。')
            : cancel
              ? t('Only an approved fee that has not been applied to a settlement can be cancelled.', '仅已批准且尚未应用于结算的手续费可以取消。')
              : t('Approval does not settle the order. The finance operator applies the approved fee at settlement.', '批准不会自动核销；需由财务人员在核销时应用该手续费。')}
        </InlineAlert>
        <FormField id="fee-decision-note" label={t('Decision note', '审批备注')} required={reject}>
          <textarea
            id="fee-decision-note"
            value={note}
            onChange={event => setNote(event.target.value)}
            rows={2}
            maxLength={1000}
            className={inputClass}
            data-testid="finance-fee-decision-note"
          />
        </FormField>
      </div>
    </ConfirmDialog>
  );
};

/* -------------------------------------------------------------------------- */
/* Refunds (P20)                                                              */
/* -------------------------------------------------------------------------- */

export interface RefundRequestDialogProps {
  orderId?: string;
  orderOptions?: OrderSelectOption[];
  defaultKind?: 'GOODS' | 'OVERPAYMENT';
  defaultAmountCents?: number;
  scope?: V1FinanceScope;
  onClose: () => void;
  onDone: (refund: RefundRequestDto) => void;
}

export const RefundRequestDialog: React.FC<RefundRequestDialogProps> = ({
  orderId,
  orderOptions = [],
  defaultKind = 'OVERPAYMENT',
  defaultAmountCents,
  scope = 'admin',
  onClose,
  onDone,
}) => {
  const { t } = useInternalLanguage();
  const [selectedOrderId, setSelectedOrderId] = useState(orderId ?? '');
  const [kind, setKind] = useState<'GOODS' | 'OVERPAYMENT'>(defaultKind);
  const [amount, setAmount] = useState(defaultAmountCents ? centsToUsdInput(defaultAmountCents) : '');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const keyRef = useRef(makeIdempotencyKey('refund'));
  const selected = orderOptions.find(option => option.orderId === selectedOrderId);

  // effectiveGoodsCashCents / pendingOverpaymentCents already exclude
  // executed refunds (server math), so they are the refundable caps directly.
  const capCents = selected
    ? kind === 'OVERPAYMENT'
      ? selected.pendingOverpaymentCents ?? 0
      : Math.max(0, selected.effectiveGoodsCashCents ?? 0)
    : undefined;

  const submit = async () => {
    if (busy) return;
    const cents = parseUsdToCents(amount);
    if (!selectedOrderId) {
      setError(t('Select an order.', '请选择订单。'));
      return;
    }
    if (cents === null) {
      setError(t('Enter a valid refund amount greater than zero.', '请输入大于 0 的有效退款金额。'));
      return;
    }
    if (typeof capCents === 'number' && capCents > 0 && cents > capCents) {
      setError(
        t(
          `The refundable amount for this kind is ${usd(capCents)}.`,
          `该类型当前最多可退 ${usd(capCents)}。`
        )
      );
      return;
    }
    if (!reason.trim()) {
      setError(t('Enter the refund reason.', '请填写退款原因。'));
      return;
    }
    setBusy(true);
    setError('');
    try {
      const refund = await createRefund(
        { orderId: selectedOrderId, refundKind: kind, amountCents: cents, reason: reason.trim(), idempotencyKey: keyRef.current },
        scope
      );
      onDone(refund);
    } catch (caught) {
      const code = (caught as { code?: string }).code;
      if (code === 'refund_exceeds_refundable' && typeof capCents === 'number') {
        setError(t(`The refundable amount for this kind is ${usd(capCents)}.`, `该类型当前最多可退 ${usd(capCents)}。`));
      } else {
        setError(financeErrorMessage(caught, t));
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      onClose={() => {
        if (!busy) onClose();
      }}
      title={t('Request refund', '申请退款')}
      description={t(
        'Overpayment refunds and goods refunds are separate. A refund only reduces ledgers when the actual refund voucher is registered; approval alone does not move money.',
        '超付退款与商品退款分开处理；仅在登记实际退款凭证后才冲减台账，批准本身不产生资金变动。'
      )}
      size="md"
      busy={busy}
      testId="finance-refund-request-dialog"
      footer={
        <>
          <button type="button" onClick={onClose} disabled={busy} className="fo-btn min-h-[42px]">
            {t('Cancel', '取消')}
          </button>
          <button
            type="button"
            onClick={() => void submit()}
            disabled={busy}
            data-testid="finance-refund-request-submit"
            className="fo-btn fo-btn-primary inline-flex min-h-[42px] items-center gap-1.5 disabled:opacity-50"
          >
            {busy && <RefreshCw className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />}
            {t('Submit refund request', '提交退款申请')}
          </button>
        </>
      }
    >
      <div className="space-y-3">
        {!orderId && (
          <>
            <OrderSelect id="refund-order" label={t('Order', '订单')} value={selectedOrderId} onChange={setSelectedOrderId} options={orderOptions} />
            {orderOptions.length === 0 && (
              <InlineAlert tone="info" testId="finance-refund-request-no-orders">
                {t(
                  'No selectable orders are available here (listing orders requires finance.read). Open the order in Orders and request the refund from its Finance panel.',
                  '此处暂无可选订单（订单列表需要 finance.read 权限）；请从订单列表打开订单，在其财务面板中申请退款。'
                )}
              </InlineAlert>
            )}
          </>
        )}
        {selected && (
          <div className="flex flex-wrap items-center gap-2 rounded-xl bg-[var(--subtle-bg)] px-3 py-2 text-[11px] text-[var(--muted)]">
            <FinanceBadge kind="financial" value={selected.financialState} />
            <span>
              {t('Goods cash', '货款到账')} {usd(selected.effectiveGoodsCashCents ?? 0)} · {t('pending overpayment', '待退超付')}{' '}
              {usd(selected.pendingOverpaymentCents ?? 0)}
            </span>
          </div>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <FormField id="refund-kind" label={t('Refund kind', '退款类型')} required>
            <select
              id="refund-kind"
              value={kind}
              onChange={event => setKind(event.target.value as 'GOODS' | 'OVERPAYMENT')}
              className={inputClass}
              data-testid="finance-refund-kind"
            >
              <option value="OVERPAYMENT">{t('Overpayment refund', '超付退款')}</option>
              <option value="GOODS">{t('Goods refund', '商品退款')}</option>
            </select>
          </FormField>
          <FormField
            id="refund-amount"
            label={t('Amount (USD)', '退款金额（USD）')}
            required
            hint={
              selected
                ? kind === 'OVERPAYMENT'
                  ? t(`Pending overpayment: ${usd(selected.pendingOverpaymentCents ?? 0)}`, `待退超付：${usd(selected.pendingOverpaymentCents ?? 0)}`)
                  : t(
                      `Effective goods cash: ${usd(selected.effectiveGoodsCashCents ?? 0)}`,
                      `有效货款到账：${usd(selected.effectiveGoodsCashCents ?? 0)}`
                    )
                : undefined
            }
          >
            <input
              id="refund-amount"
              type="text"
              inputMode="decimal"
              value={amount}
              onChange={event => setAmount(event.target.value)}
              placeholder="0.00"
              className={inputClass}
              data-testid="finance-refund-amount"
            />
          </FormField>
        </div>
        <InlineAlert tone="info">
          {kind === 'OVERPAYMENT'
            ? t(
                'Overpayment refunds never reduce purchase/performance ledgers and do not create store credit. Until executed, dispatch stays blocked (conservative default).',
                '超付退款不冲减采购/业绩台账，也不形成客户余额；实际退款前订单保持发货阻断（保守默认）。'
              )
            : t(
                'Goods refunds are negative purchase/performance entries at the actual refund date (attributed to the original salesperson). Stock is not changed automatically; returns go through inventory corrections.',
                '商品退款按实际退款日写入负向采购/业绩台账（归属原业务员），不自动变更库存；退货入库需另走库存更正流程。'
              )}
        </InlineAlert>
        <FormField id="refund-reason" label={t('Reason', '原因')} required>
          <textarea
            id="refund-reason"
            value={reason}
            onChange={event => setReason(event.target.value)}
            rows={3}
            maxLength={1000}
            className={inputClass}
            data-testid="finance-refund-reason"
          />
        </FormField>
        {error && (
          <InlineAlert tone="danger" live="assertive" testId="finance-refund-request-error">
            {error}
          </InlineAlert>
        )}
      </div>
    </Modal>
  );
};

export interface RefundDecisionDialogProps {
  refund: RefundRequestDto;
  decision: 'APPROVE' | 'REJECT';
  onClose: () => void;
  onDone: (refund: RefundRequestDto) => void;
}

export const RefundDecisionDialog: React.FC<RefundDecisionDialogProps> = ({ refund, decision, onClose, onDone }) => {
  const { t } = useInternalLanguage();
  const stepUp = useStepUp();
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [phase, setPhase] = useState<'form' | 'stepup'>('form');
  const keyRef = useRef(makeIdempotencyKey('refund-decision'));
  const reject = decision === 'REJECT';

  const submit = async () => {
    if (reject && !note.trim()) {
      setError(t('A reason is required when rejecting a refund.', '拒绝退款时必须填写原因。'));
      return;
    }
    setError('');
    setPhase('stepup');
    try {
      const updated = await stepUp.run({
        ...financeStepUp.refundDecision(refund.id, decision),
        meta: {
          actionLabel: reject ? t('Reject refund', '拒绝退款') : t('Approve refund', '批准退款'),
          targetLabel: `${refund.orderNo ?? refund.orderId} · ${usd(refund.amountCents)} · ${refund.refundKind === 'GOODS' ? t('goods refund', '商品退款') : t('overpayment refund', '超付退款')}`,
          summary: reject
            ? t('The refund request will be rejected; the order leaves "refund pending".', '退款申请将被拒绝，订单解除“退款待执行”状态。')
            : t(
                'Approval blocks dispatch while the refund awaits execution. Money moves only when the finance operator registers the actual refund voucher.',
                '批准后订单进入“退款待执行”并阻断发货；仅在财务登记实际退款凭证后才发生资金冲减。'
              ),
          reasonRequired: reject,
          reasonLabel: t('Decision note', '审批备注'),
        },
        initialReason: note,
        execute: async ({ stepUpToken, reason }) => {
          const finalNote = (reason || note || '').trim();
          return decideRefund(refund.id, decision, finalNote || undefined, keyRef.current, stepUpToken);
        },
      });
      onDone(updated);
    } catch (caught) {
      setPhase('form');
      if (isStepUpCancelled(caught)) return;
      setError(financeErrorMessage(caught, t));
    }
  };

  if (phase === 'stepup') {
    return <span role="status" className="sr-only">{t('Waiting for re-authentication…', '等待再次认证…')}</span>;
  }

  return (
    <ConfirmDialog
      open
      title={reject ? t('Reject refund request', '拒绝退款申请') : t('Approve refund request', '批准退款申请')}
      description={
        <>
          {refund.orderNo ?? refund.orderId} · {refund.refundKind === 'GOODS' ? t('Goods refund', '商品退款') : t('Overpayment refund', '超付退款')} ·{' '}
          {usd(refund.amountCents)} · {refund.reason}
        </>
      }
      confirmLabel={reject ? t('Reject refund', '拒绝退款') : t('Approve refund', '批准退款')}
      tone={reject ? 'danger' : 'default'}
      error={error}
      onCancel={onClose}
      onConfirm={() => void submit()}
      testId="finance-refund-decision-dialog"
    >
      <div className="space-y-2">
        <InlineAlert tone={reject ? 'warning' : 'info'}>
          {reject
            ? t('A note is required and recorded in the audit log.', '拒绝时必须填写备注并记录审计。')
            : t(
                'Approving requires re-authentication (admin only). After approval, a finance operator registers the actual refund voucher.',
                '批准需要再次认证（仅管理员）；批准后由财务授权人员登记实际退款凭证。'
              )}
        </InlineAlert>
        <FormField id="refund-decision-note" label={t('Decision note', '审批备注')} required={reject}>
          <textarea
            id="refund-decision-note"
            value={note}
            onChange={event => setNote(event.target.value)}
            rows={2}
            maxLength={1000}
            className={inputClass}
            data-testid="finance-refund-decision-note"
          />
        </FormField>
      </div>
    </ConfirmDialog>
  );
};

export interface RefundExecuteDialogProps {
  refund: RefundRequestDto;
  bankAccounts: BankAccountDto[];
  onClose: () => void;
  onDone: (refund: RefundRequestDto) => void;
}

export const RefundExecuteDialog: React.FC<RefundExecuteDialogProps> = ({ refund, bankAccounts, onClose, onDone }) => {
  const { t } = useInternalLanguage();
  const stepUp = useStepUp();
  const [bankAccountId, setBankAccountId] = useState('');
  const [bankReference, setBankReference] = useState('');
  const [paidAt, setPaidAt] = useState(toLocalDateTimeInput());
  const [note, setNote] = useState('');
  const [voucher, setVoucher] = useState<AttachmentRefDto | null>(null);
  const [error, setError] = useState('');
  const [phase, setPhase] = useState<'form' | 'stepup'>('form');
  const keyRef = useRef(makeIdempotencyKey('refund-exec'));
  const activeAccounts = useMemo(() => bankAccounts.filter(account => account.active), [bankAccounts]);

  const submit = async () => {
    if (!bankAccountId) {
      setError(t('Select the bank account used for the refund.', '请选择退款使用的银行账户。'));
      return;
    }
    if (!bankReference.trim()) {
      setError(t('Enter the refund bank reference.', '请填写退款银行流水号。'));
      return;
    }
    if (!voucher) {
      setError(t('Upload the actual refund voucher.', '请上传实际退款凭证。'));
      return;
    }
    setError('');
    setPhase('stepup');
    try {
      const updated = await stepUp.run({
        ...financeStepUp.refundExecute(refund.id, refund.amountCents),
        meta: {
          actionLabel: t('Register actual refund', '登记实际退款'),
          targetLabel: `${refund.orderNo ?? refund.orderId} · ${usd(refund.amountCents)}`,
          summary: t(
            'The actual refund voucher will be recorded and ledgers recalculated. For a goods refund, negative purchase/performance entries are posted at the actual refund date. This cannot be undone from the UI.',
            '将登记实际退款凭证并重算台账：商品退款按实际退款日写入负向采购/业绩；此操作不可在界面撤销。'
          ),
          reasonRequired: false,
        },
        execute: async ({ stepUpToken }) =>
          executeRefund(
            refund.id,
            {
              bankAccountId,
              bankReference: bankReference.trim(),
              paidAt: localDateTimeToIso(paidAt),
              amountCents: refund.amountCents,
              voucher,
              ...(note.trim() ? { note: note.trim() } : {}),
              idempotencyKey: keyRef.current,
            },
            stepUpToken
          ),
      });
      onDone(updated);
    } catch (caught) {
      setPhase('form');
      if (isStepUpCancelled(caught)) return;
      setError(financeErrorMessage(caught, t));
    }
  };

  if (phase === 'stepup') {
    return <span role="status" className="sr-only">{t('Waiting for re-authentication…', '等待再次认证…')}</span>;
  }

  return (
    <Modal
      open
      onClose={() => {
        if (phase === 'form') onClose();
      }}
      title={t('Register actual refund', '登记实际退款')}
      description={t(
        'Record the real refund transaction. The amount is fixed to the approved request amount; duplicate executions and mismatched amounts are rejected by the server.',
        '登记真实退款流水；金额固定为已批准申请金额，重复执行或金额不一致将被服务端拒绝。'
      )}
      size="md"
      testId="finance-refund-execute-dialog"
      footer={
        <>
          <button type="button" onClick={onClose} className="fo-btn min-h-[42px]">
            {t('Cancel', '取消')}
          </button>
          <button
            type="button"
            onClick={() => void submit()}
            data-testid="finance-refund-execute-submit"
            className="fo-btn fo-btn-primary min-h-[42px]"
          >
            {t('Register refund & re-authenticate', '登记实退并再次认证')}
          </button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-3">
          <div className="rounded-xl border border-[var(--line)] bg-white p-2.5">
            <div className="text-[10px] font-bold uppercase text-[var(--muted)]">{t('Order', '订单')}</div>
            <div className="mt-0.5 font-mono font-bold">{refund.orderNo ?? refund.orderId}</div>
          </div>
          <div className="rounded-xl border border-[var(--line)] bg-white p-2.5">
            <div className="text-[10px] font-bold uppercase text-[var(--muted)]">{t('Kind', '类型')}</div>
            <div className="mt-0.5 font-bold">{refund.refundKind === 'GOODS' ? t('Goods refund', '商品退款') : t('Overpayment refund', '超付退款')}</div>
          </div>
          <div className="rounded-xl border border-[var(--line)] bg-white p-2.5">
            <div className="text-[10px] font-bold uppercase text-[var(--muted)]">{t('Approved amount', '批准金额')}</div>
            <div className="mt-0.5 font-bold tabular-nums" data-testid="finance-refund-execute-amount">
              {usd(refund.amountCents)}
            </div>
          </div>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <FormField id="refund-exec-account" label={t('Refund bank account', '退款银行账户')} required hint={activeAccounts.length ? undefined : t('No active bank account. Ask an administrator to add one first.', '暂无启用银行账户，请先由管理员维护银行账户。')}>
            <select
              id="refund-exec-account"
              value={bankAccountId}
              onChange={event => setBankAccountId(event.target.value)}
              className={inputClass}
              data-testid="finance-refund-execute-account"
            >
              <option value="">{t('Select bank account…', '请选择银行账户…')}</option>
              {activeAccounts.map(account => (
                <option key={account.id} value={account.id}>
                  {account.displayName} · {account.bankName} · {account.accountMasked ?? `•••• ${account.accountLast4}`}
                </option>
              ))}
            </select>
          </FormField>
          <FormField id="refund-exec-ref" label={t('Refund bank reference', '退款银行流水号')} required>
            <input
              id="refund-exec-ref"
              type="text"
              value={bankReference}
              onChange={event => setBankReference(event.target.value)}
              maxLength={128}
              className={inputClass}
              data-testid="finance-refund-execute-ref"
            />
          </FormField>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <FormField id="refund-exec-paid-at" label={t('Refund paid at', '实际退款时间')} required>
            <input
              id="refund-exec-paid-at"
              type="datetime-local"
              value={paidAt}
              onChange={event => setPaidAt(event.target.value)}
              className={inputClass}
              data-testid="finance-refund-execute-paid-at"
            />
          </FormField>
          <FormField id="refund-exec-note" label={t('Note (optional)', '备注（可选）')}>
            <input
              id="refund-exec-note"
              type="text"
              value={note}
              onChange={event => setNote(event.target.value)}
              maxLength={500}
              className={inputClass}
              data-testid="finance-refund-execute-note"
            />
          </FormField>
        </div>
        <VoucherField
          id="refund-exec-voucher"
          label={t('Actual refund voucher', '实际退款凭证')}
          hint={t('The real bank refund slip. Private attachment; only authorised finance staff can download it.', '真实银行退款凭证；私有附件，仅授权财务人员可下载。')}
          value={voucher}
          onChange={setVoucher}
          upload={file => uploadPrivateAttachment(file, 'refund_voucher')}
          testId="finance-refund-execute-voucher"
        />
        {error && (
          <InlineAlert tone="danger" live="assertive" testId="finance-refund-execute-error">
            {error}
          </InlineAlert>
        )}
      </div>
    </Modal>
  );
};

/* -------------------------------------------------------------------------- */
/* Reversals (P21)                                                            */
/* -------------------------------------------------------------------------- */

export interface ReversalRequestDialogProps {
  orderId?: string;
  orderOptions?: OrderSelectOption[];
  onClose: () => void;
  onDone: (reversal: ReversalDto) => void;
  loadTargets: (orderId: string) => Promise<{
    settlements: Array<{ id: string; label: string }>;
    receipts: Array<{ id: string; label: string }>;
  }>;
}

export const ReversalRequestDialog: React.FC<ReversalRequestDialogProps> = ({
  orderId,
  orderOptions = [],
  onClose,
  onDone,
  loadTargets,
}) => {
  const { t } = useInternalLanguage();
  const [selectedOrderId, setSelectedOrderId] = useState(orderId ?? '');
  const [targetType, setTargetType] = useState<'SETTLEMENT' | 'RECEIPT'>('SETTLEMENT');
  const [targetId, setTargetId] = useState('');
  const [reason, setReason] = useState('');
  const [targets, setTargets] = useState<{ settlements: Array<{ id: string; label: string }>; receipts: Array<{ id: string; label: string }> }>({
    settlements: [],
    receipts: [],
  });
  const [loadingTargets, setLoadingTargets] = useState(false);
  const [targetError, setTargetError] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const keyRef = useRef(makeIdempotencyKey('reversal'));

  const loadForOrder = async (nextOrderId: string) => {
    setSelectedOrderId(nextOrderId);
    setTargetId('');
    setTargets({ settlements: [], receipts: [] });
    setTargetError('');
    if (!nextOrderId) return;
    setLoadingTargets(true);
    try {
      setTargets(await loadTargets(nextOrderId));
    } catch (caught) {
      setTargetError(financeErrorMessage(caught, t));
    } finally {
      setLoadingTargets(false);
    }
  };

  const options = targetType === 'SETTLEMENT' ? targets.settlements : targets.receipts;

  const submit = async () => {
    if (busy) return;
    if (!selectedOrderId) {
      setError(t('Select an order.', '请选择订单。'));
      return;
    }
    if (!targetId) {
      setError(t('Select the settlement or receipt to reverse.', '请选择要冲销的结算或收款。'));
      return;
    }
    if (!reason.trim()) {
      setError(t('Enter the reversal reason.', '请填写冲销原因。'));
      return;
    }
    setBusy(true);
    setError('');
    try {
      const reversal = await createReversal({ targetType, targetId, reason: reason.trim(), idempotencyKey: keyRef.current });
      onDone(reversal);
    } catch (caught) {
      setError(financeErrorMessage(caught, t));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      onClose={() => {
        if (!busy) onClose();
      }}
      title={t('Request reversal', '申请冲销')}
      description={t(
        'Reversals append correcting entries and never edit the original receipt or settlement. Approval (admin + re-authentication) and execution are separate steps.',
        '冲销只追加反向更正记录，不修改原始收款或结算；批准（管理员 + 再次认证）与执行分离。'
      )}
      size="md"
      busy={busy}
      testId="finance-reversal-request-dialog"
      footer={
        <>
          <button type="button" onClick={onClose} disabled={busy} className="fo-btn min-h-[42px]">
            {t('Cancel', '取消')}
          </button>
          <button
            type="button"
            onClick={() => void submit()}
            disabled={busy || loadingTargets}
            data-testid="finance-reversal-request-submit"
            className="fo-btn fo-btn-primary inline-flex min-h-[42px] items-center gap-1.5 disabled:opacity-50"
          >
            {busy && <RefreshCw className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />}
            {t('Submit reversal request', '提交冲销申请')}
          </button>
        </>
      }
    >
      <div className="space-y-3">
        {!orderId ? (
          <OrderSelect
            id="reversal-order"
            label={t('Order', '订单')}
            value={selectedOrderId}
            onChange={next => void loadForOrder(next)}
            options={orderOptions}
          />
        ) : (
          <div className="rounded-xl bg-[var(--subtle-bg)] px-3 py-2 font-mono text-xs font-bold">{selectedOrderId}</div>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <FormField id="reversal-target-type" label={t('Target type', '冲销对象')} required>
            <select
              id="reversal-target-type"
              value={targetType}
              onChange={event => {
                setTargetType(event.target.value as 'SETTLEMENT' | 'RECEIPT');
                setTargetId('');
              }}
              className={inputClass}
              data-testid="finance-reversal-target-type"
            >
              <option value="SETTLEMENT">{t('Settlement (whole order)', '结算（整单核销）')}</option>
              <option value="RECEIPT">{t('Receipt (bank payment)', '收款（银行到账）')}</option>
            </select>
          </FormField>
          <FormField
            id="reversal-target"
            label={t('Target record', '目标记录')}
            required
            hint={
              targetType === 'RECEIPT'
                ? t('A receipt already applied to an active settlement must be un-applied by reversing the settlement first.', '已应用于生效结算的收款需先冲销结算后才能冲正。')
                : t('Reversing a settlement freezes dispatch for un-dispatched goods and opens an anomaly. Dispatched goods stay as facts.', '冲销结算会冻结未出库部分并生成异常；已出库事实保留。')
            }
          >
            <select
              id="reversal-target"
              value={targetId}
              onChange={event => setTargetId(event.target.value)}
              className={inputClass}
              disabled={loadingTargets || options.length === 0}
              data-testid="finance-reversal-target"
            >
              <option value="">
                {loadingTargets
                  ? t('Loading targets…', '正在加载目标…')
                  : options.length === 0
                    ? t('No reversible record found', '未找到可冲销记录')
                    : t('Select target…', '请选择目标…')}
              </option>
              {options.map(option => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
            </select>
          </FormField>
        </div>
        {targetError && <InlineAlert tone="danger">{targetError}</InlineAlert>}
        <FormField id="reversal-reason" label={t('Reason', '原因')} required>
          <textarea
            id="reversal-reason"
            value={reason}
            onChange={event => setReason(event.target.value)}
            rows={3}
            maxLength={1000}
            className={inputClass}
            data-testid="finance-reversal-reason"
          />
        </FormField>
        {error && (
          <InlineAlert tone="danger" live="assertive" testId="finance-reversal-request-error">
            {error}
          </InlineAlert>
        )}
      </div>
    </Modal>
  );
};

export interface ReversalDecisionDialogProps {
  reversal: ReversalDto;
  decision: 'APPROVE' | 'REJECT';
  onClose: () => void;
  onDone: (reversal: ReversalDto) => void;
}

export const ReversalDecisionDialog: React.FC<ReversalDecisionDialogProps> = ({ reversal, decision, onClose, onDone }) => {
  const { t } = useInternalLanguage();
  const stepUp = useStepUp();
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [phase, setPhase] = useState<'form' | 'stepup'>('form');
  const keyRef = useRef(makeIdempotencyKey('reversal-decision'));
  const reject = decision === 'REJECT';

  const submit = async () => {
    if (reject && !note.trim()) {
      setError(t('A reason is required when rejecting a reversal.', '拒绝冲销时必须填写原因。'));
      return;
    }
    setError('');
    setPhase('stepup');
    try {
      const updated = await stepUp.run({
        ...financeStepUp.reversalDecision(reversal.id, decision),
        meta: {
          actionLabel: reject ? t('Reject reversal', '拒绝冲销') : t('Approve reversal', '批准冲销'),
          targetLabel: `${reversal.orderNo ?? reversal.orderId} · ${reversal.targetType === 'SETTLEMENT' ? t('settlement', '结算') : t('receipt', '收款')} · ${reversal.reason}`,
          summary: reject
            ? t('The reversal request is rejected; original ledgers and state stay unchanged.', '冲销申请被拒绝，原台账与状态保持不变。')
            : t(
                'Approval only authorises execution. A finance operator with reconcile permission must execute the reversal with a second re-authentication.',
                '批准仅授权执行；需由具备核销权限的财务人员再次认证后执行冲销。'
              ),
          reasonRequired: reject,
          reasonLabel: t('Decision note', '审批备注'),
        },
        initialReason: note,
        execute: async ({ stepUpToken, reason }) => {
          const finalNote = (reason || note || '').trim();
          return decideReversal(reversal.id, decision, finalNote || undefined, keyRef.current, stepUpToken);
        },
      });
      onDone(updated);
    } catch (caught) {
      setPhase('form');
      if (isStepUpCancelled(caught)) return;
      setError(financeErrorMessage(caught, t));
    }
  };

  if (phase === 'stepup') {
    return <span role="status" className="sr-only">{t('Waiting for re-authentication…', '等待再次认证…')}</span>;
  }

  return (
    <ConfirmDialog
      open
      title={reject ? t('Reject reversal request', '拒绝冲销申请') : t('Approve reversal request', '批准冲销申请')}
      description={
        <>
          {reversal.orderNo ?? reversal.orderId} · {reversal.targetType === 'SETTLEMENT' ? t('Settlement', '结算') : t('Receipt', '收款')} · {reversal.reason}
        </>
      }
      confirmLabel={reject ? t('Reject reversal', '拒绝冲销') : t('Approve reversal', '批准冲销')}
      tone={reject ? 'danger' : 'default'}
      error={error}
      onCancel={onClose}
      onConfirm={() => void submit()}
      testId="finance-reversal-decision-dialog"
    >
      <div className="space-y-2">
        <InlineAlert tone={reject ? 'warning' : 'info'}>
          {reject
            ? t('A note is required and recorded in the audit log.', '拒绝时必须填写备注并记录审计。')
            : t('Approving requires re-authentication (admin only). Execution is a separate step.', '批准需要再次认证（仅管理员）；执行是独立步骤。')}
        </InlineAlert>
        <FormField id="reversal-decision-note" label={t('Decision note', '审批备注')} required={reject}>
          <textarea
            id="reversal-decision-note"
            value={note}
            onChange={event => setNote(event.target.value)}
            rows={2}
            maxLength={1000}
            className={inputClass}
            data-testid="finance-reversal-decision-note"
          />
        </FormField>
      </div>
    </ConfirmDialog>
  );
};

export interface ReversalExecuteDialogProps {
  reversal: ReversalDto;
  onClose: () => void;
  onDone: (reversal: ReversalDto) => void;
}

export const ReversalExecuteDialog: React.FC<ReversalExecuteDialogProps> = ({ reversal, onClose, onDone }) => {
  const { t } = useInternalLanguage();
  const stepUp = useStepUp();
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [phase, setPhase] = useState<'form' | 'stepup'>('form');
  const keyRef = useRef(makeIdempotencyKey('reversal-exec'));

  const submit = async () => {
    setError('');
    setPhase('stepup');
    try {
      const updated = await stepUp.run({
        ...financeStepUp.reversalExecute(reversal.id, reversal.targetType, reversal.targetId),
        meta: {
          actionLabel: t('Execute reversal', '执行冲销'),
          targetLabel: `${reversal.orderNo ?? reversal.orderId} · ${reversal.targetType === 'SETTLEMENT' ? t('settlement', '结算') : t('receipt', '收款')}`,
          summary: t(
            'Correcting entries are appended, the original record stays, and the order financial state is recalculated. A settlement reversal freezes remaining dispatch and opens an anomaly; dispatched goods are never rolled back.',
            '将追加反向更正分录并保留原始记录，重算订单财务状态；冲销结算会冻结剩余出库并生成异常，已出库实物不会回滚。'
          ),
          reasonRequired: false,
        },
        execute: async ({ stepUpToken }) =>
          executeReversal(reversal.id, { idempotencyKey: keyRef.current, ...(note.trim() ? { note: note.trim() } : {}) }, stepUpToken),
      });
      onDone(updated);
    } catch (caught) {
      setPhase('form');
      if (isStepUpCancelled(caught)) return;
      setError(financeErrorMessage(caught, t));
    }
  };

  if (phase === 'stepup') {
    return <span role="status" className="sr-only">{t('Waiting for re-authentication…', '等待再次认证…')}</span>;
  }

  return (
    <ConfirmDialog
      open
      title={t('Execute approved reversal', '执行已批准冲销')}
      description={
        <>
          {reversal.orderNo ?? reversal.orderId} · {reversal.targetType === 'SETTLEMENT' ? t('Settlement', '结算') : t('Receipt', '收款')} · {reversal.reason}
        </>
      }
      confirmLabel={t('Execute reversal & re-authenticate', '执行冲销并再次认证')}
      tone="danger"
      error={error}
      onCancel={onClose}
      onConfirm={() => void submit()}
      testId="finance-reversal-execute-dialog"
    >
      <div className="space-y-2">
        <InlineAlert tone="warning">
          {t(
            'The original record is kept; negative entries are appended to purchase/performance ledgers. Reversing a settlement sets the order to REVERSED, freezes remaining dispatch and places the order in the anomaly queue.',
            '原始记录保留，采购/业绩台账追加负向分录；冲销结算后订单为“已冲销”、剩余出库冻结并进入异常队列。'
          )}
        </InlineAlert>
        <FormField id="reversal-exec-note" label={t('Execution note (optional)', '执行备注（可选）')}>
          <textarea
            id="reversal-exec-note"
            value={note}
            onChange={event => setNote(event.target.value)}
            rows={2}
            maxLength={1000}
            className={inputClass}
            data-testid="finance-reversal-execute-note"
          />
        </FormField>
      </div>
    </ConfirmDialog>
  );
};

/* -------------------------------------------------------------------------- */
/* Reviews / anomalies / risk freezes (P21)                                   */
/* -------------------------------------------------------------------------- */

export interface ReviewCreateDialogProps {
  orderId?: string;
  orderOptions?: OrderSelectOption[];
  initialOutcome?: 'PASSED' | 'EXCEPTION_FOUND' | 'OPEN';
  onClose: () => void;
  onDone: (result: { review: FinanceReviewDto; anomaly?: FinanceAnomalyDto }) => void;
}

export const ReviewCreateDialog: React.FC<ReviewCreateDialogProps> = ({
  orderId,
  orderOptions = [],
  initialOutcome = 'PASSED',
  onClose,
  onDone,
}) => {
  const { t } = useInternalLanguage();
  const [selectedOrderId, setSelectedOrderId] = useState(orderId ?? '');
  const [outcome, setOutcome] = useState<'PASSED' | 'EXCEPTION_FOUND' | 'OPEN'>(initialOutcome);
  const [findings, setFindings] = useState('');
  const [severity, setSeverity] = useState<'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL'>('MEDIUM');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const keyRef = useRef(makeIdempotencyKey('review'));

  const submit = async () => {
    if (busy) return;
    if (!selectedOrderId) {
      setError(t('Select an order.', '请选择订单。'));
      return;
    }
    if (outcome === 'EXCEPTION_FOUND') {
      if (!title.trim() || !description.trim()) {
        setError(t('Enter an anomaly title and description.', '请填写异常标题与说明。'));
        return;
      }
    }
    setBusy(true);
    setError('');
    try {
      const review = await createReview({
        orderId: selectedOrderId,
        reviewType: 'POST_SETTLEMENT_SPOT_CHECK',
        outcome,
        findings: findings.trim(),
        ...(outcome === 'EXCEPTION_FOUND'
          ? { anomaly: { severity, title: title.trim(), description: description.trim() } }
          : {}),
        idempotencyKey: keyRef.current,
      });
      onDone({ review });
    } catch (caught) {
      setError(financeErrorMessage(caught, t));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      onClose={() => {
        if (!busy) onClose();
      }}
      title={t('Record finance spot check', '登记财务抽查')}
      description={t(
        'Spot checks are independent of dispatch and do not block normal orders. Only an exception finding freezes un-dispatched goods; already-dispatched goods stay as facts and enter the anomaly queue.',
        '抽查独立于发货，不阻断正常订单；只有发现异常才会冻结未出库部分，已出库事实保留并进入异常队列。'
      )}
      size="md"
      busy={busy}
      testId="finance-review-create-dialog"
      footer={
        <>
          <button type="button" onClick={onClose} disabled={busy} className="fo-btn min-h-[42px]">
            {t('Cancel', '取消')}
          </button>
          <button
            type="button"
            onClick={() => void submit()}
            disabled={busy}
            data-testid="finance-review-submit"
            className="fo-btn fo-btn-primary inline-flex min-h-[42px] items-center gap-1.5 disabled:opacity-50"
          >
            {busy && <RefreshCw className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />}
            {t('Record review', '登记抽查结果')}
          </button>
        </>
      }
    >
      <div className="space-y-3">
        {!orderId && (
          <OrderSelect id="review-order" label={t('Order', '订单')} value={selectedOrderId} onChange={setSelectedOrderId} options={orderOptions} />
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <FormField id="review-outcome" label={t('Review outcome', '抽查结论')} required>
            <select
              id="review-outcome"
              value={outcome}
              onChange={event => setOutcome(event.target.value as 'PASSED' | 'EXCEPTION_FOUND' | 'OPEN')}
              className={inputClass}
              data-testid="finance-review-outcome"
            >
              <option value="PASSED">{t('Passed — no exception', '通过 — 未发现异常')}</option>
              <option value="EXCEPTION_FOUND">{t('Exception found — freeze remaining dispatch', '发现异常 — 冻结未出库部分')}</option>
              <option value="OPEN">{t('Open — continue checking later', '待定 — 稍后继续核验')}</option>
            </select>
          </FormField>
          {outcome === 'EXCEPTION_FOUND' && (
            <FormField id="review-severity" label={t('Anomaly severity', '异常级别')} required>
              <select
                id="review-severity"
                value={severity}
                onChange={event => setSeverity(event.target.value as 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL')}
                className={inputClass}
                data-testid="finance-review-severity"
              >
                <option value="LOW">{t('Low', '低')}</option>
                <option value="MEDIUM">{t('Medium', '中')}</option>
                <option value="HIGH">{t('High', '高')}</option>
                <option value="CRITICAL">{t('Critical', '严重')}</option>
              </select>
            </FormField>
          )}
        </div>
        <FormField id="review-findings" label={t('Findings / notes', '抽查发现 / 备注')}>
          <textarea
            id="review-findings"
            value={findings}
            onChange={event => setFindings(event.target.value)}
            rows={3}
            maxLength={1000}
            className={inputClass}
            data-testid="finance-review-findings"
          />
        </FormField>
        {outcome === 'EXCEPTION_FOUND' && (
          <>
            <FormField id="review-anomaly-title" label={t('Anomaly title', '异常标题')} required>
              <input
                id="review-anomaly-title"
                type="text"
                value={title}
                onChange={event => setTitle(event.target.value)}
                maxLength={200}
                className={inputClass}
                data-testid="finance-review-anomaly-title"
              />
            </FormField>
            <FormField id="review-anomaly-desc" label={t('Anomaly description', '异常说明')} required>
              <textarea
                id="review-anomaly-desc"
                value={description}
                onChange={event => setDescription(event.target.value)}
                rows={2}
                maxLength={1000}
                className={inputClass}
                data-testid="finance-review-anomaly-desc"
              />
            </FormField>
            <InlineAlert tone="warning">
              {t(
                'Creating an anomaly freezes any remaining un-dispatched goods (risk_state FROZEN). Resolve the anomaly to release the freeze; dispatch already completed is preserved.',
                '创建异常将冻结尚未出库的剩余货物（risk_state=FROZEN）；解决异常后释放冻结，已完成的出库事实保留。'
              )}
            </InlineAlert>
          </>
        )}
        {error && (
          <InlineAlert tone="danger" live="assertive" testId="finance-review-error">
            {error}
          </InlineAlert>
        )}
      </div>
    </Modal>
  );
};

export interface AnomalyResolveDialogProps {
  anomaly: FinanceAnomalyDto;
  onClose: () => void;
  onDone: (anomaly: FinanceAnomalyDto) => void;
}

export const AnomalyResolveDialog: React.FC<AnomalyResolveDialogProps> = ({ anomaly, onClose, onDone }) => {
  const { t } = useInternalLanguage();
  const [resolution, setResolution] = useState<'RESOLVED' | 'DISMISSED'>('RESOLVED');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const keyRef = useRef(makeIdempotencyKey('anomaly-resolve'));

  const submit = async () => {
    if (busy) return;
    if (!note.trim()) {
      setError(t('Enter the resolution note.', '请填写处理说明。'));
      return;
    }
    setBusy(true);
    setError('');
    try {
      const updated = await resolveAnomaly(anomaly.id, { note: note.trim(), resolution, idempotencyKey: keyRef.current });
      onDone(updated);
    } catch (caught) {
      setError(financeErrorMessage(caught, t));
    } finally {
      setBusy(false);
    }
  };

  return (
    <ConfirmDialog
      open
      title={t('Resolve finance anomaly', '处理财务异常')}
      description={
        <>
          {anomaly.orderNo ?? anomaly.orderId} · {anomaly.title} · {fmtDate(anomaly.detectedAt)}
        </>
      }
      confirmLabel={t('Resolve anomaly', '完成处理')}
      tone="danger"
      busy={busy}
      error={error}
      onCancel={() => {
        if (!busy) onClose();
      }}
      onConfirm={() => void submit()}
      testId="finance-anomaly-resolve-dialog"
    >
      <div className="space-y-2">
        <InlineAlert tone="warning">
          {t(
            'Resolving releases the linked risk freeze (unless another active freeze exists) and notifies the administrator. Dispatched goods remain recorded; this does not roll back physical stock.',
            '处理完成后会释放关联风险冻结（如无其他生效冻结）并通知管理员；已出库事实保留，不会回滚实物库存。'
          )}
        </InlineAlert>
        {anomaly.sourceType === 'FROZEN_DISPATCH' && (
          <InlineAlert tone="info" testId="finance-anomaly-resolve-dispatch-note">
            {t(
              'This anomaly came from a dispatch anomaly/loss (P24/P29). Normally it is auto-resolved when the linked inventory correction is approved and executed, which also releases the linked order/SKU freezes and voids reversed dispatch lines. Resolving it here manually closes the finance anomaly and releases the linked order freeze, but does NOT execute the corrective stock movement — approve/execute the correction separately in Inventory corrections.',
              '该异常来自出库异常/损失（P24/P29）。通常会在关联库存更正经审批并执行后自动解决，同时解除关联订单/SKU 冻结并作废被反向出库行；在此手工处理会关闭财务异常并释放关联订单冻结，但不会执行库存更正——仍须在“库存更正”中审批并执行对应更正。'
            )}
          </InlineAlert>
        )}
        <FormField id="anomaly-resolution" label={t('Resolution', '处理结果')} required>
          <select
            id="anomaly-resolution"
            value={resolution}
            onChange={event => setResolution(event.target.value as 'RESOLVED' | 'DISMISSED')}
            className={inputClass}
            data-testid="finance-anomaly-resolution"
          >
            <option value="RESOLVED">{t('Resolved — verified and closed', '已解决 — 核实并关闭')}</option>
            <option value="DISMISSED">{t('Dismissed — not a real exception', '已驳回 — 非真实异常')}</option>
          </select>
        </FormField>
        <FormField id="anomaly-resolve-note" label={t('Resolution note', '处理说明')} required>
          <textarea
            id="anomaly-resolve-note"
            value={note}
            onChange={event => setNote(event.target.value)}
            rows={2}
            maxLength={1000}
            className={inputClass}
            data-testid="finance-anomaly-resolve-note"
          />
        </FormField>
      </div>
    </ConfirmDialog>
  );
};

export interface FreezeReleaseDialogProps {
  freeze: RiskFreezeDto;
  onClose: () => void;
  onDone: (freeze: RiskFreezeDto) => void;
}

export const FreezeReleaseDialog: React.FC<FreezeReleaseDialogProps> = ({ freeze, onClose, onDone }) => {
  const { t } = useInternalLanguage();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const keyRef = useRef(makeIdempotencyKey('freeze-release'));

  const submit = async () => {
    if (busy) return;
    if (!reason.trim()) {
      setError(t('Enter the reason for releasing the freeze.', '请填写解除冻结的原因。'));
      return;
    }
    setBusy(true);
    setError('');
    try {
      const updated = await releaseRiskFreeze(freeze.id, { reason: reason.trim(), idempotencyKey: keyRef.current });
      onDone(updated);
    } catch (caught) {
      setError(financeErrorMessage(caught, t));
    } finally {
      setBusy(false);
    }
  };

  return (
    <ConfirmDialog
      open
      title={t('Release risk freeze', '解除风险冻结')}
      description={
        <>
          {freeze.orderNo ?? freeze.orderId} · {freeze.reason}
        </>
      }
      confirmLabel={t('Release freeze', '解除冻结')}
      tone="danger"
      busy={busy}
      error={error}
      onCancel={() => {
        if (!busy) onClose();
      }}
      onConfirm={() => void submit()}
      testId="finance-freeze-release-dialog"
    >
      <div className="space-y-2">
        <InlineAlert tone="warning">
          {t(
            'The freeze record is kept (never deleted). Releasing allows dispatch only when no other active freeze, anomaly or financial block remains. A linked unresolved anomaly rejects the release.',
            '冻结记录保留不删除；仅当无其他生效冻结、异常或财务阻断时才可出库；关联异常未解决时会被拒绝。'
          )}
        </InlineAlert>
        {freeze.freezeType === 'FINANCE_ANOMALY' && (
          <InlineAlert tone="info" testId="finance-freeze-release-anomaly-note">
            {t(
              'If this freeze was created by a dispatch anomaly/loss, it is released automatically when the linked inventory correction executes. Releasing it manually requires the linked anomaly to be resolved first (otherwise the server rejects with anomaly_not_resolved); releasing a freeze never executes a correction or moves stock.',
              '若该冻结由出库异常/损失创建，会在关联库存更正执行后自动解除；手工解除前必须先处理关联异常（否则服务端返回 anomaly_not_resolved）；解除冻结不会执行更正或变动库存。'
            )}
          </InlineAlert>
        )}
        <FormField id="freeze-release-reason" label={t('Release reason', '解除原因')} required>
          <textarea
            id="freeze-release-reason"
            value={reason}
            onChange={event => setReason(event.target.value)}
            rows={2}
            maxLength={1000}
            className={inputClass}
            data-testid="finance-freeze-release-reason"
          />
        </FormField>
      </div>
    </ConfirmDialog>
  );
};

export interface AnomalyCreateDialogProps {
  orderId?: string;
  orderOptions?: OrderSelectOption[];
  onClose: () => void;
  onDone: (anomaly: FinanceAnomalyDto) => void;
}

export const AnomalyCreateDialog: React.FC<AnomalyCreateDialogProps> = ({ orderId, orderOptions = [], onClose, onDone }) => {
  const { t } = useInternalLanguage();
  const [selectedOrderId, setSelectedOrderId] = useState(orderId ?? '');
  const [severity, setSeverity] = useState<'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL'>('MEDIUM');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const keyRef = useRef(makeIdempotencyKey('anomaly'));

  const submit = async () => {
    if (busy) return;
    if (!selectedOrderId) {
      setError(t('Select an order.', '请选择订单。'));
      return;
    }
    if (!title.trim() || !description.trim()) {
      setError(t('Enter an anomaly title and description.', '请填写异常标题与说明。'));
      return;
    }
    setBusy(true);
    setError('');
    try {
      const anomaly = await createAnomaly({
        orderId: selectedOrderId,
        severity,
        title: title.trim(),
        description: description.trim(),
        idempotencyKey: keyRef.current,
      });
      onDone(anomaly);
    } catch (caught) {
      setError(financeErrorMessage(caught, t));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      onClose={() => {
        if (!busy) onClose();
      }}
      title={t('Record manual finance anomaly', '登记财务异常（人工）')}
      description={t(
        'Creating an anomaly freezes remaining un-dispatched goods and opens the anomaly queue. Only one open/investigating anomaly per order is allowed.',
        '创建异常会冻结未出库的剩余货物并进入异常队列；同一订单最多一个待处理/调查中的异常。'
      )}
      size="md"
      busy={busy}
      testId="finance-anomaly-create-dialog"
      footer={
        <>
          <button type="button" onClick={onClose} disabled={busy} className="fo-btn min-h-[42px]">
            {t('Cancel', '取消')}
          </button>
          <button
            type="button"
            onClick={() => void submit()}
            disabled={busy}
            data-testid="finance-anomaly-create-submit"
            className="fo-btn fo-btn-primary min-h-[42px]"
          >
            {t('Create anomaly', '创建异常')}
          </button>
        </>
      }
    >
      <div className="space-y-3">
        {!orderId && (
          <OrderSelect id="anomaly-order" label={t('Order', '订单')} value={selectedOrderId} onChange={setSelectedOrderId} options={orderOptions} />
        )}
        <FormField id="anomaly-severity" label={t('Severity', '异常级别')} required>
          <select
            id="anomaly-severity"
            value={severity}
            onChange={event => setSeverity(event.target.value as 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL')}
            className={inputClass}
            data-testid="finance-anomaly-severity"
          >
            <option value="LOW">{t('Low', '低')}</option>
            <option value="MEDIUM">{t('Medium', '中')}</option>
            <option value="HIGH">{t('High', '高')}</option>
            <option value="CRITICAL">{t('Critical', '严重')}</option>
          </select>
        </FormField>
        <FormField id="anomaly-title" label={t('Title', '异常标题')} required>
          <input
            id="anomaly-title"
            type="text"
            value={title}
            onChange={event => setTitle(event.target.value)}
            maxLength={200}
            className={inputClass}
            data-testid="finance-anomaly-title"
          />
        </FormField>
        <FormField id="anomaly-desc" label={t('Description', '异常说明')} required>
          <textarea
            id="anomaly-desc"
            value={description}
            onChange={event => setDescription(event.target.value)}
            rows={3}
            maxLength={1000}
            className={inputClass}
            data-testid="finance-anomaly-desc"
          />
        </FormField>
        {error && (
          <InlineAlert tone="danger" live="assertive" testId="finance-anomaly-create-error">
            {error}
          </InlineAlert>
        )}
      </div>
    </Modal>
  );
};


/* -------------------------------------------------------------------------- */
/* P18 · Record receipt dialog (reused by receipts panel + order panel)        */
/* -------------------------------------------------------------------------- */

export interface ReceiptRecordDialogProps {
  orderId?: string;
  orderOptions?: OrderSelectOption[];
  bankAccounts: BankAccountDto[];
  scope?: V1FinanceScope;
  onClose: () => void;
  onDone: (receipt: ReceiptDto) => void;
}

export const ReceiptRecordDialog: React.FC<ReceiptRecordDialogProps> = ({
  orderId,
  orderOptions = [],
  bankAccounts,
  scope = 'admin',
  onClose,
  onDone,
}) => {
  const { t } = useInternalLanguage();
  const [selectedOrderId, setSelectedOrderId] = useState(orderId ?? '');
  const [bankAccountId, setBankAccountId] = useState('');
  const [bankReference, setBankReference] = useState('');
  const [payerName, setPayerName] = useState('');
  const [amount, setAmount] = useState('');
  const [receivedAt, setReceivedAt] = useState(toLocalDateTimeInput());
  const [note, setNote] = useState('');
  const [manual, setManual] = useState(false);
  const [goodsAmount, setGoodsAmount] = useState('');
  const [overpaymentAmount, setOverpaymentAmount] = useState('');
  const [voucher, setVoucher] = useState<AttachmentRefDto | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const keyRef = useRef(makeIdempotencyKey('receipt'));
  const activeAccounts = useMemo(() => bankAccounts.filter(account => account.active), [bankAccounts]);
  const selected = orderOptions.find(option => option.orderId === selectedOrderId);

  const amountCents = parseUsdToCents(amount);
  const goodsCents = parseUsdToCents(goodsAmount);
  const overpayCents = overpaymentAmount.trim() === '' ? 0 : parseUsdToCents(overpaymentAmount);
  const outstanding = selected?.outstandingCents;

  // Auto-allocation preview (what the server does when `allocation` is omitted).
  const autoPreview = (() => {
    if (amountCents === null || typeof outstanding !== 'number') return null;
    const goods = Math.min(amountCents, Math.max(0, outstanding));
    return { goods, overpay: amountCents - goods };
  })();

  const submit = async () => {
    if (busy) return;
    if (!selectedOrderId) {
      setError(t('Select the order this payment belongs to.', '请选择该笔到账对应的订单。'));
      return;
    }
    if (!bankAccountId) {
      setError(t('Select the receiving bank account.', '请选择收款银行账户。'));
      return;
    }
    if (!bankReference.trim()) {
      setError(t('Enter the unique bank reference.', '请填写唯一的银行流水号。'));
      return;
    }
    if (!payerName.trim()) {
      setError(t('Enter the payer name.', '请填写付款方名称。'));
      return;
    }
    if (amountCents === null) {
      setError(t('Enter a valid received amount greater than zero (USD).', '请输入大于 0 的有效到账金额（USD）。'));
      return;
    }
    if (!voucher) {
      setError(t('Upload the bank receipt voucher.', '请上传银行到账凭证。'));
      return;
    }
    let allocation: { goodsAmountCents: number; overpaymentCents: number } | undefined;
    if (manual) {
      if (goodsCents === null || overpayCents === null) {
        setError(t('Enter valid goods and overpayment amounts (overpayment may be 0.00).', '请输入有效的货款与超付金额（超付可为 0.00）。'));
        return;
      }
      if (goodsCents + overpayCents !== amountCents) {
        setError(
          t(
            `Goods ${usd(goodsCents)} + overpayment ${usd(overpayCents)} must equal the received amount ${usd(amountCents)}.`,
            `货款 ${usd(goodsCents)} + 超付 ${usd(overpayCents)} 必须等于到账金额 ${usd(amountCents)}。`
          )
        );
        return;
      }
      if (typeof outstanding === 'number' && goodsCents > Math.max(0, outstanding)) {
        setError(
          t(
            `Goods allocation cannot exceed the current outstanding ${usd(Math.max(0, outstanding))}. Record the excess as overpayment.`,
            `货款分配不能超过当前未结清 ${usd(Math.max(0, outstanding))}；超出部分请列为超付。`
          )
        );
        return;
      }
      allocation = { goodsAmountCents: goodsCents, overpaymentCents: overpayCents };
    }
    setBusy(true);
    setError('');
    try {
      const receipt = await recordReceipt(
        {
          orderId: selectedOrderId,
          bankAccountId,
          bankReference: bankReference.trim(),
          payerName: payerName.trim(),
          amountCents,
          receivedAt: localDateTimeToIso(receivedAt),
          ...(note.trim() ? { note: note.trim() } : {}),
          voucher: voucher!,
          ...(allocation ? { allocation } : {}),
          idempotencyKey: keyRef.current,
        },
        scope
      );
      onDone(receipt);
    } catch (caught) {
      setError(financeErrorMessage(caught, t));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      onClose={() => {
        if (!busy) onClose();
      }}
      title={t('Record payment receipt', '登记收款到账')}
      description={t(
        'Record one real bank receipt against one order. Each (bank account, bank reference) can only be recorded once; a payment spanning multiple orders is never auto-split.',
        '每笔真实到账仅登记到一个订单；同一（银行账户、流水号）只能登记一次；跨多单付款不会自动拆分，请人工分笔处理。'
      )}
      size="lg"
      busy={busy}
      testId="finance-receipt-record-dialog"
      footer={
        <>
          <button type="button" onClick={onClose} disabled={busy} className="fo-btn min-h-[42px]">
            {t('Cancel', '取消')}
          </button>
          <button
            type="button"
            onClick={() => void submit()}
            disabled={busy}
            data-testid="finance-receipt-record-submit"
            className="fo-btn fo-btn-primary inline-flex min-h-[42px] items-center gap-1.5 disabled:opacity-50"
          >
            {busy && <RefreshCw className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />}
            {t('Record receipt', '登记到账')}
          </button>
        </>
      }
    >
      <div className="space-y-3">
        {!orderId && (
          <OrderSelect
            id="receipt-order"
            label={t('Order (one order per receipt)', '订单（一笔到账仅对应一单）')}
            value={selectedOrderId}
            onChange={setSelectedOrderId}
            options={orderOptions}
          />
        )}
        {selected && (
          <div className="flex flex-wrap items-center gap-2 rounded-xl bg-[var(--subtle-bg)] px-3 py-2 text-[11px] text-[var(--muted)]" data-testid="finance-receipt-order-summary">
            <FinanceBadge kind="financial" value={selected.financialState} />
            <span>
              {t('Receivable', '应收')} {usd(selected.orderTotalCents ?? 0)} · {t('goods cash', '货款到账')}{' '}
              {usd(selected.effectiveGoodsCashCents ?? 0)} · {t('approved fees', '已批手续费')}{' '}
              {usd(selected.approvedUnappliedFeeCents ?? 0)} · {t('outstanding', '未结清')}{' '}
              {usd(selected.outstandingCents ?? 0)}
            </span>
          </div>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <FormField
            id="receipt-bank-account"
            label={t('Receiving bank account', '收款银行账户')}
            required
            hint={activeAccounts.length ? t('Only masked account digits are stored and shown.', '仅保存并展示掩码账号。') : t('No active bank account. Add one in the Receipts tab first.', '暂无启用银行账户，请先在“收款流水”中维护银行账户。')}
          >
            <select
              id="receipt-bank-account"
              value={bankAccountId}
              onChange={event => setBankAccountId(event.target.value)}
              className={inputClass}
              data-testid="finance-receipt-bank-account"
            >
              <option value="">{t('Select bank account…', '请选择银行账户…')}</option>
              {activeAccounts.map(account => (
                <option key={account.id} value={account.id}>
                  {account.code} · {account.displayName} · {account.bankName} · {account.accountMasked ?? `•••• ${account.accountLast4}`}
                </option>
              ))}
            </select>
          </FormField>
          <FormField id="receipt-bank-ref" label={t('Bank reference (unique per account)', '银行流水号（账户内唯一）')} required>
            <input
              id="receipt-bank-ref"
              type="text"
              value={bankReference}
              onChange={event => setBankReference(event.target.value)}
              maxLength={128}
              className={inputClass}
              data-testid="finance-receipt-bank-ref"
            />
          </FormField>
          <FormField id="receipt-payer" label={t('Payer name', '付款方名称')} required>
            <input
              id="receipt-payer"
              type="text"
              value={payerName}
              onChange={event => setPayerName(event.target.value)}
              maxLength={200}
              className={inputClass}
              data-testid="finance-receipt-payer"
            />
          </FormField>
          <FormField id="receipt-amount" label={t('Received amount (USD)', '到账金额（USD）')} required>
            <input
              id="receipt-amount"
              type="text"
              inputMode="decimal"
              value={amount}
              onChange={event => setAmount(event.target.value)}
              placeholder="0.00"
              className={inputClass}
              data-testid="finance-receipt-amount"
            />
          </FormField>
          <FormField id="receipt-received-at" label={t('Received at', '到账时间')} required>
            <input
              id="receipt-received-at"
              type="datetime-local"
              value={receivedAt}
              onChange={event => setReceivedAt(event.target.value)}
              className={inputClass}
              data-testid="finance-receipt-received-at"
            />
          </FormField>
          <FormField id="receipt-note" label={t('Note (optional, internal)', '备注（可选，内部）')}>
            <input
              id="receipt-note"
              type="text"
              value={note}
              onChange={event => setNote(event.target.value)}
              maxLength={500}
              className={inputClass}
              data-testid="finance-receipt-note"
            />
          </FormField>
        </div>

        <div className="rounded-xl border border-[var(--line)] p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-xs font-bold">{t('Allocation', '分配方式')}</div>
              <div className="text-[11px] text-[var(--muted)]">
                {t(
                  'Auto allocation assigns goods up to the outstanding amount and lists any excess as overpayment (not store credit).',
                  '自动分配会将不超过未结清的部分计入货款，超出部分列为超付（不形成余额）。'
                )}
              </div>
            </div>
            <label className="inline-flex min-h-[36px] items-center gap-2 text-xs font-semibold">
              <input
                type="checkbox"
                checked={manual}
                onChange={event => {
                  setManual(event.target.checked);
                  if (event.target.checked && autoPreview && goodsAmount === '') {
                    setGoodsAmount(centsToUsdInput(autoPreview.goods));
                    setOverpaymentAmount(autoPreview.overpay > 0 ? centsToUsdInput(autoPreview.overpay) : '');
                  }
                }}
                data-testid="finance-receipt-manual-toggle"
              />
              {t('Set allocation manually', '手动设置分配')}
            </label>
          </div>
          {manual ? (
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <FormField id="receipt-goods" label={t('Goods amount (USD)', '货款金额（USD）')} required>
                <input
                  id="receipt-goods"
                  type="text"
                  inputMode="decimal"
                  value={goodsAmount}
                  onChange={event => setGoodsAmount(event.target.value)}
                  placeholder="0.00"
                  className={inputClass}
                  data-testid="finance-receipt-goods"
                />
              </FormField>
              <FormField id="receipt-overpay" label={t('Overpayment (USD)', '超付金额（USD）')} hint={t('Leave empty or 0.00 when there is no overpayment.', '无超付时可留空或填 0.00。')}>
                <input
                  id="receipt-overpay"
                  type="text"
                  inputMode="decimal"
                  value={overpaymentAmount}
                  onChange={event => setOverpaymentAmount(event.target.value)}
                  placeholder="0.00"
                  className={inputClass}
                  data-testid="finance-receipt-overpay"
                />
              </FormField>
            </div>
          ) : (
            <div className="mt-2 text-[11px] text-[var(--muted)]" data-testid="finance-receipt-auto-preview">
              {autoPreview
                ? t(
                    `Auto preview: goods ${usd(autoPreview.goods)} + overpayment ${usd(autoPreview.overpay)} = ${usd(amountCents ?? 0)}.`,
                    `自动分配预览：货款 ${usd(autoPreview.goods)} + 超付 ${usd(autoPreview.overpay)} = ${usd(amountCents ?? 0)}。`
                  )
                : t('Enter an amount and select an order to preview the allocation.', '输入金额并选择订单后可预览分配结果。')}
            </div>
          )}
        </div>

        <VoucherField
          id="receipt-voucher"
          label={t('Bank receipt voucher', '银行到账凭证')}
          hint={t('Private attachment; finance staff only. The storage key is never exposed.', '私有附件，仅财务人员可下载；不暴露存储路径。')}
          value={voucher}
          onChange={setVoucher}
          upload={file => uploadPrivateAttachment(file, 'receipt_voucher')}
          testId="finance-receipt-voucher"
        />

        {error && (
          <InlineAlert tone="danger" live="assertive" testId="finance-receipt-record-error">
            {error}
          </InlineAlert>
        )}
      </div>
    </Modal>
  );
};
