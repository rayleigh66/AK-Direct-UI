import {
  SNAPSHOT_PRICE_SOURCE,
  type AutoQuoteResult,
} from './engine.js';
import type { PromotionDisplayInfo } from './service.js';

/**
 * P15 customer-facing pricing projection. Internal floor values, floor
 * exception ids and the blocker reasons are deliberately excluded: a customer
 * only sees the base price, the effective price, the winning source, the tier
 * discount and the promotion name. When an automatic tier/promotion price is
 * blocked by the floor policy, the base price applies and `blockedPolicy` is
 * surfaced as a boolean so the UI can explain that promotional pricing is not
 * available without disclosing the floor.
 */

export type CustomerPricingMode = 'base_reference' | 'v1_engine';
export type CustomerPriceSource = 'base_price' | 'tier_discount' | 'promotion' | 'tier_promotion';

export const CUSTOMER_PRICING_VERSION_V1 = 'pricing-engine-v1';
export const CUSTOMER_PRICING_VERSION_BASE = '4b04-base-price-v1';

export interface CustomerPromotionPricing {
  id: string;
  name: string;
  discountType: 'FIXED_UNIT_PRICE' | 'PERCENTAGE';
  unitPriceCents: number;
  tierStackable: boolean;
}

export interface CustomerSkuPricing {
  pricingMode: CustomerPricingMode;
  pricingVersion: string;
  engineVersion: string;
  baseUnitPriceCents: number;
  effectiveUnitPriceCents: number;
  priceSource: CustomerPriceSource;
  tierDiscountBps: number | null;
  tierUnitPriceCents: number | null;
  promotion: CustomerPromotionPricing | null;
  discountCents: number;
  blockedPolicy: boolean;
}

/** True when any V1 pricing policy (tier, promotion, floor, exception) applies. */
export function quoteHasV1Context(quote: AutoQuoteResult): boolean {
  return (
    (quote.tier !== null && quote.tier.discountBps > 0) ||
    quote.promotion !== null ||
    quote.floorPriceCents !== null ||
    quote.exceptionEvaluations.length > 0
  );
}

/** Builds the customer-safe pricing block for one SKU from an engine quote. */
export function buildCustomerSkuPricing(
  quote: AutoQuoteResult,
  promotionInfo: Map<string, PromotionDisplayInfo>
): CustomerSkuPricing {
  const v1 = quoteHasV1Context(quote);
  const pricingMode: CustomerPricingMode = v1 ? 'v1_engine' : 'base_reference';
  const pricingVersion = v1 ? CUSTOMER_PRICING_VERSION_V1 : CUSTOMER_PRICING_VERSION_BASE;
  if (quote.status === 'blocked') {
    return {
      pricingMode,
      pricingVersion,
      engineVersion: quote.engineVersion,
      baseUnitPriceCents: quote.baseUnitPriceCents,
      effectiveUnitPriceCents: quote.baseUnitPriceCents,
      priceSource: 'base_price',
      tierDiscountBps: null,
      tierUnitPriceCents: null,
      promotion: null,
      discountCents: 0,
      blockedPolicy: true,
    };
  }
  const source = SNAPSHOT_PRICE_SOURCE[quote.priceSource] as CustomerPriceSource;
  const info = quote.promotion ? promotionInfo.get(quote.promotion.id) : undefined;
  return {
    pricingMode,
    pricingVersion,
    engineVersion: quote.engineVersion,
    baseUnitPriceCents: quote.baseUnitPriceCents,
    effectiveUnitPriceCents: quote.unitPriceCents,
    priceSource: source,
    tierDiscountBps: quote.tierApplied ? quote.tier?.discountBps ?? null : null,
    tierUnitPriceCents: quote.tierApplied ? quote.tierUnitPriceCents : null,
    promotion: quote.promotion
      ? {
          id: quote.promotion.id,
          name: info?.name ?? 'Promotion',
          discountType:
            info?.discountType ??
            (quote.promotion.kind === 'fixed_unit_price' ? 'FIXED_UNIT_PRICE' : 'PERCENTAGE'),
          unitPriceCents: quote.promotion.promotionUnitPriceCents,
          tierStackable: quote.promotion.stackWithTier,
        }
      : null,
    discountCents: quote.discountCents,
    blockedPolicy: false,
  };
}

export function pricingModeFromQuotes(quotes: AutoQuoteResult[]): CustomerPricingMode {
  return quotes.some(quoteHasV1Context) ? 'v1_engine' : 'base_reference';
}

/** Customer-safe note for order/cart DTOs; the base note is unchanged for 4B. */
export const V1_REFERENCE_PRICE_NOTE =
  'Reference quote based on the current base wholesale price, customer tier and active promotions. Confirmation, approval and stock reservation are handled by sales; the final price is revalidated when the order is confirmed.';
