import React, { useEffect, useId, useState } from 'react';
import { ChevronDown, ChevronUp, RefreshCw, Sparkles } from 'lucide-react';
import { useCustomerLanguage } from '../../../i18n/customerLanguage';
import {
  customerContent,
  customerDate,
  customerMessage,
  customerPercent,
  customerText,
  customerUsd,
} from '../../../i18n/customerMessages';
import {
  loadCustomerTier,
  normalizeCustomerTier,
  type CustomerTierView,
  type LoadCustomerTierOptions,
} from './customerPricing';

/**
 * Customer-facing P13 tier progress (R04-Q04): current tier, discount, rolling
 * effective purchase, distance to the next tier, downgrade protection condition
 * and review dates. All amounts are integer USD cents from the server; missing
 * history is shown as N/A, never as an invented zero.
 *
 * Read-only: no customer preference or cart writes. In admin preview the card
 * uses the preview payload/endpoint and hides silently when unavailable (403/404)
 * instead of fabricating tier data.
 */
export interface CustomerTierProgressPanelProps {
  /** Admin read-only preview: the company being previewed. */
  previewCompanyId?: string;
  /** Tier object already present in the preview payload (top-level `tier`); may be null. */
  previewTier?: unknown;
  /**
   * Cached tier snapshot from the parent (e.g. CustomerCatalogView). `null` means
   * "loaded: no tier"; `undefined` means "not loaded yet". When provided, the card
   * renders the full height synchronously on mount instead of showing the loading
   * placeholder, so remounting after the product gallery cannot collapse the list
   * and clamp the restored scroll position (task-37).
   */
  initialTier?: CustomerTierView | null;
  testId?: string;
  className?: string;
  /** Optional callback for tests/telemetry when data loads (never contains internal data). */
  onLoaded?: (tier: CustomerTierView | null) => void;
}

type LoadState =
  | { status: 'loading' }
  | { status: 'hidden' }
  | { status: 'error' }
  | { status: 'ok'; data: CustomerTierView | null };

const CARD_CLASS =
  'fo-card min-w-0 overflow-hidden p-3 sm:p-4';

/**
 * Reserve the approximate ready-card height while loading. Combined with the
 * parent snapshot this keeps CLS small on first load and prevents the catalogue
 * list from collapsing below the scrollable height during async tier loading.
 */
const LOADING_MIN_HEIGHT = 'min-h-[160px] sm:min-h-[112px]';

function initialStateFor(
  initialTier: CustomerTierView | null | undefined,
  previewTier: unknown,
  hasPreviewTier: boolean
): LoadState {
  if (initialTier !== undefined) return { status: 'ok', data: initialTier };
  if (hasPreviewTier) {
    const normalized = normalizeCustomerTier(previewTier);
    return normalized ? { status: 'ok', data: normalized } : { status: 'hidden' };
  }
  return { status: 'loading' };
}

export const CustomerTierProgressPanel: React.FC<CustomerTierProgressPanelProps> = ({
  previewCompanyId,
  previewTier,
  initialTier,
  testId = 'customer-tier-progress',
  className,
  onLoaded,
}) => {
  const { t, locale } = useCustomerLanguage();
  const detailsId = useId();
  const [state, setState] = useState<LoadState>(() =>
    initialStateFor(initialTier, previewTier, previewTier !== undefined)
  );
  const [expanded, setExpanded] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);
  const hasPreviewTier = previewTier !== undefined;

  useEffect(() => {
    let cancelled = false;
    // Parent snapshot (catalogue remount after gallery): render synchronously, no refetch.
    if (initialTier !== undefined) {
      setState({ status: 'ok', data: initialTier });
      return;
    }
    // Preview payload tier: same synchronous path (no loading placeholder / CLS).
    if (hasPreviewTier) {
      const normalized = normalizeCustomerTier(previewTier);
      setState(normalized ? { status: 'ok', data: normalized } : { status: 'hidden' });
      if (normalized) onLoaded?.(normalized);
      return;
    }
    setState({ status: 'loading' });
    const options: LoadCustomerTierOptions = previewCompanyId ? { previewCompanyId } : {};
    let request: Promise<Awaited<ReturnType<typeof loadCustomerTier>>>;
    try {
      request = loadCustomerTier(options);
    } catch {
      setState({ status: previewCompanyId ? 'hidden' : 'error' });
      return;
    }
    request
      .then(result => {
        if (cancelled) return;
        if (result.state === 'ok') {
          setState({ status: 'ok', data: result.data });
          onLoaded?.(result.data);
        } else if (result.state === 'hidden') {
          setState({ status: 'hidden' });
        } else {
          setState({ status: 'error' });
        }
      })
      .catch(() => {
        if (!cancelled) setState({ status: previewCompanyId ? 'hidden' : 'error' });
      });
    return () => {
      cancelled = true;
    };
    // previewTier/initialTier are stable values owned by the catalogue; reloadTick re-runs retries.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasPreviewTier, previewTier, previewCompanyId, reloadTick, initialTier]);

  if (state.status === 'hidden') return null;

  if (state.status === 'loading') {
    return (
      <section
        data-testid={testId}
        data-tier-state="loading"
        aria-busy="true"
        className={`${CARD_CLASS} ${LOADING_MIN_HEIGHT} ${className ?? ''}`}
      >
        <div role="status" className="flex items-center gap-2 text-xs text-[var(--muted)]">
          <Sparkles className="h-4 w-4 text-[var(--orange-deep)]" aria-hidden="true" />
          {customerText(locale, 'Loading tier details…')}
        </div>
        <div aria-hidden="true" className="mt-3 space-y-2 motion-safe:animate-pulse">
          <div className="h-3 w-2/3 rounded bg-slate-100" />
          <div className="h-2 w-full rounded bg-slate-100" />
        </div>
      </section>
    );
  }

  if (state.status === 'error') {
    return (
      <section
        data-testid="customer-tier-error"
        data-tier-state="error"
        className={`${CARD_CLASS} ${className ?? ''}`}
      >
        <div role="status" className="flex flex-wrap items-center gap-2 text-xs text-[var(--muted)]">
          <Sparkles className="h-4 w-4 text-[var(--orange-deep)]" aria-hidden="true" />
          <span>{customerText(locale, 'Tier details could not be loaded.')}</span>
          <button
            type="button"
            onClick={() => setReloadTick(value => value + 1)}
            data-testid="customer-tier-retry"
            className="min-h-[36px] rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700 hover:border-slate-400"
          >
            <RefreshCw className="mr-1 inline h-3 w-3" aria-hidden="true" />
            {customerText(locale, 'Retry')}
          </button>
        </div>
      </section>
    );
  }

  const view = state.data;
  const tier = view?.tier ?? null;

  if (!view || !tier) {
    // Valid empty state (new customer / no history yet): show an honest N/A card.
    const fallbackWindow =
      view?.windowMonths != null
        ? customerMessage(locale, 'Effective purchase in the last {months} months', {
            months: view.windowMonths,
          })
        : customerText(locale, 'Rolling effective purchase');
    return (
      <section
        data-testid="customer-tier-empty"
        data-tier-state="empty"
        className={`${CARD_CLASS} ${className ?? ''}`}
      >
        <div className="flex items-start gap-2">
          <span className="grid h-8 w-8 shrink-0 place-items-center rounded-[10px] bg-[var(--orange-pale)] text-[var(--orange-deep)]">
            <Sparkles className="h-4 w-4" aria-hidden="true" />
          </span>
          <div className="min-w-0 space-y-1">
            <h3 className="text-sm font-extrabold text-[var(--ink)]">
              {customerText(locale, 'Your customer tier')}
            </h3>
            <p className="text-xs text-slate-600">
              {customerText(locale, 'Your tier will be shown after your first settled order.')}
            </p>
            <dl className="grid gap-1 pt-1 text-[11px] text-slate-600 sm:grid-cols-2">
              <div>
                <dt className="text-slate-500">{fallbackWindow}</dt>
                <dd className="font-semibold text-slate-700">N/A</dd>
              </div>
              <div>
                <dt className="text-slate-500">{customerText(locale, 'No purchase history yet.')}</dt>
                <dd className="font-semibold text-slate-700">N/A</dd>
              </div>
            </dl>
          </div>
        </div>
      </section>
    );
  }

  const tierName = customerContent(locale, tier.nameEn ?? tier.name, tier.name);
  const discountBps = view.discountBps || tier.discountBps;
  const rate = customerPercent(locale, discountBps);
  const rolling = view.rollingPurchaseCents;
  const next = view.nextTier;
  const nextName = next ? customerContent(locale, next.nameEn ?? next.name, next.name) : null;
  const gap =
    next && next.gapCents !== null
      ? next.gapCents
      : next && rolling !== null
        ? Math.max(0, next.minPurchaseCents - rolling)
        : null;
  const canShowProgress = Boolean(next && next.minPurchaseCents > 0 && rolling !== null);
  const progressNow = canShowProgress && next && rolling !== null
    ? Math.max(0, Math.min(rolling, next.minPurchaseCents))
    : null;
  const progressPercent =
    canShowProgress && next && progressNow !== null
      ? Math.round((progressNow / next.minPurchaseCents) * 100)
      : null;

  let nextSummary: string;
  if (view.isHighestTier) {
    nextSummary = customerText(locale, 'You are at the highest tier.');
  } else if (next && gap !== null && gap > 0) {
    nextSummary = customerMessage(locale, 'Spend {amount} more to reach {tier}', {
      amount: customerUsd(locale, gap),
      tier: nextName ?? '',
    });
  } else if (next && gap === 0) {
    nextSummary = customerMessage(locale, 'You qualify for {tier}.', { tier: nextName ?? '' });
  } else if (next) {
    nextSummary = `${customerText(locale, 'Next tier')}: ${nextName ?? 'N/A'}`;
  } else {
    nextSummary = `${customerText(locale, 'Next tier')}: N/A`;
  }

  const windowLabel =
    view.windowMonths != null
      ? customerMessage(locale, 'Effective purchase in the last {months} months', {
          months: view.windowMonths,
        })
      : customerText(locale, 'Rolling effective purchase');
  const windowRange =
    view.windowStart && view.windowEnd
      ? `${customerDate(locale, view.windowStart)} – ${customerDate(locale, view.windowEnd)}`
      : null;
  const downgrade = view.downgrade;
  const downgradeRows: string[] = [];
  if (downgrade) {
    if (downgrade.noPurchaseMonths !== null) {
      downgradeRows.push(
        customerMessage(locale, 'No-purchase downgrade review after {months} months without a purchase', {
          months: downgrade.noPurchaseMonths,
        })
      );
    }
    if (downgrade.intervalMonths !== null) {
      downgradeRows.push(
        customerMessage(locale, 'Downgrade reviews run at most once every {months} months', {
          months: downgrade.intervalMonths,
        })
      );
    }
    if (downgrade.nextReviewAt) {
      downgradeRows.push(
        `${customerText(locale, 'Next review')}: ${customerDate(locale, downgrade.nextReviewAt)}`
      );
    }
    if (downgrade.lastPurchaseAt) {
      downgradeRows.push(
        `${customerText(locale, 'Last purchase')}: ${customerDate(locale, downgrade.lastPurchaseAt)}`
      );
    }
  }

  return (
    <section
      data-testid={testId}
      data-tier-state="ready"
      className={`${CARD_CLASS} ${className ?? ''}`}
    >
      <div className="flex flex-wrap items-start gap-2.5">
        <span className="grid h-8 w-8 shrink-0 place-items-center rounded-[10px] bg-[var(--orange-pale)] text-[var(--orange-deep)]">
          <Sparkles className="h-4 w-4" aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-extrabold text-[var(--ink)]">
              {customerText(locale, 'Your customer tier')}
            </h3>
            <span
              data-testid="customer-tier-current"
              className="inline-flex items-center rounded-full border border-orange-200 bg-orange-50 px-2 py-0.5 text-[11px] font-bold text-orange-900"
            >
              {customerMessage(locale, 'Tier: {tier}', { tier: tierName })}
            </span>
            <span
              data-testid="customer-tier-discount"
              className="inline-flex items-center rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-bold text-emerald-800"
            >
              {customerMessage(locale, 'Tier discount: {rate}', { rate })}
            </span>
          </div>
          <p data-testid="customer-tier-next" className="text-xs font-semibold text-slate-700">
            {nextSummary}
          </p>
          {canShowProgress && next && progressNow !== null && progressPercent !== null && (
            <div className="space-y-1">
              <div
                role="progressbar"
                data-testid="customer-tier-progressbar"
                aria-valuemin={0}
                aria-valuemax={next.minPurchaseCents}
                aria-valuenow={progressNow}
                aria-label={customerMessage(locale, 'Progress to {tier}', { tier: nextName ?? '' })}
                className="h-2 w-full overflow-hidden rounded-full bg-slate-100"
              >
                <div
                  className="h-full rounded-full bg-[var(--orange)]"
                  style={{ width: `${progressPercent}%` }}
                />
              </div>
              <div className="flex items-center justify-between text-[10px] text-slate-500">
                <span>{windowLabel}</span>
                <span className="tabular-nums font-semibold text-slate-600">{progressPercent}%</span>
              </div>
            </div>
          )}
        </div>
        <button
          type="button"
          onClick={() => setExpanded(value => !value)}
          aria-expanded={expanded}
          aria-controls={detailsId}
          data-testid="customer-tier-toggle"
          className="inline-flex min-h-[36px] shrink-0 items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 text-[11px] font-semibold text-slate-700 hover:border-slate-400"
        >
          {expanded ? customerText(locale, 'Hide tier details') : customerText(locale, 'Show tier details')}
          {expanded ? (
            <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
          ) : (
            <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
          )}
        </button>
      </div>

      <div id={detailsId} hidden={!expanded} data-testid="customer-tier-details" className="mt-3 space-y-3 border-t border-slate-100 pt-3">
        <dl className="grid gap-2 text-[11px] sm:grid-cols-2">
          <div data-testid="customer-tier-rolling">
            <dt className="text-slate-500">{windowLabel}</dt>
            <dd className="mt-0.5 font-semibold tabular-nums text-slate-800">
              {rolling !== null ? customerUsd(locale, rolling) : 'N/A'}
            </dd>
            {windowRange && <dd className="mt-0.5 text-[10px] text-slate-400">{windowRange}</dd>}
          </div>
          <div>
            <dt className="text-slate-500">{customerText(locale, 'Next tier')}</dt>
            <dd className="mt-0.5 font-semibold text-slate-800">
              {next
                ? `${nextName ?? 'N/A'}${
                    next.minPurchaseCents > 0 ? ` · ${customerUsd(locale, next.minPurchaseCents)}` : ''
                  }`
                : 'N/A'}
            </dd>
          </div>
        </dl>

        <div data-testid="customer-tier-downgrade">
          <div className="text-[11px] font-bold text-slate-700">
            {customerText(locale, 'Tier protection')}
          </div>
          {downgradeRows.length > 0 ? (
            <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[11px] text-slate-600">
              {downgradeRows.map(row => (
                <li key={row}>{row}</li>
              ))}
            </ul>
          ) : (
            <p className="mt-0.5 text-[11px] text-slate-600">N/A</p>
          )}
        </div>

        <p className="text-[10px] leading-relaxed text-slate-500">
          {customerText(
            locale,
            'Effective purchase is based on settled orders, approved offline purchases and actual refunds in the rolling window.'
          )}
        </p>
        {view.evaluatedAt && (
          <p data-testid="customer-tier-asof" className="text-[10px] text-slate-400">
            {customerMessage(locale, 'As of {date}', { date: customerDate(locale, view.evaluatedAt) })}
          </p>
        )}
      </div>
    </section>
  );
};
