import { HttpError } from '../http/errors.js';

/**
 * AOKING Direct V1.0 unified pricing engine (P12–P15).
 *
 * Pure functions only: no database, network, clock or random reads. Callers
 * must pass the effective instant explicitly (UTC instants from the DB clock in
 * production paths) so pricing is deterministic and reproducible in tests,
 * previews, submission snapshots and confirmation revalidation.
 *
 * Money is always an integer number of USD cents. Percentages are integer
 * basis points (1 bps = 0.01%, 10,000 bps = 100%). Floats are never used for
 * money. The full derivation, the mapping to migration 011 tables and the
 * open LEGACY-VERIFY items are documented in docs/v1/PRICING_ENGINE.md.
 *
 * Price path (R04 / R09-Q05):
 *   base wholesale price
 *   -> tier discount (integer bps, capped by policy; default 50%)
 *   -> limited-time promotion (fixed unit price or discount bps, converted to
 *      a unit price; default is NOT stacked with the tier; a promotion with
 *      `stackWithTier: true` stacks on top of the tier, and the combined
 *      discount may then exceed 50%)
 *   -> SKU floor price gate (below floor is blocked unless a bounded,
 *      top-administrator floor exception covers the SKU/company, policy, price
 *      and instant)
 *   -> manual agreed unit price (assessed against the same floor gate; an
 *      exact below-floor manual price is authorised by the P15 admin approval
 *      flow rather than by an automatic pricing exception)
 */

// --- Constants ---------------------------------------------------------------

export type Cents = number;
export type BasisPoints = number;
/** A UTC instant. Strings must carry an explicit `Z` or `±HH:MM` offset. */
export type Instant = Date | string;

export const PRICING_ENGINE_VERSION = 'pricing-engine-v1';
export const PRICING_ROUNDING_MODE = 'HALF_UP' as const;
export type RoundingMode = typeof PRICING_ROUNDING_MODE;
export const BPS_DENOMINATOR = 10_000;
export const MIN_UNIT_PRICE_CENTS = 1;
/** Matches the 004/005/007/011 `unit_price_cents` bounds and MAX_PRICE_CENTS. */
export const MAX_UNIT_PRICE_CENTS = 100_000_000;

/**
 * Configurable pricing policy. Migration 011 stores the 50% caps as
 * LEGACY-VERIFY policy (014 `threshold_settings`: `PRICING/tier_max_discount_bp`
 * and `PRICING/promotion_max_discount_bp`, both seeded to 5000) instead of
 * hard-coding them in the schema; `roundingMode` is fixed to HALF_UP.
 *
 * - `tierMaxDiscountBps`: maximum customer-tier discount (0..10000).
 * - `promotionMaxDiscountBps`: maximum percentage-promotion discount
 *   (0..10000). Fixed-unit-price promotions are bounded by base price and the
 *   floor gate instead of this basis-point cap.
 * - `roundingMode`: only `HALF_UP` is implemented.
 */
export interface PricingPolicy {
  tierMaxDiscountBps: BasisPoints;
  promotionMaxDiscountBps: BasisPoints;
  roundingMode: RoundingMode;
}

export type PricingPolicyInput = Partial<PricingPolicy>;

export const DEFAULT_PRICING_POLICY: Readonly<PricingPolicy> = Object.freeze({
  tierMaxDiscountBps: 5_000,
  promotionMaxDiscountBps: 5_000,
  roundingMode: PRICING_ROUNDING_MODE,
});

// --- Errors ------------------------------------------------------------------

export type PricingErrorCode =
  | 'invalid_request'
  | 'invalid_sku_id'
  | 'invalid_company_id'
  | 'invalid_effective_at'
  | 'invalid_pricing_policy'
  | 'invalid_base_price'
  | 'invalid_unit_price'
  | 'invalid_floor_price'
  | 'floor_exceeds_base_price'
  | 'invalid_tier'
  | 'tier_discount_exceeds_policy'
  | 'promotion_invalid'
  | 'promotion_scope_invalid'
  | 'promotion_window_invalid'
  | 'promotion_price_invalid'
  | 'promotion_above_base_price'
  | 'promotion_discount_exceeds_policy'
  | 'promotion_overlap'
  | 'price_not_positive'
  | 'amount_overflow'
  | 'invalid_policy_context'
  | 'invalid_exceptions'
  | 'exception_invalid'
  | 'exception_id_required'
  | 'exception_status_invalid'
  | 'exception_scope_required'
  | 'exception_scope_invalid'
  | 'exception_price_bound_required'
  | 'exception_price_bound_ambiguous'
  | 'exception_price_bound_invalid'
  | 'exception_window_invalid'
  | 'exception_approver_required'
  | 'exception_approver_not_admin'
  | 'exception_approved_at_invalid'
  | 'exception_approved_after_window'
  | 'exception_not_below_floor';

/**
 * Domain error raised for invalid pricing input or configuration. It extends
 * HttpError so the existing API error handler maps it to a controlled 422
 * response with a stable `code`; it is never used for a floor-price business
 * block (that is returned as a structured `blocked` result instead).
 */
export class PricingError extends HttpError {
  declare readonly code: PricingErrorCode;

  constructor(code: PricingErrorCode, message: string, details?: Record<string, unknown>) {
    super(422, code, message, undefined, details);
  }
}

export interface PricingValidationIssue {
  code: PricingErrorCode;
  message: string;
  field?: string;
}

function throwIssue(issue: PricingValidationIssue, context?: Record<string, unknown>): never {
  throw new PricingError(issue.code, issue.message, {
    ...(issue.field ? { field: issue.field } : {}),
    ...(context ?? {}),
  });
}

/**
 * Maps the engine's `priceSource` vocabulary to migration 011's
 * `price_source` CHECK values (`order_pricing_snapshot_lines`,
 * `order_plan_lines`, `order_final_lines`, `order_items`). Keeping the mapping
 * in one exported constant prevents snapshot/approval writes from drifting.
 */
export const SNAPSHOT_PRICE_SOURCE = {
  base: 'base_price',
  tier: 'tier_discount',
  promotion: 'promotion',
  promotion_stacked: 'tier_promotion',
  manual: 'manual_override',
} as const;

export type SnapshotPriceSource = (typeof SNAPSHOT_PRICE_SOURCE)[PriceSource];

// --- Scalars, instants and exact rounding ------------------------------------

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function isIntegerInRange(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
}

function requireNonEmptyString(
  value: unknown,
  code: PricingErrorCode,
  field: string,
  message: string
): string {
  if (typeof value !== 'string') throw new PricingError(code, message, { field });
  const trimmed = value.trim();
  if (!trimmed) throw new PricingError(code, message, { field });
  return trimmed;
}

function optionalScopeId(value: unknown, code: PricingErrorCode, field: string): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || !value.trim()) {
    throw new PricingError(code, `${field} must be a non-empty string or null.`, { field });
  }
  return value.trim();
}

function requirePositivePrice(
  value: unknown,
  code: PricingErrorCode,
  field: string,
  label: string
): number {
  if (!isIntegerInRange(value, MIN_UNIT_PRICE_CENTS, MAX_UNIT_PRICE_CENTS)) {
    throw new PricingError(
      code,
      `${label} must be a positive whole number of USD cents no greater than ${MAX_UNIT_PRICE_CENTS}.`,
      { field }
    );
  }
  return value;
}

const INSTANT_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|([+-])(\d{2}):(\d{2}))$/;

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/**
 * Parses an explicit UTC instant. Bare local datetimes (no offset) and
 * non-existent calendar dates (for example 2026-02-30) are rejected instead of
 * being silently normalised, so promotion/exception boundaries cannot drift
 * with the server time zone. Sub-millisecond digits are truncated to
 * millisecond precision (the precision stored by PostgreSQL timestamptz).
 */
function tryInstantMs(value: unknown): number | null {
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value !== 'string') return null;
  const match = INSTANT_PATTERN.exec(value.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = match[6] === undefined ? 0 : Number(match[6]);
  const fraction = match[7] ?? '';
  const millis = fraction ? Number(fraction.padEnd(3, '0').slice(0, 3)) : 0;
  if (year < 1970 || year > 9999) return null;
  if (month < 1 || month > 12) return null;
  if (day < 1 || day > daysInMonth(year, month)) return null;
  if (hour > 23 || minute > 59 || second > 59) return null;
  const utcMs = Date.UTC(year, month - 1, day, hour, minute, second, millis);
  if (!Number.isFinite(utcMs)) return null;
  let offsetMinutes = 0;
  if (match[8] !== 'Z') {
    const sign = match[9] === '-' ? -1 : 1;
    const offsetHour = Number(match[10]);
    const offsetMinute = Number(match[11]);
    if (offsetHour > 14 || offsetMinute > 59) return null;
    offsetMinutes = sign * (offsetHour * 60 + offsetMinute);
  }
  const ms = utcMs - offsetMinutes * 60_000;
  return Number.isFinite(ms) ? ms : null;
}

function instantIso(ms: number): string {
  return new Date(ms).toISOString();
}

function requireEffectiveAt(value: unknown): number {
  const ms = tryInstantMs(value);
  if (ms === null) {
    throw new PricingError(
      'invalid_effective_at',
      'effectiveAt must be a valid ISO-8601 instant with an explicit Z or ±HH:MM offset (or a valid Date).',
      { field: 'effectiveAt' }
    );
  }
  return ms;
}

/**
 * Exact half-up rounding of a non-negative rational numerator/denominator.
 * Ties (exactly .5 of a cent) round up. BigInt is used because a stacked
 * derivation multiplies base cents (up to 1e8) by two four-digit factors and
 * can exceed Number.MAX_SAFE_INTEGER before division.
 */
function roundHalfUpRatio(numerator: bigint, denominator: bigint): bigint {
  return (numerator * 2n + denominator) / (denominator * 2n);
}

function toPositiveSafePrice(raw: bigint, context: Record<string, unknown>): number {
  if (raw <= 0n) {
    throw new PricingError(
      'price_not_positive',
      'The computed unit price is not a positive number of USD cents.',
      context
    );
  }
  if (raw > BigInt(MAX_UNIT_PRICE_CENTS)) {
    throw new PricingError(
      'amount_overflow',
      `The computed unit price exceeds the supported maximum of ${MAX_UNIT_PRICE_CENTS} cents.`,
      context
    );
  }
  return Number(raw);
}

// --- Policy ------------------------------------------------------------------

function normalizePolicy(input: PricingPolicyInput | undefined | null): PricingPolicy {
  if (input === undefined || input === null) return { ...DEFAULT_PRICING_POLICY };
  if (typeof input !== 'object') {
    throw new PricingError('invalid_pricing_policy', 'Pricing policy must be an object.');
  }
  const tierMax = input.tierMaxDiscountBps ?? DEFAULT_PRICING_POLICY.tierMaxDiscountBps;
  const promotionMax =
    input.promotionMaxDiscountBps ?? DEFAULT_PRICING_POLICY.promotionMaxDiscountBps;
  const roundingMode = input.roundingMode ?? DEFAULT_PRICING_POLICY.roundingMode;
  if (!isIntegerInRange(tierMax, 0, BPS_DENOMINATOR)) {
    throw new PricingError(
      'invalid_pricing_policy',
      `policy.tierMaxDiscountBps must be a whole number from 0 to ${BPS_DENOMINATOR}.`,
      { field: 'policy.tierMaxDiscountBps' }
    );
  }
  if (!isIntegerInRange(promotionMax, 0, BPS_DENOMINATOR)) {
    throw new PricingError(
      'invalid_pricing_policy',
      `policy.promotionMaxDiscountBps must be a whole number from 0 to ${BPS_DENOMINATOR}.`,
      { field: 'policy.promotionMaxDiscountBps' }
    );
  }
  if (roundingMode !== PRICING_ROUNDING_MODE) {
    throw new PricingError(
      'invalid_pricing_policy',
      `Only roundingMode '${PRICING_ROUNDING_MODE}' is implemented.`,
      { field: 'policy.roundingMode' }
    );
  }
  return { tierMaxDiscountBps: tierMax, promotionMaxDiscountBps: promotionMax, roundingMode };
}

// --- Tiers -------------------------------------------------------------------

export interface TierDiscount {
  tierId: string;
  /** Customer tier discount on the base wholesale price, in basis points (0..policy cap). */
  discountBps: BasisPoints;
}

interface ParsedTier {
  tierId: string;
  discountBps: BasisPoints;
}

function inspectTier(
  tier: unknown,
  policy: PricingPolicy
): { issues: PricingValidationIssue[]; parsed: ParsedTier | null } {
  if (!tier || typeof tier !== 'object') {
    return {
      issues: [{ code: 'invalid_tier', message: 'Tier must be an object with tierId and discountBps.' }],
      parsed: null,
    };
  }
  const raw = tier as Record<string, unknown>;
  const issues: PricingValidationIssue[] = [];
  const tierId = typeof raw.tierId === 'string' ? raw.tierId.trim() : '';
  if (!tierId) {
    issues.push({
      code: 'invalid_tier',
      field: 'tierId',
      message: 'Tier discount tierId must be a non-empty string.',
    });
  }
  const bps = raw.discountBps;
  if (typeof bps !== 'number' || !Number.isInteger(bps) || bps < 0 || bps > BPS_DENOMINATOR) {
    issues.push({
      code: 'invalid_tier',
      field: 'discountBps',
      message: `Tier discountBps must be a whole number of basis points from 0 to ${BPS_DENOMINATOR}.`,
    });
  } else if (bps > policy.tierMaxDiscountBps) {
    issues.push({
      code: 'tier_discount_exceeds_policy',
      field: 'discountBps',
      message: `Tier discount ${bps} bps exceeds the configured policy cap of ${policy.tierMaxDiscountBps} bps.`,
    });
  }
  if (issues.length > 0) return { issues, parsed: null };
  return { issues, parsed: { tierId, discountBps: bps as number } };
}

/** Preflight validator for a customer tier configuration. */
export function validateTierDiscountConfig(
  tier: TierDiscount,
  options: { policy?: PricingPolicyInput } = {}
): PricingValidationIssue[] {
  const policy = normalizePolicy(options.policy);
  return inspectTier(tier, policy).issues;
}

// --- Promotions --------------------------------------------------------------

export type PromotionKind = 'fixed_unit_price' | 'discount_bps';
export type PromotionStatus = 'active' | 'inactive';

export interface PromotionBase {
  id: string;
  /**
   * Explicit SKU scope. A promotion never applies globally; wildcard tokens
   * (`*`, `all`, `any`) and empty scopes are rejected.
   */
  skuIds: string[];
  /** Start of the half-open validity window `[startsAt, endsAt)`. */
  startsAt: Instant;
  /** End of the half-open validity window; must be strictly later than startsAt. */
  endsAt: Instant;
  /**
   * Stacking with the customer tier is opt-in. The default and frozen rule is
   * `false` (promotion replaces the tier price); `true` is only allowed for an
   * explicitly approved stacked policy (011 `promotions.tier_stackable`).
   */
  stackWithTier: boolean;
  status: PromotionStatus;
}

export interface FixedUnitPricePromotion extends PromotionBase {
  kind: 'fixed_unit_price';
  /** Positive integer cents, not above the SKU base price. */
  fixedUnitPriceCents: Cents;
}

export interface DiscountBpsPromotion extends PromotionBase {
  kind: 'discount_bps';
  /** Promotion discount in basis points (1..10000), converted to a unit price. */
  discountBps: BasisPoints;
}

export type Promotion = FixedUnitPricePromotion | DiscountBpsPromotion;

interface ParsedPromotion {
  id: string;
  status: PromotionStatus;
  skuIds: string[];
  kind: PromotionKind;
  fixedUnitPriceCents: number | null;
  discountBps: number | null;
  startsAtMs: number;
  endsAtMs: number;
  stackWithTier: boolean;
}

function isWildcardScopeToken(value: string): boolean {
  const lower = value.toLowerCase();
  return lower === '*' || lower === 'all' || lower === 'any';
}

interface PromotionInspectOptions {
  baseUnitPriceCents: number | null;
  policy: PricingPolicy;
  /**
   * When true the percentage cap and SKU-base-dependent checks are enforced.
   * Structural checks always run. Inactive or non-applicable historical
   * promotions are only checked structurally when they do not take effect.
   */
  enforcePolicy: boolean;
}

/**
 * Inspects a promotion.
 *  - Always: id, status, explicit SKU scope, kind, price/range, window,
 *    explicit stackWithTier boolean.
 *  - With `enforcePolicy`: percentage promotions must not exceed
 *    `policy.promotionMaxDiscountBps` (the 50% LEGACY-VERIFY default).
 *  - With `baseUnitPriceCents`: fixed price must not exceed the SKU base price,
 *    and a percentage conversion must still round to at least one cent.
 */
function inspectPromotion(
  promotion: unknown,
  options: PromotionInspectOptions
): { issues: PricingValidationIssue[]; parsed: ParsedPromotion | null } {
  if (!promotion || typeof promotion !== 'object') {
    return {
      issues: [{ code: 'promotion_invalid', message: 'Promotion must be an object.' }],
      parsed: null,
    };
  }
  const raw = promotion as Record<string, unknown>;
  const issues: PricingValidationIssue[] = [];
  const { baseUnitPriceCents, policy, enforcePolicy } = options;

  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  if (!id) {
    issues.push({
      code: 'promotion_invalid',
      field: 'id',
      message: 'Promotion id must be a non-empty string.',
    });
  }

  const status = raw.status;
  if (status !== 'active' && status !== 'inactive') {
    issues.push({
      code: 'promotion_invalid',
      field: 'status',
      message: "Promotion status must be 'active' or 'inactive'.",
    });
  }

  const skuIds: string[] = [];
  if (!Array.isArray(raw.skuIds) || raw.skuIds.length === 0) {
    issues.push({
      code: 'promotion_scope_invalid',
      field: 'skuIds',
      message: 'A promotion must be scoped to at least one explicit SKU.',
    });
  } else {
    for (const entry of raw.skuIds) {
      if (typeof entry !== 'string' || !entry.trim()) {
        issues.push({
          code: 'promotion_scope_invalid',
          field: 'skuIds',
          message: 'Promotion SKU scope entries must be non-empty strings.',
        });
        continue;
      }
      const trimmed = entry.trim();
      if (isWildcardScopeToken(trimmed)) {
        issues.push({
          code: 'promotion_scope_invalid',
          field: 'skuIds',
          message: `Promotion SKU scope must be explicit; wildcard scope '${trimmed}' is rejected.`,
        });
        continue;
      }
      skuIds.push(trimmed);
    }
  }

  const kind = raw.kind;
  let fixedUnitPriceCents: number | null = null;
  let discountBps: number | null = null;
  if (kind === 'fixed_unit_price') {
    const value = raw.fixedUnitPriceCents;
    if (!isIntegerInRange(value, MIN_UNIT_PRICE_CENTS, MAX_UNIT_PRICE_CENTS)) {
      issues.push({
        code: 'promotion_price_invalid',
        field: 'fixedUnitPriceCents',
        message: `A fixed-unit-price promotion must use a positive whole number of cents no greater than ${MAX_UNIT_PRICE_CENTS}.`,
      });
    } else {
      fixedUnitPriceCents = value;
      if (baseUnitPriceCents !== null && fixedUnitPriceCents > baseUnitPriceCents) {
        issues.push({
          code: 'promotion_above_base_price',
          field: 'fixedUnitPriceCents',
          message: `Promotion fixed price ${fixedUnitPriceCents} is above the SKU base price ${baseUnitPriceCents}.`,
        });
      }
    }
  } else if (kind === 'discount_bps') {
    const value = raw.discountBps;
    if (!isIntegerInRange(value, 1, BPS_DENOMINATOR)) {
      issues.push({
        code: 'promotion_price_invalid',
        field: 'discountBps',
        message: `A percentage promotion must use an integer discount from 1 to ${BPS_DENOMINATOR} bps.`,
      });
    } else {
      discountBps = value;
      if (enforcePolicy && discountBps > policy.promotionMaxDiscountBps) {
        issues.push({
          code: 'promotion_discount_exceeds_policy',
          field: 'discountBps',
          message: `Promotion discount ${discountBps} bps exceeds the configured policy cap of ${policy.promotionMaxDiscountBps} bps.`,
        });
      }
      if (baseUnitPriceCents !== null) {
        const standalone = roundHalfUpRatio(
          BigInt(baseUnitPriceCents) * BigInt(BPS_DENOMINATOR - discountBps),
          BigInt(BPS_DENOMINATOR)
        );
        if (standalone < 1n) {
          issues.push({
            code: 'price_not_positive',
            field: 'discountBps',
            message: `Promotion discount ${discountBps} bps rounds the base price ${baseUnitPriceCents} down to zero cents.`,
          });
        }
      }
    }
  } else {
    issues.push({
      code: 'promotion_invalid',
      field: 'kind',
      message: "Promotion kind must be 'fixed_unit_price' or 'discount_bps'.",
    });
  }

  const startsAtMs = tryInstantMs(raw.startsAt);
  if (startsAtMs === null) {
    issues.push({
      code: 'promotion_window_invalid',
      field: 'startsAt',
      message: 'Promotion startsAt must be a valid ISO-8601 instant with an explicit Z or ±HH:MM offset.',
    });
  }
  const endsAtMs = tryInstantMs(raw.endsAt);
  if (endsAtMs === null) {
    issues.push({
      code: 'promotion_window_invalid',
      field: 'endsAt',
      message: 'Promotion endsAt must be a valid ISO-8601 instant with an explicit Z or ±HH:MM offset.',
    });
  }
  if (startsAtMs !== null && endsAtMs !== null && startsAtMs >= endsAtMs) {
    issues.push({
      code: 'promotion_window_invalid',
      field: 'endsAt',
      message: 'Promotion endsAt must be strictly later than startsAt (the window is [startsAt, endsAt)).',
    });
  }

  if (typeof raw.stackWithTier !== 'boolean') {
    issues.push({
      code: 'promotion_invalid',
      field: 'stackWithTier',
      message: 'Promotion stackWithTier must be an explicit boolean (default policy is non-stacking).',
    });
  }

  if (issues.length > 0) return { issues, parsed: null };
  return {
    issues,
    parsed: {
      id,
      status: status as PromotionStatus,
      skuIds,
      kind: kind as PromotionKind,
      fixedUnitPriceCents,
      discountBps,
      startsAtMs: startsAtMs as number,
      endsAtMs: endsAtMs as number,
      stackWithTier: raw.stackWithTier as boolean,
    },
  };
}

/**
 * Preflight validator for one promotion. Pass `baseUnitPriceCents` for each
 * SKU in the promotion scope to also check "fixed price not above base" and
 * "percentage conversion stays positive". The policy caps are enforced here
 * (the promotion is being configured/activated). Overlap is checked separately
 * by `findPromotionOverlaps`.
 */
export function validatePromotionConfig(
  promotion: Promotion,
  options: {
    baseUnitPriceCents?: Cents | null;
    policy?: PricingPolicyInput;
  } = {}
): PricingValidationIssue[] {
  const issues: PricingValidationIssue[] = [];
  let base: number | null = null;
  if (options.baseUnitPriceCents !== undefined && options.baseUnitPriceCents !== null) {
    if (
      !isIntegerInRange(
        options.baseUnitPriceCents,
        MIN_UNIT_PRICE_CENTS,
        MAX_UNIT_PRICE_CENTS
      )
    ) {
      issues.push({
        code: 'invalid_base_price',
        field: 'baseUnitPriceCents',
        message: `baseUnitPriceCents must be a positive whole number of USD cents no greater than ${MAX_UNIT_PRICE_CENTS}.`,
      });
    } else {
      base = options.baseUnitPriceCents;
    }
  }
  const policy = normalizePolicy(options.policy);
  return [
    ...issues,
    ...inspectPromotion(promotion, {
      baseUnitPriceCents: base,
      policy,
      enforcePolicy: true,
    }).issues,
  ];
}

/**
 * Validates all supplied promotions structurally and returns the single
 * promotion that is active for `skuId` at `effectiveAt`, or null when none
 * applies. Two or more active promotions for the same SKU at the same instant
 * are rejected with `promotion_overlap` (frozen rule: promotions do not
 * overlap). Policy caps and SKU-base checks are applied only to the promotion
 * that actually takes effect, so an old/disabled promotion that exceeds a
 * lowered cap cannot break current quotes.
 */
function selectActivePromotion(
  skuId: string,
  effectiveAtMs: number,
  promotions: unknown[],
  policy: PricingPolicy
): Promotion | null {
  const parsed: ParsedPromotion[] = [];
  promotions.forEach((promotion, index) => {
    const inspected = inspectPromotion(promotion, {
      baseUnitPriceCents: null,
      policy,
      enforcePolicy: false,
    });
    if (inspected.issues.length > 0 || !inspected.parsed) {
      throwIssue(inspected.issues[0]!, { promotionIndex: index });
    }
    parsed.push(inspected.parsed);
  });
  const active = parsed.filter(
    promotion =>
      promotion.status === 'active' &&
      promotion.skuIds.includes(skuId) &&
      promotion.startsAtMs <= effectiveAtMs &&
      effectiveAtMs < promotion.endsAtMs
  );
  if (active.length > 1) {
    throw new PricingError(
      'promotion_overlap',
      'More than one active promotion applies to this SKU at the effective instant.',
      {
        skuId,
        effectiveAt: instantIso(effectiveAtMs),
        promotionIds: active.map(promotion => promotion.id),
      }
    );
  }
  if (active.length === 0) return null;
  const activeId = active[0]!.id;
  const original = promotions.find(promotion => {
    const raw = promotion as { id?: unknown };
    return typeof raw?.id === 'string' && raw.id.trim() === activeId;
  });
  if (!original) return null;
  const activeInspection = inspectPromotion(original, {
    baseUnitPriceCents: null,
    policy,
    enforcePolicy: true,
  });
  if (activeInspection.issues.length > 0) {
    throwIssue(activeInspection.issues[0]!, { promotionId: activeId });
  }
  return original as Promotion;
}

export interface ActivePromotionQuery {
  skuId: string;
  promotions: Promotion[];
  effectiveAt: Instant;
  policy?: PricingPolicyInput;
}

/**
 * Resolves the active promotion for a SKU at an instant. Throws
 * `promotion_overlap` when two active promotions cover the same SKU/instant, or
 * the relevant configuration error when a supplied promotion is malformed or
 * the active promotion violates policy. Inactive/expired promotions are
 * ignored after structural validation.
 */
export function resolveActivePromotion(query: ActivePromotionQuery): Promotion | null {
  if (!query || typeof query !== 'object') {
    throw new PricingError('invalid_request', 'An active promotion query object is required.');
  }
  const skuId = requireNonEmptyString(
    query.skuId,
    'invalid_sku_id',
    'skuId',
    'skuId must be a non-empty string.'
  );
  const effectiveAtMs = requireEffectiveAt(query.effectiveAt);
  if (!Array.isArray(query.promotions)) {
    throw new PricingError('invalid_request', 'promotions must be an array.');
  }
  const policy = normalizePolicy(query.policy);
  return selectActivePromotion(skuId, effectiveAtMs, query.promotions, policy);
}

export interface PromotionOverlap {
  skuId: string;
  firstPromotionId: string;
  secondPromotionId: string;
}

/**
 * Preflight overlap detector (P14 configuration transaction, after locking the
 * affected SKUs). Considers active promotions only; an inactive promotion never
 * conflicts. Intervals are half-open, so `[t0, t1)` and `[t1, t2)` are
 * adjacent, not overlapping. Active promotions are also checked against the
 * policy discount cap; malformed promotions throw rather than being silently
 * skipped.
 */
export function findPromotionOverlaps(
  promotions: Promotion[],
  options: { policy?: PricingPolicyInput } = {}
): PromotionOverlap[] {
  if (!Array.isArray(promotions)) {
    throw new PricingError('invalid_request', 'promotions must be an array.');
  }
  const policy = normalizePolicy(options.policy);
  const parsed: ParsedPromotion[] = [];
  promotions.forEach((promotion, index) => {
    const structural = inspectPromotion(promotion, {
      baseUnitPriceCents: null,
      policy,
      enforcePolicy: false,
    });
    if (structural.issues.length > 0 || !structural.parsed) {
      throwIssue(structural.issues[0]!, { promotionIndex: index });
    }
    let parsedPromotion = structural.parsed;
    if (parsedPromotion.status === 'active') {
      const activeCheck = inspectPromotion(promotion, {
        baseUnitPriceCents: null,
        policy,
        enforcePolicy: true,
      });
      if (activeCheck.issues.length > 0 || !activeCheck.parsed) {
        throwIssue(activeCheck.issues[0]!, { promotionIndex: index });
      }
      parsedPromotion = activeCheck.parsed;
    }
    parsed.push(parsedPromotion);
  });
  const active = parsed.filter(promotion => promotion.status === 'active');
  const overlaps: PromotionOverlap[] = [];
  for (let first = 0; first < active.length; first += 1) {
    for (let second = first + 1; second < active.length; second += 1) {
      const a = active[first]!;
      const b = active[second]!;
      if (a.startsAtMs >= b.endsAtMs || b.startsAtMs >= a.endsAtMs) continue;
      const sharedSkuIds = [...new Set(a.skuIds.filter(skuId => b.skuIds.includes(skuId)))];
      for (const skuId of sharedSkuIds) {
        const [firstPromotionId, secondPromotionId] =
          compareStrings(a.id, b.id) <= 0 ? [a.id, b.id] : [b.id, a.id];
        overlaps.push({ skuId, firstPromotionId, secondPromotionId });
      }
    }
  }
  overlaps.sort(
    (left, right) =>
      compareStrings(left.skuId, right.skuId) ||
      compareStrings(left.firstPromotionId, right.firstPromotionId) ||
      compareStrings(left.secondPromotionId, right.secondPromotionId)
  );
  return overlaps;
}

// --- Floor exceptions --------------------------------------------------------

export type FloorExceptionStatus = 'active' | 'revoked' | 'inactive' | 'expired';

/**
 * A bounded, top-administrator approval to sell a SKU below its floor price
 * (R04-Q08 / R09-Q05). It must bind:
 *   - an explicit non-empty SKU scope (no wildcard/global scope);
 *   - optionally a company scope (`companyId`; null/undefined = any company);
 *   - exactly one price bound: an exact `allowedUnitPriceCents` or a
 *     `minUnitPriceCents` lower bound;
 *   - a finite window `[startsAt, endsAt)` (no open-ended approval);
 *   - a top administrator approver (`approvedByRole === 'admin'`) and approval
 *     instant `approvedAt` (no retroactive coverage before approval).
 * Optional `tierId` / `promotionId` bindings further restrict the exception to
 * the policy that actually produced the price; they are matched against the
 * applied policy context.
 *
 * The exception is valid at instant `T` only when the status is active,
 * `T >= startsAt`, `T >= approvedAt`, and `T < endsAt`.
 *
 * Mapping to 011 `floor_price_exceptions`: one row per SKU becomes
 * `skuIds: [row.sku_id]`; `allowed_min_unit_price_cents` maps to
 * `minUnitPriceCents` (`allowedUnitPriceCents` is the exact-price variant used
 * for one-off approvals or future policies); `valid_from` -> `startsAt`;
 * `valid_until` -> `endsAt`; `created_at` -> `approvedAt`; `company_id`,
 * `tier_id`, `promotion_id` map directly; `revoked_at` -> `revokedAt`;
 * `status` ACTIVE/REVOKED -> active/revoked. The approval role is not snapshotted
 * in 011, so the adapter passes `approvedByRole: 'admin'` only after verifying
 * the approving user held `pricing.exception.approve` (admin) at approval time.
 */
export interface FloorException {
  id: string;
  status: FloorExceptionStatus;
  skuIds: string[];
  companyId?: string | null;
  tierId?: string | null;
  promotionId?: string | null;
  allowedUnitPriceCents?: Cents | null;
  minUnitPriceCents?: Cents | null;
  startsAt: Instant;
  endsAt: Instant;
  approvedByUserId: string;
  /** Must be 'admin' (highest administrator). Managers and other roles cannot approve. */
  approvedByRole: string;
  approvedAt: Instant;
  revokedAt?: Instant | null;
}

interface ParsedException {
  id: string;
  status: FloorExceptionStatus;
  skuIds: string[];
  companyId: string | null;
  tierId: string | null;
  promotionId: string | null;
  allowedUnitPriceCents: number | null;
  minUnitPriceCents: number | null;
  startsAtMs: number;
  endsAtMs: number;
  approvedAtMs: number;
  approvedByUserId: string;
  approvedByRole: string;
  revokedAtMs: number | null;
}

function inspectFloorException(
  exception: unknown
): { issues: PricingValidationIssue[]; parsed: ParsedException | null } {
  if (!exception || typeof exception !== 'object') {
    return {
      issues: [{ code: 'exception_invalid', message: 'Floor exception must be an object.' }],
      parsed: null,
    };
  }
  const raw = exception as Record<string, unknown>;
  const issues: PricingValidationIssue[] = [];

  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  if (!id) {
    issues.push({
      code: 'exception_id_required',
      field: 'id',
      message: 'Floor exception id must be a non-empty string.',
    });
  }

  const status = raw.status;
  const statusValid =
    status === 'active' ||
    status === 'revoked' ||
    status === 'inactive' ||
    status === 'expired';
  if (!statusValid) {
    issues.push({
      code: 'exception_status_invalid',
      field: 'status',
      message: "Floor exception status must be 'active', 'revoked', 'inactive' or 'expired'.",
    });
  }

  const skuIds: string[] = [];
  if (!Array.isArray(raw.skuIds) || raw.skuIds.length === 0) {
    issues.push({
      code: 'exception_scope_required',
      field: 'skuIds',
      message: 'A floor exception must be scoped to at least one explicit SKU.',
    });
  } else {
    for (const entry of raw.skuIds) {
      if (typeof entry !== 'string' || !entry.trim()) {
        issues.push({
          code: 'exception_scope_invalid',
          field: 'skuIds',
          message: 'Floor exception SKU scope entries must be non-empty strings.',
        });
        continue;
      }
      const trimmed = entry.trim();
      if (isWildcardScopeToken(trimmed)) {
        issues.push({
          code: 'exception_scope_invalid',
          field: 'skuIds',
          message: `Floor exception SKU scope must be explicit; wildcard scope '${trimmed}' is rejected.`,
        });
        continue;
      }
      skuIds.push(trimmed);
    }
  }

  const parseBinding = (field: 'companyId' | 'tierId' | 'promotionId'): string | null => {
    const value = raw[field];
    if (value === undefined || value === null) return null;
    if (typeof value !== 'string' || !value.trim()) {
      issues.push({
        code: 'exception_scope_invalid',
        field,
        message: `Floor exception ${field} must be a non-empty string or null.`,
      });
      return null;
    }
    return value.trim();
  };
  const companyId = parseBinding('companyId');
  const tierId = parseBinding('tierId');
  const promotionId = parseBinding('promotionId');

  const hasAllowed = raw.allowedUnitPriceCents !== undefined && raw.allowedUnitPriceCents !== null;
  const hasMin = raw.minUnitPriceCents !== undefined && raw.minUnitPriceCents !== null;
  let allowedUnitPriceCents: number | null = null;
  let minUnitPriceCents: number | null = null;
  if (!hasAllowed && !hasMin) {
    issues.push({
      code: 'exception_price_bound_required',
      message:
        'A floor exception must bind either allowedUnitPriceCents (exact price) or minUnitPriceCents (lowest allowed price).',
    });
  } else if (hasAllowed && hasMin) {
    issues.push({
      code: 'exception_price_bound_ambiguous',
      message:
        'A floor exception must bind exactly one of allowedUnitPriceCents or minUnitPriceCents, not both.',
    });
  } else if (hasAllowed) {
    if (
      !isIntegerInRange(
        raw.allowedUnitPriceCents,
        MIN_UNIT_PRICE_CENTS,
        MAX_UNIT_PRICE_CENTS
      )
    ) {
      issues.push({
        code: 'exception_price_bound_invalid',
        field: 'allowedUnitPriceCents',
        message: `allowedUnitPriceCents must be a positive whole number of cents no greater than ${MAX_UNIT_PRICE_CENTS}.`,
      });
    } else {
      allowedUnitPriceCents = raw.allowedUnitPriceCents;
    }
  } else {
    if (
      !isIntegerInRange(raw.minUnitPriceCents, MIN_UNIT_PRICE_CENTS, MAX_UNIT_PRICE_CENTS)
    ) {
      issues.push({
        code: 'exception_price_bound_invalid',
        field: 'minUnitPriceCents',
        message: `minUnitPriceCents must be a positive whole number of cents no greater than ${MAX_UNIT_PRICE_CENTS}.`,
      });
    } else {
      minUnitPriceCents = raw.minUnitPriceCents;
    }
  }

  const startsAtMs = tryInstantMs(raw.startsAt);
  if (startsAtMs === null) {
    issues.push({
      code: 'exception_window_invalid',
      field: 'startsAt',
      message: 'Floor exception startsAt must be a valid ISO-8601 instant with an explicit Z or ±HH:MM offset.',
    });
  }
  const endsAtMs = tryInstantMs(raw.endsAt);
  if (endsAtMs === null) {
    issues.push({
      code: 'exception_window_invalid',
      field: 'endsAt',
      message: 'Floor exception endsAt must be a valid ISO-8601 instant with an explicit Z or ±HH:MM offset.',
    });
  }
  if (startsAtMs !== null && endsAtMs !== null && startsAtMs >= endsAtMs) {
    issues.push({
      code: 'exception_window_invalid',
      field: 'endsAt',
      message: 'Floor exception endsAt must be strictly later than startsAt (the window is [startsAt, endsAt)).',
    });
  }

  const approvedByUserId =
    typeof raw.approvedByUserId === 'string' ? raw.approvedByUserId.trim() : '';
  if (!approvedByUserId) {
    issues.push({
      code: 'exception_approver_required',
      field: 'approvedByUserId',
      message: 'Floor exception requires the approving top administrator user id.',
    });
  }
  const approvedByRole = typeof raw.approvedByRole === 'string' ? raw.approvedByRole.trim() : '';
  if (!approvedByRole) {
    issues.push({
      code: 'exception_approver_required',
      field: 'approvedByRole',
      message: 'Floor exception requires the approving role.',
    });
  } else if (approvedByRole !== 'admin') {
    issues.push({
      code: 'exception_approver_not_admin',
      field: 'approvedByRole',
      message: `Only the highest administrator (role 'admin') may approve a floor exception; received '${approvedByRole}'.`,
    });
  }

  const approvedAtMs = tryInstantMs(raw.approvedAt);
  if (approvedAtMs === null) {
    issues.push({
      code: 'exception_approved_at_invalid',
      field: 'approvedAt',
      message: 'Floor exception approvedAt must be a valid ISO-8601 instant with an explicit Z or ±HH:MM offset.',
    });
  } else if (endsAtMs !== null && approvedAtMs >= endsAtMs) {
    issues.push({
      code: 'exception_approved_after_window',
      field: 'approvedAt',
      message: 'Floor exception must be approved before its endsAt; an approval cannot start after the window has ended.',
    });
  }

  let revokedAtMs: number | null = null;
  if (raw.revokedAt !== undefined && raw.revokedAt !== null) {
    const parsedRevokedAt = tryInstantMs(raw.revokedAt);
    if (parsedRevokedAt === null) {
      issues.push({
        code: 'exception_status_invalid',
        field: 'revokedAt',
        message: 'Floor exception revokedAt must be a valid ISO-8601 instant when present.',
      });
    } else {
      revokedAtMs = parsedRevokedAt;
      if (status === 'active') {
        issues.push({
          code: 'exception_status_invalid',
          field: 'revokedAt',
          message: 'A revokedAt instant is inconsistent with status active.',
        });
      }
    }
  }

  if (issues.length > 0) return { issues, parsed: null };
  return {
    issues,
    parsed: {
      id,
      status: status as FloorExceptionStatus,
      skuIds,
      companyId,
      tierId,
      promotionId,
      allowedUnitPriceCents,
      minUnitPriceCents,
      startsAtMs: startsAtMs as number,
      endsAtMs: endsAtMs as number,
      approvedAtMs: approvedAtMs as number,
      approvedByUserId,
      approvedByRole,
      revokedAtMs,
    },
  };
}

/**
 * Preflight validator for a floor exception (scope, price bound, window,
 * approver). Pass the current SKU floor as `floorPriceCents` to also enforce
 * the 011 rule that the approved bound is strictly below the current floor
 * (`exception_not_below_floor`): an exception that relaxes nothing is rejected
 * at creation time, and if a later floor change makes it redundant it simply
 * stops being needed (a below-floor price can no longer occur there).
 */
export function validateFloorExceptionConfig(
  exception: FloorException,
  options: { floorPriceCents?: Cents | null } = {}
): PricingValidationIssue[] {
  const inspected = inspectFloorException(exception);
  const issues = [...inspected.issues];
  if (options.floorPriceCents !== undefined && options.floorPriceCents !== null) {
    if (
      !isIntegerInRange(
        options.floorPriceCents,
        MIN_UNIT_PRICE_CENTS,
        MAX_UNIT_PRICE_CENTS
      )
    ) {
      issues.push({
        code: 'invalid_floor_price',
        field: 'floorPriceCents',
        message: `floorPriceCents must be a positive whole number of USD cents no greater than ${MAX_UNIT_PRICE_CENTS}.`,
      });
    } else if (inspected.parsed) {
      const bound =
        inspected.parsed.allowedUnitPriceCents ?? inspected.parsed.minUnitPriceCents ?? null;
      if (bound !== null && bound >= options.floorPriceCents) {
        issues.push({
          code: 'exception_not_below_floor',
          field:
            inspected.parsed.allowedUnitPriceCents !== null
              ? 'allowedUnitPriceCents'
              : 'minUnitPriceCents',
          message: `Floor exception price bound ${bound} must be strictly below the current floor ${options.floorPriceCents}.`,
        });
      }
    }
  }
  return issues;
}

// --- Price policy context ----------------------------------------------------

export type AutoPriceSource = 'base' | 'tier' | 'promotion' | 'promotion_stacked';
export type PriceSource = AutoPriceSource | 'manual';

interface PolicyContext {
  priceSource: PriceSource;
  tierId: string | null;
  promotionId: string | null;
}

function optionalPolicyId(value: unknown, field: string): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || !value.trim()) {
    throw new PricingError(
      'invalid_policy_context',
      `${field} must be a non-empty string or null.`,
      { field }
    );
  }
  return value.trim();
}

/**
 * Validates the policy context bound to a price. Consistency is enforced so a
 * caller cannot accidentally make a manual price match a promotion-bound
 * exception:
 *   - manual / base: no tier or promotion
 *   - tier: tierId only
 *   - promotion: promotionId only (the tier was not applied)
 *   - promotion_stacked: both tierId and promotionId
 */
function requirePolicyContext(input: {
  priceSource?: unknown;
  tierId?: unknown;
  promotionId?: unknown;
}): PolicyContext {
  const source = input.priceSource;
  if (
    source !== 'base' &&
    source !== 'tier' &&
    source !== 'promotion' &&
    source !== 'promotion_stacked' &&
    source !== 'manual'
  ) {
    throw new PricingError(
      'invalid_policy_context',
      "priceSource must be 'base', 'tier', 'promotion', 'promotion_stacked' or 'manual'.",
      { field: 'priceSource' }
    );
  }
  const tierId = optionalPolicyId(input.tierId, 'tierId');
  const promotionId = optionalPolicyId(input.promotionId, 'promotionId');
  const fail = (message: string): never => {
    throw new PricingError('invalid_policy_context', message, {
      priceSource: source,
      tierId,
      promotionId,
    });
  };
  switch (source) {
    case 'manual':
    case 'base':
      if (tierId !== null || promotionId !== null) {
        fail(`${source} priceSource must not carry tierId or promotionId.`);
      }
      break;
    case 'tier':
      if (tierId === null) fail('tier priceSource requires a tierId.');
      if (promotionId !== null) fail('tier priceSource must not carry a promotionId.');
      break;
    case 'promotion':
      if (promotionId === null) fail('promotion priceSource requires a promotionId.');
      if (tierId !== null) {
        fail(
          'A non-stacked promotion ignores the tier; promotion priceSource must not carry a tierId.'
        );
      }
      break;
    case 'promotion_stacked':
      if (tierId === null || promotionId === null) {
        fail('promotion_stacked priceSource requires both tierId and promotionId.');
      }
      break;
  }
  return { priceSource: source, tierId, promotionId };
}

// --- Floor gating and exception matching -------------------------------------

export type FloorExceptionRejectionCode =
  | 'invalid_config'
  | 'revoked'
  | 'inactive'
  | 'expired'
  | 'not_yet_effective'
  | 'sku_not_in_scope'
  | 'company_not_in_scope'
  | 'tier_binding_mismatch'
  | 'promotion_binding_mismatch'
  | 'allowed_price_mismatch'
  | 'below_minimum_price';

export interface FloorExceptionEvaluation {
  exceptionId: string;
  eligible: boolean;
  reasons: FloorExceptionRejectionCode[];
}

export interface PricingBlocker {
  code: 'below_floor_price';
  message: string;
  floorPriceCents: number;
  candidateUnitPriceCents: number;
}

interface ExceptionMatchContext {
  skuId: string;
  companyId: string | null;
  unitPriceCents: number;
  effectiveAtMs: number;
  policy: PolicyContext;
}

interface EvaluatedException {
  exception: FloorException;
  parsed: ParsedException;
}

function evaluateException(
  exception: unknown,
  context: ExceptionMatchContext
): { evaluation: FloorExceptionEvaluation; matched: EvaluatedException | null } {
  const raw = (exception && typeof exception === 'object' ? exception : {}) as Record<string, unknown>;
  const rawId = typeof raw.id === 'string' ? raw.id.trim() : '';
  const inspected = inspectFloorException(exception);
  if (inspected.issues.length > 0 || !inspected.parsed) {
    return {
      evaluation: { exceptionId: rawId, eligible: false, reasons: ['invalid_config'] },
      matched: null,
    };
  }
  const parsed = inspected.parsed;
  const reasons: FloorExceptionRejectionCode[] = [];

  if (parsed.revokedAtMs !== null || parsed.status === 'revoked') reasons.push('revoked');
  else if (parsed.status === 'expired') reasons.push('expired');
  else if (parsed.status !== 'active') reasons.push('inactive');

  const effectiveStartMs = Math.max(parsed.startsAtMs, parsed.approvedAtMs);
  if (context.effectiveAtMs < effectiveStartMs) reasons.push('not_yet_effective');
  if (context.effectiveAtMs >= parsed.endsAtMs) reasons.push('expired');

  if (!parsed.skuIds.includes(context.skuId)) reasons.push('sku_not_in_scope');
  if (parsed.companyId !== null && parsed.companyId !== context.companyId) {
    reasons.push('company_not_in_scope');
  }
  if (parsed.tierId !== null && parsed.tierId !== context.policy.tierId) {
    reasons.push('tier_binding_mismatch');
  }
  if (parsed.promotionId !== null && parsed.promotionId !== context.policy.promotionId) {
    reasons.push('promotion_binding_mismatch');
  }
  if (
    parsed.allowedUnitPriceCents !== null &&
    context.unitPriceCents !== parsed.allowedUnitPriceCents
  ) {
    reasons.push('allowed_price_mismatch');
  }
  if (
    parsed.minUnitPriceCents !== null &&
    context.unitPriceCents < parsed.minUnitPriceCents
  ) {
    reasons.push('below_minimum_price');
  }

  const uniqueReasons = [...new Set(reasons)];
  return {
    evaluation: {
      exceptionId: parsed.id,
      eligible: uniqueReasons.length === 0,
      reasons: uniqueReasons,
    },
    matched: uniqueReasons.length === 0 ? { exception: exception as FloorException, parsed } : null,
  };
}

/**
 * Deterministic selection when several valid exceptions cover the same price:
 *   1. an exact allowed-price exception before a min-price exception,
 *   2. tightest remaining window (earliest endsAt),
 *   3. most recent approval (latest approvedAt),
 *   4. lexicographically smallest id.
 * Every candidate is still reported in `evaluations` for audit.
 */
function selectMatchedException(matches: EvaluatedException[]): EvaluatedException | null {
  if (matches.length === 0) return null;
  const sorted = [...matches].sort((left, right) => {
    const leftExact = left.parsed.allowedUnitPriceCents !== null;
    const rightExact = right.parsed.allowedUnitPriceCents !== null;
    if (leftExact !== rightExact) return leftExact ? -1 : 1;
    if (left.parsed.endsAtMs !== right.parsed.endsAtMs) {
      return left.parsed.endsAtMs - right.parsed.endsAtMs;
    }
    if (left.parsed.approvedAtMs !== right.parsed.approvedAtMs) {
      return right.parsed.approvedAtMs - left.parsed.approvedAtMs;
    }
    return compareStrings(left.parsed.id, right.parsed.id);
  });
  return sorted[0] ?? null;
}

interface FloorAssessment {
  belowFloor: boolean;
  matchedExceptionId: string | null;
  matchedFloorException: FloorException | null;
  exceptionEvaluations: FloorExceptionEvaluation[];
  blockers: PricingBlocker[];
}

function assessFloorInternal(args: {
  skuId: string;
  companyId: string | null;
  unitPriceCents: number;
  floorPriceCents: number | null;
  effectiveAtMs: number;
  policy: PolicyContext;
  exceptions: unknown[];
}): FloorAssessment {
  if (args.floorPriceCents === null) {
    return {
      belowFloor: false,
      matchedExceptionId: null,
      matchedFloorException: null,
      exceptionEvaluations: [],
      blockers: [],
    };
  }
  const belowFloor = args.unitPriceCents < args.floorPriceCents;
  if (!belowFloor) {
    return {
      belowFloor: false,
      matchedExceptionId: null,
      matchedFloorException: null,
      exceptionEvaluations: [],
      blockers: [],
    };
  }

  const context: ExceptionMatchContext = {
    skuId: args.skuId,
    companyId: args.companyId,
    unitPriceCents: args.unitPriceCents,
    effectiveAtMs: args.effectiveAtMs,
    policy: args.policy,
  };
  const evaluated = args.exceptions.map(exception => {
    const result = evaluateException(exception, context);
    return { evaluation: result.evaluation, matched: result.matched };
  });
  const exceptionEvaluations = evaluated
    .map((entry, index) => ({ entry, index }))
    .sort(
      (left, right) =>
        compareStrings(left.entry.evaluation.exceptionId, right.entry.evaluation.exceptionId) ||
        left.index - right.index
    )
    .map(({ entry }) => entry.evaluation);
  const matches = evaluated
    .map(entry => entry.matched)
    .filter((entry): entry is EvaluatedException => entry !== null);
  const matched = selectMatchedException(matches);
  if (matched) {
    return {
      belowFloor: true,
      matchedExceptionId: matched.parsed.id,
      matchedFloorException: matched.exception,
      exceptionEvaluations,
      blockers: [],
    };
  }
  return {
    belowFloor: true,
    matchedExceptionId: null,
    matchedFloorException: null,
    exceptionEvaluations,
    blockers: [
      {
        code: 'below_floor_price',
        message: `Unit price ${args.unitPriceCents} is below the SKU floor ${args.floorPriceCents}; no valid top-administrator floor exception covers this SKU, company, policy, price and instant.`,
        floorPriceCents: args.floorPriceCents,
        candidateUnitPriceCents: args.unitPriceCents,
      },
    ],
  };
}

// --- Automatic quote ---------------------------------------------------------

export interface AutoQuoteInput {
  skuId: string;
  /** Optional company scope; company-bound exceptions only match the same company. */
  companyId?: string | null;
  baseUnitPriceCents: Cents;
  /** `null`/`undefined` means no floor price is configured for the SKU. */
  floorPriceCents?: Cents | null;
  effectiveAt: Instant;
  tier?: TierDiscount | null;
  /**
   * All promotions that may apply to this SKU. Inactive, expired and
   * other-SKU promotions are ignored after structural validation; two active
   * promotions for this SKU at `effectiveAt` are rejected as an overlap.
   */
  promotions?: Promotion[];
  /** Candidate floor exceptions. Malformed candidates never match. */
  exceptions?: FloorException[];
  /** Pricing policy thresholds; defaults to the seeded 50% caps and HALF_UP. */
  policy?: PricingPolicyInput;
}

export interface AppliedPromotion {
  id: string;
  kind: PromotionKind;
  fixedUnitPriceCents: number | null;
  discountBps: number | null;
  startsAt: string;
  endsAt: string;
  stackWithTier: boolean;
  /**
   * The promotion converted to a standalone unit price before stacking: the
   * fixed price, or the half-up rounded percentage price. Informational; the
   * authoritative stacked price is `unitPriceCents` and is rounded once.
   */
  promotionUnitPriceCents: number;
}

interface AutoQuoteCommon {
  engineVersion: string;
  roundingMode: RoundingMode;
  policy: PricingPolicy;
  skuId: string;
  companyId: string | null;
  evaluatedAt: string;
  baseUnitPriceCents: number;
  floorPriceCents: number | null;
  tier: TierDiscount | null;
  /** Tier-adjusted price before any promotion; null when no tier applies. */
  tierUnitPriceCents: number | null;
  promotion: AppliedPromotion | null;
  tierApplied: boolean;
  stackingAuthorized: boolean;
  stacked: boolean;
  priceSource: AutoPriceSource;
  /** Auto price before the floor gate; equals unitPriceCents when not blocked. */
  computedUnitPriceCents: number;
  discountCents: number;
  /** Effective discount vs base in bps, derived from integer cents (half-up). */
  discountBps: number;
  /** True when the computed price is below the floor and an exception is required. */
  floorRequiredException: boolean;
  matchedExceptionId: string | null;
  matchedFloorException: FloorException | null;
  exceptionEvaluations: FloorExceptionEvaluation[];
  blockers: PricingBlocker[];
}

export interface AutoQuoteOk extends AutoQuoteCommon {
  status: 'ok';
  unitPriceCents: number;
}

export interface AutoQuoteBlocked extends AutoQuoteCommon {
  status: 'blocked';
  unitPriceCents: null;
}

export type AutoQuoteResult = AutoQuoteOk | AutoQuoteBlocked;

interface ComputedAutoPrice {
  tierUnitPriceCents: number | null;
  promotionUnitPriceCents: number | null;
  computedUnitPriceCents: number;
  tierApplied: boolean;
  stacked: boolean;
  priceSource: AutoPriceSource;
}

const BPS_DENOMINATOR_BIGINT = BigInt(BPS_DENOMINATOR);
const BPS_SQUARED_BIGINT = BPS_DENOMINATOR_BIGINT * BPS_DENOMINATOR_BIGINT;

function computeAutoUnitPrice(args: {
  skuId: string;
  baseUnitPriceCents: number;
  tier: ParsedTier | null;
  promotion: ParsedPromotion | null;
}): ComputedAutoPrice {
  const base = BigInt(args.baseUnitPriceCents);
  const tierBps = args.tier?.discountBps ?? 0;
  const tierFactor = BigInt(BPS_DENOMINATOR - tierBps);
  const promotion = args.promotion;
  const tierApplied = tierBps > 0 && (promotion === null || promotion.stackWithTier);
  const stacked = promotion !== null && tierApplied;
  const context: Record<string, unknown> = {
    skuId: args.skuId,
    baseUnitPriceCents: args.baseUnitPriceCents,
    tierId: args.tier?.tierId ?? null,
    promotionId: promotion?.id ?? null,
  };

  // The tier-adjusted price is computed (and must stay positive) even when a
  // non-stacked promotion replaces it: an invalid tier must never hide behind
  // a promotion.
  let tierUnitPriceCents: number | null = null;
  if (args.tier !== null) {
    const tierOnlyRaw = roundHalfUpRatio(base * tierFactor, BPS_DENOMINATOR_BIGINT);
    tierUnitPriceCents = toPositiveSafePrice(tierOnlyRaw, {
      ...context,
      stage: 'tier_unit_price',
    });
  }

  let promotionUnitPriceCents: number | null = null;
  let finalRaw: bigint;
  if (promotion === null) {
    finalRaw = tierApplied
      ? roundHalfUpRatio(base * tierFactor, BPS_DENOMINATOR_BIGINT)
      : base;
  } else if (promotion.kind === 'fixed_unit_price') {
    const fixed = promotion.fixedUnitPriceCents;
    if (fixed === null) {
      throw new PricingError(
        'promotion_price_invalid',
        'Fixed-unit-price promotion is missing fixedUnitPriceCents.',
        { promotionId: promotion.id }
      );
    }
    promotionUnitPriceCents = fixed;
    finalRaw = tierApplied
      ? roundHalfUpRatio(BigInt(fixed) * tierFactor, BPS_DENOMINATOR_BIGINT)
      : BigInt(fixed);
  } else {
    const bps = promotion.discountBps;
    if (bps === null) {
      throw new PricingError(
        'promotion_price_invalid',
        'Percentage promotion is missing discountBps.',
        { promotionId: promotion.id }
      );
    }
    const promoFactor = BigInt(BPS_DENOMINATOR - bps);
    const standaloneRaw = roundHalfUpRatio(base * promoFactor, BPS_DENOMINATOR_BIGINT);
    promotionUnitPriceCents = toPositiveSafePrice(standaloneRaw, {
      ...context,
      stage: 'promotion_unit_price',
    });
    finalRaw = tierApplied
      ? roundHalfUpRatio(base * tierFactor * promoFactor, BPS_SQUARED_BIGINT)
      : standaloneRaw;
  }

  const computedUnitPriceCents = toPositiveSafePrice(finalRaw, {
    ...context,
    stage: 'final_unit_price',
  });
  const priceSource: AutoPriceSource =
    promotion !== null
      ? tierApplied
        ? 'promotion_stacked'
        : 'promotion'
      : tierApplied
        ? 'tier'
        : 'base';

  return {
    tierUnitPriceCents,
    promotionUnitPriceCents,
    computedUnitPriceCents,
    tierApplied,
    stacked,
    priceSource,
  };
}

/**
 * Computes the automatic customer price for one SKU at an instant.
 *
 * Throws `PricingError` (HTTP 422) for malformed or invalid configuration
 * (prices, tier/promotion policy caps, promotion window/scope/overlap, floor
 * above base, a zero or overflowing result). Returns `{ status: 'blocked' }`
 * when the automatic price is below the SKU floor and no valid
 * top-administrator exception covers it; in that case `unitPriceCents` is null
 * while `computedUnitPriceCents` keeps the blocked candidate for review.
 */
export function computeQuote(input: AutoQuoteInput): AutoQuoteResult {
  if (!input || typeof input !== 'object') {
    throw new PricingError('invalid_request', 'A quote input object is required.');
  }
  const skuId = requireNonEmptyString(
    input.skuId,
    'invalid_sku_id',
    'skuId',
    'skuId must be a non-empty string.'
  );
  const companyId = optionalScopeId(input.companyId, 'invalid_company_id', 'companyId');
  const effectiveAtMs = requireEffectiveAt(input.effectiveAt);
  const baseUnitPriceCents = requirePositivePrice(
    input.baseUnitPriceCents,
    'invalid_base_price',
    'baseUnitPriceCents',
    'Base unit price'
  );

  let floorPriceCents: number | null = null;
  if (input.floorPriceCents !== undefined && input.floorPriceCents !== null) {
    floorPriceCents = requirePositivePrice(
      input.floorPriceCents,
      'invalid_floor_price',
      'floorPriceCents',
      'Floor price'
    );
    if (floorPriceCents > baseUnitPriceCents) {
      throw new PricingError(
        'floor_exceeds_base_price',
        `Floor price ${floorPriceCents} is above the base price ${baseUnitPriceCents}; the SKU floor configuration is invalid.`,
        { baseUnitPriceCents, floorPriceCents }
      );
    }
  }

  const policy = normalizePolicy(input.policy);

  let tier: ParsedTier | null = null;
  if (input.tier !== undefined && input.tier !== null) {
    const inspectedTier = inspectTier(input.tier, policy);
    if (inspectedTier.issues.length > 0 || !inspectedTier.parsed) {
      throwIssue(inspectedTier.issues[0]!, { section: 'tier' });
    }
    tier = inspectedTier.parsed;
  }

  const promotions = input.promotions ?? [];
  if (!Array.isArray(promotions)) {
    throw new PricingError('invalid_request', 'promotions must be an array.');
  }
  const exceptions = input.exceptions ?? [];
  if (!Array.isArray(exceptions)) {
    throw new PricingError('invalid_exceptions', 'exceptions must be an array of floor exceptions.');
  }

  const activeOriginal = selectActivePromotion(skuId, effectiveAtMs, promotions, policy);
  let activePromotion: ParsedPromotion | null = null;
  if (activeOriginal) {
    const inspectedPromotion = inspectPromotion(activeOriginal, {
      baseUnitPriceCents,
      policy,
      enforcePolicy: true,
    });
    if (inspectedPromotion.issues.length > 0 || !inspectedPromotion.parsed) {
      throwIssue(inspectedPromotion.issues[0]!, {
        section: 'promotions',
        promotionId: activeOriginal.id,
      });
    }
    activePromotion = inspectedPromotion.parsed;
  }

  const computed = computeAutoUnitPrice({
    skuId,
    baseUnitPriceCents,
    tier,
    promotion: activePromotion,
  });

  const discountCents = baseUnitPriceCents - computed.computedUnitPriceCents;
  const discountBps =
    discountCents === 0
      ? 0
      : Number(
          roundHalfUpRatio(
            BigInt(discountCents) * BPS_DENOMINATOR_BIGINT,
            BigInt(baseUnitPriceCents)
          )
        );

  const policyContext: PolicyContext = {
    priceSource: computed.priceSource,
    tierId: computed.tierApplied && tier ? tier.tierId : null,
    promotionId: activePromotion ? activePromotion.id : null,
  };

  const assessment = assessFloorInternal({
    skuId,
    companyId,
    unitPriceCents: computed.computedUnitPriceCents,
    floorPriceCents,
    effectiveAtMs,
    policy: policyContext,
    exceptions,
  });

  const appliedPromotion: AppliedPromotion | null = activePromotion
    ? {
        id: activePromotion.id,
        kind: activePromotion.kind,
        fixedUnitPriceCents: activePromotion.fixedUnitPriceCents,
        discountBps: activePromotion.discountBps,
        startsAt: instantIso(activePromotion.startsAtMs),
        endsAt: instantIso(activePromotion.endsAtMs),
        stackWithTier: activePromotion.stackWithTier,
        promotionUnitPriceCents: computed.promotionUnitPriceCents ?? 0,
      }
    : null;

  const common: AutoQuoteCommon = {
    engineVersion: PRICING_ENGINE_VERSION,
    roundingMode: policy.roundingMode,
    policy,
    skuId,
    companyId,
    evaluatedAt: instantIso(effectiveAtMs),
    baseUnitPriceCents,
    floorPriceCents,
    tier: tier ? { tierId: tier.tierId, discountBps: tier.discountBps } : null,
    tierUnitPriceCents: computed.tierUnitPriceCents,
    promotion: appliedPromotion,
    tierApplied: computed.tierApplied,
    stackingAuthorized: activePromotion ? activePromotion.stackWithTier : false,
    stacked: computed.stacked,
    priceSource: computed.priceSource,
    computedUnitPriceCents: computed.computedUnitPriceCents,
    discountCents,
    discountBps,
    floorRequiredException: assessment.belowFloor,
    matchedExceptionId: assessment.matchedExceptionId,
    matchedFloorException: assessment.matchedFloorException,
    exceptionEvaluations: assessment.exceptionEvaluations,
    blockers: assessment.blockers,
  };

  if (assessment.blockers.length === 0) {
    return { ...common, status: 'ok', unitPriceCents: computed.computedUnitPriceCents };
  }
  return { ...common, status: 'blocked', unitPriceCents: null };
}

// --- Agreed / manual price assessment (confirmation revalidation) -----------

export interface AssessUnitPriceInput {
  skuId: string;
  /** Optional company scope; company-bound exceptions only match the same company. */
  companyId?: string | null;
  /**
   * The agreed or candidate unit price. For a manual price this is the price
   * entered by sales; for confirmation revalidation it is the accepted plan
   * unit price.
   */
  unitPriceCents: Cents;
  /** Current SKU floor; `null`/`undefined` means no floor is configured. */
  floorPriceCents?: Cents | null;
  effectiveAt: Instant;
  priceSource: PriceSource;
  /** Policy refs actually applied to this price; must be null for manual prices. */
  tierId?: string | null;
  promotionId?: string | null;
  exceptions?: FloorException[];
}

export interface UnitPriceAssessment {
  status: 'ok' | 'blocked';
  engineVersion: string;
  roundingMode: RoundingMode;
  skuId: string;
  companyId: string | null;
  evaluatedAt: string;
  unitPriceCents: number;
  floorPriceCents: number | null;
  belowFloor: boolean;
  priceSource: PriceSource;
  tierId: string | null;
  promotionId: string | null;
  matchedExceptionId: string | null;
  matchedFloorException: FloorException | null;
  exceptionEvaluations: FloorExceptionEvaluation[];
  blockers: PricingBlocker[];
}

/**
 * Assesses an already agreed price (manual plan price, or a submitted
 * reference price at confirmation) against the current floor and exceptions.
 *
 * R04-Q09 / R09-Q05: an expired promotion does not rewrite the submitted
 * reference price, but confirmation must verify the current floor and the
 * exception's validity (status, window, scope, policy binding, price bound).
 * Callers pass the policy context captured in the quote snapshot (`tierId`,
 * `promotionId`, `priceSource`) so a policy-bound exception is matched against
 * the policy that produced the price, not against the promo that would apply
 * today. Manual prices pass `priceSource: 'manual'` with null policy refs;
 * only unbound exceptions can cover them. An exact below-floor manual price is
 * authorised by the P15 `BELOW_FLOOR` approval flow (admin only) in addition
 * to this assessment; the engine itself never treats an approval as an
 * exception automatically.
 */
export function assessUnitPrice(input: AssessUnitPriceInput): UnitPriceAssessment {
  if (!input || typeof input !== 'object') {
    throw new PricingError('invalid_request', 'An assessment input object is required.');
  }
  const skuId = requireNonEmptyString(
    input.skuId,
    'invalid_sku_id',
    'skuId',
    'skuId must be a non-empty string.'
  );
  const companyId = optionalScopeId(input.companyId, 'invalid_company_id', 'companyId');
  const effectiveAtMs = requireEffectiveAt(input.effectiveAt);
  const unitPriceCents = requirePositivePrice(
    input.unitPriceCents,
    'invalid_unit_price',
    'unitPriceCents',
    'Unit price'
  );
  let floorPriceCents: number | null = null;
  if (input.floorPriceCents !== undefined && input.floorPriceCents !== null) {
    floorPriceCents = requirePositivePrice(
      input.floorPriceCents,
      'invalid_floor_price',
      'floorPriceCents',
      'Floor price'
    );
  }
  const policy = requirePolicyContext(input);
  const exceptions = input.exceptions ?? [];
  if (!Array.isArray(exceptions)) {
    throw new PricingError('invalid_exceptions', 'exceptions must be an array of floor exceptions.');
  }

  const assessment = assessFloorInternal({
    skuId,
    companyId,
    unitPriceCents,
    floorPriceCents,
    effectiveAtMs,
    policy,
    exceptions,
  });

  return {
    status: assessment.blockers.length === 0 ? 'ok' : 'blocked',
    engineVersion: PRICING_ENGINE_VERSION,
    roundingMode: PRICING_ROUNDING_MODE,
    skuId,
    companyId,
    evaluatedAt: instantIso(effectiveAtMs),
    unitPriceCents,
    floorPriceCents,
    belowFloor: assessment.belowFloor,
    priceSource: policy.priceSource,
    tierId: policy.tierId,
    promotionId: policy.promotionId,
    matchedExceptionId: assessment.matchedExceptionId,
    matchedFloorException: assessment.matchedFloorException,
    exceptionEvaluations: assessment.exceptionEvaluations,
    blockers: assessment.blockers,
  };
}

// --- Configuration preflight helpers ----------------------------------------

export interface FloorPriceConfigInput {
  floorPriceCents: Cents;
  /** Optional base price to verify floor <= base. */
  baseUnitPriceCents?: Cents | null;
}

/**
 * Preflight validator for the SKU floor price. A floor is positive, and when
 * the base price is supplied it must not exceed the base price (otherwise the
 * list price itself could never transact without an exception). Base-price
 * edits that would push the floor above the base must be rejected with
 * `floor_exceeds_base_price` or preceded by a floor update.
 */
export function validateFloorPriceConfig(input: FloorPriceConfigInput): PricingValidationIssue[] {
  const raw = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const issues: PricingValidationIssue[] = [];
  const floorValid = isIntegerInRange(
    raw.floorPriceCents,
    MIN_UNIT_PRICE_CENTS,
    MAX_UNIT_PRICE_CENTS
  );
  if (!floorValid) {
    issues.push({
      code: 'invalid_floor_price',
      field: 'floorPriceCents',
      message: `floorPriceCents must be a positive whole number of USD cents no greater than ${MAX_UNIT_PRICE_CENTS}.`,
    });
  }
  if (raw.baseUnitPriceCents !== undefined && raw.baseUnitPriceCents !== null) {
    const baseValid = isIntegerInRange(
      raw.baseUnitPriceCents,
      MIN_UNIT_PRICE_CENTS,
      MAX_UNIT_PRICE_CENTS
    );
    if (!baseValid) {
      issues.push({
        code: 'invalid_base_price',
        field: 'baseUnitPriceCents',
        message: `baseUnitPriceCents must be a positive whole number of USD cents no greater than ${MAX_UNIT_PRICE_CENTS}.`,
      });
    } else if (
      floorValid &&
      (raw.floorPriceCents as number) > (raw.baseUnitPriceCents as number)
    ) {
      issues.push({
        code: 'floor_exceeds_base_price',
        field: 'floorPriceCents',
        message: `Floor price ${raw.floorPriceCents} is above the base price ${raw.baseUnitPriceCents}.`,
      });
    }
  }
  return issues;
}
