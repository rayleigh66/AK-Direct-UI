import type { PoolClient } from 'pg';
import type { DbPool } from '../db/pool.js';
import { HttpError } from '../http/errors.js';
import {
  PRICING_ENGINE_VERSION,
  SNAPSHOT_PRICE_SOURCE,
  assessUnitPrice,
  type AutoPriceSource,
  type AutoQuoteResult,
  type FloorException,
  type PriceSource,
  type PricingPolicy,
} from '../pricing/engine.js';
import {
  computeCompanyQuotes,
  loadActiveFloorExceptionsForSkus,
  loadFloorPricesForSkus,
  loadPricingPolicy,
  loadPromotionDisplayInfo,
  type PromotionDisplayInfo,
} from '../pricing/service.js';
import { quoteHasV1Context } from '../pricing/customerPricing.js';
import {
  PRICING_VERSION,
  V1_PRICING_MODE,
  V1_PRICING_VERSION,
  type OrderPriceSource,
  type OrderPricingMode,
} from './validation.js';

type Queryable = Pick<DbPool, 'query'>;

/**
 * P15 order pricing orchestration.
 *
 * - Submission computes each line's reference price once, using the unified
 *   engine (tier -> promotion -> floor gate), and stores the policy context in
 *   the immutable SUBMITTED history event. Later promo expiry / tier changes /
 *   price configuration changes never rewrite that reference price (R04-Q09).
 * - Every plan version gets an immutable `order_pricing_snapshots(+lines)`
 *   containing the reference context, current floor/exception view, manual
 *   override, breakdown and per-line floor assessment.
 * - Acceptance and confirmation revalidate the CURRENT floor and exception
 *   state against the stored policy binding; a below-floor line needs either a
 *   valid exception or an APPROVED `BELOW_FLOOR` approval bound to the exact
 *   plan fingerprint/epoch and covering every currently below-floor SKU.
 */

export interface PolicyBinding {
  priceSource: PriceSource;
  tierId: string | null;
  promotionId: string | null;
}

export const MANUAL_POLICY: PolicyBinding = { priceSource: 'manual', tierId: null, promotionId: null };
export const BASE_POLICY: PolicyBinding = { priceSource: 'base', tierId: null, promotionId: null };

export interface ReferenceLinePricing {
  skuId: string;
  baseUnitPriceCents: number;
  referenceUnitPriceCents: number;
  priceSource: OrderPriceSource;
  tierDiscountBps: number | null;
  tierUnitPriceCents: number | null;
  promotionId: string | null;
  promotionUnitPriceCents: number | null;
  promotionName: string | null;
  promotionDiscountType: 'FIXED_UNIT_PRICE' | 'PERCENTAGE' | null;
  blockedPolicy: boolean;
  computedUnitPriceCents: number | null;
  policy: PolicyBinding;
}

export interface SubmissionPricingContext {
  pricingMode: OrderPricingMode;
  pricingVersion: string;
  evaluatedAt: string;
  tierId: string | null;
  promotionIds: string[];
  exceptionIds: string[];
  lines: Record<string, ReferenceLinePricing>;
}

export interface OrderReferencePricing {
  pricingMode: OrderPricingMode;
  pricingVersion: string;
  evaluatedAt: string;
  tierId: string | null;
  policy: PricingPolicy;
  promotionIds: string[];
  exceptionIds: string[];
  lines: Map<string, ReferenceLinePricing>;
}

function policyFromQuote(quote: AutoQuoteResult): { policy: PolicyBinding; tierDiscountBps: number | null; tierUnitPriceCents: number | null; promotionUnitPriceCents: number | null } {
  if (quote.status === 'blocked') {
    return { policy: BASE_POLICY, tierDiscountBps: null, tierUnitPriceCents: null, promotionUnitPriceCents: null };
  }
  const source = quote.priceSource;
  let policy: PolicyBinding;
  if (source === 'tier') {
    policy = { priceSource: 'tier', tierId: quote.tier?.tierId ?? null, promotionId: null };
  } else if (source === 'promotion') {
    policy = { priceSource: 'promotion', tierId: null, promotionId: quote.promotion?.id ?? null };
  } else if (source === 'promotion_stacked') {
    policy = {
      priceSource: 'promotion_stacked',
      tierId: quote.tier?.tierId ?? null,
      promotionId: quote.promotion?.id ?? null,
    };
  } else {
    policy = BASE_POLICY;
  }
  return {
    policy,
    tierDiscountBps: quote.tierApplied ? quote.tier?.discountBps ?? null : null,
    tierUnitPriceCents: quote.tierApplied ? quote.tierUnitPriceCents : null,
    promotionUnitPriceCents: quote.promotion?.promotionUnitPriceCents ?? null,
  };
}

/**
 * Computes the submission reference price for each SKU. A policy blocked by a
 * floor (automatic tier/promotion below floor without a valid exception) does
 * not produce an invalid price: the base price applies and `blockedPolicy`
 * records that the discount was blocked (R09-Q05).
 */
export async function computeOrderReferencePricing(
  db: Queryable,
  companyId: string,
  skuIds: string[],
  effectiveAt?: Date
): Promise<OrderReferencePricing> {
  const quoteResult = await computeCompanyQuotes(db, companyId, skuIds, effectiveAt);
  const promotionInfo = await loadPromotionDisplayInfo(
    db,
    quoteResult.quotes
      .map(entry => entry.quote.promotion?.id)
      .filter((id): id is string => Boolean(id))
  );
  const lines = new Map<string, ReferenceLinePricing>();
  let v1 = false;
  const promotionIds = new Set<string>();
  const exceptionIds = new Set<string>();
  let tierId: string | null = null;
  for (const entry of quoteResult.quotes) {
    const quote = entry.quote;
    if (quoteHasV1Context(quote)) v1 = true;
    if (quote.tier?.tierId) tierId = quote.tier.tierId;
    const built = policyFromQuote(quote);
    const info: PromotionDisplayInfo | undefined = quote.promotion
      ? promotionInfo.get(quote.promotion.id)
      : undefined;
    const blocked = quote.status === 'blocked';
    const effective = blocked ? quote.baseUnitPriceCents : quote.unitPriceCents;
    const source: OrderPriceSource = blocked
      ? 'base_price'
      : (SNAPSHOT_PRICE_SOURCE[quote.priceSource] as OrderPriceSource);
    if (!blocked) {
      if (quote.promotion) promotionIds.add(quote.promotion.id);
      if (quote.matchedExceptionId) exceptionIds.add(quote.matchedExceptionId);
    }
    lines.set(entry.skuId, {
      skuId: entry.skuId,
      baseUnitPriceCents: quote.baseUnitPriceCents,
      referenceUnitPriceCents: effective,
      priceSource: source,
      tierDiscountBps: blocked ? null : built.tierDiscountBps,
      tierUnitPriceCents: blocked ? null : built.tierUnitPriceCents,
      promotionId: blocked ? null : quote.promotion?.id ?? null,
      promotionUnitPriceCents: blocked ? null : built.promotionUnitPriceCents,
      promotionName: blocked ? null : info?.name ?? null,
      promotionDiscountType: blocked
        ? null
        : info?.discountType ??
          (quote.promotion
            ? quote.promotion.kind === 'fixed_unit_price'
              ? 'FIXED_UNIT_PRICE'
              : 'PERCENTAGE'
            : null),
      blockedPolicy: blocked,
      computedUnitPriceCents: blocked ? quote.computedUnitPriceCents : quote.unitPriceCents,
      policy: built.policy,
    });
  }
  const pricingMode: OrderPricingMode = v1 ? V1_PRICING_MODE : 'base_reference';
  return {
    pricingMode,
    pricingVersion: v1 ? V1_PRICING_VERSION : PRICING_VERSION,
    evaluatedAt: quoteResult.evaluatedAt,
    tierId,
    policy: quoteResult.policy,
    promotionIds: [...promotionIds].sort(),
    exceptionIds: [...exceptionIds].sort(),
    lines,
  };
}

/** Serialises the reference context for storage in the SUBMITTED event. */
export function buildSubmissionPricingContext(
  pricing: OrderReferencePricing,
  linesInOrder: string[]
): SubmissionPricingContext {
  const serialized: Record<string, ReferenceLinePricing> = {};
  for (const skuId of linesInOrder) {
    const line = pricing.lines.get(skuId);
    if (line) serialized[skuId] = line;
  }
  return {
    pricingMode: pricing.pricingMode,
    pricingVersion: pricing.pricingVersion,
    evaluatedAt: pricing.evaluatedAt,
    tierId: pricing.tierId,
    promotionIds: pricing.promotionIds,
    exceptionIds: pricing.exceptionIds,
    lines: serialized,
  };
}

function isPolicyBinding(value: unknown): value is PolicyBinding {
  if (!value || typeof value !== 'object') return false;
  const raw = value as Record<string, unknown>;
  const source = raw.priceSource;
  const tierId = raw.tierId;
  const promotionId = raw.promotionId;
  if (source !== 'base' && source !== 'tier' && source !== 'promotion' && source !== 'promotion_stacked' && source !== 'manual') {
    return false;
  }
  if (tierId !== null && typeof tierId !== 'string') return false;
  if (promotionId !== null && typeof promotionId !== 'string') return false;
  if (source === 'base' || source === 'manual') return tierId === null && promotionId === null;
  if (source === 'tier') return typeof tierId === 'string' && promotionId === null;
  if (source === 'promotion') return tierId === null && typeof promotionId === 'string';
  return typeof tierId === 'string' && typeof promotionId === 'string';
}

/**
 * Resolves the policy binding that produced a stored price from snapshot/plan
 * columns + breakdown. Manual prices always resolve to `manual` (only unbound
 * exceptions may cover them); auto prices use the recorded reference policy
 * and fall back to base for legacy rows without a breakdown.
 */
export function resolveLinePolicy(source: {
  priceSource?: string | null;
  priceChanged?: boolean;
  breakdown?: unknown;
}): PolicyBinding {
  if (source.priceSource === 'manual_override') return MANUAL_POLICY;
  if ((source.priceSource === null || source.priceSource === undefined) && source.priceChanged === true) {
    return MANUAL_POLICY;
  }
  const breakdown =
    source.breakdown && typeof source.breakdown === 'object'
      ? (source.breakdown as Record<string, unknown>)
      : {};
  const direct = breakdown.policy;
  if (isPolicyBinding(direct)) return direct;
  const reference = breakdown.reference;
  if (reference && typeof reference === 'object') {
    const nested = (reference as Record<string, unknown>).policy;
    if (isPolicyBinding(nested)) return nested;
  }
  return BASE_POLICY;
}

/** Loads the stored submission-time reference context from the SUBMITTED event. */
export async function loadSubmissionPricingContext(
  db: Queryable,
  orderId: string
): Promise<SubmissionPricingContext | null> {
  const rows = await db.query<{ details: Record<string, unknown> }>(
    `SELECT details FROM order_status_history
      WHERE order_id = $1 AND event_type = 'SUBMITTED'
      ORDER BY created_at DESC, id DESC LIMIT 1`,
    [orderId]
  );
  const raw = rows.rows[0]?.details?.pricing;
  if (!raw || typeof raw !== 'object') return null;
  const context = raw as Record<string, unknown>;
  if (context.lines === null || typeof context.lines !== 'object') return null;
  return {
    pricingMode: context.pricingMode === 'v1_engine' ? 'v1_engine' : 'base_reference',
    pricingVersion: typeof context.pricingVersion === 'string' ? context.pricingVersion : PRICING_VERSION,
    evaluatedAt: typeof context.evaluatedAt === 'string' ? context.evaluatedAt : new Date(0).toISOString(),
    tierId: typeof context.tierId === 'string' ? context.tierId : null,
    promotionIds: Array.isArray(context.promotionIds) ? context.promotionIds.filter((id): id is string => typeof id === 'string') : [],
    exceptionIds: Array.isArray(context.exceptionIds) ? context.exceptionIds.filter((id): id is string => typeof id === 'string') : [],
    lines: context.lines as Record<string, ReferenceLinePricing>,
  };
}

export async function loadCurrentFloorState(
  db: Queryable,
  skuIds: string[]
): Promise<{ floors: Map<string, number | null>; exceptions: Map<string, FloorException[]> }> {
  const [floors, exceptions] = await Promise.all([
    loadFloorPricesForSkus(db, skuIds),
    loadActiveFloorExceptionsForSkus(db, skuIds),
  ]);
  return { floors, exceptions };
}

// --- Plan snapshot construction ---------------------------------------------

export interface PlanPricingItem {
  id: string;
  line_number: number;
  sku_id: string;
  sku_code: string;
  base_unit_price_cents: number;
  reference_unit_price_cents: number;
  price_source: string;
}

export interface PlanPricingInputLine {
  skuId: string;
  quantity: number;
  unitPriceCents: number;
}

export interface PlanPricingLineResult {
  item: PlanPricingItem;
  skuId: string;
  skuCode: string;
  quantity: number;
  baseUnitPriceCents: number;
  referenceUnitPriceCents: number;
  unitPriceCents: number;
  lineTotalCents: number;
  priceSource: OrderPriceSource;
  manualOverride: boolean;
  tierDiscountBps: number | null;
  tierUnitPriceCents: number | null;
  promotionId: string | null;
  promotionUnitPriceCents: number | null;
  floorPriceCents: number | null;
  belowFloor: boolean;
  floorExceptionId: string | null;
  breakdown: Record<string, unknown>;
  policy: PolicyBinding;
  referenceContext: ReferenceLinePricing | null;
}

export interface FloorSnapshotLine {
  skuId: string;
  skuCode: string;
  effectiveUnitPriceCents: number;
  floorPriceCents: number;
}

export interface PlanPricingResult {
  pricingMode: OrderPricingMode;
  lines: PlanPricingLineResult[];
  totalCents: number;
  quantityTotal: number;
  belowFloor: boolean;
  belowFloorSkuIds: string[];
  requiresBelowFloorApproval: boolean;
  tierId: string | null;
  tierDiscountBps: number | null;
  promotionIds: string[];
  exceptionIds: string[];
  floorSnapshot: Record<string, unknown>;
  inputSnapshot: Record<string, unknown>;
}

export interface BuildPlanPricingArgs {
  companyId: string;
  pricingMode: OrderPricingMode;
  pricingVersion: string;
  items: PlanPricingItem[];
  requested: Map<string, PlanPricingInputLine>;
  submission: SubmissionPricingContext | null;
  effectiveAt: Date;
}

/**
 * Builds the complete pricing view for one plan version: effective prices,
 * current floor/exception assessment, snapshot line fields and approval
 * requirements. Automatic/reference lines below the current floor without a
 * valid exception are rejected (`floor_price_blocked`); manual below-floor
 * lines are allowed but require a `BELOW_FLOOR` approval (admin only).
 */
export async function buildPlanPricing(
  client: PoolClient,
  args: BuildPlanPricingArgs
): Promise<PlanPricingResult> {
  const skuIds = args.items.map(item => item.sku_id);
  const { floors, exceptions } = await loadCurrentFloorState(client, skuIds);
  const policy = await loadPricingPolicy(client);
  const evaluatedAt = args.effectiveAt.toISOString();
  const lines: PlanPricingLineResult[] = [];
  const blockedLines: FloorSnapshotLine[] = [];
  for (const item of args.items) {
    const input = args.requested.get(item.sku_id)!;
    const effective = input.unitPriceCents;
    const lineTotalCents = effective * input.quantity;
    const manualOverride = effective !== item.reference_unit_price_cents;
    const refCtx = args.submission?.lines[item.sku_id] ?? null;
    let policyBinding: PolicyBinding;
    if (manualOverride) {
      policyBinding = MANUAL_POLICY;
    } else if (refCtx && isPolicyBinding(refCtx.policy)) {
      policyBinding = refCtx.policy;
    } else if (item.price_source === 'base_price' || item.price_source === undefined || item.price_source === null) {
      policyBinding = BASE_POLICY;
    } else {
      // Legacy rows without a stored submission context: only unbound/base
      // exceptions can match; fail closed to base policy.
      policyBinding = BASE_POLICY;
    }
    const floorPriceCents = floors.get(item.sku_id) ?? null;
    const skuExceptions = exceptions.get(item.sku_id) ?? [];
    const assessment = assessUnitPrice({
      skuId: item.sku_id,
      companyId: args.companyId,
      unitPriceCents: effective,
      floorPriceCents,
      effectiveAt: args.effectiveAt,
      priceSource: policyBinding.priceSource,
      tierId: policyBinding.tierId,
      promotionId: policyBinding.promotionId,
      exceptions: skuExceptions,
    });
    const belowFloor = floorPriceCents !== null && effective < floorPriceCents;
    const coveredExceptionId = belowFloor && assessment.status === 'ok' ? assessment.matchedExceptionId : null;
    if (belowFloor && !coveredExceptionId && !manualOverride) {
      blockedLines.push({
        skuId: item.sku_id,
        skuCode: item.sku_code,
        effectiveUnitPriceCents: effective,
        floorPriceCents: floorPriceCents!,
      });
    }
    const floorExceptionId = belowFloor ? coveredExceptionId : null;
    const source: OrderPriceSource = manualOverride
      ? 'manual_override'
      : (SNAPSHOT_PRICE_SOURCE[
          (refCtx?.policy.priceSource ?? 'base') as AutoPriceSource
        ] as OrderPriceSource);
    const resolvedSource: OrderPriceSource = manualOverride
      ? 'manual_override'
      : item.price_source && item.price_source !== 'base_price'
        ? (item.price_source as OrderPriceSource)
        : source;
    const breakdown: Record<string, unknown> = {
      engineVersion: PRICING_ENGINE_VERSION,
      pricingMode: args.pricingMode,
      evaluatedAt,
      policy: policyBinding,
      reference: {
        unitPriceCents: item.reference_unit_price_cents,
        baseUnitPriceCents: item.base_unit_price_cents,
        priceSource: item.price_source,
        policy: refCtx?.policy ?? null,
        tierId: refCtx?.policy.tierId ?? null,
        tierDiscountBps: refCtx?.tierDiscountBps ?? null,
        tierUnitPriceCents: refCtx?.tierUnitPriceCents ?? null,
        promotionId: refCtx?.promotionId ?? null,
        promotionUnitPriceCents: refCtx?.promotionUnitPriceCents ?? null,
        blockedPolicy: refCtx?.blockedPolicy ?? false,
        computedUnitPriceCents: refCtx?.computedUnitPriceCents ?? null,
      },
      manual: { override: manualOverride, unitPriceCents: effective },
      floor: {
        floorPriceCents,
        belowFloor,
        exceptionId: floorExceptionId,
        assessmentStatus: assessment.status,
        blockers: assessment.blockers.map(blocker => blocker.code),
        evaluatedAt: assessment.evaluatedAt,
      },
    };
    lines.push({
      item,
      skuId: item.sku_id,
      skuCode: item.sku_code,
      quantity: input.quantity,
      baseUnitPriceCents: item.base_unit_price_cents,
      referenceUnitPriceCents: item.reference_unit_price_cents,
      unitPriceCents: effective,
      lineTotalCents,
      priceSource: resolvedSource,
      manualOverride,
      tierDiscountBps: manualOverride ? null : refCtx?.tierDiscountBps ?? null,
      tierUnitPriceCents: manualOverride ? null : refCtx?.tierUnitPriceCents ?? null,
      promotionId: manualOverride ? null : refCtx?.promotionId ?? null,
      promotionUnitPriceCents: manualOverride ? null : refCtx?.promotionUnitPriceCents ?? null,
      floorPriceCents,
      belowFloor,
      floorExceptionId,
      breakdown,
      policy: policyBinding,
      referenceContext: refCtx,
    });
  }
  if (blockedLines.length > 0) {
    const sorted = [...blockedLines].sort((a, b) => a.skuCode.localeCompare(b.skuCode));
    throw new HttpError(
      409,
      'floor_price_blocked',
      `Automatic pricing for ${sorted.map(line => line.skuCode).join(', ')} is below the current floor and no valid top-administrator exception covers it. Set a manual price at or above the floor or request a scoped exception.`,
      undefined,
      {
        skuIds: sorted.map(line => line.skuId),
        skuCodes: sorted.map(line => line.skuCode),
        floorPriceCents: sorted.length === 1 ? sorted[0]!.floorPriceCents : undefined,
        effectiveUnitPriceCents: sorted.length === 1 ? sorted[0]!.effectiveUnitPriceCents : undefined,
        lines: sorted,
      }
    );
  }
  const belowFloorLines = lines.filter(line => line.belowFloor);
  const belowFloorSkuIds = belowFloorLines.map(line => line.skuId).sort();
  const requiresBelowFloorApproval = belowFloorLines.some(line => line.floorExceptionId === null);
  const totalCents = lines.reduce((sum, line) => sum + line.lineTotalCents, 0);
  const quantityTotal = lines.reduce((sum, line) => sum + line.quantity, 0);
  const tierLine = lines.find(line => !line.manualOverride && line.tierDiscountBps !== null) ?? null;
  const tierId = tierLine?.referenceContext?.policy.tierId ?? args.submission?.tierId ?? null;
  const tierDiscountBps = tierLine?.tierDiscountBps ?? null;
  const promotionIds = [
    ...new Set(
      lines
        .map(line => (line.manualOverride ? null : line.promotionId))
        .filter((id): id is string => Boolean(id))
    ),
  ].sort();
  const exceptionIds = [...new Set(lines.map(line => line.floorExceptionId).filter((id): id is string => Boolean(id)))].sort();
  const orderLines = [...args.items].sort((a, b) => a.line_number - b.line_number);
  const floorSnapshot = {
    evaluatedAt,
    belowFloorSkuIds,
    floors: Object.fromEntries(orderLines.map(item => [item.sku_id, floors.get(item.sku_id) ?? null])),
    exceptions: orderLines.flatMap(item =>
      (exceptions.get(item.sku_id) ?? []).map(exception => ({
        id: exception.id,
        skuId: item.sku_id,
        companyId: exception.companyId,
        tierId: exception.tierId,
        promotionId: exception.promotionId,
        allowedMinUnitPriceCents: exception.minUnitPriceCents,
        validFrom: exception.startsAt,
        validUntil: exception.endsAt,
      }))
    ),
  };
  const inputSnapshot = {
    pricingMode: args.pricingMode,
    pricingVersion: args.pricingVersion,
    engineVersion: PRICING_ENGINE_VERSION,
    roundingMode: policy.roundingMode,
    evaluatedAt,
    policy: {
      tierMaxDiscountBps: policy.tierMaxDiscountBps,
      promotionMaxDiscountBps: policy.promotionMaxDiscountBps,
      roundingMode: policy.roundingMode,
    },
    tierId,
    tierDiscountBps,
    promotionIds,
    exceptionIds,
    belowFloor: belowFloorLines.length > 0,
    belowFloorSkuIds,
    reference: args.submission
      ? {
          pricingMode: args.submission.pricingMode,
          pricingVersion: args.submission.pricingVersion,
          evaluatedAt: args.submission.evaluatedAt,
          tierId: args.submission.tierId,
          promotionIds: args.submission.promotionIds,
          exceptionIds: args.submission.exceptionIds,
        }
      : null,
    floors: floorSnapshot.floors,
    exceptions: floorSnapshot.exceptions,
    lines: lines.map(line => ({
      lineNumber: line.item.line_number,
      skuId: line.skuId,
      skuCode: line.skuCode,
      quantity: line.quantity,
      baseUnitPriceCents: line.baseUnitPriceCents,
      referenceUnitPriceCents: line.referenceUnitPriceCents,
      effectiveUnitPriceCents: line.unitPriceCents,
      priceSource: line.priceSource,
      manualOverride: line.manualOverride,
      tierDiscountBps: line.tierDiscountBps,
      tierUnitPriceCents: line.tierUnitPriceCents,
      promotionId: line.promotionId,
      promotionUnitPriceCents: line.promotionUnitPriceCents,
      floorPriceCents: line.floorPriceCents,
      belowFloor: line.belowFloor,
      floorExceptionId: line.floorExceptionId,
      policy: line.policy,
    })),
  };
  return {
    pricingMode: args.pricingMode,
    lines,
    totalCents,
    quantityTotal,
    belowFloor: belowFloorLines.length > 0,
    belowFloorSkuIds,
    requiresBelowFloorApproval,
    tierId,
    tierDiscountBps,
    promotionIds,
    exceptionIds,
    floorSnapshot,
    inputSnapshot,
  };
}

// --- Floor revalidation at acceptance / confirmation ------------------------

export interface FloorLineCheck {
  skuId: string;
  skuCode: string;
  unitPriceCents: number;
  floorPriceCents: number | null;
  belowFloor: boolean;
  coveredByException: boolean;
  matchedExceptionId: string | null;
  policy: PolicyBinding;
}

export interface PlanFloorRevalidation {
  lines: FloorLineCheck[];
  belowFloorSkuIds: string[];
  belowFloorLines: FloorLineCheck[];
  exceptionsCoverAll: boolean;
  approvedBelowFloorApprovalIds: string[];
  pendingBelowFloorApprovalIds: string[];
  approvalCoversAllBelowFloor: boolean;
  approvedAnyPriceApproval: boolean;
  uncoveredSkuIds: string[];
  covered: boolean;
}

export interface RevalidatePlanFloorArgs {
  orderId: string;
  companyId: string;
  plan: { price_fingerprint: string; price_epoch: string };
  lines: Array<{
    sku_id: string;
    sku_code: string;
    unit_price_cents: number;
    price_changed: boolean;
    price_source?: string | null;
    pricing_breakdown?: unknown;
  }>;
  /** Snapshot lines by SKU; null when the plan predates snapshots. */
  snapshotLines: Map<string, { price_source: string | null; breakdown: unknown }> | null;
  effectiveAt: Date;
}

function policyByLine(
  line: RevalidatePlanFloorArgs['lines'][number],
  snapshotLines: RevalidatePlanFloorArgs['snapshotLines']
): PolicyBinding {
  const snapshot = snapshotLines?.get(line.sku_id);
  if (snapshot) {
    return resolveLinePolicy({
      priceSource: snapshot.price_source,
      priceChanged: snapshot.price_source === 'manual_override' || snapshot.price_source === null ? line.price_changed : false,
      breakdown: snapshot.breakdown,
    });
  }
  return resolveLinePolicy({
    priceSource: line.price_source ?? null,
    priceChanged: line.price_changed,
    breakdown: line.pricing_breakdown,
  });
}

interface ApprovalFloorRow {
  id: string;
  below_floor_sku_ids: string[];
}

export async function revalidatePlanFloor(
  client: PoolClient,
  args: RevalidatePlanFloorArgs
): Promise<PlanFloorRevalidation> {
  const skuIds = args.lines.map(line => line.sku_id);
  const { floors, exceptions } = await loadCurrentFloorState(client, skuIds);
  const checks: FloorLineCheck[] = args.lines.map(line => {
    const policy = policyByLine(line, args.snapshotLines);
    const floorPriceCents = floors.get(line.sku_id) ?? null;
    const belowFloor = floorPriceCents !== null && line.unit_price_cents < floorPriceCents;
    let coveredByException = false;
    let matchedExceptionId: string | null = null;
    if (belowFloor) {
      const assessment = assessUnitPrice({
        skuId: line.sku_id,
        companyId: args.companyId,
        unitPriceCents: line.unit_price_cents,
        floorPriceCents,
        effectiveAt: args.effectiveAt,
        priceSource: policy.priceSource,
        tierId: policy.tierId,
        promotionId: policy.promotionId,
        exceptions: exceptions.get(line.sku_id) ?? [],
      });
      coveredByException = assessment.status === 'ok';
      matchedExceptionId = assessment.matchedExceptionId;
    }
    return {
      skuId: line.sku_id,
      skuCode: line.sku_code,
      unitPriceCents: line.unit_price_cents,
      floorPriceCents,
      belowFloor,
      coveredByException,
      matchedExceptionId,
      policy,
    };
  });
  const belowFloorLines = checks.filter(line => line.belowFloor);
  const belowFloorSkuIds = belowFloorLines.map(line => line.skuId).sort();
  const exceptionsCoverAll = belowFloorLines.every(line => line.coveredByException);

  const approvals = await client.query<ApprovalFloorRow & { approval_kind: string; status: string }>(
    `SELECT id, approval_kind, status, below_floor_sku_ids
       FROM order_price_approvals
      WHERE order_id = $1 AND price_fingerprint = $2 AND price_epoch = $3
        AND status IN ('APPROVED', 'PENDING')
      ORDER BY requested_at DESC, id DESC`,
    [args.orderId, args.plan.price_fingerprint, args.plan.price_epoch]
  );
  const approvedBelowFloor = approvals.rows.filter(
    row => row.status === 'APPROVED' && row.approval_kind === 'BELOW_FLOOR'
  );
  const pendingBelowFloor = approvals.rows.filter(
    row => row.status === 'PENDING' && row.approval_kind === 'BELOW_FLOOR'
  );
  const approvedAnyPriceApproval = approvals.rows.some(row => row.status === 'APPROVED');
  const approvedBelowFloorApprovalIds = approvedBelowFloor.map(row => row.id);
  const pendingBelowFloorApprovalIds = pendingBelowFloor.map(row => row.id);
  let approvalCoversAllBelowFloor = false;
  if (belowFloorSkuIds.length > 0 && approvedBelowFloor.length > 0) {
    const required = new Set(belowFloorSkuIds);
    approvalCoversAllBelowFloor = approvedBelowFloor.some(row => {
      const covered = new Set(row.below_floor_sku_ids ?? []);
      for (const skuId of required) if (!covered.has(skuId)) return false;
      return true;
    });
  }
  const uncoveredSkuIds = belowFloorLines
    .filter(line => !line.coveredByException && !approvalCoversAllBelowFloor)
    .map(line => line.skuId)
    .sort();
  return {
    lines: checks,
    belowFloorSkuIds,
    belowFloorLines,
    exceptionsCoverAll,
    approvedBelowFloorApprovalIds,
    pendingBelowFloorApprovalIds,
    approvalCoversAllBelowFloor,
    approvedAnyPriceApproval,
    uncoveredSkuIds,
    covered: uncoveredSkuIds.length === 0,
  };
}

/** 409 error for acceptance/confirmation when the current floor is not covered. */
export function floorReapprovalError(result: PlanFloorRevalidation): HttpError {
  const offending = result.belowFloorLines.filter(line => result.uncoveredSkuIds.includes(line.skuId));
  const skuCodes = offending.map(line => line.skuCode).sort();
  return new HttpError(
    409,
    'floor_price_reapproval_required',
    `The price for ${skuCodes.join(', ')} is below the current floor and is not covered by a valid top-administrator exception or an approved BELOW_FLOOR price approval. Re-submit the plan for a new below-floor approval (admin only).`,
    undefined,
    {
      approvalKind: 'BELOW_FLOOR',
      belowFloorSkuIds: result.belowFloorSkuIds,
      uncoveredSkuIds: result.uncoveredSkuIds,
      skuCodes,
      pendingBelowFloorApprovalIds: result.pendingBelowFloorApprovalIds,
      lines: result.belowFloorLines.map(line => ({
        skuId: line.skuId,
        skuCode: line.skuCode,
        unitPriceCents: line.unitPriceCents,
        floorPriceCents: line.floorPriceCents,
        coveredByException: line.coveredByException,
        exceptionId: line.matchedExceptionId,
        coveredByApproval: result.approvalCoversAllBelowFloor,
      })),
    }
  );
}

/** Required 4B approval check after floor/exception revalidation. */
export function priceApprovalMissingError(result: PlanFloorRevalidation): HttpError | null {
  if (result.approvedAnyPriceApproval) return null;
  return new HttpError(
    409,
    'price_approval_required',
    'The changed price on this plan has not been approved.'
  );
}

/** Builds the BELOW_FLOOR approval payload from a plan pricing result. */
export function floorApprovalSnapshot(result: PlanPricingResult): Record<string, unknown> {
  return {
    ...result.floorSnapshot,
    snapshotPricingMode: result.pricingMode,
    snapshotPolicy: { engineVersion: PRICING_ENGINE_VERSION },
  };
}

export { V1_PRICING_MODE, V1_PRICING_VERSION };
