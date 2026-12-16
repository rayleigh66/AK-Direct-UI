/**
 * AOKING Direct V1.0 · P12–P15 pricing API client.
 *
 * Contract source: backend-core final pricing contract + `apps/api/src/pricing/routes.ts`
 * (mounted at `/api/admin/pricing` by the Lead).
 *
 * Step-up: high-risk writes (floor price, floor exceptions) must carry a
 * one-time `X-Step-Up-Token` issued by `POST /api/auth/step-up` for the exact
 * action/target/params. Views obtain tokens through the shared
 * `StepUpProvider` (`components/v1Ops`); this client only forwards the header.
 */
import { apiJson, type ApiRequestOptions } from '../../auth/api';
import type { InternalOrderDto } from '../types';
import type {
  DeactivateTierResult,
  FloorExceptionDto,
  FloorExceptionInput,
  PolicyVersionDto,
  PricingHistoryResponse,
  PricingQuoteResponse,
  PromotionDto,
  PromotionInput,
  PromotionStatus,
  SetBasePriceResult,
  SetFloorPriceResult,
  SkuPriceHistoryResponse,
  TierDto,
  TierInput,
} from '../typesV1Pricing';

function withQuery(
  path: string,
  query: Record<string, string | number | boolean | undefined | null>
): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === '') continue;
    params.set(key, String(value));
  }
  const serialized = params.toString();
  return serialized ? `${path}?${serialized}` : path;
}

function stepUpOptions(stepUpToken?: string | null): ApiRequestOptions | undefined {
  return stepUpToken ? { stepUpToken } : undefined;
}

function uuid(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return `pricing-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

/* ------------------------------------------------------------------ */
/* P12 · Base price / floor price / history                            */
/* ------------------------------------------------------------------ */

export async function setBasePrice(
  skuId: string,
  input: { basePriceCents: number; reason?: string; idempotencyKey?: string }
): Promise<SetBasePriceResult> {
  return apiJson<SetBasePriceResult>(
    'PUT',
    `/api/admin/pricing/skus/${encodeURIComponent(skuId)}/base-price`,
    { basePriceCents: input.basePriceCents, reason: input.reason ?? undefined, idempotencyKey: input.idempotencyKey ?? uuid() }
  );
}

export async function setFloorPrice(
  skuId: string,
  input: { floorPriceCents: number | null; reason: string },
  stepUpToken: string
): Promise<SetFloorPriceResult> {
  return apiJson<SetFloorPriceResult>(
    'PUT',
    `/api/admin/pricing/skus/${encodeURIComponent(skuId)}/floor-price`,
    { floorPriceCents: input.floorPriceCents, reason: input.reason },
    stepUpOptions(stepUpToken)
  );
}

export async function getSkuPriceHistory(skuId: string): Promise<SkuPriceHistoryResponse> {
  return apiJson<SkuPriceHistoryResponse>(
    'GET',
    `/api/admin/pricing/skus/${encodeURIComponent(skuId)}/floor-price/history`
  );
}

export async function getPricingHistory(query: {
  skuId?: string;
  limit?: number;
} = {}): Promise<PricingHistoryResponse> {
  return apiJson<PricingHistoryResponse>('GET', withQuery('/api/admin/pricing/history', query));
}

/* ------------------------------------------------------------------ */
/* P14/P15 · Floor exceptions                                          */
/* ------------------------------------------------------------------ */

export async function listFloorExceptions(
  filters: { skuId?: string; status?: 'ACTIVE' | 'REVOKED'; companyId?: string } = {}
): Promise<FloorExceptionDto[]> {
  return (
    await apiJson<{ exceptions: FloorExceptionDto[] }>(
      'GET',
      withQuery('/api/admin/pricing/floor-exceptions', filters)
    )
  ).exceptions;
}

export async function createFloorException(
  input: FloorExceptionInput,
  stepUpToken: string
): Promise<FloorExceptionDto> {
  return apiJson<FloorExceptionDto>(
    'POST',
    '/api/admin/pricing/floor-exceptions',
    input,
    stepUpOptions(stepUpToken)
  );
}

export async function revokeFloorException(
  id: string,
  reason: string,
  stepUpToken: string
): Promise<FloorExceptionDto> {
  return apiJson<FloorExceptionDto>(
    'POST',
    `/api/admin/pricing/floor-exceptions/${encodeURIComponent(id)}/revoke`,
    { reason },
    stepUpOptions(stepUpToken)
  );
}

/* ------------------------------------------------------------------ */
/* P13 · Customer tiers                                                */
/* ------------------------------------------------------------------ */

export async function listTiers(): Promise<TierDto[]> {
  return (await apiJson<{ tiers: TierDto[] }>('GET', '/api/admin/pricing/tiers')).tiers;
}

export async function createTier(input: TierInput): Promise<TierDto> {
  return apiJson<TierDto>('POST', '/api/admin/pricing/tiers', input);
}

export async function updateTier(id: string, input: TierInput): Promise<TierDto> {
  return apiJson<TierDto>('PATCH', `/api/admin/pricing/tiers/${encodeURIComponent(id)}`, input);
}

export async function deactivateTier(
  id: string,
  input: { replacementTierId: string; reason: string }
): Promise<DeactivateTierResult> {
  return apiJson<DeactivateTierResult>(
    'POST',
    `/api/admin/pricing/tiers/${encodeURIComponent(id)}/deactivate`,
    input
  );
}

/* ------------------------------------------------------------------ */
/* P14 · Promotions                                                    */
/* ------------------------------------------------------------------ */

export async function listPromotions(): Promise<PromotionDto[]> {
  return (await apiJson<{ promotions: PromotionDto[] }>('GET', '/api/admin/pricing/promotions'))
    .promotions;
}

export async function createPromotion(input: PromotionInput): Promise<PromotionDto> {
  return apiJson<PromotionDto>('POST', '/api/admin/pricing/promotions', input);
}

export async function updatePromotion(id: string, input: PromotionInput): Promise<PromotionDto> {
  return apiJson<PromotionDto>(
    'PATCH',
    `/api/admin/pricing/promotions/${encodeURIComponent(id)}`,
    input
  );
}

export async function setPromotionStatus(
  id: string,
  input: { status: PromotionStatus; reason?: string }
): Promise<PromotionDto> {
  return apiJson<PromotionDto>(
    'POST',
    `/api/admin/pricing/promotions/${encodeURIComponent(id)}/status`,
    input
  );
}

/* ------------------------------------------------------------------ */
/* Policy versions & quote preview                                     */
/* ------------------------------------------------------------------ */

export async function listPolicyVersions(
  filters: { policyType?: string; policyId?: string; limit?: number } = {}
): Promise<PolicyVersionDto[]> {
  return (
    await apiJson<{ versions: PolicyVersionDto[] }>(
      'GET',
      withQuery('/api/admin/pricing/policy-versions', filters)
    )
  ).versions;
}

export async function getPriceQuote(
  companyId: string,
  skuIds: string[]
): Promise<PricingQuoteResponse> {
  return apiJson<PricingQuoteResponse>(
    'GET',
    withQuery('/api/admin/pricing/quote', { companyId, skuIds: skuIds.join(',') })
  );
}


/* ------------------------------------------------------------------ */
/* P15 · BELOW_FLOOR approval decisions (step-up for BELOW_FLOOR)      */
/* ------------------------------------------------------------------ */

export interface PriceApprovalDecisionInput {
  decision: 'APPROVED' | 'REJECTED';
  /** Written to audit; for BELOW_FLOOR this is bound into the step-up params as `note`. */
  note?: string;
  expectedPlanVersion: number;
  idempotencyKey: string;
  /** Required for BELOW_FLOOR (header X-Step-Up-Token); ignored/optional for PRICE_CHANGE. */
  stepUpToken?: string;
}

export interface PriceApprovalDecisionResult {
  order: InternalOrderDto;
  approval: {
    id: string;
    status: string;
    kind?: 'PRICE_CHANGE' | 'BELOW_FLOOR' | string;
    belowFloorSkuIds?: string[];
    decidedByLabel?: string | null;
    decidedAt?: string | null;
    decidedPlanVersion?: number | null;
    decisionNote?: string | null;
  };
}

/**
 * Decide a price approval. `PRICE_CHANGE` uses `orders.approve_price` (no
 * step-up); `BELOW_FLOOR` requires `pricing.exception.approve` (admin only) and
 * a step-up token bound to `FLOOR_EXCEPTION_APPROVE` / `order:<orderId>` /
 * `{ operation:'BELOW_FLOOR_DECISION', approvalId, decision, note: note ?? '',
 * expectedPlanVersion }`.
 */
export async function decidePriceApprovalV1(
  id: string,
  input: PriceApprovalDecisionInput
): Promise<PriceApprovalDecisionResult> {
  return apiJson<PriceApprovalDecisionResult>(
    'POST',
    `/api/admin/order-approvals/price/${encodeURIComponent(id)}/decision`,
    {
      decision: input.decision,
      ...(input.note !== undefined ? { note: input.note } : {}),
      expectedPlanVersion: input.expectedPlanVersion,
      idempotencyKey: input.idempotencyKey,
    },
    input.stepUpToken ? { stepUpToken: input.stepUpToken } : undefined
  );
}

/* ------------------------------------------------------------------ */
/* P11 · Admin privileged proxy operations                             */
/* ------------------------------------------------------------------ */

export interface ProxyOperationMeta {
  operatorUserId?: string;
  operatorLabel?: string;
  onBehalfOfUserId?: string | null;
  onBehalfOfLabel?: string | null;
  reason?: string;
  privileged?: boolean;
  [key: string]: unknown;
}

export interface AdminProxyResult<TPlan = unknown> {
  order: InternalOrderDto;
  plan?: TPlan;
  request?: unknown;
  proxy?: ProxyOperationMeta;
  [key: string]: unknown;
}

export interface AdminProxySavePlanInput {
  expectedRevision: number;
  expectedPlanVersion: number;
  lines: Array<{ skuId: string; quantity: number; unitPriceCents: number }>;
  /** On-behalf operation reason (required; bound into step-up params and audit). */
  reason: string;
  idempotencyKey: string;
}

export interface AdminProxyConfirmInput {
  expectedRevision: number;
  expectedPlanVersion: number;
  planDigest: string;
  acceptanceId: string;
  allocations: Array<{ skuId: string; warehouseId: string; quantity: number }>;
  reason: string;
  idempotencyKey: string;
}

export interface AdminProxyExtensionInput {
  expectedRevision: number;
  expectedReservationVersion: number;
  additionalHours: number;
  reason: string;
  idempotencyKey: string;
}

export interface AdminProxyReleaseInput {
  expectedRevision: number;
  expectedReservationVersion: number;
  reason: string;
  paymentVerification: 'unpaid';
  shipmentVerification: 'not_shipped';
  verificationNote: string;
  idempotencyKey: string;
}

function adminProxyOptions(stepUpToken?: string): ApiRequestOptions | undefined {
  return stepUpToken ? { stepUpToken } : undefined;
}

/**
 * P11 privileged admin proxy operations. The body is identical to the matching
 * sales endpoint plus a required `reason`; the one-time step-up token is bound
 * to `ORDER_OPERATE_ON_BEHALF` / `order:<orderId>` / the full body (minus
 * `stepUpToken`). The proxied party is always the order's current salesperson;
 * the backend also rejects any attempt to accept/reject a plan on behalf of
 * the buyer (`POST /plans-decisions` → 403 `customer_only_action`).
 */
export async function adminProxySavePlan(
  orderId: string,
  input: AdminProxySavePlanInput,
  stepUpToken: string
): Promise<AdminProxyResult> {
  return apiJson<AdminProxyResult>(
    'POST',
    `/api/admin/orders/${encodeURIComponent(orderId)}/plans`,
    input,
    adminProxyOptions(stepUpToken)
  );
}

export async function adminProxyConfirmOrder(
  orderId: string,
  input: AdminProxyConfirmInput,
  stepUpToken: string
): Promise<AdminProxyResult> {
  return apiJson<AdminProxyResult>(
    'POST',
    `/api/admin/orders/${encodeURIComponent(orderId)}/confirm`,
    input,
    adminProxyOptions(stepUpToken)
  );
}

export async function adminProxyRequestExtension(
  orderId: string,
  input: AdminProxyExtensionInput,
  stepUpToken: string
): Promise<AdminProxyResult> {
  return apiJson<AdminProxyResult>(
    'POST',
    `/api/admin/orders/${encodeURIComponent(orderId)}/extension-requests`,
    input,
    adminProxyOptions(stepUpToken)
  );
}

export async function adminProxyRequestRelease(
  orderId: string,
  input: AdminProxyReleaseInput,
  stepUpToken: string
): Promise<AdminProxyResult> {
  return apiJson<AdminProxyResult>(
    'POST',
    `/api/admin/orders/${encodeURIComponent(orderId)}/release-requests`,
    input,
    adminProxyOptions(stepUpToken)
  );
}
