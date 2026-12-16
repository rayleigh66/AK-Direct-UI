import { describe, expect, it } from 'vitest';
import {
  customerEnumLabel,
  customerMessage,
  customerPercent,
  customerText,
  hasCustomerMessage,
} from '../src/i18n/customerMessages';
import { customerErrorMessage } from '../src/i18n/customerErrors';
import { AuthApiError } from '../src/auth/api';
import {
  customerCartPriceNote,
  extractPreviewTier,
  normalizeCartItemPricing,
  normalizeCartPricing,
  normalizeCustomerSkuPricing,
  normalizeCustomerTier,
} from '../src/real/views/v1Ops/customerPricing';

/**
 * P15/P13 customer pricing adapter tests (task-27).
 * Fixtures follow backend-core's final customer contract exactly; extra raw
 * fields (floorPriceCents, internal notes, bank references) are included to
 * prove they are dropped and never rendered by the customer adapter.
 */

const EVALUATED_AT = '2026-12-16T05:50:00.000Z';

function tierDiscountSku(overrides: Record<string, unknown> = {}) {
  return {
    id: 'sku-1',
    skuCode: 'AK-100-BLK',
    basePriceCents: 4200,
    // Internal-only fields a customer DTO must never expose; ignored by the adapter.
    floorPriceCents: 3000,
    belowFloor: true,
    floorExceptionId: 'FLOOR-INTERNAL-999',
    internalNote: 'INTERNAL-POLICY-NOTE',
    pricing: {
      pricingMode: 'v1_engine',
      pricingVersion: 'pricing-engine-v1',
      engineVersion: 'pricing-engine-v1',
      baseUnitPriceCents: 4200,
      effectiveUnitPriceCents: 3990,
      priceSource: 'tier_discount',
      tierDiscountBps: 500,
      tierUnitPriceCents: 3990,
      promotion: null,
      discountCents: 210,
      blockedPolicy: false,
      evaluatedAt: EVALUATED_AT,
      ...overrides,
    },
  };
}

const TIER_FIXTURE = {
  tier: {
    id: 'tier-silver',
    code: 'silver',
    name: '白银',
    nameEn: 'Silver',
    discountBps: 500,
    minPurchaseCents: 500000,
    sortOrder: 2,
  },
  discountBps: 500,
  rollingPurchaseCents: 123450,
  windowMonths: 12,
  windowStart: '2025-12-16',
  windowEnd: '2026-12-16',
  nextTier: {
    id: 'tier-gold',
    code: 'gold',
    name: '黄金',
    nameEn: 'Gold',
    minPurchaseCents: 2000000,
    gapCents: 1876550,
    discountBps: 800,
  },
  isHighestTier: false,
  downgrade: {
    noPurchaseMonths: 18,
    intervalMonths: 12,
    monthsSinceLastPurchase: 3.0,
    lastPurchaseAt: '2026-09-01T00:00:00.000Z',
    referenceAt: '2026-09-01T00:00:00.000Z',
    noPurchaseDueAt: '2028-03-01T00:00:00.000Z',
    lastDowngradeAt: null,
    nextReviewAt: '2028-03-01T00:00:00.000Z',
  },
  noHistory: false,
  evaluatedAt: EVALUATED_AT,
};

describe('P15 customer SKU pricing normalization', () => {
  it('reads the v1_engine tier-discount price and discards internal floor/exception fields', () => {
    const view = normalizeCustomerSkuPricing(tierDiscountSku());
    expect(view).toMatchObject({
      pricingMode: 'v1_engine',
      pricingVersion: 'pricing-engine-v1',
      baseUnitPriceCents: 4200,
      effectiveUnitPriceCents: 3990,
      priceSource: 'tier_discount',
      tierDiscountBps: 500,
      tierUnitPriceCents: 3990,
      discountCents: 210,
      blockedPolicy: false,
      evaluatedAt: EVALUATED_AT,
      isDiscounted: true,
      isEngine: true,
      promotion: null,
    });
    const serialized = JSON.stringify(view);
    expect(serialized).not.toContain('floor');
    expect(serialized).not.toContain('belowFloor');
    expect(serialized).not.toContain('3000');
    expect(serialized).not.toContain('FLOOR-INTERNAL-999');
    expect(serialized).not.toContain('INTERNAL-POLICY-NOTE');
  });

  it('normalizes a stacked tier + fixed promotion and a promotion-only price', () => {
    const stacked = normalizeCustomerSkuPricing(
      tierDiscountSku({
        effectiveUnitPriceCents: 3700,
        priceSource: 'tier_promotion',
        tierUnitPriceCents: 3990,
        discountCents: 500,
        promotion: {
          id: 'promo-1',
          name: 'Launch',
          discountType: 'FIXED_UNIT_PRICE',
          unitPriceCents: 3700,
          tierStackable: true,
        },
      })
    );
    expect(stacked.promotion).toMatchObject({ id: 'promo-1', name: 'Launch', unitPriceCents: 3700, tierStackable: true });
    expect(stacked.priceSource).toBe('tier_promotion');
    expect(stacked.effectiveUnitPriceCents).toBe(3700);

    const promoOnly = normalizeCustomerSkuPricing(
      tierDiscountSku({
        effectiveUnitPriceCents: 3700,
        priceSource: 'promotion',
        tierDiscountBps: null,
        tierUnitPriceCents: null,
        discountCents: 500,
        promotion: { id: 'promo-1', name: 'Launch', discountType: 'FIXED_UNIT_PRICE', unitPriceCents: 3700, tierStackable: false },
      })
    );
    expect(promoOnly.priceSource).toBe('promotion');
    expect(promoOnly.tierDiscountBps).toBeNull();
    expect(promoOnly.effectiveUnitPriceCents).toBe(3700);
    expect(promoOnly.isDiscounted).toBe(true);
  });

  it('shows the base price without any discount when the engine blocks tier/promotion policy', () => {
    const blocked = normalizeCustomerSkuPricing(
      tierDiscountSku({
        effectiveUnitPriceCents: 4200,
        priceSource: 'base_price',
        tierDiscountBps: null,
        tierUnitPriceCents: null,
        promotion: null,
        discountCents: 0,
        blockedPolicy: true,
      })
    );
    expect(blocked).toMatchObject({
      pricingMode: 'v1_engine',
      baseUnitPriceCents: 4200,
      effectiveUnitPriceCents: 4200,
      priceSource: 'base_price',
      tierDiscountBps: null,
      promotion: null,
      discountCents: 0,
      blockedPolicy: true,
      isDiscounted: false,
      isEngine: true,
    });
  });

  it('falls back to base_reference when the server has not evaluated v1 pricing (legacy 4B)', () => {
    const legacy = normalizeCustomerSkuPricing({ id: 'sku-2', skuCode: 'AK-OLD', basePriceCents: 3800 });
    expect(legacy).toMatchObject({
      pricingMode: 'base_reference',
      baseUnitPriceCents: 3800,
      effectiveUnitPriceCents: 3800,
      priceSource: 'base_price',
      discountCents: 0,
      isDiscounted: false,
      isEngine: false,
      promotion: null,
    });
    expect(legacy.tierDiscountBps).toBeNull();
    // Missing base in the pricing object falls back to the legacy SKU base.
    const explicitBase = normalizeCustomerSkuPricing({
      basePriceCents: 5000,
      pricing: { pricingMode: 'base_reference', baseUnitPriceCents: 5000, effectiveUnitPriceCents: 5000 },
    });
    expect(explicitBase.pricingMode).toBe('base_reference');
    expect(explicitBase.effectiveUnitPriceCents).toBe(5000);
  });

  it('maps engine-internal price source aliases and tolerates an unknown source', () => {
    const alias = normalizeCustomerSkuPricing(tierDiscountSku({ priceSource: 'tier' }));
    expect(alias.priceSource).toBe('tier_discount');
    const unknown = normalizeCustomerSkuPricing(tierDiscountSku({ priceSource: 'mystery_source' }));
    // Unknown sources are not shown raw; the adapter falls back to a safe public source.
    expect(unknown.priceSource).toBe('tier_discount');
    expect(customerEnumLabel('zh-CN', 'priceSource', 'mystery_source')).toBe('状态更新中');
  });
});

describe('P15 customer cart pricing normalization', () => {
  const visibleItem = {
    detailsRestricted: false,
    skuId: 'sku-1',
    skuCode: 'AK-100-BLK',
    productTitle: '城市通勤背包',
    productTitleEn: 'City Commuter Pack',
    unitPriceCents: 3990,
    lineTotalCents: 47880,
    baseUnitPriceCents: 4200,
    effectiveUnitPriceCents: 3990,
    priceSource: 'tier_discount',
    tierDiscountBps: 500,
    promotion: null,
    blockedPolicy: false,
    quantity: 12,
    available: 23,
    // Internal fields that must never be rendered for customers.
    floorPriceCents: 3000,
    bankReference: 'SECRET-BANK-REF',
    approvalNote: 'INTERNAL-APPROVAL-NOTE',
  };

  it('reads cart-level pricing mode/version and visible item effective prices', () => {
    const mode = normalizeCartPricing({
      pricingMode: 'v1_engine',
      pricingVersion: 'pricing-engine-v1',
      referenceTotalCents: 47880,
      priceNote: 'Prices shown include your tier discount and active promotions.',
    });
    expect(mode).toEqual({
      pricingMode: 'v1_engine',
      pricingVersion: 'pricing-engine-v1',
      referenceTotalCents: 47880,
      priceNote: 'Prices shown include your tier discount and active promotions.',
    });

    const item = normalizeCartItemPricing(visibleItem, mode.pricingMode);
    expect(item).toMatchObject({
      pricingMode: 'v1_engine',
      baseUnitPriceCents: 4200,
      effectiveUnitPriceCents: 3990,
      priceSource: 'tier_discount',
      tierDiscountBps: 500,
      discountCents: 210,
      isDiscounted: true,
      isEngine: true,
    });
    const serialized = JSON.stringify(item);
    expect(serialized).not.toContain('SECRET-BANK-REF');
    expect(serialized).not.toContain('INTERNAL-APPROVAL-NOTE');
    expect(serialized).not.toContain('floor');
  });

  it('keeps restricted items on their legacy rendering (no price metadata)', () => {
    expect(normalizeCartItemPricing({ detailsRestricted: true, skuId: 'sku-x', quantity: 10 }, 'v1_engine')).toBeNull();
    // Legacy base_reference item without effective fields uses unitPriceCents as base.
    const legacy = normalizeCartItemPricing(
      { skuId: 'sku-1', quantity: 10, unitPriceCents: 4200, lineTotalCents: 42000 },
      'base_reference'
    );
    expect(legacy).toMatchObject({
      pricingMode: 'base_reference',
      baseUnitPriceCents: 4200,
      effectiveUnitPriceCents: 4200,
      isDiscounted: false,
      isEngine: false,
    });
  });

  it('uses business copy for v1_engine notes and maps legacy notes without the internal phase name', () => {
    const legacyNote =
      'Reference quote based on the current base wholesale price. Customer-tier and promotion pricing, confirmation and stock reservation are handled by sales in Phase 4B-05.';
    for (const locale of ['en', 'zh-CN', 'es', 'fr'] as const) {
      const engine = customerCartPriceNote(locale, 'v1_engine', 'server english note');
      expect(engine).not.toContain('4B-05');
      expect(engine).not.toContain('Phase 4B');
      expect(engine.length).toBeGreaterThan(10);
      const legacy = customerCartPriceNote(locale, 'base_reference', legacyNote);
      expect(legacy).not.toContain('4B-05');
    }
    expect(customerCartPriceNote('en', 'v1_engine', '')).toBe(
      'Prices shown include your tier discount and active promotions. Final prices are confirmed by sales before the order is confirmed.'
    );
    expect(customerCartPriceNote('zh-CN', 'v1_engine', '')).toContain('等级折扣');
  });
});

describe('P13 customer tier normalization', () => {
  it('normalizes the full customer tier contract (tier, discount, rolling purchase, next tier, downgrade)', () => {
    const view = normalizeCustomerTier(TIER_FIXTURE);
    expect(view).not.toBeNull();
    expect(view!.tier).toMatchObject({
      id: 'tier-silver',
      code: 'silver',
      name: '白银',
      nameEn: 'Silver',
      discountBps: 500,
      minPurchaseCents: 500000,
      sortOrder: 2,
    });
    expect(view!.discountBps).toBe(500);
    expect(view!.rollingPurchaseCents).toBe(123450);
    expect(view!.windowMonths).toBe(12);
    expect(view!.windowStart).toBe('2025-12-16');
    expect(view!.windowEnd).toBe('2026-12-16');
    expect(view!.nextTier).toMatchObject({
      code: 'gold',
      name: '黄金',
      nameEn: 'Gold',
      minPurchaseCents: 2000000,
      gapCents: 1876550,
      discountBps: 800,
    });
    expect(view!.isHighestTier).toBe(false);
    expect(view!.downgrade).toMatchObject({
      noPurchaseMonths: 18,
      intervalMonths: 12,
      monthsSinceLastPurchase: 3,
      nextReviewAt: '2028-03-01T00:00:00.000Z',
    });
    expect(view!.noHistory).toBe(false);
    expect(view!.evaluatedAt).toBe(EVALUATED_AT);
  });

  it('normalizes highest-tier, no-history and no-tier payloads without inventing values', () => {
    const highest = normalizeCustomerTier({
      ...TIER_FIXTURE,
      tier: { ...TIER_FIXTURE.tier, code: 'diamond', name: '钻石', nameEn: 'Diamond', discountBps: 1500 },
      discountBps: 1500,
      nextTier: null,
      isHighestTier: true,
    });
    expect(highest!.nextTier).toBeNull();
    expect(highest!.isHighestTier).toBe(true);

    const noHistory = normalizeCustomerTier({
      tier: null,
      discountBps: 0,
      rollingPurchaseCents: 0,
      windowMonths: 12,
      windowStart: '2025-12-16',
      windowEnd: '2026-12-16',
      nextTier: null,
      isHighestTier: false,
      downgrade: null,
      noHistory: true,
      evaluatedAt: EVALUATED_AT,
    });
    expect(noHistory!.tier).toBeNull();
    expect(noHistory!.rollingPurchaseCents).toBe(0);
    expect(noHistory!.nextTier).toBeNull();
    expect(noHistory!.downgrade).toBeNull();
    expect(noHistory!.noHistory).toBe(true);

    // A missing rolling value stays null (shown as N/A), never coerced to 0.
    const missingRolling = normalizeCustomerTier({ ...TIER_FIXTURE, rollingPurchaseCents: null });
    expect(missingRolling!.rollingPurchaseCents).toBeNull();
  });

  it('derives the display gap from authoritative rolling/min values when gapCents is absent', () => {
    const view = normalizeCustomerTier({
      ...TIER_FIXTURE,
      nextTier: { ...TIER_FIXTURE.nextTier, gapCents: undefined },
    });
    expect(view!.nextTier!.gapCents).toBe(1876550); // 2,000,000 - 123,450
    const reached = normalizeCustomerTier({
      ...TIER_FIXTURE,
      rollingPurchaseCents: 2100000,
      nextTier: { ...TIER_FIXTURE.nextTier, gapCents: undefined },
    });
    expect(reached!.nextTier!.gapCents).toBe(0);
  });

  it('extracts the preview payload tier without inventing one', () => {
    expect(extractPreviewTier({ products: [], tier: TIER_FIXTURE })).toEqual(TIER_FIXTURE);
    expect(extractPreviewTier({ products: [], tier: null })).toBeNull();
    expect(extractPreviewTier({ products: [] })).toBeUndefined();
    expect(extractPreviewTier(null)).toBeUndefined();
    expect(normalizeCustomerTier(null)).toBeNull();
    expect(normalizeCustomerTier('not-an-object')).toBeNull();
  });
});

describe('P15/P13 customer copy helpers', () => {
  it('formats basis-point discounts with Intl and N/A for missing rates', () => {
    expect(customerPercent('en', 500)).toBe('5%');
    expect(customerPercent('zh-CN', 500)).toContain('5');
    expect(customerPercent('es', 500)).toMatch(/5\s?%/);
    expect(customerPercent('fr', 500)).toMatch(/5\s?%/);
    expect(customerPercent('en', 125)).toMatch(/1[.,]25\s?%/);
    expect(customerPercent('en', 10000)).toBe('100%');
    expect(customerPercent('en', null)).toBe('N/A');
    expect(customerPercent('en', Number.NaN)).toBe('N/A');
  });

  it('localizes the public priceSource vocabulary and keeps raw values out of every customer locale', () => {
    const sources = ['base_price', 'tier_discount', 'promotion', 'tier_promotion', 'manual_override', 'tier', 'promotion_stacked'];
    for (const source of sources) {
      for (const locale of ['en', 'zh-CN', 'es', 'fr'] as const) {
        const label = customerEnumLabel(locale, 'priceSource', source);
        expect(label, `${source} [${locale}]`).not.toBe('');
        expect(label, `${source} [${locale}] raw`).not.toBe(source);
        expect(label).not.toMatch(/^[a-z_]+$/);
      }
    }
    expect(customerEnumLabel('zh-CN', 'priceSource', 'tier_discount')).toBe('价格来源：等级折扣');
    expect(customerEnumLabel('fr', 'priceSource', 'tier_promotion')).toBe('Origine du prix : niveau et promotion');
    expect(customerEnumLabel('en', 'priceSource', 'unknown_source')).toBe('Status updated');
  });

  it('maps floor_price_reapproval_required to a safe four-language customer message', () => {
    const error = new AuthApiError(409, 'floor_price_reapproval_required', 'BELOW_FLOOR internal detail: floor=3000 sku=AK-1');
    for (const locale of ['en', 'zh-CN', 'es', 'fr'] as const) {
      const message = customerErrorMessage(error, locale);
      expect(message).not.toContain('3000');
      expect(message).not.toContain('BELOW_FLOOR');
      expect(message).not.toContain('floor=');
      expect(message.length).toBeGreaterThan(10);
    }
    expect(customerErrorMessage(error, 'zh-CN')).toContain('重新核对');
    expect(customerErrorMessage(error, 'en')).toContain('reviewed again');
  });

  it('ships every new customer tier/pricing key in all three non-English locales', () => {
    const keys = [
      'Your customer tier', 'Tier discount: {rate}', 'Spend {amount} more to reach {tier}',
      'You qualify for {tier}.', 'You are at the highest tier.', 'Tier protection',
      'No-purchase downgrade review after {months} months without a purchase',
      'Downgrade reviews run at most once every {months} months', 'Next review', 'Last purchase',
      'Effective purchase in the last {months} months', 'As of {date}',
      'No purchase history yet.', 'Your tier will be shown after your first settled order.',
      'Tier details could not be loaded.', 'Loading tier details…', 'Show tier details', 'Hide tier details',
      'Your price', 'Reference price', 'Base price', 'Promotion', 'Tier + promotion', 'You save {amount}',
      'Price details', 'Price details for {sku}', 'Promotion: {name}', 'Tier discount applied',
      'Promotion applied', 'Your tier price', 'Tier price', 'Promotion price', 'Price changed',
      'The price changed since you added this item. Review the latest price before submitting.',
      'Prices were updated when the order request was submitted. The order shows the latest reference total.',
      'Prices shown include your tier discount and active promotions.',
      'Prices shown include your tier discount and active promotions. Final prices are confirmed by sales before the order is confirmed.',
      'Prices may change before the order is confirmed. If the price changes, sales will submit a revised plan for your acceptance.',
      'Authorised products · your prices',
      'Price source: base price', 'Price source: tier discount', 'Price source: promotion',
      'Price source: tier and promotion', 'Price source: confirmed with sales',
      'Effective purchase is based on settled orders, approved offline purchases and actual refunds in the rolling window.',
      'Tier discount and promotions are not available for this item.',
      'Some items are not eligible for tier discounts or promotions.',
    ];
    for (const key of keys) {
      expect(hasCustomerMessage(key), `missing dictionary key: ${key}`).toBe(true);
      for (const locale of ['zh-CN', 'es', 'fr'] as const) {
        // "Promotion" is the correct French spelling as well as the English source.
        if (!(key === 'Promotion' && locale === 'fr')) {
          expect(customerText(locale, key), `${key} [${locale}]`).not.toBe(key);
        }
        expect(customerMessage(locale, key, { rate: '5%', amount: 'USD 1.00', tier: 'Gold', months: 12, date: '2026-12-16', name: 'Launch', sku: 'AK-1' })).not.toMatch(/\{[a-z]+\}/);
      }
    }
  });
});
