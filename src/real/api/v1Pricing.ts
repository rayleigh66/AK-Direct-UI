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
