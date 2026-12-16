import React from 'react';
import { StatusBadge } from '../../components/v1';
import { usd } from './shared';

/**
 * P15 / P11 order-pricing view helpers.
 *
 * The backend order DTOs are extended additively by migration 011
 * (`order_pricing_snapshots`, `order_plan_lines`, `order_price_approvals`,
 * `order_confirmations`): 4B-05 fields stay valid, while new fields describe
 * the effective engine price, its source, floor/exception context, the
 * BELOW_FLOOR approval and the privileged admin proxy identity. The readers
 * below accept the concrete backend names and their documented aliases so the
 * UI degrades gracefully for legacy `base_reference` orders and for fixtures
 * that predate P15.
 */

export type PriceSourceValue =
  | 'base_price'
  | 'tier_discount'
  | 'promotion'
  | 'tier_promotion'
  | 'manual_override'
  | 'base_reference'
  | string;

export type ApprovalKindValue = 'PRICE_CHANGE' | 'BELOW_FLOOR' | string;

type Rec = Record<string, unknown>;

function asRecord(value: unknown): Rec {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Rec) : {};
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function bool(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}

function num(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) {
    return Number(value);
  }
  return undefined;
}

function firstStr(...values: unknown[]): string | undefined {
  for (const value of values) {
    const found = str(value);
    if (found !== undefined) return found;
  }
  return undefined;
}

function firstNum(...values: unknown[]): number | undefined {
  for (const value of values) {
    const found = num(value);
    if (found !== undefined) return found;
  }
  return undefined;
}

function firstBool(...values: unknown[]): boolean | undefined {
  for (const value of values) {
    const found = bool(value);
    if (found !== undefined) return found;
  }
  return undefined;
}

function firstRecord(...values: unknown[]): Rec | null {
  for (const value of values) {
    if (value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length > 0) {
      return value as Rec;
    }
  }
  return null;
}

function stringList(...values: unknown[]): string[] {
  for (const value of values) {
    if (Array.isArray(value)) {
      const list = value.map(item => String(item ?? '').trim()).filter(Boolean);
      if (list.length) return Array.from(new Set(list));
    }
  }
  return [];
}

/* ------------------------------------------------------------------ */
/* Price source vocabulary                                             */
/* ------------------------------------------------------------------ */

export const PRICE_SOURCE_KEYS: PriceSourceValue[] = [
  'base_price',
  'tier_discount',
  'promotion',
  'tier_promotion',
  'manual_override',
  'base_reference',
];

/** Engine-internal vocabulary (`base`, `tier`, `promotion`, `promotion_stacked`, `manual`) → DTO vocabulary. */
export function normalisePriceSource(value: string | undefined | null): PriceSourceValue | undefined {
  const raw = (value ?? '').trim();
  if (!raw) return undefined;
  const map: Record<string, PriceSourceValue> = {
    base: 'base_price',
    tier: 'tier_discount',
    promotion: 'promotion',
    promotion_stacked: 'tier_promotion',
    manual: 'manual_override',
    manual_override: 'manual_override',
    base_price: 'base_price',
    tier_discount: 'tier_discount',
    tier_promotion: 'tier_promotion',
    base_reference: 'base_reference',
  };
  return map[raw] ?? raw;
}

export function priceSourceLabel(source: string | undefined | null, language: 'en' | 'zh'): string {
  const normalised = normalisePriceSource(source);
  const labels: Record<string, { en: string; zh: string }> = {
    base_price: { en: 'Base price', zh: '基础价' },
    tier_discount: { en: 'Tier discount', zh: '等级折扣' },
    promotion: { en: 'Promotion', zh: '促销' },
    tier_promotion: { en: 'Tier + promotion', zh: '等级折扣 + 促销' },
    manual_override: { en: 'Manual override', zh: '人工改价' },
    base_reference: { en: 'Base reference', zh: '基础参考价' },
  };
  if (normalised && labels[normalised]) return language === 'zh' ? labels[normalised].zh : labels[normalised].en;
  return language === 'zh' ? '价格来源' : 'Price source';
}

/* ------------------------------------------------------------------ */
/* Readers                                                             */
/* ------------------------------------------------------------------ */

export interface OrderPricingInfo {
  pricingMode?: string;
  snapshotId?: string | null;
  belowFloor: boolean;
  priceSource?: string;
  approvalKind?: string;
  belowFloorSkuIds: string[];
  snapshot: Rec | null;
  /** P11 privileged proxy identity (in addition to history-derived data). */
  privileged: boolean;
  onBehalfOfUserId?: string | null;
  onBehalfOfLabel?: string | null;
  operatedByLabel?: string | null;
  proxyReason?: string | null;
  /** P11 `lastPrivilegedOperation` projection (eventType/at/actor...). */
  lastPrivilegedOperation: Rec | null;
}

export function readOrderPricing(raw: unknown): OrderPricingInfo {
  const order = asRecord(raw);
  const plan = asRecord(order.currentPlan);
  const confirmation = asRecord(order.confirmation);
  const approval = asRecord(plan.priceApproval);
  const proxy = firstRecord(order.proxyOperation, order.proxy, order.onBehalfOf, order.onBehalf) ?? {};
  const lastPrivilegedOperation = firstRecord(order.lastPrivilegedOperation, order.last_privileged_operation);
  const snapshot = firstRecord(order.pricingSnapshot, order.snapshot, confirmation.pricingSnapshot);
  const pricingMode = firstStr(
    order.pricingMode,
    plan.pricingMode,
    snapshot?.pricingMode,
    snapshot?.pricing_mode
  );
  const snapshotId = firstStr(
    order.pricingSnapshotId,
    order.pricing_snapshot_id,
    plan.pricingSnapshotId,
    confirmation.pricingSnapshotId,
    snapshot?.id
  );
  const belowFloorSkuIds = stringList(
    order.belowFloorSkuIds,
    approval.belowFloorSkuIds,
    plan.belowFloorSkuIds,
    firstRecord(approval.floorSnapshot)?.belowFloorSkuIds
  );
  const belowFloor = firstBool(
    order.belowFloor,
    plan.belowFloor,
    approval.approvalKind === 'BELOW_FLOOR' ? true : undefined,
    confirmation.belowFloor,
    belowFloorSkuIds.length ? true : undefined
  ) ?? false;
  const approvalKind = firstStr(
    order.approvalKind,
    order.priceApprovalKind,
    plan.approvalKind,
    plan.priceApprovalKind,
    approval.approvalKind,
    approval.approval_kind,
    belowFloorSkuIds.length ? 'BELOW_FLOOR' : undefined
  );
  const priceSource = normalisePriceSource(
    firstStr(order.priceSource, plan.priceSource, snapshot?.priceSource)
  );
  const onBehalfOfUserId = firstStr(
    order.onBehalfOfUserId,
    order.on_behalf_of_user_id,
    lastPrivilegedOperation?.onBehalfOfUserId,
    lastPrivilegedOperation?.on_behalf_of_user_id,
    proxy.onBehalfOfUserId,
    proxy.on_behalf_of_user_id,
    proxy.userId,
    proxy.id
  );
  const onBehalfOfLabel = firstStr(
    order.onBehalfOfLabel,
    order.onBehalfOfName,
    lastPrivilegedOperation?.onBehalfOfLabel,
    lastPrivilegedOperation?.on_behalf_of_label,
    proxy.onBehalfOfLabel,
    proxy.label,
    proxy.name
  );
  const operatedByLabel = firstStr(
    order.operatedByLabel,
    order.operatedBy,
    lastPrivilegedOperation?.actorLabel,
    lastPrivilegedOperation?.operatorLabel,
    proxy.operatedByLabel,
    proxy.actorLabel,
    proxy.operatedBy
  );
  const privileged =
    firstBool(order.privileged, proxy.privileged, proxy.isPrivileged) ??
    (lastPrivilegedOperation && Object.keys(lastPrivilegedOperation).length ? true : false);
  const proxyReason = firstStr(order.proxyReason, lastPrivilegedOperation?.reason, proxy.reason);
  return {
    pricingMode,
    snapshotId: snapshotId ?? null,
    belowFloor,
    priceSource,
    approvalKind,
    belowFloorSkuIds,
    snapshot,
    privileged,
    onBehalfOfUserId: onBehalfOfUserId ?? null,
    onBehalfOfLabel: onBehalfOfLabel ?? null,
    operatedByLabel: operatedByLabel ?? null,
    proxyReason: proxyReason ?? null,
    lastPrivilegedOperation: lastPrivilegedOperation ?? null,
  };
}

export interface PlanPricingInfo {
  approvalKind?: string;
  belowFloor: boolean;
  belowFloorSkuIds: string[];
  snapshotId?: string | null;
  pricingMode?: string;
  approvalId?: string | null;
  approvalStatus?: string;
  requestedByLabel?: string | null;
  decidedByLabel?: string | null;
  decidedAt?: string | null;
  decisionNote?: string | null;
  expiresAt?: string | null;
  requestedAt?: string | null;
  approved: boolean;
  pending: boolean;
  rejected: boolean;
  superseded: boolean;
}

export function readPlanPricing(raw: unknown, statusFallback?: string): PlanPricingInfo {
  const plan = asRecord(raw);
  const approval = firstRecord(plan.priceApproval, plan.approval, plan.priceApprovalRequest) ?? {};
  const floorSnapshot = firstRecord(approval.floorSnapshot, approval.floor_snapshot) ?? {};
  const belowFloorSkuIds = stringList(
    plan.belowFloorSkuIds,
    approval.belowFloorSkuIds,
    approval.belowFloorSkuIds,
    floorSnapshot.belowFloorSkuIds,
    plan.lowPriceSkuIds
  );
  const approvalKind = firstStr(
    plan.approvalKind,
    plan.priceApprovalKind,
    approval.kind,
    approval.approvalKind,
    approval.approval_kind,
    plan.belowFloor === true || belowFloorSkuIds.length ? 'BELOW_FLOOR' : undefined
  );
  const belowFloor = firstBool(
    plan.belowFloor,
    plan.below_floor,
    approval.belowFloor,
    approval.below_floor,
    approvalKind === 'BELOW_FLOOR' ? true : undefined,
    belowFloorSkuIds.length ? true : undefined
  ) ?? false;
  const approvalStatus = firstStr(
    approval.status,
    plan.priceApprovalStatus,
    statusFallback
  );
  return {
    approvalKind,
    belowFloor,
    belowFloorSkuIds,
    snapshotId:
      firstStr(
        plan.pricingSnapshotId,
        plan.pricing_snapshot_id,
        approval.pricingSnapshotId,
        approval.pricing_snapshot_id
      ) ?? null,
    pricingMode: firstStr(plan.pricingMode, plan.pricing_mode, plan.pricingMode),
    approvalId: firstStr(approval.id, plan.priceApprovalId) ?? null,
    approvalStatus,
    requestedByLabel: firstStr(approval.requestedByLabel, plan.requestedByLabel) ?? null,
    decidedByLabel: firstStr(approval.decidedByLabel, plan.decidedByLabel) ?? null,
    decidedAt: firstStr(approval.decidedAt, plan.decidedAt) ?? null,
    decisionNote: firstStr(approval.decisionNote, plan.decisionNote) ?? null,
    requestedAt: firstStr(approval.requestedAt, plan.requestedAt) ?? null,
    expiresAt: firstStr(approval.expiresAt, plan.priceApprovalExpiresAt, plan.approvalExpiresAt) ?? null,
    approved: approvalStatus === 'APPROVED',
    pending: approvalStatus === 'PENDING',
    rejected: approvalStatus === 'REJECTED',
    superseded: approvalStatus === 'SUPERSEDED',
  };
}

export interface LinePricingInfo {
  priceSource?: string;
  effectiveUnitCents?: number;
  baseUnitCents?: number;
  referenceUnitCents?: number;
  totalCents?: number;
  floorCents?: number | null;
  belowFloor: boolean;
  exceptionId?: string | null;
  tierDiscountBp?: number | null;
  promotionId?: string | null;
  promotionUnitCents?: number | null;
  manualOverride: boolean;
  blockedPolicy: boolean;
  priceChanged: boolean;
  breakdown: Rec | null;
}

function readBreakdown(raw: Rec): Rec | null {
  return firstRecord(raw.pricingBreakdown, raw.breakdown, raw.priceBreakdown);
}

export function readLinePricing(raw: unknown, kind: 'order' | 'plan' | 'final' = 'order'): LinePricingInfo {
  const line = asRecord(raw);
  const breakdown = readBreakdown(line);
  // Backend breakdown shape (plan lines / final lines):
  //   { reference:{...}, manual:{override,unitPriceCents}, floor:{floorPriceCents,belowFloor,exceptionId,...},
  //     confirmation:{...} }
  // Flat keys are kept as aliases for older fixtures / simplified payloads.
  const refPart = asRecord(breakdown?.reference);
  const floorPart = asRecord(breakdown?.floor);
  const manualPart = asRecord(breakdown?.manual);
  const referenceUnitCents = firstNum(
    line.referenceUnitPriceCents,
    line.baseReferenceUnitPriceCents,
    kind === 'order' ? undefined : line.baseUnitPriceCents
  );
  const effectiveUnitCents = firstNum(
    // Order DTO: `referenceUnitPriceCents` is the engine-computed effective
    // reference unit price (v1) or the base price (legacy base_reference).
    kind === 'order' ? line.referenceUnitPriceCents : undefined,
    line.unitPriceCents,
    line.effectiveUnitCents,
    line.effective_unit_price_cents,
    breakdown?.effectiveUnitPriceCents,
    breakdown?.effective_unit_price_cents,
    kind === 'order' ? undefined : line.referenceUnitPriceCents
  );
  const baseUnitCents = firstNum(
    line.baseUnitPriceCents,
    line.baseReferenceUnitPriceCents,
    refPart.baseUnitPriceCents,
    refPart.base_unit_price_cents,
    breakdown?.baseUnitPriceCents,
    breakdown?.base_unit_price_cents,
    line.baseUnitCents
  );
  const floorCents = firstNum(
    line.floorPriceCents,
    line.floor_price_cents,
    floorPart.floorPriceCents,
    floorPart.floor_price_cents,
    breakdown?.floorPriceCents,
    breakdown?.floor_price_cents
  );
  const manualOverride =
    firstBool(
      line.manualOverride,
      line.manual_override,
      manualPart.override,
      manualPart.manualOverride,
      breakdown?.manualOverride
    ) ??
    firstStr(line.priceSource, refPart.priceSource, breakdown?.priceSource) === 'manual_override';
  const priceSource = normalisePriceSource(
    firstStr(
      line.priceSource,
      line.price_source,
      refPart.priceSource,
      refPart.price_source,
      breakdown?.priceSource,
      breakdown?.price_source
    ) ?? (manualOverride ? 'manual_override' : undefined)
  );
  const belowFloor =
    firstBool(
      line.belowFloor,
      line.below_floor,
      floorPart.belowFloor,
      floorPart.below_floor,
      breakdown?.belowFloor,
      breakdown?.below_floor
    ) ??
    (floorCents !== undefined && effectiveUnitCents !== undefined ? effectiveUnitCents < floorCents : false);
  const totalCents = firstNum(
    line.lineTotalCents,
    line.effectiveLineCents,
    line.lineTotal,
    effectiveUnitCents !== undefined && firstNum(line.quantity) !== undefined
      ? (effectiveUnitCents as number) * (firstNum(line.quantity) as number)
      : undefined,
    kind === 'order' ? line.lineReferenceCents : undefined
  );
  const quantity = firstNum(line.quantity);
  return {
    priceSource,
    effectiveUnitCents,
    baseUnitCents,
    referenceUnitCents,
    totalCents:
      totalCents ??
      (effectiveUnitCents !== undefined && quantity !== undefined ? effectiveUnitCents * quantity : undefined),
    floorCents: floorCents ?? null,
    belowFloor: belowFloor === true,
    exceptionId:
      firstStr(
        line.floorExceptionId,
        line.floor_exception_id,
        floorPart.exceptionId,
        floorPart.exception_id,
        breakdown?.floorExceptionId
      ) ?? null,
    tierDiscountBp:
      firstNum(
        line.tierDiscountBps,
        line.tierDiscountBp,
        line.tier_discount_bps,
        line.tier_discount_bp,
        refPart.tierDiscountBps,
        refPart.tierDiscountBp,
        breakdown?.tierDiscountBps,
        breakdown?.tierDiscountBp,
        breakdown?.tier_discount_bps
      ) ?? null,
    promotionId:
      firstStr(
        line.promotionId,
        line.promotion_id,
        refPart.promotionId,
        refPart.promotion_id,
        breakdown?.promotionId
      ) ?? null,
    promotionUnitCents:
      firstNum(
        line.promotionUnitPriceCents,
        line.promotion_unit_price_cents,
        refPart.promotionUnitPriceCents,
        refPart.promotion_unit_price_cents,
        breakdown?.promotionUnitPriceCents,
        breakdown?.promotion_unit_price_cents
      ) ?? null,
    manualOverride,
    blockedPolicy:
      firstBool(
        line.blockedPolicy,
        line.blocked_policy,
        refPart.blockedPolicy,
        refPart.blocked_policy,
        breakdown?.blockedPolicy
      ) ?? false,
    priceChanged:
      firstBool(line.priceChanged, line.price_changed) ??
      (referenceUnitCents !== undefined &&
      effectiveUnitCents !== undefined &&
      referenceUnitCents !== effectiveUnitCents),
    breakdown,
  };
}

/* ------------------------------------------------------------------ */
/* Breakdown presentation                                              */
/* ------------------------------------------------------------------ */

interface BreakdownFieldDef {
  en: string;
  zh: string;
  money?: boolean;
  percentBp?: boolean;
}

const BREAKDOWN_FIELDS: Record<string, BreakdownFieldDef> = {
  baseUnitPriceCents: { en: 'Base unit price', zh: '基础单价', money: true },
  base_unit_price_cents: { en: 'Base unit price', zh: '基础单价', money: true },
  tierDiscountBp: { en: 'Tier discount', zh: '等级折扣', percentBp: true },
  tierDiscountBps: { en: 'Tier discount', zh: '等级折扣', percentBp: true },
  tier_discount_bp: { en: 'Tier discount', zh: '等级折扣', percentBp: true },
  tierUnitPriceCents: { en: 'Tier unit price', zh: '等级折后单价', money: true },
  tier_unit_price_cents: { en: 'Tier unit price', zh: '等级折后单价', money: true },
  promotionId: { en: 'Promotion', zh: '促销' },
  promotion_id: { en: 'Promotion', zh: '促销' },
  promotionName: { en: 'Promotion name', zh: '促销名称' },
  promotionUnitPriceCents: { en: 'Promotion unit price', zh: '促销单价', money: true },
  promotion_unit_price_cents: { en: 'Promotion unit price', zh: '促销单价', money: true },
  floorPriceCents: { en: 'Floor price', zh: '底价', money: true },
  floor_price_cents: { en: 'Floor price', zh: '底价', money: true },
  floorExceptionId: { en: 'Floor exception', zh: '低价例外' },
  floor_exception_id: { en: 'Floor exception', zh: '低价例外' },
  matchedExceptionId: { en: 'Matched exception', zh: '命中的例外' },
  effectiveUnitPriceCents: { en: 'Effective unit price', zh: '有效单价', money: true },
  effective_unit_price_cents: { en: 'Effective unit price', zh: '有效单价', money: true },
  computedUnitPriceCents: { en: 'Candidate unit price', zh: '候选单价', money: true },
  belowFloor: { en: 'Below floor', zh: '低于底价' },
  below_floor: { en: 'Below floor', zh: '低于底价' },
  priceSource: { en: 'Price source', zh: '价格来源' },
  price_source: { en: 'Price source', zh: '价格来源' },
  manualOverride: { en: 'Manual override', zh: '人工改价' },
  manual_override: { en: 'Manual override', zh: '人工改价' },
  blockedPolicy: { en: 'Policy price blocked (fell back to base price)', zh: '策略价被底价阻断（回退基础价）' },
  blocked_policy: { en: 'Policy price blocked (fell back to base price)', zh: '策略价被底价阻断（回退基础价）' },
  roundingMode: { en: 'Rounding', zh: '舍入方式' },
  engineVersion: { en: 'Engine version', zh: '引擎版本' },
  tierId: { en: 'Tier', zh: '客户等级' },
  tier_id: { en: 'Tier', zh: '客户等级' },
};

function formatBreakdownValue(value: unknown, def: BreakdownFieldDef | undefined, language: 'en' | 'zh'): string {
  if (value === null || value === undefined || value === '') return '—';
  if (def?.money && typeof value === 'number') return usd(value);
  if (def?.percentBp && typeof value === 'number') {
    const percent = value / 100;
    return `${Number.isInteger(percent) ? percent : percent.toFixed(2)}%`;
  }
  if (typeof value === 'boolean') {
    return value ? (language === 'zh' ? '是' : 'Yes') : language === 'zh' ? '否' : 'No';
  }
  if (typeof value === 'string') {
    // Price source values are shown with their localized label instead of raw codes.
    if (def && (def.en === 'Price source' || def.en === 'Below floor')) {
      const normalised = normalisePriceSource(value);
      if (normalised && normalised !== value) return priceSourceLabel(normalised, language);
    }
    return value;
  }
  if (typeof value === 'number') return String(value);
  if (Array.isArray(value)) return value.map(item => (typeof item === 'object' ? JSON.stringify(item) : String(item))).join(', ');
  try {
    const text = JSON.stringify(value);
    return text.length > 220 ? `${text.slice(0, 220)}…` : text;
  } catch {
    return String(value);
  }
}

export interface BreakdownEntry {
  key: string;
  label: string;
  value: string;
}

/** Convert a snapshot/plan breakdown object into ordered display rows. */
export function breakdownEntries(
  breakdown: Rec | null | undefined,
  language: 'en' | 'zh',
  options: { includeUnknown?: boolean } = {}
): BreakdownEntry[] {
  if (!breakdown) return [];
  const out: BreakdownEntry[] = [];
  const seen = new Set<string>();
  const pushEntry = (key: string, label: string, value: unknown, def: BreakdownFieldDef | undefined) => {
    if (value === null || value === undefined || value === '') return;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ key, label, value: formatBreakdownValue(value, def, language) });
  };

  // 1) Nested engine breakdown sections (real plan/final lines from migration 011):
  //    { engineVersion, pricingMode, reference:{...}, manual:{...}, floor:{...}, confirmation:{...} }
  const sectionLabels: Record<string, { en: string; zh: string }> = {
    reference: { en: 'Reference', zh: '参考' },
    manual: { en: 'Manual', zh: '人工改价' },
    floor: { en: 'Floor check', zh: '底价校验' },
    confirmation: { en: 'Confirmation', zh: '确认' },
  };
  const sectionFieldLabels: Record<string, Record<string, BreakdownFieldDef>> = {
    reference: {
      unitPriceCents: { en: 'Reference unit price', zh: '参考单价', money: true },
      baseUnitPriceCents: { en: 'Base unit price', zh: '基础单价', money: true },
      priceSource: { en: 'Price source', zh: '价格来源' },
      tierDiscountBps: { en: 'Tier discount', zh: '等级折扣', percentBp: true },
      tierUnitPriceCents: { en: 'Tier unit price', zh: '等级折后单价', money: true },
      promotionId: { en: 'Promotion', zh: '促销' },
      promotionUnitPriceCents: { en: 'Promotion unit price', zh: '促销单价', money: true },
      blockedPolicy: { en: 'Policy price blocked', zh: '策略价被阻断' },
      computedUnitPriceCents: { en: 'Candidate unit price', zh: '候选单价', money: true },
    },
    manual: {
      override: { en: 'Manual override', zh: '人工改价' },
      unitPriceCents: { en: 'Manual price', zh: '人工单价', money: true },
    },
    floor: {
      floorPriceCents: { en: 'Floor price', zh: '底价', money: true },
      belowFloor: { en: 'Below floor', zh: '低于底价' },
      exceptionId: { en: 'Floor exception', zh: '低价例外' },
      assessmentStatus: { en: 'Floor assessment', zh: '底价评估' },
      blockers: { en: 'Blockers', zh: '阻断原因' },
      evaluatedAt: { en: 'Evaluated at', zh: '评估时间' },
    },
    confirmation: {
      pricingMode: { en: 'Pricing mode', zh: '定价模式' },
      pricingSnapshotId: { en: 'Snapshot', zh: '价格快照' },
      belowFloorSkuIds: { en: 'Below-floor SKUs', zh: '低于底价 SKU' },
      floorExceptionIds: { en: 'Exception IDs', zh: '例外 ID' },
      evaluatedAt: { en: 'Evaluated at', zh: '评估时间' },
    },
  };
  for (const sectionKey of ['reference', 'manual', 'floor', 'confirmation']) {
    const section = asRecord(breakdown[sectionKey]);
    if (!Object.keys(section).length) continue;
    const sectionLabel = sectionLabels[sectionKey]!;
    for (const key of Object.keys(section)) {
      if (key === 'policy' || key === 'exceptions') continue;
      const value = section[key];
      const def = sectionFieldLabels[sectionKey]?.[key];
      if (!def && options.includeUnknown === false) continue;
      const prefix = language === 'zh' ? sectionLabel.zh : sectionLabel.en;
      const label = def
        ? `${prefix} · ${language === 'zh' ? def.zh : def.en}`
        : `${prefix} · ${key}`;
      let formatted: string;
      if (key === 'blockers' && Array.isArray(value)) {
        formatted = value.length
          ? value.map(item => (typeof item === 'string' ? item : JSON.stringify(item))).join(', ')
          : '—';
      } else if ((key === 'belowFloorSkuIds' || key === 'floorExceptionIds') && Array.isArray(value)) {
        formatted = value.length ? value.map(String).join(', ') : '—';
      } else if (value !== null && typeof value === 'object') {
        try {
          formatted = JSON.stringify(value);
        } catch {
          formatted = String(value);
        }
      } else {
        formatted = formatBreakdownValue(value, def, language);
      }
      if (value === null || value === undefined || value === '') continue;
      pushEntry(`${sectionKey}.${key}`, label, formatted, undefined);
    }
  }

  // 2) Flat entries (plan form payload / legacy fixtures / top-level metadata).
  const preferredOrder = [
    'baseUnitPriceCents',
    'base_unit_price_cents',
    'tierDiscountBp',
    'tier_discount_bp',
    'tierUnitPriceCents',
    'promotionId',
    'promotionName',
    'promotionUnitPriceCents',
    'floorPriceCents',
    'floorExceptionId',
    'matchedExceptionId',
    'effectiveUnitPriceCents',
    'priceSource',
    'manualOverride',
    'belowFloor',
    'computedUnitPriceCents',
    'tierId',
    'roundingMode',
    'engineVersion',
  ];
  const skip = new Set(['reference', 'manual', 'floor', 'confirmation', 'policy']);
  const keys = Object.keys(breakdown).filter(key => !skip.has(key));
  const ordered = [
    ...preferredOrder.filter(key => key in breakdown && !skip.has(key)),
    ...keys.filter(key => !preferredOrder.includes(key)),
  ];
  for (const key of ordered) {
    const def = BREAKDOWN_FIELDS[key];
    if (!def && options.includeUnknown === false) continue;
    if (!def && !['object', 'string', 'number', 'boolean'].includes(typeof breakdown[key])) continue;
    if (breakdown[key] === null || breakdown[key] === undefined) continue;
    // Hide raw snake_case aliases when the canonical camelCase key is already present.
    if (key.includes('_')) {
      const camel = key.replace(/_([a-z])/g, (_m, c: string) => c.toUpperCase());
      if (camel !== key && camel in breakdown) continue;
    }
    pushEntry(
      key,
      def ? (language === 'zh' ? def.zh : def.en) : key,
      breakdown[key],
      def
    );
  }
  return out;
}

/** Merge several breakdown sources (plan line + snapshot line + order-level snapshot). */
export function mergeBreakdowns(...sources: Array<Rec | null | undefined>): Rec | null {
  const merged: Rec = {};
  for (const source of sources) {
    if (!source) continue;
    Object.assign(merged, source);
  }
  return Object.keys(merged).length ? merged : null;
}

/* ------------------------------------------------------------------ */
/* Small presentational components                                     */
/* ------------------------------------------------------------------ */

export const PriceSourceBadge: React.FC<{
  source?: string | null;
  language: 'en' | 'zh';
  testId?: string;
  className?: string;
}> = ({ source, language, testId, className }) => {
  const normalised = normalisePriceSource(source);
  if (!normalised) return null;
  const known = [
    'base_price',
    'tier_discount',
    'promotion',
    'tier_promotion',
    'manual_override',
    'base_reference',
  ].includes(normalised);
  if (!known) {
    return (
      <StatusBadge
        tone="neutral"
        label={language === 'zh' ? '价格来源' : 'Price source'}
        language={language}
        testId={testId}
        className={className}
      />
    );
  }
  return (
    <StatusBadge
      kind="priceSource"
      value={normalised}
      language={language}
      testId={testId}
      className={className}
    />
  );
};

export const ApprovalKindBadge: React.FC<{
  kind?: string | null;
  language: 'en' | 'zh';
  testId?: string;
}> = ({ kind, language, testId }) => {
  if (!kind) return null;
  if (kind !== 'PRICE_CHANGE' && kind !== 'BELOW_FLOOR') {
    return (
      <StatusBadge
        tone="neutral"
        label={language === 'zh' ? '价格审批' : 'Price approval'}
        language={language}
        testId={testId}
      />
    );
  }
  return <StatusBadge kind="approvalKind" value={kind} language={language} testId={testId} />;
};

export const PricingModeBadge: React.FC<{
  mode?: string | null;
  language: 'en' | 'zh';
  testId?: string;
}> = ({ mode, language, testId }) => {
  if (!mode) return null;
  if (mode !== 'v1_engine' && mode !== 'base_reference') return null;
  return <StatusBadge kind="pricingMode" value={mode} language={language} testId={testId} />;
};

export const BelowFloorBadge: React.FC<{
  language: 'en' | 'zh';
  testId?: string;
  label?: string;
}> = ({ language, testId, label }) => (
  <StatusBadge
    tone="warning"
    label={
      label ?? (language === 'zh' ? '低于底价' : 'Below floor')
    }
    language={language}
    testId={testId}
  />
);

export const PriceBreakdownDetails: React.FC<{
  breakdown?: Rec | null;
  language: 'en' | 'zh';
  testId?: string;
  title?: string;
  defaultOpen?: boolean;
}> = ({ breakdown, language, testId, title, defaultOpen = false }) => {
  const entries = breakdownEntries(breakdown, language);
  if (!entries.length) return null;
  return (
    <details
      open={defaultOpen || undefined}
      data-testid={testId}
      className="w-full rounded-lg border border-slate-200 bg-[#fcfcfb] px-2 py-1.5 text-[10px] text-slate-600"
    >
      <summary className="cursor-pointer select-none font-bold text-slate-700">
        {title ?? (language === 'zh' ? '价格构成明细' : 'Price breakdown')} ({entries.length})
      </summary>
      <dl className="mt-1.5 grid gap-1 sm:grid-cols-2">
        {entries.map(entry => (
          <div key={entry.key} className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 rounded bg-white px-1.5 py-1">
            <dt className="shrink-0 font-semibold text-slate-500">{entry.label}</dt>
            <dd className="m-0 min-w-0 flex-1 break-all font-mono text-slate-800">{entry.value}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
};

/* ------------------------------------------------------------------ */
/* P11 proxy identity                                                  */
/* ------------------------------------------------------------------ */

export interface ProxyIdentityInfo {
  privileged: boolean;
  onBehalfOfLabel?: string | null;
  onBehalfOfUserId?: string | null;
  operatedByLabel?: string | null;
  reason?: string | null;
  source?: string | null;
}

/**
 * Extract the "operated on behalf of" identity from an order or its history
 * details. Backend fields (2026 P11): `privileged`, `onBehalfOfUserId`,
 * `onBehalfOfLabel`, `operatedByLabel`, `reason`; history events may carry
 * `details.privileged`, `details.onBehalfOfUserId`, `details.onBehalfOfLabel`,
 * `details.actorLabel`, `details.reason`.
 */
export function readProxyIdentity(order: unknown, history?: unknown[]): ProxyIdentityInfo {
  const info = readOrderPricing(order);
  let privileged = info.privileged;
  let onBehalfOfLabel = info.onBehalfOfLabel;
  let onBehalfOfUserId = info.onBehalfOfUserId;
  let operatedByLabel = info.operatedByLabel;
  let reason = info.proxyReason;
  let source: string | null = null;
  const last = asRecord(info.lastPrivilegedOperation);
  if (last && Object.keys(last).length) {
    privileged = true;
    onBehalfOfLabel = firstStr(last.onBehalfOfLabel, last.on_behalf_of_label, onBehalfOfLabel) ?? onBehalfOfLabel;
    onBehalfOfUserId = firstStr(last.onBehalfOfUserId, last.on_behalf_of_user_id, onBehalfOfUserId) ?? onBehalfOfUserId;
    operatedByLabel = firstStr(last.actorLabel, last.operatorLabel, last.actor, operatedByLabel) ?? operatedByLabel;
    reason = firstStr(last.reason, reason) ?? reason;
    source = firstStr(last.eventType, source) ?? source;
  }
  const events = Array.isArray(history) ? history : Array.isArray(asRecord(order).history) ? (asRecord(order).history as unknown[]) : [];
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = asRecord(events[index]);
    const details = firstRecord(event.details, event.metadata);
    if (!details) continue;
    const proxyDetails = firstRecord(details.proxy) ?? {};
    const eventPrivileged =
      firstBool(
        details.privileged,
        proxyDetails.privileged,
        details.proxy === true ? true : undefined,
        details.onBehalfOfUserId ? true : undefined
      ) ?? false;
    if (eventPrivileged !== true) continue;
    privileged = true;
    onBehalfOfLabel = firstStr(
      details.onBehalfOfLabel,
      proxyDetails.onBehalfOfLabel,
      details.onBehalfOfName,
      details.onBehalfOfUserId,
      onBehalfOfLabel
    ) ?? onBehalfOfLabel;
    onBehalfOfUserId =
      firstStr(
        details.onBehalfOfUserId,
        proxyDetails.onBehalfOfUserId,
        details.on_behalf_of_user_id,
        onBehalfOfUserId
      ) ?? onBehalfOfUserId;
    operatedByLabel = firstStr(
      details.operatorLabel,
      proxyDetails.operatorLabel,
      details.operatedByLabel,
      details.actorLabel,
      details.actor,
      event.actorLabel,
      operatedByLabel
    ) ?? operatedByLabel;
    reason = firstStr(details.reason, proxyDetails.reason, reason) ?? reason;
    source = firstStr(event.eventType, source) ?? source;
    break;
  }
  return {
    privileged,
    onBehalfOfLabel: onBehalfOfLabel ?? null,
    onBehalfOfUserId: onBehalfOfUserId ?? null,
    operatedByLabel: operatedByLabel ?? null,
    reason: reason ?? null,
    source,
  };
}


/* ------------------------------------------------------------------ */
/* BELOW_FLOOR approval detail helpers                                 */
/* ------------------------------------------------------------------ */

export interface ApprovalPricingMeta {
  kind?: string;
  belowFloorSkuIds: string[];
  floorSnapshot: Rec | null;
  pricingSnapshotId?: string | null;
  requestedPlan: Rec | null;
  requestedPlanVersion?: number | null;
  status?: string;
  /** P11: privileged proxy metadata when the request was created via proxy. */
  proxy: boolean;
  onBehalfOfLabel?: string | null;
  operatorLabel?: string | null;
  reason?: string | null;
  expired: boolean;
  superseded: boolean;
}

/**
 * Normalise the extended `/api/admin/order-approvals/price/:id` detail.
 * `approval.request` carries `kind`, `belowFloorSkuIds`, `floorSnapshot` and
 * `pricingSnapshotId`; plan lines live under `approval.requestedPlan` (or
 * `request.requestedPlan` / `request.plan` as aliases).
 */
export function readApprovalPricingMeta(detail: unknown): ApprovalPricingMeta {
  const root = asRecord(detail);
  const request = asRecord(root.request);
  const requestedPlan = firstRecord(
    root.requestedPlan,
    request.requestedPlan,
    request.requested_plan,
    request.plan,
    root.plan
  );
  const proxy = firstRecord(request.proxy, root.proxy, request.privilegedOperation);
  const kind = firstStr(
    request.kind,
    root.kind,
    request.approvalKind,
    root.approvalKind,
    request.approval_kind
  );
  const belowFloorSkuIds = stringList(
    request.belowFloorSkuIds,
    root.belowFloorSkuIds,
    request.below_floor_sku_ids,
    firstRecord(request.floorSnapshot, root.floorSnapshot, request.floor_snapshot)?.belowFloorSkuIds
  );
  const status = firstStr(request.status, root.status);
  const reason = firstStr(request.reason, request.proxyReason, proxy?.reason, root.reason);
  return {
    kind:
      kind ??
      (belowFloorSkuIds.length ? 'BELOW_FLOOR' : undefined),
    belowFloorSkuIds,
    floorSnapshot: firstRecord(request.floorSnapshot, root.floorSnapshot, request.floor_snapshot),
    pricingSnapshotId:
      firstStr(request.pricingSnapshotId, root.pricingSnapshotId, request.pricing_snapshot_id) ?? null,
    requestedPlan,
    requestedPlanVersion: firstNum(
      request.requestedPlanVersion,
      request.requested_plan_version,
      root.requestedPlanVersion
    ),
    status,
    proxy: !!proxy || firstBool(request.privileged, root.privileged) === true,
    onBehalfOfLabel:
      firstStr(
        request.onBehalfOfLabel,
        root.onBehalfOfLabel,
        proxy?.onBehalfOfLabel,
        request.onBehalfOfName
      ) ?? null,
    operatorLabel:
      firstStr(
        request.operatorLabel,
        request.operatedByLabel,
        root.operatorLabel,
        proxy?.operatorLabel,
        proxy?.actorLabel
      ) ?? null,
    reason: reason ?? null,
    expired:
      firstBool(request.expired, root.expired) === true ||
      /expired/i.test(String(request.staleReason ?? request.invalidReason ?? '')),
    superseded: status === 'SUPERSEDED',
  };
}
