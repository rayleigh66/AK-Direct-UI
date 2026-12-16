/**
 * Customer-facing fulfilment panel (P27 public view, four languages).
 *
 * Combines the public order timeline, published documents, public logistics
 * and the "confirm receipt" action. Only `/api/customer/*` endpoints are used;
 * no warehouse, internal note, liability or bank data is requested or shown.
 */
import React, { useRef, useState } from 'react';
import { CheckCircle2, Clock, MapPin, RefreshCw, Truck } from 'lucide-react';
import { useCustomerLanguage } from '../../../i18n/customerLanguage';
import { customerDate } from '../../../i18n/customerMessages';
import { customerErrorMessage } from '../../../i18n/customerErrors';
import { useAsyncData } from '../../components/v1Ops/useAsyncData';
import { Modal } from '../../components/v1Ops/Modal';
import {
  confirmCustomerReceipt,
  getCustomerOrderLogistics,
  getCustomerOrderTimeline,
  makeIdempotencyKey,
} from '../../api/v1Finance';
import type { CustomerLogisticsDto, CustomerTimelineEventDto } from '../../typesV1Finance';
import { customerTx, customerTxEnum } from '../v1Finance/customerTransactionMessages';
import { CustomerDocumentsList } from './DocumentsOrderPanel';

const SHIPPED_NODES = new Set(['SHIPPED', 'DISPATCHED', 'DELIVERED', 'COMPLETED']);

function eventNode(event: CustomerTimelineEventDto): string {
  return (event.node ?? event.eventType ?? event.type ?? '').toString();
}

function eventTime(event: CustomerTimelineEventDto): string {
  return event.occurredAt ?? event.createdAt ?? event.at ?? '';
}

function isShippedEvent(event: CustomerTimelineEventDto): boolean {
  return SHIPPED_NODES.has(eventNode(event).toUpperCase()) || event.completed === true;
}

/** Public four-language timeline list; re-used by OrderActivityPanel in customer scope. */
export const CustomerTimeline: React.FC<{ orderId: string }> = ({ orderId }) => {
  const { locale } = useCustomerLanguage();
  const tx = (en: string, values?: Record<string, string | number>) => customerTx(locale, en, values);
  const state = useAsyncData(() => getCustomerOrderTimeline(orderId), [orderId]);

  if (state.error && !state.data) {
    return (
      <div role="alert" data-testid="customer-timeline-error" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-900">
        <div className="font-bold">{tx('Timeline could not be loaded.')}</div>
        <div className="mt-1">{customerErrorMessage(state.error, locale)}</div>
        <button type="button" className="fo-btn mt-3 min-h-[42px]" onClick={state.reload} data-testid="customer-timeline-retry">
          {tx('Retry')}
        </button>
      </div>
    );
  }
  if (!state.data) {
    return (
      <div role="status" aria-live="polite" className="flex items-center gap-2 py-4 text-xs text-[var(--muted)]">
        <RefreshCw className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
        {tx('Loading…')}
      </div>
    );
  }
  const events = state.data.events ?? [];
  return (
    <div data-testid="customer-timeline">
      {events.length === 0 ? (
        <p data-testid="customer-timeline-empty" className="rounded-xl border border-dashed border-[var(--line)] bg-[var(--subtle-bg)]/60 px-3 py-4 text-xs text-[var(--muted)]">
          {tx('No delivery updates yet.')}
        </p>
      ) : (
        <ol className="relative space-y-2.5 border-l-2 border-[var(--line)] pl-4">
          {events.map((event, index) => {
            const node = eventNode(event);
            const label = customerTxEnum(locale, 'timelineNode', node, 'Progress: updated');
            const date = eventTime(event);
            return (
              <li key={event.id ?? `${node}-${index}`} data-testid={`customer-timeline-event-${node || index}`} className="relative">
                <span
                  className={`absolute -left-[22px] top-1 flex h-3.5 w-3.5 items-center justify-center rounded-full border-2 border-white ${
                    isShippedEvent(event) ? 'bg-emerald-500' : 'bg-[var(--orange)]'
                  }`}
                  aria-hidden="true"
                />
                <div className="rounded-xl border border-[var(--line)] bg-white px-3 py-2">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
                    <span className="text-xs font-bold text-[var(--ink)]">{label}</span>
                    {date && <span className="text-[10px] text-[var(--muted)]">{customerDate(locale, date, true)}</span>}
                  </div>
                  {locale === 'en' && event.description && (
                    <div className="mt-0.5 text-[11px] leading-relaxed text-[var(--muted)]">{event.description}</div>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
};

/** Public logistics card; re-used by OrderActivityPanel in customer scope. */
export const CustomerLogisticsCard: React.FC<{ orderId: string; data?: CustomerLogisticsDto | null; onRetry?: () => void; error?: unknown }> = ({
  orderId,
  data,
  onRetry,
  error,
}) => {
  const { locale } = useCustomerLanguage();
  const tx = (en: string, values?: Record<string, string | number>) => customerTx(locale, en, values);
  const state = useAsyncData(() => getCustomerOrderLogistics(orderId), [orderId], { enabled: data === undefined });
  const logistics = data !== undefined ? data?.logistics ?? null : state.data?.logistics ?? null;
  const activeError = error ?? state.error;
  const activeData = data !== undefined ? data : state.data;

  if (activeError && !activeData) {
    return (
      <div role="alert" data-testid="customer-logistics-error" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-900">
        <div className="font-bold">{tx('No tracking information has been registered yet.')}</div>
        <div className="mt-1">{customerErrorMessage(activeError, locale)}</div>
        <button type="button" className="fo-btn mt-3 min-h-[42px]" onClick={onRetry ?? state.reload} data-testid="customer-logistics-retry">
          {tx('Retry')}
        </button>
      </div>
    );
  }
  if (activeData === undefined || activeData === null) {
    return (
      <div role="status" aria-live="polite" className="flex items-center gap-2 py-4 text-xs text-[var(--muted)]">
        <RefreshCw className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
        {tx('Loading…')}
      </div>
    );
  }
  if (!logistics) {
    return (
      <p data-testid="customer-logistics-empty" className="rounded-xl border border-dashed border-[var(--line)] bg-[var(--subtle-bg)]/60 px-3 py-4 text-xs text-[var(--muted)]">
        {tx('No tracking information has been registered yet.')}
      </p>
    );
  }
  const rows: Array<{ label: string; value: string }> = [];
  if (logistics.transportMode) rows.push({ label: tx('Transport mode'), value: customerTxEnum(locale, 'transport', logistics.transportMode, 'Transport: other') });
  if (logistics.carrier) rows.push({ label: tx('Carrier'), value: logistics.carrier });
  if (logistics.forwarder) rows.push({ label: tx('Forwarder'), value: logistics.forwarder });
  if (logistics.trackingNo) rows.push({ label: tx('Tracking number'), value: logistics.trackingNo });
  if (logistics.etaDate) rows.push({ label: tx('Estimated arrival'), value: customerDate(locale, logistics.etaDate) });

  return (
    <div data-testid="customer-logistics-card" className="rounded-xl border border-[var(--line)] bg-white p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-bold text-[var(--ink)]">
          <Truck className="h-3.5 w-3.5" aria-hidden="true" />
          {tx('Tracking information')}
        </div>
        <span className="inline-flex items-center rounded-full border border-sky-200 bg-sky-50 px-2.5 py-0.5 text-[10px] font-bold text-sky-800" data-testid="customer-logistics-status">
          {customerTxEnum(locale, 'logistics', logistics.status, 'Logistics status: updated')}
        </span>
      </div>
      <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1.5 text-[11px]">
        {rows.map(row => (
          <div key={row.label}>
            <dt className="text-[var(--muted)]">{row.label}</dt>
            <dd className="break-words font-semibold text-[var(--ink)]">{row.value}</dd>
          </div>
        ))}
      </dl>
      {logistics.trackingUrl && /^https?:\/\//i.test(logistics.trackingUrl) && (
        <a
          href={logistics.trackingUrl}
          target="_blank"
          rel="noreferrer noopener"
          data-testid="customer-tracking-link"
          className="mt-2 inline-flex min-h-[42px] items-center gap-1.5 text-xs font-bold text-[var(--orange-deep)] underline underline-offset-2"
        >
          <MapPin className="h-3.5 w-3.5" aria-hidden="true" /> {tx('Track shipment')}
        </a>
      )}
    </div>
  );
};

/* -------------------------------------------------------------------------- */
/* Combined fulfilment panel                                                  */
/* -------------------------------------------------------------------------- */

export const CustomerOrderFulfillmentPanel: React.FC<{ orderId: string }> = ({ orderId }) => {
  const { locale } = useCustomerLanguage();
  const tx = (en: string, values?: Record<string, string | number>) => customerTx(locale, en, values);
  const state = useAsyncData(
    async () => {
      const [timeline, logistics] = await Promise.all([
        getCustomerOrderTimeline(orderId),
        getCustomerOrderLogistics(orderId).catch(() => null as CustomerLogisticsDto | null),
      ]);
      return { timeline, logistics };
    },
    [orderId]
  );
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [confirmError, setConfirmError] = useState('');
  const [notice, setNotice] = useState('');
  const keyRef = useRef(makeIdempotencyKey('confirm-receipt'));

  const events = state.data?.timeline.events ?? [];
  const shipped = events.some(isShippedEvent);
  const delivered = events.some(event => ['DELIVERED', 'COMPLETED'].includes(eventNode(event).toUpperCase()));

  const openConfirm = () => {
    keyRef.current = makeIdempotencyKey('confirm-receipt');
    setConfirmError('');
    setConfirmOpen(true);
  };

  const submitConfirm = async () => {
    if (confirmBusy) return;
    setConfirmBusy(true);
    setConfirmError('');
    try {
      await confirmCustomerReceipt(orderId, keyRef.current);
      setConfirmOpen(false);
      setNotice(tx('Receipt confirmed. Thank you.'));
      state.reload();
    } catch (caught) {
      setConfirmError(customerErrorMessage(caught, locale));
    } finally {
      setConfirmBusy(false);
    }
  };

  return (
    <section data-testid="customer-fulfilment-panel" className="space-y-4" aria-label={tx('Fulfilment & delivery')}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-sm font-bold text-[var(--ink)]">{tx('Fulfilment & delivery')}</h3>
          <p className="mt-0.5 text-[11px] leading-relaxed text-[var(--muted)]">
            {tx('Order progress')}
          </p>
        </div>
        <button type="button" className="fo-btn min-h-[42px] text-xs" onClick={state.reload} data-testid="customer-fulfilment-refresh">
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" /> {tx('Refresh')}
        </button>
      </div>

      {notice && (
        <div role="status" data-testid="customer-fulfilment-notice" className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-900">
          <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
          {notice}
        </div>
      )}

      {Boolean(state.error) && !state.data && (
        <div role="alert" data-testid="customer-fulfilment-error" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-900">
          <div className="font-bold">{tx('Timeline could not be loaded.')}</div>
          <div className="mt-1">{customerErrorMessage(state.error, locale)}</div>
          <button type="button" className="fo-btn mt-3 min-h-[42px]" onClick={state.reload} data-testid="customer-fulfilment-retry">
            {tx('Retry')}
          </button>
        </div>
      )}

      {!state.data && !state.error && (
        <div role="status" aria-live="polite" className="flex items-center gap-2 py-4 text-xs text-[var(--muted)]">
          <RefreshCw className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
          {tx('Loading…')}
        </div>
      )}

      {state.data && (
        <>
          <div>
            <h4 className="mb-2 flex items-center gap-1.5 text-xs font-bold text-[var(--ink)]">
              <Clock className="h-3.5 w-3.5" aria-hidden="true" /> {tx('Delivery progress')}
            </h4>
            {events.length === 0 ? (
              <p data-testid="customer-fulfilment-empty" className="rounded-xl border border-dashed border-[var(--line)] bg-[var(--subtle-bg)]/60 px-3 py-4 text-xs text-[var(--muted)]">
                {tx('No delivery updates yet.')}
              </p>
            ) : (
              <ol className="relative space-y-2.5 border-l-2 border-[var(--line)] pl-4">
                {events.map((event, index) => {
                  const node = eventNode(event);
                  return (
                    <li key={event.id ?? `${node}-${index}`} data-testid={`customer-progress-node-${node || index}`} className="relative">
                      <span
                        className={`absolute -left-[22px] top-1 flex h-3.5 w-3.5 items-center justify-center rounded-full border-2 border-white ${
                          isShippedEvent(event) ? 'bg-emerald-500' : 'bg-[var(--orange)]'
                        }`}
                        aria-hidden="true"
                      />
                      <div className="rounded-xl border border-[var(--line)] bg-white px-3 py-2">
                        <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
                          <span className="text-xs font-bold text-[var(--ink)]">{customerTxEnum(locale, 'timelineNode', node, 'Progress: updated')}</span>
                          {eventTime(event) && <span className="text-[10px] text-[var(--muted)]">{customerDate(locale, eventTime(event), true)}</span>}
                        </div>
                        {locale === 'en' && event.description && <div className="mt-0.5 text-[11px] leading-relaxed text-[var(--muted)]">{event.description}</div>}
                      </div>
                    </li>
                  );
                })}
              </ol>
            )}
          </div>

          <div>
            <h4 className="mb-2 flex items-center gap-1.5 text-xs font-bold text-[var(--ink)]">
              <Truck className="h-3.5 w-3.5" aria-hidden="true" /> {tx('Tracking information')}
            </h4>
            <CustomerLogisticsCard orderId={orderId} data={state.data.logistics} />
          </div>

          <div className="rounded-xl border border-[var(--line)] bg-white p-3">
            {delivered ? (
              <div className="flex items-center gap-1.5 text-xs font-semibold text-emerald-800" data-testid="customer-delivery-completed">
                <CheckCircle2 className="h-4 w-4" aria-hidden="true" /> {tx('Delivery completed')}
              </div>
            ) : shipped ? (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-[11px] leading-relaxed text-[var(--muted)]">
                  {tx('This confirms that your company has received the full order. It cannot be undone.')}
                </div>
                <button type="button" className="fo-btn fo-btn-primary min-h-[42px] text-xs" data-testid="customer-confirm-receipt-open" onClick={openConfirm}>
                  <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" /> {tx('Confirm receipt')}
                </button>
              </div>
            ) : (
              <div className="text-[11px] leading-relaxed text-[var(--muted)]" data-testid="customer-confirm-receipt-hint">
                {tx('Receipt can be confirmed once the order has been shipped.')}
              </div>
            )}
          </div>

          <div>
            <h4 className="mb-2 text-xs font-bold text-[var(--ink)]">{tx('Order documents')}</h4>
            <CustomerDocumentsList orderId={orderId} />
          </div>
        </>
      )}

      {confirmOpen && (
        <Modal
          open
          onClose={() => {
            if (!confirmBusy) setConfirmOpen(false);
          }}
          title={tx('Confirm you have received the goods?')}
          description={tx('This confirms that your company has received the full order. It cannot be undone.')}
          size="sm"
          role="alertdialog"
          busy={confirmBusy}
          closeLabel={tx('Close')}
          testId="customer-confirm-receipt-dialog"
          footer={
            <>
              <button type="button" className="fo-btn min-h-[44px]" onClick={() => setConfirmOpen(false)} disabled={confirmBusy} data-testid="customer-confirm-receipt-cancel">
                {tx('Cancel')}
              </button>
              <button
                type="button"
                className="fo-btn fo-btn-primary min-h-[44px] inline-flex items-center gap-1.5 disabled:opacity-50"
                onClick={() => void submitConfirm()}
                disabled={confirmBusy}
                data-testid="customer-confirm-receipt-submit"
              >
                {confirmBusy && <RefreshCw className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />}
                {tx('Yes, confirm receipt')}
              </button>
            </>
          }
        >
          {confirmError && (
            <div role="alert" data-testid="customer-confirm-receipt-error" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-900">
              {confirmError}
            </div>
          )}
        </Modal>
      )}
    </section>
  );
};

export default CustomerOrderFulfillmentPanel;
