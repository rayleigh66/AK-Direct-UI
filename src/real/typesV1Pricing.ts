/**
 * AOKING Direct V1.0 · P12–P15 pricing DTOs (backend-core final contract,
 * `apps/api/src/pricing/routes.ts` / `service.ts`).
 */

/* ------------------------------------------------------------------ */
/* P12 · Base price / floor price / history                            */
/* ------------------------------------------------------------------ */

export interface BasePriceHistoryEntry {
  id: string;
  skuId: string;
  skuCode?: string;
  oldBasePriceCents: number;
  newBasePriceCents: number;
  changeSource: string;
  importBatchId?: string | null;
  reason: string | null;
  changedBy: string;
  changedByUserId?: string | null;
  createdAt: string;
}

export interface FloorPriceHistoryEntry {
  id: string;
  skuId: string;
  skuCode?: string;
  oldFloorPriceCents: number | null;
  newFloorPriceCents: number | null;
  changeSource: string;
  reason: string | null;
  changedBy: string;
  changedByUserId?: string | null;
  stepUpChallengeId?: string | null;
  createdAt: string;
}

export interface PricingHistoryResponse {
  basePriceHistory: BasePriceHistoryEntry[];
  floorPriceHistory: FloorPriceHistoryEntry[];
}

export interface SkuPriceHistoryResponse extends PricingHistoryResponse {
  skuId: string;
}

export interface SetBasePriceResult {
  skuId: string;
  skuCode: string;
  basePriceCents: number;
  floorPriceCents: number | null;
  priceHistoryId: string;
}

export interface SetFloorPriceResult {
  skuId: string;
  skuCode: string;
  basePriceCents: number;
  floorPriceCents: number | null;
  historyId: string;
  stepUpChallengeId: string;
}

/* ------------------------------------------------------------------ */
/* P14/P15 · Floor exceptions                                          */
/* ------------------------------------------------------------------ */

export type FloorExceptionStatus = 'ACTIVE' | 'REVOKED';

export interface FloorExceptionDto {
  id: string;
  skuId: string;
  companyId: string | null;
  tierId: string | null;
  promotionId: string | null;
  allowedMinUnitPriceCents: number;
  validFrom: string;
  validUntil: string;
  reason: string;
  status: FloorExceptionStatus;
  createdBy: string;
  stepUpChallengeId: string | null;
  revokedBy: string | null;
  revokedAt: string | null;
  revokeReason: string | null;
  createdAt: string;
  approverIsAdmin: boolean;
}

/** Creation body; unbound scope dimensions must be sent as explicit `null`. */
export interface FloorExceptionInput {
  skuId: string;
  companyId: string | null;
  tierId: string | null;
  promotionId: string | null;
  allowedMinUnitPriceCents: number;
  validFrom: string;
  validUntil: string;
  reason: string;
}

/* ------------------------------------------------------------------ */
/* P13 · Customer tiers                                                */
/* ------------------------------------------------------------------ */

export interface TierDto {
  id: string;
  code: string;
  name: string;
  nameEn: string;
  discountBp: number;
  minPurchaseCents: number;
  active: boolean;
  sortOrder: number;
  replacedByTierId: string | null;
  disabledAt: string | null;
  companyCount?: number;
  createdAt?: string;
  updatedAt?: string;
}

export interface TierInput {
  code?: string;
  name?: string;
  nameEn?: string;
  discountBp?: number;
  minPurchaseCents?: number;
  sortOrder?: number;
}

export interface TierMigrationResult {
  batchId: string;
  fromTierId: string;
  toTierId: string;
  affectedCompanyCount: number;
  reason: string;
}

export interface DeactivateTierResult {
  tier: TierDto;
  migration: TierMigrationResult;
}

/* ------------------------------------------------------------------ */
/* P14 · Promotions                                                    */
/* ------------------------------------------------------------------ */

export type PromotionDiscountType = 'FIXED_UNIT_PRICE' | 'PERCENTAGE';
export type PromotionStatus = 'DRAFT' | 'ACTIVE' | 'DISABLED';

export interface PromotionDto {
  id: string;
  name: string;
  note: string;
  discountType: PromotionDiscountType;
  fixedUnitPriceCents: number | null;
  discountBp: number | null;
  startsAt: string;
  endsAt: string;
  timezone: string;
  tierStackable: boolean;
  status: PromotionStatus;
  disabledAt: string | null;
  skuIds: string[];
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface PromotionInput {
  name?: string;
  note?: string;
  discountType?: PromotionDiscountType;
  fixedUnitPriceCents?: number | null;
  discountBp?: number | null;
  startsAt?: string;
  endsAt?: string;
  timezone?: string;
  tierStackable?: boolean;
  status?: PromotionStatus;
  skuIds?: string[];
}

export interface PromotionOverlap {
  skuId: string;
  firstPromotionId: string;
  secondPromotionId: string;
  [key: string]: unknown;
}

/* ------------------------------------------------------------------ */
/* Policy versions & quote preview                                     */
/* ------------------------------------------------------------------ */

export interface PolicyVersionDto {
  id: string;
  policyType: string;
  policyId: string;
  version: number;
  effectiveFrom: string;
  snapshot: Record<string, unknown>;
  reason: string | null;
  createdBy: string;
  createdAt: string;
}

export interface PricingQuoteSku {
  skuId: string;
  skuCode: string;
  quote: {
    status: 'ok' | 'blocked';
    unitPriceCents: number | null;
    computedUnitPriceCents?: number | null;
    source?: string;
    blockers?: Array<{ code: string; message?: string }>;
    [key: string]: unknown;
  };
}

export interface PricingQuoteResponse {
  companyId: string;
  evaluatedAt: string;
  policy: {
    tierMaxDiscountBps: number;
    promotionMaxDiscountBps: number;
    roundingMode: string;
    [key: string]: unknown;
  };
  quotes: PricingQuoteSku[];
}
