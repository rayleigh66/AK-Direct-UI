/**
 * Customer-facing payment & refund panel (P23 public view).
 *
 * Data source: `GET /api/customer/orders/:orderId/finance` — a public DTO that
 * contains only payable/paid/refunded totals, payment records and executed
 * refunds. It never receives or renders internal approval notes, bank
 * references, vouchers, spot checks, anomalies or risk freezes.
 *
 * Four-language copy comes from `customerTx` (shared `customerMessages` keys
 * first, then the local transaction dictionary pending ui-ux merge).
 */
import React from 'react';
import { CreditCard, RefreshCw, Undo2 } from 'lucide-react';
import { useCustomerLanguage } from '../../../i18n/customerLanguage';
import { customerUsd, customerDate } from '../../../i18n/customerMessages';
import { customerErrorMessage } from '../../../i18n/customerErrors';
import { useAsyncData } from '../../components/v1Ops/useAsyncData';
import { getCustomerOrderFinance } from '../../api/v1Finance';
import type { CustomerOrderFinanceDto } from '../../typesV1Finance';
import { customerTx, customerTxEnum } from './customerTransactionMessages';

type Tone = 'neutral' | 'success' | 'warning' | 'danger' | 'info';

const TONE_CLASS: Record<Tone, string> = {
  neutral: 'border-slate-200 bg-slate-100 text-slate-700',
  success: 'border-emerald-200 bg-emerald-50 text-emerald-800',
  warning: 'border-amber-200 bg-amber-50 text-amber-900',
  danger: 'border-rose-200 bg-rose-50 text-rose-800',
  info: 'border-sky-200 bg-sky-50 text-sky-800',
};

function paymentTone(status: string | undefined): Tone {
  switch ((status ?? '').toUpperCase()) {
    case 'PAID':
    case 'SETTLED':
      return 'success';
    case 'PARTIALLY_PAID':
    case 'OVERPAID':
    case 'PROCESSING':
      return 'warning';
    case 'REFUNDED':
      return 'info';
    default:
      return 'neutral';
  }
}

export const CustomerOrderFinancePanel: React.FC<{ orderId: string }> = ({ orderId }) => {
  const { locale } = useCustomerLanguage();
  const tx = (en: string, values?: Record<string, string | number>) => customerTx(locale, en, values);
  const state = useAsyncData<CustomerOrderFinanceDto>(() => getCustomerOrderFinance(orderId), [orderId]);

  if (state.error && !state.data) {
    return (
      <section data-testid="customer-payment-panel" className="fo-card p-4">
        <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-900" data-testid="customer-payment-error">
          <div className="font-bold">{tx('Payment details could not be loaded.')}</div>
          <div className="mt-1">{customerErrorMessage(state.error, locale)}</div>
          <button
            type="button"
            onClick={state.reload}
            data-testid="customer-payment-retry"
            className="fo-btn mt-3 min-h-[42px]"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" /> {tx('Retry')}
          </button>
        </div>
      </section>
    );
  }

  if (!state.data) {
    return (
      <section data-testid="customer-payment-panel" className="fo-card p-4">
        <div role="status" aria-live="polite" className="flex items-center gap-2 py-4 text-xs text-[var(--muted)]" data-testid="customer-payment-loading">
          <RefreshCw className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
          {tx('Loading…')}
        </div>
      </section>
    );
  }

  const finance = state.data;
  const payable = finance.orderTotalCents ?? finance.payableCents ?? 0;
  const paid = finance.paidCents ?? 0;
  const refunded = finance.refundedCents ?? 0;
  const outstanding = finance.outstandingCents ?? Math.max(0, payable - paid);
  const statusText = customerTxEnum(locale, 'paymentStatus', finance.status, 'Payment status: updated');

  return (
    <section data-testid="customer-payment-panel" className="space-y-4" aria-label={tx('Payment & refunds')}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-sm font-bold text-[var(--ink)]">{tx('Payment & refunds')}</h3>
          {finance.orderNo && <div className="mt-0.5 font-mono text-[11px] text-[var(--muted)]">{finance.orderNo}</div>}
        </div>
        <span
          data-testid="customer-payment-status"
          className={`inline-flex items-center rounded-full border px-2.5 py-1 text-[11px] font-bold ${TONE_CLASS[paymentTone(finance.status)]}`}
        >
          {statusText}
        </span>
      </div>

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <div className="rounded-xl border border-[var(--line)] bg-white px-3 py-2.5">
          <div className="text-[10px] font-bold uppercase tracking-wide text-[var(--muted)]">{tx('Amount due')}</div>
          <div className="mt-0.5 text-sm font-bold tabular-nums" data-testid="customer-payment-payable">
            {customerUsd(locale, payable)}
          </div>
        </div>
        <div className="rounded-xl border border-[var(--line)] bg-white px-3 py-2.5">
          <div className="text-[10px] font-bold uppercase tracking-wide text-[var(--muted)]">{tx('Paid to date')}</div>
          <div className="mt-0.5 text-sm font-bold tabular-nums" data-testid="customer-payment-paid">
            {customerUsd(locale, paid)}
          </div>
        </div>
        <div className="rounded-xl border border-[var(--line)] bg-white px-3 py-2.5">
          <div className="text-[10px] font-bold uppercase tracking-wide text-[var(--muted)]">{tx('Refunded')}</div>
          <div className="mt-0.5 text-sm font-bold tabular-nums" data-testid="customer-payment-refunded">
            {customerUsd(locale, refunded)}
          </div>
        </div>
        <div className={`rounded-xl border px-3 py-2.5 ${outstanding > 0 ? 'border-amber-200 bg-amber-50/70' : 'border-[var(--line)] bg-white'}`}>
          <div className="text-[10px] font-bold uppercase tracking-wide text-[var(--muted)]">{tx('Outstanding')}</div>
          <div className="mt-0.5 text-sm font-bold tabular-nums" data-testid="customer-payment-outstanding">
            {customerUsd(locale, outstanding)}
          </div>
        </div>
      </div>

      <div>
        <h4 className="mb-2 flex items-center gap-1.5 text-xs font-bold text-[var(--ink)]">
          <CreditCard className="h-3.5 w-3.5" aria-hidden="true" />
          {tx('Payment records')}
        </h4>
        {finance.payments.length === 0 ? (
          <p data-testid="customer-payment-empty" className="rounded-xl border border-dashed border-[var(--line)] bg-[var(--subtle-bg)]/60 px-3 py-4 text-xs leading-relaxed text-[var(--muted)]">
            {tx('No payment records yet.')} {tx('Payment records appear here after our finance team confirms the receipt of funds.')}
          </p>
        ) : (
          <ul className="space-y-2">
            {finance.payments.map(payment => (
              <li
                key={payment.id}
                data-testid={`customer-payment-record-${payment.id}`}
                className="flex flex-wrap items-start justify-between gap-2 rounded-xl border border-[var(--line)] bg-white p-3 text-xs"
              >
                <div className="min-w-0">
                  <div className="font-bold tabular-nums">{customerUsd(locale, payment.amountCents)}</div>
                  <div className="mt-0.5 text-[11px] text-[var(--muted)]">{customerDate(locale, payment.date, true)}</div>
                  {((payment.goodsAmountCents ?? 0) > 0 || (payment.overpaymentCents ?? 0) > 0) && (
                    <div className="mt-0.5 text-[11px] text-[var(--muted)]">
                      {tx('Applied to this order')} {customerUsd(locale, payment.goodsAmountCents ?? 0)}
                      {(payment.overpaymentCents ?? 0) > 0
                        ? ` · ${tx('Recorded as overpayment')} ${customerUsd(locale, payment.overpaymentCents ?? 0)}`
                        : ''}
                    </div>
                  )}
                </div>
                <span
                  className={`inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-[10px] font-bold ${
                    (payment.status ?? 'ACTIVE').toUpperCase() === 'REVERSED'
                      ? TONE_CLASS.warning
                      : TONE_CLASS.success
                  }`}
                >
                  {customerTxEnum(locale, 'paymentRecord', payment.status ?? 'ACTIVE', 'Payment received')}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div>
        <h4 className="mb-2 flex items-center gap-1.5 text-xs font-bold text-[var(--ink)]">
          <Undo2 className="h-3.5 w-3.5" aria-hidden="true" />
          {tx('Refund records')}
        </h4>
        {finance.refunds.length === 0 ? (
          <p data-testid="customer-refund-empty" className="rounded-xl border border-dashed border-[var(--line)] bg-[var(--subtle-bg)]/60 px-3 py-4 text-xs text-[var(--muted)]">
            {tx('No refund records yet.')}
          </p>
        ) : (
          <ul className="space-y-2">
            {finance.refunds.map(refund => (
              <li
                key={refund.id}
                data-testid={`customer-payment-refund-${refund.id}`}
                className="flex flex-wrap items-start justify-between gap-2 rounded-xl border border-[var(--line)] bg-white p-3 text-xs"
              >
                <div className="min-w-0">
                  <div className="font-bold tabular-nums">{customerUsd(locale, refund.amountCents)}</div>
                  <div className="mt-0.5 text-[11px] text-[var(--muted)]">
                    {customerTxEnum(locale, 'refundKind', refund.refundKind ?? refund.kind, 'Goods refund')} ·{' '}
                    {customerDate(locale, refund.date, true)}
                  </div>
                </div>
                <span className={`inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-[10px] font-bold ${TONE_CLASS.info}`}>
                  {tx('Refund completed')}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      <p className="text-[11px] leading-relaxed text-[var(--muted)]">
        {tx('Amounts are shown in USD. This view only shows payments and refunds for this order.')}
      </p>
      <div>
        <button type="button" onClick={state.reload} data-testid="customer-payment-refresh" className="fo-btn min-h-[42px] text-xs">
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" /> {tx('Refresh')}
        </button>
      </div>
    </section>
  );
};
