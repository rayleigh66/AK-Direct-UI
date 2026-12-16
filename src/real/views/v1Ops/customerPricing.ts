import { AuthApiError, apiJson } from '../../../auth/api';
import {
  customerPriceNote,
  customerText,
  type CustomerLocale,
} from '../../../i18n/customerMessages';

/**
 * Customer-facing P15 effective pricing + P13 tier progress adapter (task-27).
 *
 * The backend contract (backend-core, task-24) is:
 * - Customer catalogue SKUs carry `pricing` (base / effective / priceSource /
 *   tierDiscountBps / promotion / discountCents / blockedPolicy / pricingMode).
 * - Cart items carry `baseUnitPriceCents`, `effectiveUnitPriceCents`,
 *   `unitPriceCents` (= effective), `priceSource`, `tierDiscountBps`,
 *   `promotion`, `blockedPolicy`; the cart itself carries `pricingMode`.
 * - `GET /api/customer/tier` (alias `GET /api/catalog/tier`) returns tier,
 *   discountBps, rollingPurchaseCents, nextTier, isHighestTier, downgrade,
 *   noHistory, evaluatedAt. The admin preview mirrors it at
 *   `GET /api/admin/catalog/preview/companies/:companyId/tier` and in the
 *   preview payload as top-level `tier`.
 *
 * All amounts are integer USD cents. This module only reads/normalizes
 * server-authored values; it never computes authoritative prices or invents
 * missing policy results. Legacy 4B responses without pricing fields fall back
 * to `base_reference` and the SKU's `basePriceCents` unchanged.
 */

type Rec = Record<string, unknown>;

function asRecord(value: unknown): Rec | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Rec) : null;
}

function toInt(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value);
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return Math.trunc(parsed);
  }
  return null;
}

function toNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function toText(value: unknown): string | null {
  if (typeof value === 'string' && value.trim() !== '') return value;
  return null;
}

function toBool(value: unknown): boolean {
  return value === true;
}

function pick(record: Rec | null, ...keys: string[]): unknown {
  if (!record) return undefined;
  for (const key of keys) {
    if (record[key] !== undefined && record[key] !== null) return record[key];
  }
  return undefined;
}

export type CustomerPricingMode = 'v1_engine' | 'base_reference';

export type CustomerPriceSource =
  | 'base_price'
  | 'tier_discount'
  | 'promotion'
  | 'tier_promotion'
  | 'manual_override'
  | '';

export interface CustomerPromotionView {
  id: string | null;
  name: string;
  discountType: string | null;
  unitPriceCents: number | null;
  tierStackable: boolean;
}

export interface CustomerPriceView {
  pricingMode: CustomerPricingMode;
  pricingVersion: string | null;
  baseUnitPriceCents: number;
  effectiveUnitPriceCents: number;
  priceSource: CustomerPriceSource;
  tierDiscountBps: number | null;
  tierUnitPriceCents: number | null;
  promotion: CustomerPromotionView | null;
  discountCents: number;
  blockedPolicy: boolean;
  evaluatedAt: string | null;
  /** True when a positive discount is actually applied (never for blocked policy). */
  isDiscounted: boolean;
  /** True when the server evaluated the v1 engine (tier/promotion/floor policy). */
  isEngine: boolean;
}

const PRICE_SOURCES = new Set<CustomerPriceSource>([
  'base_price',
  'tier_discount',
  'promotion',
  'tier_promotion',
  'manual_override',
]);

function normalizePriceSource(value: unknown): CustomerPriceSource {
  const raw = toText(value);
  if (!raw) return '';
  // Engine-internal aliases → 011 snapshot vocabulary.
  const alias: Record<string, CustomerPriceSource> = {
    base: 'base_price',
    tier: 'tier_discount',
    promotion_stacked: 'tier_promotion',
    manual: 'manual_override',
  };
  const mapped = (alias[raw] ?? raw) as CustomerPriceSource;
  return PRICE_SOURCES.has(mapped) ? mapped : '';
}

function normalizePromotion(value: unknown): CustomerPromotionView | null {
  const record = asRecord(value);
  if (!record) return null;
  const name = toText(pick(record, 'name', 'promotionName', 'title'));
  const id = toText(pick(record, 'id', 'promotionId'));
  if (!name && !id) return null;
  return {
    id,
    name: name ?? '',
    discountType: toText(pick(record, 'discountType', 'kind', 'type')),
    unitPriceCents: toInt(pick(record, 'unitPriceCents', 'fixedUnitPriceCents')),
    tierStackable: toBool(pick(record, 'tierStackable', 'stackWithTier')),
  };
}

function normalizeMode(value: unknown): CustomerPricingMode | null {
  const raw = toText(value);
  if (raw === 'v1_engine' || raw === 'base_reference') return raw;
  return null;
}

function basePriceFromRecord(
  pricing: Rec | null,
  source: Rec,
  fallbackBaseCents: number
): number {
  return (
    toInt(pick(pricing, 'baseUnitPriceCents', 'basePriceCents', 'base_price_cents')) ??
    toInt(pick(source, 'basePriceCents', 'base_price_cents')) ??
    fallbackBaseCents
  );
}

/**
 * Normalize a customer catalogue SKU's `pricing` object. Falls back to the SKU's
 * legacy `basePriceCents` when the backend has not evaluated v1 pricing.
 */
export function normalizeCustomerSkuPricing(rawSku: unknown, fallbackBaseCents = 0): CustomerPriceView {
  const sku = asRecord(rawSku) ?? {};
  const nested = asRecord(
    pick(sku, 'pricing', 'customerPricing', 'effectivePricing', 'price')
  );
  const source = nested ?? sku;
  const baseUnitPriceCents = basePriceFromRecord(nested, sku, fallbackBaseCents);
  const explicitMode = normalizeMode(pick(source, 'pricingMode', 'pricing_mode'));
  const rawEffective = toInt(
    pick(source, 'effectiveUnitPriceCents', 'effectivePriceCents', 'finalUnitPriceCents')
  );
  const rawSource = normalizePriceSource(pick(source, 'priceSource', 'price_source'));
  const rawTierBps = toInt(pick(source, 'tierDiscountBps', 'tierDiscountBp', 'tier_discount_bps'));
  const rawPromotion = normalizePromotion(pick(source, 'promotion', 'appliedPromotion'));
  const rawBlocked = toBool(pick(source, 'blockedPolicy', 'blocked_policy'));
  const engineSignals =
    nested !== null ||
    rawEffective !== null ||
    rawSource !== '' ||
    rawTierBps !== null ||
    rawPromotion !== null ||
    rawBlocked;
  const pricingMode: CustomerPricingMode =
    explicitMode ?? (engineSignals ? 'v1_engine' : 'base_reference');
  const isEngine = pricingMode === 'v1_engine';
  const effectiveCandidate = rawEffective ?? baseUnitPriceCents;
  // Defensive: when policy is blocked (or no engine fields exist), show base price.
  const blockedPolicy = rawBlocked;
  const effectiveUnitPriceCents = isEngine && !blockedPolicy ? effectiveCandidate : baseUnitPriceCents;
  const priceSource: CustomerPriceSource =
    isEngine && !blockedPolicy
      ? rawSource || (effectiveUnitPriceCents < baseUnitPriceCents ? 'tier_discount' : 'base_price')
      : 'base_price';
  const tierDiscountBps = isEngine && !blockedPolicy ? rawTierBps : null;
  const tierUnitPriceCents = isEngine && !blockedPolicy
    ? toInt(pick(source, 'tierUnitPriceCents', 'tierPriceCents'))
    : null;
  const promotion = isEngine && !blockedPolicy ? rawPromotion : null;
  const computedDiscount = Math.max(0, baseUnitPriceCents - effectiveUnitPriceCents);
  const serverDiscount = toInt(pick(source, 'discountCents', 'discount_cents'));
  const discountCents = isEngine && !blockedPolicy ? serverDiscount ?? computedDiscount : 0;
  return {
    pricingMode,
    pricingVersion:
      toText(pick(source, 'pricingVersion', 'pricing_version', 'engineVersion', 'policyVersion')) ??
      null,
    baseUnitPriceCents,
    effectiveUnitPriceCents,
    priceSource,
    tierDiscountBps,
    tierUnitPriceCents,
    promotion,
    discountCents,
    blockedPolicy,
    evaluatedAt: toText(pick(source, 'evaluatedAt', 'quotedAt', 'asOf')),
    isDiscounted: effectiveUnitPriceCents < baseUnitPriceCents && discountCents > 0,
    isEngine,
  };
}

export interface CustomerCartPricingView {
  pricingMode: CustomerPricingMode;
  pricingVersion: string | null;
  referenceTotalCents: number;
  priceNote: string;
}

/** Normalize cart-level pricing metadata. */
export function normalizeCartPricing(rawCart: unknown): CustomerCartPricingView {
  const cart = asRecord(rawCart) ?? {};
  return {
    pricingMode: normalizeMode(pick(cart, 'pricingMode', 'pricing_mode')) ?? 'base_reference',
    pricingVersion: toText(pick(cart, 'pricingVersion', 'pricing_version')),
    referenceTotalCents: toInt(pick(cart, 'referenceTotalCents', 'reference_total_cents')) ?? 0,
    priceNote: toText(pick(cart, 'priceNote', 'price_note')) ?? '',
  };
}

/**
 * Normalize a visible cart item's effective price. Restricted items (no price
 * metadata by design) return null and must keep their existing rendering.
 */
export function normalizeCartItemPricing(
  rawItem: unknown,
  cartMode: CustomerPricingMode = 'base_reference'
): CustomerPriceView | null {
  const item = asRecord(rawItem);
  if (!item) return null;
  if (toBool(item.detailsRestricted)) return null;
  if (!toText(pick(item, 'skuId', 'sku_id'))) return null;
  const unit = toInt(pick(item, 'unitPriceCents', 'unit_price_cents'));
  const nested = asRecord(pick(item, 'pricing'));
  const source = nested ?? item;
  const baseUnitPriceCents =
    toInt(pick(source, 'baseUnitPriceCents', 'base_price_cents', 'basePriceCents')) ??
    unit ??
    0;
  const explicitMode = normalizeMode(pick(source, 'pricingMode', 'pricing_mode'));
  const rawEffective = toInt(
    pick(source, 'effectiveUnitPriceCents', 'effective_price_cents', 'effectivePriceCents')
  );
  const rawSource = normalizePriceSource(pick(source, 'priceSource', 'price_source'));
  const rawTierBps = toInt(pick(source, 'tierDiscountBps', 'tierDiscountBp', 'tier_discount_bps'));
  const rawPromotion = normalizePromotion(pick(source, 'promotion', 'appliedPromotion'));
  const rawBlocked = toBool(pick(source, 'blockedPolicy', 'blocked_policy'));
  const pricingMode: CustomerPricingMode = explicitMode ?? cartMode;
  const isEngine = pricingMode === 'v1_engine';
  const effectiveUnitPriceCents =
    isEngine && !rawBlocked
      ? rawEffective ?? unit ?? baseUnitPriceCents
      : baseUnitPriceCents;
  const priceSource: CustomerPriceSource =
    isEngine && !rawBlocked
      ? rawSource || (effectiveUnitPriceCents < baseUnitPriceCents ? 'tier_discount' : 'base_price')
      : 'base_price';
  const computedDiscount = Math.max(0, baseUnitPriceCents - effectiveUnitPriceCents);
  const serverDiscount = toInt(pick(source, 'discountCents', 'discount_cents'));
  return {
    pricingMode,
    pricingVersion: toText(pick(source, 'pricingVersion', 'pricing_version', 'engineVersion')) ?? null,
    baseUnitPriceCents,
    effectiveUnitPriceCents,
    priceSource,
    tierDiscountBps: isEngine && !rawBlocked ? rawTierBps : null,
    tierUnitPriceCents:
      isEngine && !rawBlocked
        ? toInt(pick(source, 'tierUnitPriceCents', 'tier_price_cents'))
        : null,
    promotion: isEngine && !rawBlocked ? rawPromotion : null,
    discountCents: isEngine && !rawBlocked ? serverDiscount ?? computedDiscount : 0,
    blockedPolicy: rawBlocked,
    evaluatedAt: toText(pick(source, 'evaluatedAt', 'evaluated_at')) ?? null,
    isDiscounted: effectiveUnitPriceCents < baseUnitPriceCents && computedDiscount > 0,
    isEngine,
  };
}

// ---------------------------------------------------------------------------
// P13 customer tier progress
// ---------------------------------------------------------------------------

export interface CustomerTierSummary {
  id: string | null;
  code: string | null;
  name: string;
  nameEn: string | null;
  discountBps: number;
  minPurchaseCents: number | null;
  sortOrder: number | null;
}

export interface CustomerNextTier {
  id: string | null;
  code: string | null;
  name: string;
  nameEn: string | null;
  minPurchaseCents: number;
  gapCents: number | null;
  discountBps: number | null;
}

export interface CustomerTierDowngrade {
  noPurchaseMonths: number | null;
  intervalMonths: number | null;
  monthsSinceLastPurchase: number | null;
  lastPurchaseAt: string | null;
  referenceAt: string | null;
  noPurchaseDueAt: string | null;
  lastDowngradeAt: string | null;
  nextReviewAt: string | null;
}

export interface CustomerTierView {
  tier: CustomerTierSummary | null;
  discountBps: number;
  rollingPurchaseCents: number | null;
  windowMonths: number | null;
  windowStart: string | null;
  windowEnd: string | null;
  nextTier: CustomerNextTier | null;
  isHighestTier: boolean;
  downgrade: CustomerTierDowngrade | null;
  noHistory: boolean;
  evaluatedAt: string | null;
}

function normalizeTierName(record: Rec | null): { name: string; nameEn: string | null } {
  const name = toText(pick(record, 'name')) ?? ''; // Chinese display name (configured)
  const nameEn = toText(pick(record, 'nameEn', 'name_en'));
  return { name: name || nameEn || '', nameEn };
}

/**
 * Normalize the customer tier payload. Returns null for non-object payloads;
 * a payload with `tier: null` (new/no-tier customer) is normalized as a valid
 * view with no current tier so the UI can show the empty/N/A state honestly.
 */
export function normalizeCustomerTier(raw: unknown): CustomerTierView | null {
  const record = asRecord(raw);
  if (!record) return null;
  const tierRecord = asRecord(record.tier);
  const tierName = normalizeTierName(tierRecord);
  const discountBps = toInt(
    pick(tierRecord, 'discountBps', 'discount_bp', 'discountBps') ?? pick(record, 'discountBps', 'discount_bp')
  );
  const rollingPurchaseCents = toInt(
    pick(
      record,
      'rollingPurchaseCents',
      'rolling_purchase_cents',
      'effectivePurchaseCents',
      'effective_purchase_cents'
    )
  );
  const nextRecord = asRecord(record.nextTier ?? record.next_tier);
  const nextName = normalizeTierName(nextRecord);
  const nextMin =
    toInt(pick(nextRecord, 'minPurchaseCents', 'min_purchase_cents', 'thresholdCents')) ?? null;
  const nextGapRaw = toInt(pick(nextRecord, 'gapCents', 'gap_cents'));
  const nextGap =
    nextGapRaw ??
    (nextMin !== null && rollingPurchaseCents !== null
      ? Math.max(0, nextMin - rollingPurchaseCents)
      : null);
  const nextTier: CustomerNextTier | null = nextRecord
    ? {
        id: toText(pick(nextRecord, 'id')),
        code: toText(pick(nextRecord, 'code')),
        name: nextName.name || nextName.nameEn || '',
        nameEn: nextName.nameEn,
        minPurchaseCents: nextMin ?? 0,
        gapCents: nextGap,
        discountBps: toInt(pick(nextRecord, 'discountBps', 'discount_bp')),
      }
    : null;
  const downgradeRecord = asRecord(record.downgrade ?? record.downgradeInfo ?? record.downgrade_info);
  const downgrade: CustomerTierDowngrade | null = downgradeRecord
    ? {
        noPurchaseMonths: toInt(
          pick(
            downgradeRecord,
            'noPurchaseMonths',
            'no_purchase_months',
            'tierDowngradeNoPurchaseMonths'
          ) ?? pick(record, 'noPurchaseDowngradeMonths', 'tier_downgrade_no_purchase_months')
        ),
        intervalMonths: toInt(
          pick(downgradeRecord, 'intervalMonths', 'interval_months') ??
            pick(record, 'downgradeIntervalMonths', 'tier_downgrade_interval_months')
        ),
        monthsSinceLastPurchase: toNumber(
          pick(downgradeRecord, 'monthsSinceLastPurchase', 'months_since_last_purchase')
        ),
        lastPurchaseAt: toText(pick(downgradeRecord, 'lastPurchaseAt', 'last_purchase_at')),
        referenceAt: toText(pick(downgradeRecord, 'referenceAt', 'reference_at')),
        noPurchaseDueAt: toText(pick(downgradeRecord, 'noPurchaseDueAt', 'no_purchase_due_at')),
        lastDowngradeAt: toText(pick(downgradeRecord, 'lastDowngradeAt', 'last_downgrade_at')),
        nextReviewAt: toText(pick(downgradeRecord, 'nextReviewAt', 'next_review_at')),
      }
    : null;
  return {
    tier: tierRecord
      ? {
          id: toText(pick(tierRecord, 'id')),
          code: toText(pick(tierRecord, 'code')),
          name: tierName.name,
          nameEn: tierName.nameEn,
          discountBps: discountBps ?? 0,
          minPurchaseCents: toInt(
            pick(tierRecord, 'minPurchaseCents', 'min_purchase_cents', 'thresholdCents')
          ),
          sortOrder: toInt(pick(tierRecord, 'sortOrder', 'sort_order')),
        }
      : null,
    discountBps: discountBps ?? 0,
    rollingPurchaseCents,
    windowMonths: toInt(pick(record, 'windowMonths', 'window_months')),
    windowStart: toText(pick(record, 'windowStart', 'window_start')),
    windowEnd: toText(pick(record, 'windowEnd', 'window_end')),
    nextTier,
    isHighestTier: toBool(pick(record, 'isHighestTier', 'is_highest_tier')),
    downgrade,
    noHistory: toBool(pick(record, 'noHistory', 'no_history')),
    evaluatedAt: toText(pick(record, 'evaluatedAt', 'evaluated_at')),
  };
}

/** Read the preview payload's top-level `tier` object, when the backend provides it. */
export function extractPreviewTier(previewPayload: unknown): unknown {
  const record = asRecord(previewPayload);
  if (!record || !Object.prototype.hasOwnProperty.call(record, 'tier')) return undefined;
  return record.tier;
}

export type CustomerTierLoadResult =
  | { state: 'ok'; data: CustomerTierView | null }
  | { state: 'hidden'; reason: 'forbidden' | 'missing' | 'unavailable' }
  | { state: 'error' };

function statusOf(error: unknown): number | null {
  return error instanceof AuthApiError ? error.status : null;
}

function isMissingOrForbidden(error: unknown): boolean {
  const status = statusOf(error);
  return status === 403 || status === 404;
}

async function fetchTierPayload(path: string): Promise<unknown> {
  return apiJson<unknown>('GET', path);
}

/** Unwrap `{ tier: <CustomerTierProgressDto> }` from the preview tier endpoint. */
function unwrapPreviewTierEnvelope(payload: unknown): unknown {
  const record = asRecord(payload);
  if (!record || !Object.prototype.hasOwnProperty.call(record, 'tier')) return payload;
  const inner = asRecord(record.tier);
  if (
    inner &&
    ('rollingPurchaseCents' in inner ||
      'windowMonths' in inner ||
      'nextTier' in inner ||
      'evaluatedAt' in inner ||
      'noHistory' in inner)
  ) {
    return inner;
  }
  return payload;
}

export interface LoadCustomerTierOptions {
  /** Admin read-only preview: use the preview endpoint / payload instead of the customer session. */
  previewCompanyId?: string;
  /** Tier object already present in the preview payload (top-level `tier`); may be null. */
  previewTier?: unknown;
}

/**
 * Load the customer tier progress.
 * - Customer session: `/api/customer/tier`, falling back to the `/api/catalog/tier`
 *   alias while the customer router is being mounted; 403/404 hide the card.
 * - Admin preview: use `previewTier` from the preview payload when present, else
 *   try the admin preview tier endpoint; any 403/404/error hides silently so the
 *   preview never fabricates tier data or writes customer preferences.
 */
export async function loadCustomerTier(
  options: LoadCustomerTierOptions = {}
): Promise<CustomerTierLoadResult> {
  const { previewCompanyId, previewTier } = options;
  if (previewTier !== undefined) {
    const normalized = normalizeCustomerTier(previewTier);
    return normalized ? { state: 'ok', data: normalized } : { state: 'hidden', reason: 'unavailable' };
  }
  if (previewCompanyId) {
    try {
      const payload = await fetchTierPayload(
        `/api/admin/catalog/preview/companies/${encodeURIComponent(previewCompanyId)}/tier`
      );
      // The preview endpoint wraps the DTO as `{ tier: <CustomerTierProgressDto> }`;
      // the catalogue preview payload exposes the DTO directly as top-level `tier`.
      const normalized = normalizeCustomerTier(unwrapPreviewTierEnvelope(payload));
      return normalized
        ? { state: 'ok', data: normalized }
        : { state: 'hidden', reason: 'unavailable' };
    } catch (error) {
      if (isMissingOrForbidden(error)) {
        return { state: 'hidden', reason: statusOf(error) === 403 ? 'forbidden' : 'missing' };
      }
      // Preview is an optional, read-only convenience: never show errors or fake data.
      return { state: 'hidden', reason: 'unavailable' };
    }
  }
  try {
    try {
      const payload = await fetchTierPayload('/api/customer/tier');
      const normalized = normalizeCustomerTier(payload);
      return normalized ? { state: 'ok', data: normalized } : { state: 'error' };
    } catch (error) {
      if (statusOf(error) !== 404) throw error;
      // Alias mounted before the customer router: same payload.
      const payload = await fetchTierPayload('/api/catalog/tier');
      const normalized = normalizeCustomerTier(payload);
      return normalized ? { state: 'ok', data: normalized } : { state: 'error' };
    }
  } catch (error) {
    if (isMissingOrForbidden(error)) {
      return { state: 'hidden', reason: statusOf(error) === 403 ? 'forbidden' : 'missing' };
    }
    return { state: 'error' };
  }
}

/**
 * Customer-facing price note. v1 engine orders/carts use business copy with no
 * internal phase wording; legacy 4B notes keep their existing mapping.
 */
export function customerCartPriceNote(
  locale: CustomerLocale,
  pricingMode: string | null | undefined,
  priceNote: string | null | undefined
): string {
  if (pricingMode === 'v1_engine') {
    return customerText(
      locale,
      'Prices shown include your tier discount and active promotions. Final prices are confirmed by sales before the order is confirmed.'
    );
  }
  return customerPriceNote(locale, priceNote);
}
