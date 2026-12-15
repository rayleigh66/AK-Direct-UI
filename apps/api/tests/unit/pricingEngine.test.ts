import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PRICING_POLICY,
  MAX_UNIT_PRICE_CENTS,
  PRICING_ENGINE_VERSION,
  PRICING_ROUNDING_MODE,
  PricingError,
  SNAPSHOT_PRICE_SOURCE,
  assessUnitPrice,
  computeQuote,
  findPromotionOverlaps,
  resolveActivePromotion,
  validateFloorExceptionConfig,
  validateFloorPriceConfig,
  validatePromotionConfig,
  validateTierDiscountConfig,
  type AssessUnitPriceInput,
  type AutoQuoteBlocked,
  type AutoQuoteInput,
  type AutoQuoteOk,
  type AutoQuoteResult,
  type DiscountBpsPromotion,
  type FixedUnitPricePromotion,
  type FloorException,
  type PricingErrorCode,
  type Promotion,
  type TierDiscount,
} from '../../src/pricing/engine.js';
import { MAX_PRICE_CENTS } from '../../src/orders/validation.js';
import { HttpError } from '../../src/http/errors.js';

// --- Fixtures ----------------------------------------------------------------

const SKU = '11111111-1111-4111-8111-111111111111';
const OTHER_SKU = '22222222-2222-4222-8222-222222222222';
const COMPANY = '33333333-3333-4333-8333-333333333333';
const OTHER_COMPANY = '44444444-4444-4444-8444-444444444444';
const ADMIN = '55555555-5555-4555-8555-555555555555';
const TIER_ID = '66666666-6666-4666-8666-666666666666';
const OTHER_TIER_ID = '77777777-7777-4777-8777-777777777777';
const PROMO_ID = '88888888-8888-4888-8888-888888888888';
const OTHER_PROMO_ID = '99999999-9999-4999-8999-999999999999';

const DAY = 24 * 60 * 60 * 1000;
const T0_MS = Date.parse('2026-12-15T00:00:00.000Z');
const T0 = '2026-12-15T00:00:00.000Z';

function at(offsetMs: number): string {
  return new Date(T0_MS + offsetMs).toISOString();
}

const SILVER: TierDiscount = { tierId: TIER_ID, discountBps: 1_000 }; // 10%
const GOLD: TierDiscount = { tierId: OTHER_TIER_ID, discountBps: 2_000 }; // 20%
const PLATINUM: TierDiscount = { tierId: 'tier-platinum', discountBps: 5_000 }; // 50%
const BASE_TIER: TierDiscount = { tierId: 'tier-base', discountBps: 0 };

function fixedPromo(overrides: Partial<FixedUnitPricePromotion> = {}): FixedUnitPricePromotion {
  return {
    id: PROMO_ID,
    skuIds: [SKU],
    kind: 'fixed_unit_price',
    fixedUnitPriceCents: 8_000,
    startsAt: T0,
    endsAt: at(7 * DAY),
    stackWithTier: false,
    status: 'active',
    ...overrides,
  };
}

function bpsPromo(overrides: Partial<DiscountBpsPromotion> = {}): DiscountBpsPromotion {
  return {
    id: PROMO_ID,
    skuIds: [SKU],
    kind: 'discount_bps',
    discountBps: 2_000,
    startsAt: T0,
    endsAt: at(7 * DAY),
    stackWithTier: false,
    status: 'active',
    ...overrides,
  };
}

function floorException(overrides: Partial<FloorException> = {}): FloorException {
  return {
    id: 'exc-1',
    status: 'active',
    skuIds: [SKU],
    companyId: null,
    tierId: null,
    promotionId: null,
    allowedUnitPriceCents: null,
    minUnitPriceCents: 8_500,
    startsAt: T0,
    endsAt: at(7 * DAY),
    approvedByUserId: ADMIN,
    approvedByRole: 'admin',
    approvedAt: T0,
    ...overrides,
  };
}

function baseQuote(overrides: Partial<AutoQuoteInput> = {}): AutoQuoteInput {
  return {
    skuId: SKU,
    companyId: COMPANY,
    baseUnitPriceCents: 10_000,
    floorPriceCents: 9_000,
    effectiveAt: at(DAY),
    ...overrides,
  };
}

function okQuote(input: AutoQuoteInput): AutoQuoteOk {
  const result = computeQuote(input);
  if (result.status !== 'ok') {
    throw new Error(`Expected an ok quote, got blockers: ${JSON.stringify(result.blockers)}`);
  }
  return result;
}

function blockedQuote(input: AutoQuoteInput): AutoQuoteBlocked {
  const result = computeQuote(input);
  if (result.status !== 'blocked') {
    throw new Error(`Expected a blocked quote, got unit price ${result.unitPriceCents}`);
  }
  return result;
}

function expectPricingError(run: () => unknown, code: PricingErrorCode): PricingError {
  let caught: unknown;
  try {
    run();
  } catch (error) {
    caught = error;
  }
  expect(caught, `expected PricingError(${code})`).toBeInstanceOf(PricingError);
  const error = caught as PricingError;
  expect(error).toBeInstanceOf(HttpError);
  expect(error.status).toBe(422);
  expect(error.code).toBe(code);
  return error;
}

function baseAssess(overrides: Partial<AssessUnitPriceInput> = {}): AssessUnitPriceInput {
  return {
    skuId: SKU,
    companyId: COMPANY,
    unitPriceCents: 8_500,
    floorPriceCents: 9_000,
    effectiveAt: at(DAY),
    priceSource: 'manual',
    tierId: null,
    promotionId: null,
    exceptions: [],
    ...overrides,
  };
}

// --- 1. Integer cents, rounding and derivation -------------------------------

describe('pricing engine: integer cents and half-up rounding', () => {
  it('returns the base price unchanged when no tier or promotion applies', () => {
    const result = okQuote(baseQuote({ floorPriceCents: null }));
    expect(result).toMatchObject({
      status: 'ok',
      engineVersion: PRICING_ENGINE_VERSION,
      roundingMode: PRICING_ROUNDING_MODE,
      unitPriceCents: 10_000,
      computedUnitPriceCents: 10_000,
      baseUnitPriceCents: 10_000,
      discountCents: 0,
      discountBps: 0,
      priceSource: 'base',
      tier: null,
      tierUnitPriceCents: null,
      promotion: null,
      tierApplied: false,
      stacked: false,
      stackingAuthorized: false,
      floorRequiredException: false,
      matchedExceptionId: null,
      blockers: [],
      exceptionEvaluations: [],
      evaluatedAt: at(DAY),
    });
    expect(Number.isSafeInteger(result.unitPriceCents)).toBe(true);
  });

  it('applies a tier discount once and keeps exact integer cents', () => {
    const result = okQuote(baseQuote({ tier: SILVER, floorPriceCents: 9_000 }));
    expect(result.unitPriceCents).toBe(9_000);
    expect(result.tierUnitPriceCents).toBe(9_000);
    expect(result.priceSource).toBe('tier');
    expect(result.tierApplied).toBe(true);
    expect(result.discountCents).toBe(1_000);
    expect(result.discountBps).toBe(1_000);
    // 9000 == floor is allowed without an exception.
    expect(result.floorRequiredException).toBe(false);
    expect(result.matchedExceptionId).toBeNull();
  });

  it('rounds a half-cent tie up (HALF_UP) on the final tier price', () => {
    // 105 * (1 - 10%) = 94.5 -> 95
    const result = okQuote(
      baseQuote({ baseUnitPriceCents: 105, floorPriceCents: null, tier: SILVER })
    );
    expect(result.unitPriceCents).toBe(95);
    expect(result.tierUnitPriceCents).toBe(95);
    expect(result.discountCents).toBe(10);
    // 10 / 105 = 952.38 bps -> 952
    expect(result.discountBps).toBe(952);
  });

  it('rounds a fractional tier price to the nearest cent', () => {
    // 101 * (1 - 5%) = 95.95 -> 96
    const result = okQuote(
      baseQuote({
        baseUnitPriceCents: 101,
        floorPriceCents: null,
        tier: { tierId: 'tier-5', discountBps: 500 },
      })
    );
    expect(result.unitPriceCents).toBe(96);
    expect(result.discountCents).toBe(5);
    // 5 / 101 = 495.05 bps -> 495
    expect(result.discountBps).toBe(495);
  });

  it('handles tiny bases: 3 cents at 50% off rounds 1.5 up to 2', () => {
    const result = okQuote(
      baseQuote({ baseUnitPriceCents: 3, floorPriceCents: null, tier: PLATINUM })
    );
    expect(result.unitPriceCents).toBe(2);
    expect(result.discountCents).toBe(1);
    expect(result.discountBps).toBe(3_333);
  });

  it('keeps a 1-cent base positive when a 50% tier rounds 0.5 up to 1', () => {
    const result = okQuote(
      baseQuote({ baseUnitPriceCents: 1, floorPriceCents: null, tier: PLATINUM })
    );
    expect(result.unitPriceCents).toBe(1);
    expect(result.discountCents).toBe(0);
    expect(result.discountBps).toBe(0);
    expect(result.priceSource).toBe('tier');
  });

  it('rounds a percentage promotion to a unit price (101 at 50% -> 51, not 50)', () => {
    const result = okQuote(
      baseQuote({
        baseUnitPriceCents: 101,
        floorPriceCents: null,
        promotions: [bpsPromo({ discountBps: 5_000 })],
      })
    );
    expect(result.unitPriceCents).toBe(51);
    expect(result.promotion?.promotionUnitPriceCents).toBe(51);
    expect(result.discountCents).toBe(50);
    expect(result.discountBps).toBe(4_950);
    expect(result.priceSource).toBe('promotion');
  });

  it('rounds a stacked derivation exactly once at the final unit price', () => {
    // 101 * 0.90 * 0.50 = 45.45 -> 45. Double rounding would give 46
    // (tier unit 91 -> 91 * 50% = 45.5 -> 46), so this pins single rounding.
    const result = okQuote(
      baseQuote({
        baseUnitPriceCents: 101,
        floorPriceCents: null,
        tier: SILVER,
        promotions: [bpsPromo({ discountBps: 5_000, stackWithTier: true })],
      })
    );
    expect(result.unitPriceCents).toBe(45);
    expect(result.tierUnitPriceCents).toBe(91);
    expect(result.promotion?.promotionUnitPriceCents).toBe(51);
    expect(result.priceSource).toBe('promotion_stacked');
    expect(result.tierApplied).toBe(true);
    expect(result.stacked).toBe(true);
    expect(result.stackingAuthorized).toBe(true);
    expect(result.discountCents).toBe(56);
  });

  it('derives exact results for large base prices without float drift', () => {
    // 99,999,999 * 6667 / 10000 = 66,669,999.3333 -> 66,669,999
    const result = okQuote(
      baseQuote({
        baseUnitPriceCents: 99_999_999,
        floorPriceCents: null,
        tier: { tierId: 'tier-odd', discountBps: 3_333 },
      })
    );
    expect(result.unitPriceCents).toBe(66_669_999);
    expect(Number.isSafeInteger(result.unitPriceCents)).toBe(true);
    expect(result.discountCents).toBe(33_330_000);
  });

  it('treats a zero-bps tier as base price but still reports the tier', () => {
    const result = okQuote(baseQuote({ tier: BASE_TIER }));
    expect(result.unitPriceCents).toBe(10_000);
    expect(result.priceSource).toBe('base');
    expect(result.tierApplied).toBe(false);
    expect(result.tier).toEqual({ tierId: 'tier-base', discountBps: 0 });
    expect(result.tierUnitPriceCents).toBe(10_000);
  });
});

// --- 2. Tier policy cap -------------------------------------------------------

describe('pricing engine: tier discount policy cap', () => {
  it('accepts tier discounts up to the default 50% cap and rejects above it', () => {
    expect(validateTierDiscountConfig({ tierId: TIER_ID, discountBps: 5_000 })).toEqual([]);
    expect(
      validateTierDiscountConfig({ tierId: TIER_ID, discountBps: 5_001 }).map(issue => issue.code)
    ).toEqual(['tier_discount_exceeds_policy']);
    expectPricingError(
      () => computeQuote(baseQuote({ tier: { tierId: TIER_ID, discountBps: 5_001 } })),
      'tier_discount_exceeds_policy'
    );
  });

  it('treats the 50% cap as configurable policy, not a hard-coded business constant', () => {
    expect(
      validateTierDiscountConfig(
        { tierId: TIER_ID, discountBps: 6_000 },
        { policy: { tierMaxDiscountBps: 6_000 } }
      )
    ).toEqual([]);
    expect(
      validateTierDiscountConfig(
        { tierId: TIER_ID, discountBps: 6_001 },
        { policy: { tierMaxDiscountBps: 6_000 } }
      )[0]?.code
    ).toBe('tier_discount_exceeds_policy');

    const result = okQuote(
      baseQuote({
        floorPriceCents: null,
        tier: { tierId: TIER_ID, discountBps: 6_000 },
        policy: { tierMaxDiscountBps: 6_000 },
      })
    );
    expect(result.unitPriceCents).toBe(4_000);
    expect(result.priceSource).toBe('tier');
    expect(result.policy.tierMaxDiscountBps).toBe(6_000);
  });

  it('rejects malformed tier discounts before applying the cap', () => {
    for (const value of [-1, 1.5, Number.NaN, 10_001]) {
      expect(
        validateTierDiscountConfig({ tierId: TIER_ID, discountBps: value }).map(issue => issue.code)
      ).toEqual(['invalid_tier']);
    }
    expect(
      validateTierDiscountConfig({ tierId: '', discountBps: 1_000 }).map(issue => issue.code)
    ).toEqual(['invalid_tier']);
    expect(validateTierDiscountConfig(null as unknown as TierDiscount)[0]?.code).toBe('invalid_tier');
  });

  it('rejects a 100% tier even when the policy cap allows 10000 bps (zero price)', () => {
    expectPricingError(
      () =>
        computeQuote(
          baseQuote({
            floorPriceCents: null,
            tier: { tierId: TIER_ID, discountBps: 10_000 },
            policy: { tierMaxDiscountBps: 10_000 },
          })
        ),
      'price_not_positive'
    );
  });

  it('rejects invalid policy thresholds and unsupported rounding modes', () => {
    expectPricingError(
      () => computeQuote(baseQuote({ policy: { tierMaxDiscountBps: 10_001 } })),
      'invalid_pricing_policy'
    );
    expectPricingError(
      () => computeQuote(baseQuote({ policy: { promotionMaxDiscountBps: -1 } })),
      'invalid_pricing_policy'
    );
    expectPricingError(
      () =>
        computeQuote(
          baseQuote({ policy: { roundingMode: 'HALF_EVEN' as unknown as 'HALF_UP' } })
        ),
      'invalid_pricing_policy'
    );
    expect(okQuote(baseQuote()).policy).toEqual(DEFAULT_PRICING_POLICY);
  });
});

// --- 3. Fixed-unit-price promotions ------------------------------------------

describe('pricing engine: fixed-unit-price promotions', () => {
  it('replaces the tier price when stacking is not authorised (default)', () => {
    const result = okQuote(
      baseQuote({ floorPriceCents: 7_000, tier: SILVER, promotions: [fixedPromo()] })
    );
    expect(result.unitPriceCents).toBe(8_000);
    expect(result.promotion?.promotionUnitPriceCents).toBe(8_000);
    expect(result.tierUnitPriceCents).toBe(9_000);
    expect(result.tierApplied).toBe(false);
    expect(result.stacked).toBe(false);
    expect(result.stackingAuthorized).toBe(false);
    expect(result.priceSource).toBe('promotion');
    expect(result.discountCents).toBe(2_000);
    expect(result.discountBps).toBe(2_000);
    // The tier is still reported for display even though it did not apply.
    expect(result.tier).toEqual(SILVER);
  });

  it('stacks the tier on top of an authorised fixed promotion', () => {
    const result = okQuote(
      baseQuote({
        floorPriceCents: 7_000,
        tier: SILVER,
        promotions: [fixedPromo({ stackWithTier: true })],
      })
    );
    expect(result.unitPriceCents).toBe(7_200);
    expect(result.tierUnitPriceCents).toBe(9_000);
    expect(result.promotion?.promotionUnitPriceCents).toBe(8_000);
    expect(result.tierApplied).toBe(true);
    expect(result.stacked).toBe(true);
    expect(result.stackingAuthorized).toBe(true);
    expect(result.priceSource).toBe('promotion_stacked');
    expect(result.discountCents).toBe(2_800);
    expect(result.discountBps).toBe(2_800);
  });

  it('does not mark stacking when the tier discount is zero', () => {
    const result = okQuote(
      baseQuote({
        floorPriceCents: 7_000,
        tier: BASE_TIER,
        promotions: [fixedPromo({ stackWithTier: true })],
      })
    );
    expect(result.unitPriceCents).toBe(8_000);
    expect(result.tierApplied).toBe(false);
    expect(result.stacked).toBe(false);
    expect(result.stackingAuthorized).toBe(true);
    expect(result.priceSource).toBe('promotion');
  });

  it('applies a fixed promotion without a tier', () => {
    const result = okQuote(baseQuote({ floorPriceCents: 7_000, promotions: [fixedPromo()] }));
    expect(result.unitPriceCents).toBe(8_000);
    expect(result.tier).toBeNull();
    expect(result.tierUnitPriceCents).toBeNull();
    expect(result.priceSource).toBe('promotion');
  });

  it('rejects a fixed promotion above the SKU base price', () => {
    expect(
      validatePromotionConfig(fixedPromo({ fixedUnitPriceCents: 10_001 }), {
        baseUnitPriceCents: 10_000,
      }).map(issue => issue.code)
    ).toEqual(['promotion_above_base_price']);
    expectPricingError(
      () =>
        computeQuote(
          baseQuote({ promotions: [fixedPromo({ fixedUnitPriceCents: 10_001 })] })
        ),
      'promotion_above_base_price'
    );
  });

  it('allows a fixed promotion equal to the base price', () => {
    const result = okQuote(
      baseQuote({
        floorPriceCents: 10_000,
        tier: SILVER,
        promotions: [fixedPromo({ fixedUnitPriceCents: 10_000 })],
      })
    );
    expect(result.unitPriceCents).toBe(10_000);
    expect(result.tierApplied).toBe(false);
    expect(result.discountCents).toBe(0);
  });

  it('rejects zero, negative, fractional and out-of-range fixed prices', () => {
    for (const value of [0, -1, 1.5, Number.NaN, MAX_UNIT_PRICE_CENTS + 1]) {
      expect(
        validatePromotionConfig(fixedPromo({ fixedUnitPriceCents: value })).map(
          issue => issue.code
        )
      ).toEqual(['promotion_price_invalid']);
    }
    expectPricingError(
      () => computeQuote(baseQuote({ promotions: [fixedPromo({ fixedUnitPriceCents: 0 })] })),
      'promotion_price_invalid'
    );
  });

  it('blocks a fixed promotion below the floor without an exception', () => {
    const result = blockedQuote(
      baseQuote({ floorPriceCents: 8_500, promotions: [fixedPromo({ fixedUnitPriceCents: 8_000 })] })
    );
    expect(result.unitPriceCents).toBeNull();
    expect(result.computedUnitPriceCents).toBe(8_000);
    expect(result.floorRequiredException).toBe(true);
    expect(result.blockers).toEqual([
      {
        code: 'below_floor_price',
        message: expect.any(String),
        floorPriceCents: 8_500,
        candidateUnitPriceCents: 8_000,
      },
    ]);
  });
});

// --- 4. Percentage promotions and stacking -----------------------------------

describe('pricing engine: percentage promotions, stacking and 50% boundaries', () => {
  it('replaces the tier price by default and stacks only when authorised', () => {
    const nonStacked = okQuote(
      baseQuote({ floorPriceCents: null, tier: SILVER, promotions: [bpsPromo()] })
    );
    expect(nonStacked.unitPriceCents).toBe(8_000);
    expect(nonStacked.priceSource).toBe('promotion');
    expect(nonStacked.tierApplied).toBe(false);
    expect(nonStacked.stacked).toBe(false);
    expect(nonStacked.promotion?.promotionUnitPriceCents).toBe(8_000);
    expect(nonStacked.tierUnitPriceCents).toBe(9_000);

    const stacked = okQuote(
      baseQuote({
        floorPriceCents: null,
        tier: SILVER,
        promotions: [bpsPromo({ stackWithTier: true })],
      })
    );
    expect(stacked.unitPriceCents).toBe(7_200);
    expect(stacked.priceSource).toBe('promotion_stacked');
    expect(stacked.tierApplied).toBe(true);
    expect(stacked.stacked).toBe(true);
    expect(stacked.discountCents).toBe(2_800);
  });

  it('allows a stacked tier and promotion to exceed 50% combined when configured', () => {
    // 50% tier + 50% promo stacked: 10000 * 0.5 * 0.5 = 2500 (75% combined).
    const result = okQuote(
      baseQuote({
        floorPriceCents: 2_000,
        tier: PLATINUM,
        promotions: [bpsPromo({ discountBps: 5_000, stackWithTier: true })],
      })
    );
    expect(result.unitPriceCents).toBe(2_500);
    expect(result.discountCents).toBe(7_500);
    expect(result.discountBps).toBe(7_500);
    expect(result.priceSource).toBe('promotion_stacked');

    const blockedAtFloor = blockedQuote(
      baseQuote({
        floorPriceCents: 2_501,
        tier: PLATINUM,
        promotions: [bpsPromo({ discountBps: 5_000, stackWithTier: true })],
      })
    );
    expect(blockedAtFloor.computedUnitPriceCents).toBe(2_500);
  });

  it('does not apply the stacked tier to a non-stacked 50% + 50% combination', () => {
    const result = okQuote(
      baseQuote({
        floorPriceCents: null,
        tier: PLATINUM,
        promotions: [bpsPromo({ discountBps: 5_000 })],
      })
    );
    expect(result.unitPriceCents).toBe(5_000);
    expect(result.discountBps).toBe(5_000);
    expect(result.tierApplied).toBe(false);
    expect(result.priceSource).toBe('promotion');
  });

  it('rejects percentage promotions above the default policy cap', () => {
    expect(
      validatePromotionConfig(bpsPromo({ discountBps: 5_001 })).map(issue => issue.code)
    ).toEqual(['promotion_discount_exceeds_policy']);
    expectPricingError(
      () => computeQuote(baseQuote({ promotions: [bpsPromo({ discountBps: 5_001 })] })),
      'promotion_discount_exceeds_policy'
    );
  });

  it('treats the promotion cap as configurable policy', () => {
    expect(
      validatePromotionConfig(bpsPromo({ discountBps: 6_000 }), {
        policy: { promotionMaxDiscountBps: 9_000 },
      })
    ).toEqual([]);
    const result = okQuote(
      baseQuote({
        floorPriceCents: null,
        promotions: [bpsPromo({ discountBps: 6_000 })],
        policy: { promotionMaxDiscountBps: 9_000 },
      })
    );
    expect(result.unitPriceCents).toBe(4_000);
    expect(result.priceSource).toBe('promotion');
    expect(result.policy.promotionMaxDiscountBps).toBe(9_000);
  });

  it('rejects malformed percentage promotions', () => {
    for (const value of [0, -1, 1.5, Number.NaN, 10_001]) {
      expect(
        validatePromotionConfig(bpsPromo({ discountBps: value })).map(issue => issue.code)
      ).toEqual(['promotion_price_invalid']);
    }
    // 10000 bps is structurally allowed by the 011 CHECK but violates the
    // default policy cap.
    expect(
      validatePromotionConfig(bpsPromo({ discountBps: 10_000 })).map(issue => issue.code)
    ).toEqual(['promotion_discount_exceeds_policy']);
    // With a 100% policy cap the conversion rounds to zero cents and is rejected.
    expect(
      validatePromotionConfig(bpsPromo({ discountBps: 10_000 }), {
        baseUnitPriceCents: 10_000,
        policy: { promotionMaxDiscountBps: 10_000 },
      }).map(issue => issue.code)
    ).toEqual(['price_not_positive']);
    expectPricingError(
      () =>
        computeQuote(
          baseQuote({
            floorPriceCents: null,
            promotions: [bpsPromo({ discountBps: 10_000 })],
            policy: { promotionMaxDiscountBps: 10_000 },
          })
        ),
      'price_not_positive'
    );
  });

  it('rejects a percentage promotion that rounds a tiny base to zero cents', () => {
    expectPricingError(
      () =>
        computeQuote(
          baseQuote({
            baseUnitPriceCents: 1,
            floorPriceCents: null,
            promotions: [bpsPromo({ discountBps: 9_999 })],
            policy: { promotionMaxDiscountBps: 9_999 },
          })
        ),
      'price_not_positive'
    );
  });

  it('rejects a stacked result that rounds down to zero cents', () => {
    // 1 cent * 50% * 50% = 0.25 -> 0; both standalone steps are 0.5 -> 1.
    expectPricingError(
      () =>
        computeQuote(
          baseQuote({
            baseUnitPriceCents: 1,
            floorPriceCents: null,
            tier: PLATINUM,
            promotions: [bpsPromo({ discountBps: 5_000, stackWithTier: true })],
          })
        ),
      'price_not_positive'
    );
  });
});

// --- 5. Promotion scope, windows, overlap ------------------------------------

describe('pricing engine: promotion scope, time windows and overlap', () => {
  it('uses half-open [startsAt, endsAt) boundaries', () => {
    const promo = fixedPromo({
      startsAt: T0,
      endsAt: at(60 * 60 * 1000),
      fixedUnitPriceCents: 5_000,
    });
    // Exactly at startsAt -> active.
    const atStart = okQuote(
      baseQuote({
        effectiveAt: T0,
        floorPriceCents: null,
        tier: SILVER,
        promotions: [promo],
      })
    );
    expect(atStart.unitPriceCents).toBe(5_000);
    expect(atStart.priceSource).toBe('promotion');
    // One millisecond before endsAt -> active.
    const beforeEnd = okQuote(
      baseQuote({
        effectiveAt: at(60 * 60 * 1000 - 1),
        floorPriceCents: null,
        tier: SILVER,
        promotions: [promo],
      })
    );
    expect(beforeEnd.unitPriceCents).toBe(5_000);
    // Exactly at endsAt -> expired; the tier applies instead.
    const atEnd = okQuote(
      baseQuote({
        effectiveAt: at(60 * 60 * 1000),
        floorPriceCents: null,
        tier: SILVER,
        promotions: [promo],
      })
    );
    expect(atEnd.unitPriceCents).toBe(9_000);
    expect(atEnd.priceSource).toBe('tier');
    expect(atEnd.promotion).toBeNull();
    expect(atEnd.stackingAuthorized).toBe(false);
  });

  it('compares instants across time-zone offsets', () => {
    const promo = fixedPromo({
      startsAt: '2026-12-15T08:00:00+08:00', // 2026-12-15T00:00:00Z
      endsAt: '2026-12-15T10:00:00+08:00', // 2026-12-15T02:00:00Z
      fixedUnitPriceCents: 5_000,
    });
    // 2026-12-15T08:00:00+08:00 is exactly 2026-12-15T00:00:00Z.
    const active = okQuote(
      baseQuote({
        effectiveAt: '2026-12-15T08:00:00+08:00',
        floorPriceCents: null,
        promotions: [promo],
      })
    );
    expect(active.unitPriceCents).toBe(5_000);
    expect(active.evaluatedAt).toBe('2026-12-15T00:00:00.000Z');
    const notYet = okQuote(
      baseQuote({
        effectiveAt: '2026-12-14T23:59:59.999Z',
        floorPriceCents: null,
        promotions: [promo],
      })
    );
    expect(notYet.unitPriceCents).toBe(10_000);
    expect(notYet.priceSource).toBe('base');
  });

  it('ignores inactive, expired and other-SKU promotions', () => {
    const floor = 1_000;
    for (const promo of [
      fixedPromo({ status: 'inactive', fixedUnitPriceCents: 5_000 }),
      fixedPromo({ endsAt: at(DAY) }),
      fixedPromo({ skuIds: [OTHER_SKU], fixedUnitPriceCents: 5_000 }),
    ]) {
      const result = okQuote(
        baseQuote({ floorPriceCents: floor, tier: SILVER, promotions: [promo] })
      );
      expect(result.unitPriceCents).toBe(9_000);
      expect(result.priceSource).toBe('tier');
      expect(result.promotion).toBeNull();
    }
  });

  it('applies a promotion scoped to several explicit SKUs', () => {
    const promo = fixedPromo({ skuIds: [OTHER_SKU, SKU], fixedUnitPriceCents: 5_000 });
    const result = okQuote(baseQuote({ floorPriceCents: 1_000, promotions: [promo] }));
    expect(result.unitPriceCents).toBe(5_000);
  });

  it('rejects empty and wildcard promotion scopes', () => {
    for (const skuIds of [[], ['*'], ['ALL'], ['Any'], [''], [SKU, '*']]) {
      expect(
        validatePromotionConfig(fixedPromo({ skuIds })).map(issue => issue.code)
      ).toContain('promotion_scope_invalid');
    }
    expectPricingError(
      () => computeQuote(baseQuote({ promotions: [fixedPromo({ skuIds: ['*'] })] })),
      'promotion_scope_invalid'
    );
  });

  it('rejects invalid promotion windows and instants', () => {
    for (const window of [
      { startsAt: T0, endsAt: T0 },
      { startsAt: at(DAY), endsAt: T0 },
      { startsAt: '2026-12-15T00:00:00', endsAt: at(DAY) }, // no explicit offset
      { startsAt: '2026-02-30T00:00:00Z', endsAt: at(DAY) }, // non-existent date
      { startsAt: 123 as unknown as string, endsAt: at(DAY) },
    ]) {
      expect(
        validatePromotionConfig(fixedPromo(window)).map(issue => issue.code)
      ).toContain('promotion_window_invalid');
    }
    expectPricingError(
      () =>
        computeQuote(
          baseQuote({ promotions: [fixedPromo({ startsAt: at(DAY), endsAt: at(DAY) })] })
        ),
      'promotion_window_invalid'
    );
  });

  it('rejects overlapping active promotions for the same SKU at an instant', () => {
    const first = fixedPromo({ id: PROMO_ID, fixedUnitPriceCents: 8_000 });
    const second = bpsPromo({
      id: OTHER_PROMO_ID,
      discountBps: 1_000,
      startsAt: at(DAY),
      endsAt: at(2 * DAY),
    });
    const error = expectPricingError(
      () => computeQuote(baseQuote({ effectiveAt: at(2 * DAY - 1), promotions: [first, second] })),
      'promotion_overlap'
    );
    expect(error.details?.promotionIds).toEqual([PROMO_ID, OTHER_PROMO_ID]);
    expect(error.details?.skuId).toBe(SKU);
  });

  it('accepts adjacent non-overlapping promotions and picks the active one', () => {
    const first = fixedPromo({
      id: PROMO_ID,
      startsAt: T0,
      endsAt: at(60 * 60 * 1000),
      fixedUnitPriceCents: 8_000,
    });
    const second = bpsPromo({
      id: OTHER_PROMO_ID,
      discountBps: 1_000,
      startsAt: at(60 * 60 * 1000),
      endsAt: at(2 * 60 * 60 * 1000),
    });
    expect(findPromotionOverlaps([first, second])).toEqual([]);
    const firstHalf = okQuote(
      baseQuote({ effectiveAt: at(30 * 60 * 1000), floorPriceCents: null, promotions: [first, second] })
    );
    expect(firstHalf.unitPriceCents).toBe(8_000);
    expect(firstHalf.promotion?.id).toBe(PROMO_ID);
    const secondHalf = okQuote(
      baseQuote({ effectiveAt: at(60 * 60 * 1000), floorPriceCents: null, promotions: [first, second] })
    );
    expect(secondHalf.unitPriceCents).toBe(9_000);
    expect(secondHalf.promotion?.id).toBe(OTHER_PROMO_ID);
  });

  it('ignores overlapping promotions scoped to other SKUs or inactive', () => {
    const onSku = fixedPromo({ id: PROMO_ID, skuIds: [SKU], fixedUnitPriceCents: 8_000 });
    const otherSku = fixedPromo({ id: OTHER_PROMO_ID, skuIds: [OTHER_SKU], fixedUnitPriceCents: 7_000 });
    const inactive = fixedPromo({ id: 'promo-inactive', status: 'inactive', fixedUnitPriceCents: 6_000 });
    const result = okQuote(
      baseQuote({ floorPriceCents: null, promotions: [onSku, otherSku, inactive] })
    );
    expect(result.unitPriceCents).toBe(8_000);
    expect(result.promotion?.id).toBe(PROMO_ID);
  });

  it('resolveActivePromotion returns the active promotion, null, or rejects overlap', () => {
    const active = fixedPromo();
    const inactive = fixedPromo({ id: OTHER_PROMO_ID, status: 'inactive' });
    expect(
      resolveActivePromotion({ skuId: SKU, promotions: [inactive, active], effectiveAt: at(DAY) })?.id
    ).toBe(PROMO_ID);
    expect(
      resolveActivePromotion({ skuId: SKU, promotions: [active], effectiveAt: at(30 * DAY) })
    ).toBeNull();
    expectPricingError(
      () =>
        resolveActivePromotion({
          skuId: SKU,
          promotions: [active, bpsPromo({ id: OTHER_PROMO_ID })],
          effectiveAt: at(DAY),
        }),
      'promotion_overlap'
    );
  });

  it('findPromotionOverlaps reports per-SKU pairs deterministically', () => {
    const first = fixedPromo({
      id: 'promo-a',
      skuIds: [SKU, OTHER_SKU],
      startsAt: T0,
      endsAt: at(3 * DAY),
    });
    const second = bpsPromo({
      id: 'promo-b',
      skuIds: [SKU],
      startsAt: at(DAY),
      endsAt: at(2 * DAY),
    });
    expect(findPromotionOverlaps([second, first])).toEqual([
      { skuId: SKU, firstPromotionId: 'promo-a', secondPromotionId: 'promo-b' },
    ]);
    // Inactive promotions never conflict.
    expect(
      findPromotionOverlaps([first, { ...bpsPromo({ id: 'promo-b' }), status: 'inactive' }])
    ).toEqual([]);
    // Malformed input throws rather than silently passing the preflight.
    expectPricingError(
      () => findPromotionOverlaps([fixedPromo({ skuIds: [] })]),
      'promotion_scope_invalid'
    );
    // Active promotions above the configured policy cap are rejected.
    expectPricingError(
      () => findPromotionOverlaps([bpsPromo({ discountBps: 6_000 })]),
      'promotion_discount_exceeds_policy'
    );
    expect(
      findPromotionOverlaps([bpsPromo({ discountBps: 6_000 })], {
        policy: { promotionMaxDiscountBps: 6_000 },
      })
    ).toEqual([]);
    // Inactive historical promotions are not failed by a lowered cap.
    expect(
      findPromotionOverlaps([bpsPromo({ discountBps: 6_000, status: 'inactive' })])
    ).toEqual([]);
  });
});

// --- 6. Floor price gate ------------------------------------------------------

describe('pricing engine: SKU floor price gate', () => {
  it('allows a price exactly at the floor without an exception', () => {
    const result = okQuote(baseQuote({ floorPriceCents: 9_000, tier: SILVER }));
    expect(result.status).toBe('ok');
    expect(result.unitPriceCents).toBe(9_000);
    expect(result.floorPriceCents).toBe(9_000);
    expect(result.floorRequiredException).toBe(false);
    expect(result.matchedFloorException).toBeNull();
    expect(result.exceptionEvaluations).toEqual([]);
    expect(result.blockers).toEqual([]);
  });

  it('blocks a price one cent below the floor when no exception is supplied', () => {
    const result = blockedQuote(baseQuote({ floorPriceCents: 9_001, tier: SILVER }));
    expect(result.unitPriceCents).toBeNull();
    expect(result.computedUnitPriceCents).toBe(9_000);
    expect(result.floorRequiredException).toBe(true);
    expect(result.matchedExceptionId).toBeNull();
    expect(result.matchedFloorException).toBeNull();
    expect(result.exceptionEvaluations).toEqual([]);
    expect(result.blockers).toHaveLength(1);
    expect(result.blockers[0]).toMatchObject({
      code: 'below_floor_price',
      floorPriceCents: 9_001,
      candidateUnitPriceCents: 9_000,
    });
  });

  it('does not gate when the SKU has no configured floor', () => {
    for (const floorPriceCents of [null, undefined]) {
      const result = okQuote(
        baseQuote({ floorPriceCents, tier: PLATINUM, promotions: [bpsPromo({ discountBps: 5_000, stackWithTier: true })] })
      );
      expect(result.unitPriceCents).toBe(2_500);
      expect(result.floorPriceCents).toBeNull();
      expect(result.floorRequiredException).toBe(false);
      expect(result.blockers).toEqual([]);
    }
  });

  it('rejects invalid floor values and a floor above the base price', () => {
    for (const floorPriceCents of [0, -1, 1.5, Number.NaN, MAX_UNIT_PRICE_CENTS + 1]) {
      expectPricingError(
        () => computeQuote(baseQuote({ floorPriceCents })),
        'invalid_floor_price'
      );
    }
    expectPricingError(
      () => computeQuote(baseQuote({ baseUnitPriceCents: 10_000, floorPriceCents: 10_001 })),
      'floor_exceeds_base_price'
    );
    // A base price equal to the floor is allowed; every discount then needs an exception.
    const baseAtFloor = blockedQuote(
      baseQuote({ baseUnitPriceCents: 10_000, floorPriceCents: 10_000, tier: SILVER })
    );
    expect(baseAtFloor.computedUnitPriceCents).toBe(9_000);
    const noDiscount = okQuote(
      baseQuote({ baseUnitPriceCents: 10_000, floorPriceCents: 10_000 })
    );
    expect(noDiscount.unitPriceCents).toBe(10_000);
  });

  it('validates floor configuration against the base price', () => {
    expect(validateFloorPriceConfig({ floorPriceCents: 9_000, baseUnitPriceCents: 10_000 })).toEqual(
      []
    );
    expect(
      validateFloorPriceConfig({ floorPriceCents: 10_001, baseUnitPriceCents: 10_000 }).map(
        issue => issue.code
      )
    ).toEqual(['floor_exceeds_base_price']);
    expect(validateFloorPriceConfig({ floorPriceCents: 0 }).map(issue => issue.code)).toEqual([
      'invalid_floor_price',
    ]);
    expect(
      validateFloorPriceConfig({ floorPriceCents: 9_000, baseUnitPriceCents: 0 }).map(
        issue => issue.code
      )
    ).toEqual(['invalid_base_price']);
  });
});

// --- 7. Top-administrator floor exceptions -----------------------------------

describe('pricing engine: floor exceptions (scope, deadline, approver, price)', () => {
  // 10000 * (1 - 15%) = 8500; floor 9000 -> below floor by 500.
  function belowFloorInput(overrides: Partial<AutoQuoteInput> = {}): AutoQuoteInput {
    return baseQuote({
      floorPriceCents: 9_000,
      tier: { tierId: TIER_ID, discountBps: 1_500 },
      ...overrides,
    });
  }

  it('accepts a valid min-price exception and records it for audit', () => {
    const exception = floorException({ minUnitPriceCents: 8_500 });
    const result = okQuote(belowFloorInput({ exceptions: [exception] }));
    expect(result.status).toBe('ok');
    expect(result.unitPriceCents).toBe(8_500);
    expect(result.floorRequiredException).toBe(true);
    expect(result.matchedExceptionId).toBe('exc-1');
    expect(result.matchedFloorException).toBe(exception);
    expect(result.blockers).toEqual([]);
    expect(result.exceptionEvaluations).toEqual([
      { exceptionId: 'exc-1', eligible: true, reasons: [] },
    ]);
  });

  it('accepts a min that is lower than the candidate, but rejects one above it', () => {
    expect(
      okQuote(belowFloorInput({ exceptions: [floorException({ minUnitPriceCents: 8_000 })] }))
        .unitPriceCents
    ).toBe(8_500);
    const blocked = blockedQuote(
      belowFloorInput({ exceptions: [floorException({ minUnitPriceCents: 8_501 })] })
    );
    expect(blocked.matchedExceptionId).toBeNull();
    expect(blocked.exceptionEvaluations).toEqual([
      { exceptionId: 'exc-1', eligible: false, reasons: ['below_minimum_price'] },
    ]);
  });

  it('supports an exact allowed-price exception', () => {
    const exact = floorException({ id: 'exc-exact', allowedUnitPriceCents: 8_500, minUnitPriceCents: null });
    expect(okQuote(belowFloorInput({ exceptions: [exact] })).matchedExceptionId).toBe('exc-exact');
    const mismatch = blockedQuote(
      belowFloorInput({
        exceptions: [
          floorException({ id: 'exc-exact', allowedUnitPriceCents: 8_499, minUnitPriceCents: null }),
        ],
      })
    );
    expect(mismatch.exceptionEvaluations).toEqual([
      { exceptionId: 'exc-exact', eligible: false, reasons: ['allowed_price_mismatch'] },
    ]);
  });

  it('requires an exception approved strictly before its window ends, and a finite window', () => {
    const invalid = validateFloorExceptionConfig(
      floorException({ startsAt: T0, endsAt: T0, approvedAt: T0 })
    );
    expect(invalid.map(issue => issue.code)).toContain('exception_window_invalid');

    const noEnd = floorException({ endsAt: undefined as unknown as string });
    expect(validateFloorExceptionConfig(noEnd).map(issue => issue.code)).toContain(
      'exception_window_invalid'
    );

    const approvedAtEnd = floorException({ endsAt: at(DAY), approvedAt: at(DAY) });
    expect(validateFloorExceptionConfig(approvedAtEnd).map(issue => issue.code)).toContain(
      'exception_approved_after_window'
    );
  });

  it('is valid on [max(startsAt, approvedAt), endsAt)', () => {
    const endsAt = at(DAY);
    const exception = floorException({ startsAt: T0, endsAt, approvedAt: T0 });
    // Last valid millisecond.
    const beforeEnd = okQuote(belowFloorInput({ effectiveAt: at(DAY - 1), exceptions: [exception] }));
    expect(beforeEnd.unitPriceCents).toBe(8_500);
    // Exactly endsAt is expired.
    const atEnd = blockedQuote(belowFloorInput({ effectiveAt: endsAt, exceptions: [exception] }));
    expect(atEnd.exceptionEvaluations).toEqual([
      { exceptionId: 'exc-1', eligible: false, reasons: ['expired'] },
    ]);
    // Before startsAt is not yet effective.
    const beforeStart = blockedQuote(
      belowFloorInput({ effectiveAt: at(-1), exceptions: [exception] })
    );
    expect(beforeStart.exceptionEvaluations).toEqual([
      { exceptionId: 'exc-1', eligible: false, reasons: ['not_yet_effective'] },
    ]);
  });

  it('never covers an instant before the approval instant, even if startsAt is earlier', () => {
    const exception = floorException({
      startsAt: at(-2 * DAY),
      approvedAt: at(-1 * DAY),
      endsAt: at(7 * DAY),
      minUnitPriceCents: 8_500,
    });
    const beforeApproval = blockedQuote(
      belowFloorInput({ effectiveAt: at(-DAY - 1), exceptions: [exception] })
    );
    expect(beforeApproval.exceptionEvaluations).toEqual([
      { exceptionId: 'exc-1', eligible: false, reasons: ['not_yet_effective'] },
    ]);
    // At the approval instant it becomes effective.
    const atApproval = okQuote(
      belowFloorInput({ effectiveAt: at(-DAY), exceptions: [exception] })
    );
    expect(atApproval.unitPriceCents).toBe(8_500);
    // Before startsAt (even after approval) it is not effective yet.
    const beforeStart = blockedQuote(
      belowFloorInput({
        effectiveAt: at(-2 * DAY - 1),
        exceptions: [floorException({ startsAt: at(-1 * DAY), approvedAt: at(-2 * DAY) })],
      })
    );
    expect(beforeStart.exceptionEvaluations[0]?.reasons).toEqual(['not_yet_effective']);
  });

  it('rejects cross-SKU exceptions and wildcard scopes', () => {
    const otherSku = floorException({ skuIds: [OTHER_SKU] });
    const blocked = blockedQuote(belowFloorInput({ exceptions: [otherSku] }));
    expect(blocked.exceptionEvaluations).toEqual([
      { exceptionId: 'exc-1', eligible: false, reasons: ['sku_not_in_scope'] },
    ]);
    // An explicit multi-SKU scope is allowed.
    expect(
      okQuote(belowFloorInput({ exceptions: [floorException({ skuIds: [OTHER_SKU, SKU] })] }))
        .matchedExceptionId
    ).toBe('exc-1');
    // Global/wildcard scope is invalid configuration and never matches.
    for (const skuIds of [[], ['*'], ['all']]) {
      expect(
        validateFloorExceptionConfig(floorException({ skuIds })).map(issue => issue.code)
      ).toEqual([skuIds.length === 0 ? 'exception_scope_required' : 'exception_scope_invalid']);
      const blockedWildcard = blockedQuote(
        belowFloorInput({ exceptions: [floorException({ skuIds })] })
      );
      expect(blockedWildcard.exceptionEvaluations[0]).toMatchObject({
        eligible: false,
        reasons: ['invalid_config'],
      });
    }
  });

  it('honours the optional company scope without leaking across companies', () => {
    const scoped = floorException({ companyId: COMPANY });
    expect(okQuote(belowFloorInput({ companyId: COMPANY, exceptions: [scoped] })).status).toBe(
      'ok'
    );
    const otherCompany = blockedQuote(
      belowFloorInput({ companyId: OTHER_COMPANY, exceptions: [scoped] })
    );
    expect(otherCompany.exceptionEvaluations).toEqual([
      { exceptionId: 'exc-1', eligible: false, reasons: ['company_not_in_scope'] },
    ]);
    // Omitting the company on the quote fails closed for a company-bound exception.
    const noCompany = blockedQuote(
      belowFloorInput({ companyId: null, exceptions: [scoped] })
    );
    expect(noCompany.exceptionEvaluations[0]?.reasons).toEqual(['company_not_in_scope']);
    // An unbound exception covers every company.
    expect(
      okQuote(belowFloorInput({ companyId: OTHER_COMPANY, exceptions: [floorException()] }))
        .matchedExceptionId
    ).toBe('exc-1');
  });

  it('requires a top-administrator approver; managers and other roles never match', () => {
    const manager = floorException({ approvedByRole: 'business_admin' });
    expect(validateFloorExceptionConfig(manager).map(issue => issue.code)).toEqual([
      'exception_approver_not_admin',
    ]);
    const blocked = blockedQuote(belowFloorInput({ exceptions: [manager] }));
    expect(blocked.exceptionEvaluations).toEqual([
      { exceptionId: 'exc-1', eligible: false, reasons: ['invalid_config'] },
    ]);
    for (const overrides of [
      { approvedByUserId: '' },
      { approvedByRole: '' },
      { approvedAt: '2026-12-15T00:00:00' as unknown as string },
    ]) {
      expect(validateFloorExceptionConfig(floorException(overrides)).length).toBeGreaterThan(0);
    }
  });

  it('does not match revoked, inactive or expired exceptions', () => {
    const cases: Array<[Partial<FloorException>, string]> = [
      [{ status: 'revoked', revokedAt: at(DAY - 1) }, 'revoked'],
      [{ status: 'revoked' }, 'revoked'],
      [{ status: 'inactive' }, 'inactive'],
      [{ status: 'expired' }, 'expired'],
    ];
    for (const [overrides, reason] of cases) {
      const blocked = blockedQuote(
        belowFloorInput({ exceptions: [floorException(overrides)] })
      );
      expect(blocked.exceptionEvaluations[0]?.reasons).toContain(reason);
    }
    // revokedAt while status is active is inconsistent configuration.
    expect(
      validateFloorExceptionConfig(floorException({ status: 'active', revokedAt: at(DAY) })).map(
        issue => issue.code
      )
    ).toEqual(['exception_status_invalid']);
  });

  it('binds an exception to the tier/promotion policy that produced the price', () => {
    // Tier T1 produced 9000; floor 9500.
    const tierInput = baseQuote({
      floorPriceCents: 9_500,
      tier: { tierId: TIER_ID, discountBps: 1_000 },
    });
    const matchedTier = floorException({ tierId: TIER_ID, minUnitPriceCents: 9_000 });
    expect(okQuote({ ...tierInput, exceptions: [matchedTier] }).matchedExceptionId).toBe('exc-1');
    const wrongTier = blockedQuote({
      ...tierInput,
      exceptions: [floorException({ tierId: OTHER_TIER_ID, minUnitPriceCents: 9_000 })],
    });
    expect(wrongTier.exceptionEvaluations).toEqual([
      { exceptionId: 'exc-1', eligible: false, reasons: ['tier_binding_mismatch'] },
    ]);

    // Non-stacked promo: the tier is NOT applied, so a tier-bound exception fails.
    const nonStackedInput = baseQuote({
      floorPriceCents: 8_500,
      tier: SILVER,
      promotions: [fixedPromo({ fixedUnitPriceCents: 8_000 })],
    });
    const tierBound = blockedQuote({
      ...nonStackedInput,
      exceptions: [floorException({ tierId: TIER_ID, minUnitPriceCents: 8_000 })],
    });
    expect(tierBound.exceptionEvaluations[0]?.reasons).toEqual(['tier_binding_mismatch']);
    // A promotion-bound exception matches the applied promotion.
    expect(
      okQuote({
        ...nonStackedInput,
        exceptions: [
          floorException({ promotionId: PROMO_ID, minUnitPriceCents: 8_000 }),
        ],
      }).matchedExceptionId
    ).toBe('exc-1');
    const wrongPromo = blockedQuote({
      ...nonStackedInput,
      exceptions: [
        floorException({ promotionId: OTHER_PROMO_ID, minUnitPriceCents: 8_000 }),
      ],
    });
    expect(wrongPromo.exceptionEvaluations[0]?.reasons).toEqual(['promotion_binding_mismatch']);

    // Stacked: both policies applied -> both bindings match.
    const stackedInput = baseQuote({
      floorPriceCents: 8_000,
      tier: SILVER,
      promotions: [bpsPromo({ discountBps: 2_000, stackWithTier: true })],
    });
    const stackedOk = okQuote({
      ...stackedInput,
      exceptions: [
        floorException({
          tierId: TIER_ID,
          promotionId: PROMO_ID,
          minUnitPriceCents: 7_200,
        }),
      ],
    });
    expect(stackedOk.unitPriceCents).toBe(7_200);
    expect(stackedOk.matchedExceptionId).toBe('exc-1');
  });

  it('does not let a promotion-bound exception cover a price after the promotion expired', () => {
    // Promo ended; the tier price 9000 is below floor 9500, but the exception
    // is bound to the expired promotion, so it cannot match the tier price.
    const input = baseQuote({
      effectiveAt: at(2 * DAY),
      floorPriceCents: 9_500,
      tier: SILVER,
      promotions: [
        fixedPromo({ startsAt: T0, endsAt: at(DAY), fixedUnitPriceCents: 8_000 }),
      ],
      exceptions: [floorException({ promotionId: PROMO_ID, minUnitPriceCents: 9_000 })],
    });
    const result = blockedQuote(input);
    expect(result.promotion).toBeNull();
    expect(result.priceSource).toBe('tier');
    expect(result.computedUnitPriceCents).toBe(9_000);
    expect(result.exceptionEvaluations).toEqual([
      { exceptionId: 'exc-1', eligible: false, reasons: ['promotion_binding_mismatch'] },
    ]);
  });

  it('lets an unbound exception cover tier-, promotion- and manual-price cases', () => {
    const generic = floorException({ minUnitPriceCents: 8_000 });
    // Tier below floor
    expect(
      okQuote(
        baseQuote({
          floorPriceCents: 9_000,
          tier: { tierId: TIER_ID, discountBps: 1_500 },
          exceptions: [generic],
        })
      ).matchedExceptionId
    ).toBe('exc-1');
    // Promo below floor
    expect(
      okQuote(
        baseQuote({
          floorPriceCents: 8_500,
          promotions: [fixedPromo({ fixedUnitPriceCents: 8_000 })],
          exceptions: [generic],
        })
      ).matchedExceptionId
    ).toBe('exc-1');
    // Manual below floor
    expect(
      assessUnitPrice(baseAssess({ exceptions: [generic] })).matchedExceptionId
    ).toBe('exc-1');
  });

  it('rejects malformed price bounds (none, both, zero/negative/fractional)', () => {
    const cases: Array<[Partial<FloorException>, string]> = [
      [{ allowedUnitPriceCents: null, minUnitPriceCents: null }, 'exception_price_bound_required'],
      [
        { allowedUnitPriceCents: 8_500, minUnitPriceCents: 8_500 },
        'exception_price_bound_ambiguous',
      ],
      [{ allowedUnitPriceCents: 0, minUnitPriceCents: null }, 'exception_price_bound_invalid'],
      [{ allowedUnitPriceCents: null, minUnitPriceCents: -5 }, 'exception_price_bound_invalid'],
      [{ allowedUnitPriceCents: null, minUnitPriceCents: 1.5 }, 'exception_price_bound_invalid'],
    ];
    for (const [overrides, code] of cases) {
      expect(validateFloorExceptionConfig(floorException(overrides)).map(issue => issue.code)).toEqual([
        code,
      ]);
      const blocked = blockedQuote(belowFloorInput({ exceptions: [floorException(overrides)] }));
      expect(blocked.exceptionEvaluations[0]).toEqual({
        exceptionId: 'exc-1',
        eligible: false,
        reasons: ['invalid_config'],
      });
    }
  });

  it('selects deterministically when several exceptions are eligible', () => {
    // Exact allowed price wins over a min-price exception with a tighter window.
    const exact = floorException({
      id: 'exc-exact',
      allowedUnitPriceCents: 8_500,
      minUnitPriceCents: null,
      endsAt: at(5 * DAY),
    });
    const min = floorException({ id: 'exc-min', minUnitPriceCents: 8_000, endsAt: at(2 * DAY) });
    expect(okQuote(belowFloorInput({ exceptions: [min, exact] })).matchedExceptionId).toBe(
      'exc-exact'
    );

    // Among min-price exceptions, the tightest remaining window wins.
    const tight = floorException({ id: 'exc-tight', minUnitPriceCents: 8_000, endsAt: at(2 * DAY) });
    const wide = floorException({ id: 'exc-wide', minUnitPriceCents: 8_000, endsAt: at(4 * DAY) });
    expect(okQuote(belowFloorInput({ exceptions: [wide, tight] })).matchedExceptionId).toBe(
      'exc-tight'
    );

    // Same window: the most recent approval wins.
    const older = floorException({
      id: 'exc-older',
      minUnitPriceCents: 8_000,
      endsAt: at(3 * DAY),
      approvedAt: T0,
    });
    const newer = floorException({
      id: 'exc-newer',
      minUnitPriceCents: 8_000,
      endsAt: at(3 * DAY),
      approvedAt: at(60 * 60 * 1000),
    });
    expect(okQuote(belowFloorInput({ exceptions: [older, newer] })).matchedExceptionId).toBe(
      'exc-newer'
    );

    // Fully tied: lexicographically smallest id, independent of input order.
    const a = floorException({ id: 'exc-a', minUnitPriceCents: 8_000 });
    const b = floorException({ id: 'exc-b', minUnitPriceCents: 8_000 });
    expect(okQuote(belowFloorInput({ exceptions: [b, a] })).matchedExceptionId).toBe('exc-a');
    expect(okQuote(belowFloorInput({ exceptions: [a, b] })).matchedExceptionId).toBe('exc-a');
  });

  it('fails closed on a malformed exception but still accepts a valid sibling', () => {
    const bad = floorException({ id: 'exc-bad', approvedByRole: 'business_admin' });
    const good = floorException({ id: 'exc-good', minUnitPriceCents: 8_500 });
    const result = okQuote(belowFloorInput({ exceptions: [bad, good] }));
    expect(result.matchedExceptionId).toBe('exc-good');
    // Evaluations are sorted by exception id, independent of input order.
    expect(result.exceptionEvaluations).toEqual([
      { exceptionId: 'exc-bad', eligible: false, reasons: ['invalid_config'] },
      { exceptionId: 'exc-good', eligible: true, reasons: [] },
    ]);
    const reversed = okQuote(belowFloorInput({ exceptions: [good, bad] }));
    expect(reversed.exceptionEvaluations).toEqual(result.exceptionEvaluations);
    expect(reversed.matchedExceptionId).toBe('exc-good');
  });

  it('rejects a non-array exceptions argument', () => {
    expectPricingError(
      () =>
        computeQuote(
          belowFloorInput({ exceptions: 'nope' as unknown as FloorException[] })
        ),
      'invalid_exceptions'
    );
  });

  it('validates exception configuration against the current floor', () => {
    expect(
      validateFloorExceptionConfig(floorException({ minUnitPriceCents: 8_500 }), {
        floorPriceCents: 9_000,
      })
    ).toEqual([]);
    expect(
      validateFloorExceptionConfig(floorException({ minUnitPriceCents: 9_000 }), {
        floorPriceCents: 9_000,
      }).map(issue => issue.code)
    ).toEqual(['exception_not_below_floor']);
    expect(
      validateFloorExceptionConfig(
        floorException({ allowedUnitPriceCents: 9_100, minUnitPriceCents: null }),
        { floorPriceCents: 9_000 }
      ).map(issue => issue.code)
    ).toEqual(['exception_not_below_floor']);
    expect(
      validateFloorExceptionConfig(floorException({ minUnitPriceCents: 1 }), {
        floorPriceCents: 0,
      }).map(issue => issue.code)
    ).toEqual(['invalid_floor_price']);
  });
});

// --- 8. Manual / agreed price assessment and confirmation revalidation ------

describe('pricing engine: agreed/manual price assessment and confirmation revalidation', () => {
  it('accepts a manual price at or above the floor without an exception', () => {
    const ok = assessUnitPrice(baseAssess({ unitPriceCents: 9_000 }));
    expect(ok).toMatchObject({
      status: 'ok',
      unitPriceCents: 9_000,
      floorPriceCents: 9_000,
      belowFloor: false,
      priceSource: 'manual',
      tierId: null,
      promotionId: null,
      matchedExceptionId: null,
      blockers: [],
      exceptionEvaluations: [],
    });
    const above = assessUnitPrice(baseAssess({ unitPriceCents: 9_500 }));
    expect(above.status).toBe('ok');
    expect(above.belowFloor).toBe(false);
  });

  it('blocks a below-floor manual price unless an unbound exception covers it', () => {
    const blocked = assessUnitPrice(baseAssess({ unitPriceCents: 8_500 }));
    expect(blocked.status).toBe('blocked');
    expect(blocked.belowFloor).toBe(true);
    expect(blocked.matchedExceptionId).toBeNull();
    expect(blocked.blockers).toEqual([
      {
        code: 'below_floor_price',
        message: expect.any(String),
        floorPriceCents: 9_000,
        candidateUnitPriceCents: 8_500,
      },
    ]);

    const covered = assessUnitPrice(
      baseAssess({ unitPriceCents: 8_500, exceptions: [floorException({ minUnitPriceCents: 8_500 })] })
    );
    expect(covered.status).toBe('ok');
    expect(covered.belowFloor).toBe(true);
    expect(covered.matchedExceptionId).toBe('exc-1');
    expect(covered.matchedFloorException?.id).toBe('exc-1');
  });

  it('does not let a policy-bound exception authorise a manual override', () => {
    const promotionBound = assessUnitPrice(
      baseAssess({
        unitPriceCents: 8_500,
        exceptions: [floorException({ promotionId: PROMO_ID, minUnitPriceCents: 8_500 })],
      })
    );
    expect(promotionBound.status).toBe('blocked');
    expect(promotionBound.exceptionEvaluations).toEqual([
      { exceptionId: 'exc-1', eligible: false, reasons: ['promotion_binding_mismatch'] },
    ]);

    const tierBound = assessUnitPrice(
      baseAssess({
        unitPriceCents: 8_500,
        exceptions: [floorException({ tierId: TIER_ID, minUnitPriceCents: 8_500 })],
      })
    );
    expect(tierBound.status).toBe('blocked');
    expect(tierBound.exceptionEvaluations[0]?.reasons).toEqual(['tier_binding_mismatch']);
  });

  it('enforces a consistent price-source policy context', () => {
    // Valid contexts do not throw.
    expect(
      assessUnitPrice(
        baseAssess({ unitPriceCents: 9_000, priceSource: 'base', tierId: null, promotionId: null })
      ).status
    ).toBe('ok');
    expect(
      assessUnitPrice(
        baseAssess({ unitPriceCents: 9_000, priceSource: 'tier', tierId: TIER_ID, promotionId: null })
      ).status
    ).toBe('ok');
    expect(
      assessUnitPrice(
        baseAssess({
          unitPriceCents: 9_000,
          priceSource: 'promotion',
          tierId: null,
          promotionId: PROMO_ID,
        })
      ).status
    ).toBe('ok');
    expect(
      assessUnitPrice(
        baseAssess({
          unitPriceCents: 9_000,
          priceSource: 'promotion_stacked',
          tierId: TIER_ID,
          promotionId: PROMO_ID,
        })
      ).status
    ).toBe('ok');

    const invalidContexts: Array<Partial<AssessUnitPriceInput>> = [
      { priceSource: 'manual', tierId: TIER_ID },
      { priceSource: 'manual', promotionId: PROMO_ID },
      { priceSource: 'base', promotionId: PROMO_ID },
      { priceSource: 'tier', tierId: null },
      { priceSource: 'tier', tierId: TIER_ID, promotionId: PROMO_ID },
      { priceSource: 'promotion', promotionId: null },
      { priceSource: 'promotion', tierId: TIER_ID, promotionId: PROMO_ID },
      { priceSource: 'promotion_stacked', tierId: TIER_ID, promotionId: null },
      { priceSource: 'promotion_stacked', tierId: null, promotionId: PROMO_ID },
      { priceSource: 'bogus' as unknown as AssessUnitPriceInput['priceSource'] },
      { priceSource: 'tier', tierId: '' },
    ];
    for (const overrides of invalidContexts) {
      expectPricingError(() => assessUnitPrice(baseAssess(overrides)), 'invalid_policy_context');
    }
  });

  it('validates assessment inputs', () => {
    for (const unitPriceCents of [0, -1, 1.5, Number.NaN, MAX_UNIT_PRICE_CENTS + 1]) {
      expectPricingError(
        () => assessUnitPrice(baseAssess({ unitPriceCents })),
        'invalid_unit_price'
      );
    }
    expectPricingError(
      () => assessUnitPrice(baseAssess({ floorPriceCents: 0 })),
      'invalid_floor_price'
    );
    expectPricingError(() => assessUnitPrice(baseAssess({ skuId: '' })), 'invalid_sku_id');
    expectPricingError(
      () => assessUnitPrice(baseAssess({ effectiveAt: '2026-12-15T00:00:00' })),
      'invalid_effective_at'
    );
    expectPricingError(
      () => assessUnitPrice(baseAssess({ companyId: '' })),
      'invalid_company_id'
    );
    expectPricingError(
      () =>
        assessUnitPrice(
          baseAssess({ exceptions: 'nope' as unknown as FloorException[] })
        ),
      'invalid_exceptions'
    );
  });

  it('R04-Q09: an expired promotion does not rewrite the submitted reference price', () => {
    const promo = bpsPromo({ discountBps: 5_000, startsAt: T0, endsAt: at(DAY) });
    const exception = floorException({
      id: 'exc-promo',
      promotionId: PROMO_ID,
      minUnitPriceCents: 5_000,
      startsAt: T0,
      endsAt: at(10 * DAY),
      approvedAt: T0,
    });
    // Submission during the promotion: 10000 * 50% = 5000, below floor 9000;
    // the promotion-bound exception covers it.
    const submitted = okQuote(
      baseQuote({
        effectiveAt: at(60 * 60 * 1000),
        floorPriceCents: 9_000,
        tier: SILVER,
        promotions: [promo],
        exceptions: [exception],
      })
    );
    expect(submitted.unitPriceCents).toBe(5_000);
    expect(submitted.priceSource).toBe('promotion');
    expect(submitted.matchedExceptionId).toBe('exc-promo');
    expect(submitted.promotion?.id).toBe(PROMO_ID);

    // Confirmation after the promotion expired: the current automatic price
    // would be 9000, but the submitted reference 5000 is preserved and is
    // revalidated against the current floor + exception validity.
    const confirmationAt = at(3 * DAY);
    const currentAuto = okQuote(
      baseQuote({
        effectiveAt: confirmationAt,
        floorPriceCents: 9_000,
        tier: SILVER,
        promotions: [promo],
        exceptions: [exception],
      })
    );
    expect(currentAuto.unitPriceCents).toBe(9_000);
    expect(currentAuto.priceSource).toBe('tier');
    expect(currentAuto.promotion).toBeNull();

    const revalidated = assessUnitPrice({
      skuId: SKU,
      companyId: COMPANY,
      unitPriceCents: 5_000,
      floorPriceCents: 9_000,
      effectiveAt: confirmationAt,
      priceSource: 'promotion',
      tierId: null,
      promotionId: PROMO_ID,
      exceptions: [exception],
    });
    expect(revalidated.status).toBe('ok');
    expect(revalidated.unitPriceCents).toBe(5_000);
    expect(revalidated.belowFloor).toBe(true);
    expect(revalidated.matchedExceptionId).toBe('exc-promo');
    expect(revalidated.matchedFloorException?.id).toBe('exc-promo');
  });

  it('R09-Q05: confirmation revalidation blocks when the covering exception has expired', () => {
    const exception = floorException({
      id: 'exc-promo',
      promotionId: PROMO_ID,
      minUnitPriceCents: 5_000,
      startsAt: T0,
      endsAt: at(2 * DAY),
      approvedAt: T0,
    });
    const revalidated = assessUnitPrice({
      skuId: SKU,
      companyId: COMPANY,
      unitPriceCents: 5_000,
      floorPriceCents: 9_000,
      effectiveAt: at(3 * DAY),
      priceSource: 'promotion',
      tierId: null,
      promotionId: PROMO_ID,
      exceptions: [exception],
    });
    expect(revalidated.status).toBe('blocked');
    expect(revalidated.matchedExceptionId).toBeNull();
    expect(revalidated.exceptionEvaluations).toEqual([
      { exceptionId: 'exc-promo', eligible: false, reasons: ['expired'] },
    ]);
    expect(revalidated.blockers[0]).toMatchObject({
      code: 'below_floor_price',
      floorPriceCents: 9_000,
      candidateUnitPriceCents: 5_000,
    });
  });

  it('R09-Q05: a floor increase after submission is caught at confirmation', () => {
    // Base 10000, tier 10% -> 9000. Floor at submission 8500: fine.
    const tierPrice = 9_000;
    const atSubmission = okQuote(
      baseQuote({
        effectiveAt: T0,
        floorPriceCents: 8_500,
        tier: SILVER,
      })
    );
    expect(atSubmission.unitPriceCents).toBe(tierPrice);
    expect(atSubmission.floorRequiredException).toBe(false);

    // Floor raised to 9001 before confirmation: 9000 is now below floor.
    const blocked = assessUnitPrice({
      skuId: SKU,
      companyId: COMPANY,
      unitPriceCents: tierPrice,
      floorPriceCents: 9_001,
      effectiveAt: at(2 * DAY),
      priceSource: 'tier',
      tierId: TIER_ID,
      promotionId: null,
      exceptions: [],
    });
    expect(blocked.status).toBe('blocked');
    expect(blocked.belowFloor).toBe(true);

    // A valid exception bound to the applied tier clears it.
    const cleared = assessUnitPrice({
      skuId: SKU,
      companyId: COMPANY,
      unitPriceCents: tierPrice,
      floorPriceCents: 9_001,
      effectiveAt: at(2 * DAY),
      priceSource: 'tier',
      tierId: TIER_ID,
      promotionId: null,
      exceptions: [
        floorException({ id: 'exc-tier', tierId: TIER_ID, minUnitPriceCents: 9_000 }),
      ],
    });
    expect(cleared.status).toBe('ok');
    expect(cleared.matchedExceptionId).toBe('exc-tier');

    // An exception bound to a different tier does not clear it.
    const wrongTier = assessUnitPrice({
      skuId: SKU,
      companyId: COMPANY,
      unitPriceCents: tierPrice,
      floorPriceCents: 9_001,
      effectiveAt: at(2 * DAY),
      priceSource: 'tier',
      tierId: TIER_ID,
      promotionId: null,
      exceptions: [
        floorException({ id: 'exc-other-tier', tierId: OTHER_TIER_ID, minUnitPriceCents: 9_000 }),
      ],
    });
    expect(wrongTier.status).toBe('blocked');
    expect(wrongTier.exceptionEvaluations[0]?.reasons).toEqual(['tier_binding_mismatch']);
  });

  it('R04-Q09: an expired promotion above the floor needs no exception and keeps the reference', () => {
    // Base 10000, floor 4000, promo 50% -> 5000 at submission; afterwards the
    // tier price 9000 applies automatically, but the agreed 5000 is still valid.
    const promo = bpsPromo({ discountBps: 5_000, startsAt: T0, endsAt: at(DAY) });
    const submitted = okQuote(
      baseQuote({
        effectiveAt: at(60 * 60 * 1000),
        floorPriceCents: 4_000,
        tier: SILVER,
        promotions: [promo],
      })
    );
    expect(submitted.unitPriceCents).toBe(5_000);
    expect(submitted.priceSource).toBe('promotion');
    const revalidated = assessUnitPrice({
      skuId: SKU,
      companyId: COMPANY,
      unitPriceCents: 5_000,
      floorPriceCents: 4_000,
      effectiveAt: at(3 * DAY),
      priceSource: 'promotion',
      tierId: null,
      promotionId: PROMO_ID,
      exceptions: [],
    });
    expect(revalidated.status).toBe('ok');
    expect(revalidated.belowFloor).toBe(false);
    expect(revalidated.matchedExceptionId).toBeNull();
  });

  it('assesses a stacked agreed price against both policy bindings', () => {
    const stacked = okQuote(
      baseQuote({
        effectiveAt: at(60 * 60 * 1000),
        floorPriceCents: 7_500,
        tier: SILVER,
        promotions: [bpsPromo({ discountBps: 2_000, stackWithTier: true })],
        exceptions: [
          floorException({
            id: 'exc-stacked',
            tierId: TIER_ID,
            promotionId: PROMO_ID,
            minUnitPriceCents: 7_200,
            endsAt: at(10 * DAY),
          }),
        ],
      })
    );
    expect(stacked.unitPriceCents).toBe(7_200);
    expect(stacked.priceSource).toBe('promotion_stacked');

    const revalidated = assessUnitPrice({
      skuId: SKU,
      companyId: COMPANY,
      unitPriceCents: 7_200,
      floorPriceCents: 7_500,
      effectiveAt: at(4 * DAY),
      priceSource: 'promotion_stacked',
      tierId: TIER_ID,
      promotionId: PROMO_ID,
      exceptions: [
        floorException({
          id: 'exc-stacked',
          tierId: TIER_ID,
          promotionId: PROMO_ID,
          minUnitPriceCents: 7_200,
          endsAt: at(10 * DAY),
        }),
      ],
    });
    expect(revalidated.status).toBe('ok');
    expect(revalidated.matchedExceptionId).toBe('exc-stacked');
  });
});

// --- 9. Input safety, determinism and snapshot mapping -----------------------

describe('pricing engine: input safety, determinism and snapshot mapping', () => {
  it('rejects invalid base prices and identifiers', () => {
    for (const baseUnitPriceCents of [0, -1, 1.5, Number.NaN, MAX_UNIT_PRICE_CENTS + 1]) {
      expectPricingError(
        () => computeQuote(baseQuote({ baseUnitPriceCents })),
        'invalid_base_price'
      );
    }
    expectPricingError(
      () => computeQuote(baseQuote({ baseUnitPriceCents: '10000' as unknown as number })),
      'invalid_base_price'
    );
    expectPricingError(() => computeQuote(baseQuote({ skuId: '' })), 'invalid_sku_id');
    expectPricingError(() => computeQuote(baseQuote({ skuId: 123 as unknown as string })), 'invalid_sku_id');
    expectPricingError(
      () => computeQuote(baseQuote({ companyId: '' })),
      'invalid_company_id'
    );
    expectPricingError(
      () => computeQuote(baseQuote({ companyId: 42 as unknown as string })),
      'invalid_company_id'
    );
  });

  it('rejects ambiguous or non-existent instants instead of using server-local time', () => {
    for (const effectiveAt of [
      '2026-12-15T00:00:00', // missing offset
      '2026-12-15',
      'not-a-date',
      '2026-02-30T00:00:00Z', // 30 February does not exist
      new Date('invalid'),
      123 as unknown as string,
    ]) {
      expectPricingError(
        () => computeQuote(baseQuote({ effectiveAt })),
        'invalid_effective_at'
      );
    }
    // Date objects and explicit offsets are accepted.
    const fromDate = okQuote(baseQuote({ effectiveAt: new Date(T0_MS) }));
    const fromString = okQuote(baseQuote({ effectiveAt: '2026-12-15T08:00:00+08:00' }));
    expect(fromDate).toEqual(fromString);
    expect(fromDate.evaluatedAt).toBe(T0);
    // Sub-millisecond digits are truncated to millisecond precision.
    const fractional = okQuote(
      baseQuote({ effectiveAt: '2026-12-15T00:00:00.123456Z' })
    );
    expect(fractional.evaluatedAt).toBe('2026-12-15T00:00:00.123Z');
  });

  it('is deterministic and independent of exception input order', () => {
    const input = baseQuote({
      floorPriceCents: 9_000,
      tier: { tierId: TIER_ID, discountBps: 1_500 },
      exceptions: [
        floorException({ id: 'exc-b', minUnitPriceCents: 8_500 }),
        floorException({ id: 'exc-a', minUnitPriceCents: 8_200, endsAt: at(3 * DAY) }),
      ],
    });
    const first = computeQuote(input);
    const second = computeQuote({ ...input });
    expect(first).toEqual(second);
    const reversed = computeQuote({
      ...input,
      exceptions: [...(input.exceptions ?? [])].reverse(),
    });
    expect(reversed).toEqual(first);
    // exc-a has the tighter remaining window (3 days vs 7 days), so it wins
    // regardless of input order.
    expect(reversed.matchedExceptionId).toBe('exc-a');
  });

  it('exposes stable engine metadata for snapshots', () => {
    expect(PRICING_ENGINE_VERSION.length).toBeGreaterThan(0);
    expect(PRICING_ENGINE_VERSION.length).toBeLessThanOrEqual(32);
    expect(PRICING_ROUNDING_MODE).toBe('HALF_UP');
    expect(DEFAULT_PRICING_POLICY).toEqual({
      tierMaxDiscountBps: 5_000,
      promotionMaxDiscountBps: 5_000,
      roundingMode: 'HALF_UP',
    });
    expect(SNAPSHOT_PRICE_SOURCE).toEqual({
      base: 'base_price',
      tier: 'tier_discount',
      promotion: 'promotion',
      promotion_stacked: 'tier_promotion',
      manual: 'manual_override',
    });
    // Price bounds stay aligned with the existing order pricing validation.
    expect(MAX_UNIT_PRICE_CENTS).toBe(MAX_PRICE_CENTS);
  });

  it('maps each price source to the 011 snapshot vocabulary', () => {
    const cases: Array<[AutoQuoteInput, AutoQuoteResult['priceSource']]> = [
      [baseQuote({ floorPriceCents: null }), 'base'],
      [baseQuote({ floorPriceCents: null, tier: SILVER }), 'tier'],
      [baseQuote({ floorPriceCents: null, promotions: [fixedPromo()] }), 'promotion'],
      [
        baseQuote({
          floorPriceCents: null,
          tier: SILVER,
          promotions: [bpsPromo({ stackWithTier: true })],
        }),
        'promotion_stacked',
      ],
    ];
    for (const [input, expectedSource] of cases) {
      const result = computeQuote(input);
      expect(result.priceSource).toBe(expectedSource);
      expect(SNAPSHOT_PRICE_SOURCE[result.priceSource]).toBe(
        {
          base: 'base_price',
          tier: 'tier_discount',
          promotion: 'promotion',
          promotion_stacked: 'tier_promotion',
        }[expectedSource]
      );
    }
  });

  it('carries snapshot-relevant breakdown fields on both ok and blocked results', () => {
    const result = blockedQuote(
      baseQuote({
        floorPriceCents: 9_500,
        tier: { tierId: TIER_ID, discountBps: 1_500 },
        promotions: [],
      })
    );
    expect(result).toMatchObject({
      status: 'blocked',
      unitPriceCents: null,
      computedUnitPriceCents: 8_500,
      baseUnitPriceCents: 10_000,
      floorPriceCents: 9_500,
      tierUnitPriceCents: 8_500,
      tier: { tierId: TIER_ID, discountBps: 1_500 },
      priceSource: 'tier',
      discountCents: 1_500,
      discountBps: 1_500,
      floorRequiredException: true,
      matchedExceptionId: null,
      matchedFloorException: null,
    });
    expect(result.exceptionEvaluations).toEqual([]);
    expect(result.blockers).toHaveLength(1);
  });
});
