import React from 'react';
import { useCustomerLanguage } from '../../../i18n/customerLanguage';
import {
  customerEnumLabel,
  customerMessage,
  customerPercent,
  customerText,
  customerUsd,
  type CustomerLocale,
} from '../../../i18n/customerMessages';
import type { CustomerPriceView } from './customerPricing';

/**
 * Customer-facing P15 effective price display (task-27).
 *
 * Only server-authored amounts are rendered (integer USD cents). Internal
 * minimum-price policy data (approval decisions, exceptions, cost) is never
 * passed to these components; `blockedPolicy` simply falls back to the base
 * price as returned by the API. Legacy `base_reference` responses render
 * exactly like the pre-P15 base-price UI.
 */

/** Short, customer-friendly badge for a discounted/overridden price. */
export function customerPriceBadgeKey(price: CustomerPriceView): string | null {
  if (!price.isEngine) return null;
  if (price.priceSource === 'manual_override') return 'Your price';
  if (!price.isDiscounted) return null;
  switch (price.priceSource) {
    case 'tier_discount':
      return 'Tier price';
    case 'promotion':
      return 'Promotion price';
    case 'tier_promotion':
      return 'Tier + promotion';
    default:
      return 'Your price';
  }
}

/** Public price-source explanation (011 snapshot vocabulary); unknown values are omitted. */
export function customerPriceSourceLabel(locale: CustomerLocale, price: CustomerPriceView): string | null {
  if (!price.isEngine || !price.priceSource) return null;
  if (price.priceSource === 'base_price' && !price.isDiscounted) return null;
  return customerEnumLabel(locale, 'priceSource', price.priceSource);
}

const MINUS = '−';

function signedAmount(locale: CustomerLocale, cents: number): string {
  return `${MINUS}${customerUsd(locale, Math.abs(cents))}`;
}

export interface CustomerPriceInlineProps {
  price: CustomerPriceView;
  locale: CustomerLocale;
  /** Prefix with the localized "From {price}" pattern (used when no SKU is selected). */
  from?: boolean;
  /** Optional per-unit suffix rendered after the amount, e.g. "/ pc". */
  suffix?: React.ReactNode;
  /** Show the short source badge for discounted prices (default true). */
  showBadge?: boolean;
  /** Show the struck-through base price when discounted (default true). */
  showBase?: boolean;
  testId?: string;
  className?: string;
  amountClassName?: string;
}

/** Inline effective price with optional base strikethrough + source badge. */
export const CustomerPriceInline: React.FC<CustomerPriceInlineProps> = ({
  price,
  locale,
  from = false,
  suffix,
  showBadge = true,
  showBase = true,
  testId,
  className,
  amountClassName,
}) => {
  const badgeKey = showBadge ? customerPriceBadgeKey(price) : null;
  const amount = from
    ? customerMessage(locale, 'From {price}', { price: customerUsd(locale, price.effectiveUnitPriceCents) })
    : customerUsd(locale, price.effectiveUnitPriceCents);
  return (
    <span data-testid={testId} className={`inline-flex flex-wrap items-center gap-1.5 ${className ?? ''}`}>
      <span className={amountClassName ?? 'font-bold'}>{amount}</span>
      {suffix !== undefined && <span className="text-[11px] text-slate-500">{suffix}</span>}
      {showBase && price.isDiscounted && (
        <s className="text-[10px] font-normal text-slate-400" data-testid={testId ? `${testId}-base` : undefined}>
          {customerUsd(locale, price.baseUnitPriceCents)}
        </s>
      )}
      {badgeKey && (
        <span
          className="inline-flex items-center rounded-full border border-orange-200 bg-orange-50 px-1.5 py-0.5 text-[9px] font-bold leading-3 text-orange-900"
          data-testid={testId ? `${testId}-badge` : undefined}
        >
          {customerText(locale, badgeKey)}
        </span>
      )}
    </span>
  );
};

export interface CustomerPriceBreakdownProps {
  price: CustomerPriceView;
  locale: CustomerLocale;
  /** Optional SKU code for the accessible heading. */
  skuCode?: string;
  testId?: string;
  className?: string;
}

/**
 * Public price breakdown for P15 engine prices: base price → tier discount →
 * promotion → your price, plus the public price-source explanation. Rows only
 * show amounts returned/derivable from authoritative server fields.
 */
export const CustomerPriceBreakdown: React.FC<CustomerPriceBreakdownProps> = ({
  price,
  locale,
  skuCode,
  testId = 'customer-price-details',
  className,
}) => {
  if (!price.isEngine) return null;
  const hasTier = price.tierDiscountBps !== null && price.tierDiscountBps > 0;
  const hasPromotion = price.promotion !== null;
  const tierAmount =
    hasTier && price.tierUnitPriceCents !== null
      ? Math.max(0, price.baseUnitPriceCents - price.tierUnitPriceCents)
      : 0;
  const promotionAmount = hasPromotion
    ? Math.max(
        0,
        (price.tierUnitPriceCents !== null ? price.tierUnitPriceCents : price.baseUnitPriceCents) -
          price.effectiveUnitPriceCents
      )
    : 0;
  const sourceLabel = customerPriceSourceLabel(locale, price);
  const title = skuCode
    ? customerMessage(locale, 'Price details for {sku}', { sku: skuCode })
    : customerText(locale, 'Price details');
  // When the engine blocks tier/promotion policy, the customer sees the base
  // price plus a public explanation; the reason (floor/exception) is never shown.
  const isBlocked = price.isEngine && price.blockedPolicy;
  const showDiscountRows = isBlocked || hasTier || hasPromotion || price.isDiscounted || price.priceSource === 'manual_override';
  if (!showDiscountRows) return null;
  return (
    <section
      data-testid={testId}
      aria-label={title}
      className={`min-w-0 rounded-xl border border-slate-200 bg-slate-50 p-3 text-[11px] text-slate-600 ${className ?? ''}`}
    >
      <div className="mb-1.5 font-bold text-slate-700">{customerText(locale, 'Price details')}</div>
      <dl className="space-y-1">
        <div className="flex items-center justify-between gap-3">
          <dt>{customerText(locale, 'Base price')}</dt>
          <dd className="font-semibold tabular-nums text-slate-700">{customerUsd(locale, price.baseUnitPriceCents)}</dd>
        </div>
        {hasTier && (
          <div className="flex items-center justify-between gap-3" data-testid={`${testId}-tier`}>
            <dt>
              {customerMessage(locale, 'Tier discount: {rate}', {
                rate: customerPercent(locale, price.tierDiscountBps),
              })}
            </dt>
            <dd className="font-semibold tabular-nums text-emerald-700">
              {tierAmount > 0 ? signedAmount(locale, tierAmount) : '—'}
            </dd>
          </div>
        )}
        {hasPromotion && price.promotion && (
          <div className="flex items-center justify-between gap-3" data-testid={`${testId}-promotion`}>
            <dt className="min-w-0 break-words">
              {customerMessage(locale, 'Promotion: {name}', { name: price.promotion.name })}
            </dt>
            <dd className="shrink-0 font-semibold tabular-nums text-emerald-700">
              {promotionAmount > 0 ? signedAmount(locale, promotionAmount) : '—'}
            </dd>
          </div>
        )}
        {price.isDiscounted && price.discountCents > 0 && (
          <div className="flex items-center justify-between gap-3 border-t border-slate-200 pt-1">
            <dt>{customerMessage(locale, 'You save {amount}', { amount: customerUsd(locale, price.discountCents) })}</dt>
            <dd className="font-semibold tabular-nums text-emerald-700">{signedAmount(locale, price.discountCents)}</dd>
          </div>
        )}
        <div className="flex items-center justify-between gap-3 border-t border-slate-200 pt-1">
          <dt className="font-bold text-slate-700">{customerText(locale, 'Your price')}</dt>
          <dd className="font-extrabold tabular-nums text-orange-900">{customerUsd(locale, price.effectiveUnitPriceCents)}</dd>
        </div>
      </dl>
      {isBlocked && (
        <p className="mt-1.5 text-[10px] text-slate-500" data-testid={`${testId}-blocked`}>
          {customerText(locale, 'Tier discount and promotions are not available for this item.')}
        </p>
      )}
      {sourceLabel && (
        <p className="mt-1.5 text-[10px] text-slate-500" data-testid={`${testId}-source`}>
          {sourceLabel}
        </p>
      )}
    </section>
  );
};
