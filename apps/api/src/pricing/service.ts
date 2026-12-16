import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { DbPool } from '../db/pool.js';
import { withTransaction } from '../db/transaction.js';
import { writeAudit } from '../audit/audit.js';
import { HttpError } from '../http/errors.js';
import type { AuthConfig, AuthContext } from '../auth/types.js';
import { assertPermission, CATALOG_PERMISSIONS } from '../catalog/permissions.js';
import { recordCatalogEvent } from '../catalog/history.js';
import {
  consumeStepUpInTransaction,
  stepUpRequiredError,
} from '../security/stepUpService.js';
import { STEP_UP_ACTIONS } from '../security/stepUp.js';
import { formatUsdCents } from '../notifications/messages.js';
import {
  DEFAULT_PRICING_POLICY,
  computeQuote,
  findPromotionOverlaps,
  validateFloorExceptionConfig,
  validatePromotionConfig,
  validateTierDiscountConfig,
  type AutoQuoteResult,
  type FloorException,
  type PricingPolicy,
  type PricingPolicyInput,
  type Promotion,
  type TierDiscount,
} from './engine.js';

/**
 * P12–P15 commercial pricing services: policy thresholds, base/floor prices and
 * history, tier configuration/migration, limited-time promotions with overlap
 * rejection, top-administrator scoped floor exceptions, and the engine quote
 * used by catalogue/cart/plan/confirmation integration.
 */

const MAX_UNIT_PRICE_CENTS = 100_000_000;
const MAX_PURCHASE_CENTS = 9_000_000_000_000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const INSTANT_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/;

function actor(auth: AuthContext) {
  return {
    actorType: 'internal' as const,
    actorId: auth.user.id,
    actorLabel: auth.user.username,
  };
}

function requireUuid(value: unknown, field: string): string {
  if (typeof value !== 'string' || !UUID_RE.test(value.trim())) {
    throw new HttpError(400, 'invalid_request', `${field} must be a UUID.`);
  }
  return value.trim();
}

function requireText(value: unknown, field: string, max = 1000, min = 1): string {
  if (typeof value !== 'string') {
    throw new HttpError(400, 'invalid_request', `${field} must be text.`);
  }
  const trimmed = value.trim();
  if (trimmed.length < min || trimmed.length > max) {
    throw new HttpError(400, 'invalid_request', `${field} must contain ${min}-${max} characters.`);
  }
  return trimmed;
}

function optionalText(value: unknown, field: string, max = 1000): string {
  if (value === undefined || value === null) return '';
  return requireText(value, field, max, 0);
}

function requireInstant(value: unknown, field: string): string {
  if (typeof value !== 'string' || !INSTANT_RE.test(value.trim())) {
    throw new HttpError(
      400,
      'invalid_request',
      `${field} must be a valid ISO-8601 instant with an explicit Z or ±HH:MM offset.`
    );
  }
  const ms = Date.parse(value.trim());
  if (!Number.isFinite(ms)) throw new HttpError(400, 'invalid_request', `${field} is not a valid instant.`);
  return new Date(ms).toISOString();
}

function requirePrice(value: unknown, field: string, nullable: boolean): number | null {
  if (value === null || value === undefined) {
    if (nullable) return null;
    throw new HttpError(400, 'invalid_request', `${field} is required.`);
  }
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > MAX_UNIT_PRICE_CENTS) {
    throw new HttpError(400, 'invalid_request', `${field} must be a positive whole number of USD cents no greater than ${MAX_UNIT_PRICE_CENTS}.`);
  }
  return value;
}

// --- Policy thresholds -------------------------------------------------------

export async function loadPricingPolicy(db: Pick<DbPool, 'query'>): Promise<PricingPolicy> {
  const rows = await db.query<{ threshold_key: string; value: unknown }>(
    `SELECT threshold_key, value FROM threshold_settings
     WHERE category = 'PRICING' AND threshold_key IN
       ('tier_max_discount_bp', 'promotion_max_discount_bp', 'rounding_mode')`
  );
  const values = new Map(rows.rows.map(row => [row.threshold_key, row.value]));
  const asInt = (key: string, fallback: number): number => {
    const raw = values.get(key);
    const parsed = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : fallback;
    return Number.isInteger(parsed) ? parsed : fallback;
  };
  const rounding = values.get('rounding_mode');
  const roundingMode = typeof rounding === 'string' ? rounding : 'HALF_UP';
  return {
    tierMaxDiscountBps: asInt('tier_max_discount_bp', DEFAULT_PRICING_POLICY.tierMaxDiscountBps),
    promotionMaxDiscountBps: asInt('promotion_max_discount_bp', DEFAULT_PRICING_POLICY.promotionMaxDiscountBps),
    roundingMode: roundingMode === 'HALF_UP' ? 'HALF_UP' : (roundingMode as PricingPolicy['roundingMode']),
  };
}

// --- Quote context (engine integration) -------------------------------------

interface PromotionScopeRow {
  sku_id: string;
  id: string;
  discount_type: 'FIXED_UNIT_PRICE' | 'PERCENTAGE';
  fixed_unit_price_cents: number | null;
  discount_bp: number | null;
  starts_at: Date;
  ends_at: Date;
  tier_stackable: boolean;
  status: 'DRAFT' | 'ACTIVE' | 'DISABLED';
}

function mapScopedPromotion(row: PromotionScopeRow): Promotion {
  const base = {
    id: row.id,
    skuIds: [row.sku_id],
    startsAt: new Date(row.starts_at).toISOString(),
    endsAt: new Date(row.ends_at).toISOString(),
    stackWithTier: row.tier_stackable,
    status: row.status === 'ACTIVE' ? ('active' as const) : ('inactive' as const),
  };
  if (row.discount_type === 'FIXED_UNIT_PRICE') {
    return { ...base, kind: 'fixed_unit_price', fixedUnitPriceCents: Number(row.fixed_unit_price_cents) };
  }
  return { ...base, kind: 'discount_bps', discountBps: Number(row.discount_bp) };
}

export interface FloorExceptionRow {
  id: string;
  sku_id: string;
  company_id: string | null;
  tier_id: string | null;
  promotion_id: string | null;
  allowed_min_unit_price_cents: number;
  valid_from: Date;
  valid_until: Date;
  reason: string;
  status: 'ACTIVE' | 'REVOKED';
  created_by_user_id: string;
  created_by_label: string;
  step_up_challenge_id: string;
  revoked_by_user_id: string | null;
  revoked_by_label: string | null;
  revoked_at: Date | null;
  revoke_reason: string | null;
  created_at: Date;
  approver_is_admin: boolean;
}

const EXCEPTION_SELECT = `
  SELECT e.*,
         EXISTS (
           SELECT 1 FROM internal_user_roles ur
           WHERE ur.internal_user_id = e.created_by_user_id AND ur.role_id = 'admin'
         ) AS approver_is_admin
  FROM floor_price_exceptions e
`;

/**
 * Maps a 011 floor_price_exceptions row to the engine shape. The approval role
 * is verified from the approving user's admin role (only admins hold
 * `pricing.exception.approve`); non-admin rows map to a role value that the
 * engine rejects (fail closed).
 */
export function mapFloorException(row: FloorExceptionRow): FloorException {
  return {
    id: row.id,
    status: row.status === 'ACTIVE' ? 'active' : 'revoked',
    skuIds: [row.sku_id],
    companyId: row.company_id,
    tierId: row.tier_id,
    promotionId: row.promotion_id,
    minUnitPriceCents: row.allowed_min_unit_price_cents,
    startsAt: new Date(row.valid_from).toISOString(),
    endsAt: new Date(row.valid_until).toISOString(),
    approvedByUserId: row.created_by_user_id,
    approvedByRole: row.approver_is_admin ? 'admin' : 'not_admin',
    approvedAt: new Date(row.created_at).toISOString(),
    revokedAt: row.revoked_at ? new Date(row.revoked_at).toISOString() : null,
  };
}

export interface CompanyTierRow {
  company_id: string;
  tier_id: string | null;
  discount_bp: number | null;
  tier_active: boolean | null;
}

export async function loadCompanyTier(
  db: Pick<DbPool, 'query'>,
  companyId: string
): Promise<TierDiscount | null> {
  const rows = await db.query<CompanyTierRow>(
    `SELECT c.id AS company_id, c.tier_id, t.discount_bp, t.active AS tier_active
     FROM customer_companies c
     LEFT JOIN customer_tiers t ON t.id = c.tier_id
     WHERE c.id = $1`,
    [companyId]
  );
  const row = rows.rows[0];
  if (!row || !row.tier_id || row.discount_bp === null || !row.tier_active) return null;
  return { tierId: row.tier_id, discountBps: row.discount_bp };
}

interface SkuPricingRow {
  id: string;
  sku_code: string;
  base_price_cents: number;
  floor_price_cents: number | null;
}

export async function loadSkuPricingRows(
  db: Pick<DbPool, 'query'>,
  skuIds: string[]
): Promise<SkuPricingRow[]> {
  if (skuIds.length === 0) return [];
  const rows = await db.query<SkuPricingRow>(
    'SELECT id, sku_code, base_price_cents, floor_price_cents FROM product_skus WHERE id = ANY($1::uuid[]) ORDER BY sku_code',
    [skuIds]
  );
  return rows.rows;
}

export interface PricedSkuResult {
  skuId: string;
  skuCode: string;
  quote: AutoQuoteResult;
}

/**
 * Computes engine quotes for a company's SKUs at a DB instant: base price,
 * company tier, active promotions (per SKU scope), SKU floor and valid
 * top-administrator exceptions. This is the single pricing entry point used by
 * P15 catalogue/cart/plan integration and by the internal quote preview.
 */
export async function computeCompanyQuotes(
  db: Pick<DbPool, 'query'>,
  companyId: string,
  skuIds: string[],
  effectiveAt?: Date
): Promise<{ companyId: string; evaluatedAt: string; policy: PricingPolicy; quotes: PricedSkuResult[] }> {
  const at = effectiveAt ?? (await db.query<{ now: Date }>('SELECT now() AS now')).rows[0]!.now;
  const policy = await loadPricingPolicy(db);
  const tier = await loadCompanyTier(db, companyId);
  const skus = await loadSkuPricingRows(db, skuIds);
  const promotions = new Map<string, Promotion[]>();
  const exceptions = new Map<string, FloorException[]>();
  if (skus.length > 0) {
    const ids = skus.map(sku => sku.id);
    const promotionRows = await db.query<PromotionScopeRow>(
      `SELECT ps.sku_id, p.id, p.discount_type, p.fixed_unit_price_cents, p.discount_bp,
              p.starts_at, p.ends_at, p.tier_stackable, p.status
       FROM promotion_skus ps JOIN promotions p ON p.id = ps.promotion_id
       WHERE ps.sku_id = ANY($1::uuid[])
         AND p.status IN ('ACTIVE', 'DRAFT', 'DISABLED')
       ORDER BY p.id`,
      [ids]
    );
    for (const row of promotionRows.rows) {
      const list = promotions.get(row.sku_id) ?? [];
      list.push(mapScopedPromotion(row));
      promotions.set(row.sku_id, list);
    }
    const exceptionRows = await db.query<FloorExceptionRow>(
      `${EXCEPTION_SELECT} WHERE e.sku_id = ANY($1::uuid[]) AND e.status = 'ACTIVE'
       ORDER BY e.id`,
      [ids]
    );
    for (const row of exceptionRows.rows) {
      const list = exceptions.get(row.sku_id) ?? [];
      list.push(mapFloorException(row));
      exceptions.set(row.sku_id, list);
    }
  }
  const quotes: PricedSkuResult[] = skus.map(sku => ({
    skuId: sku.id,
    skuCode: sku.sku_code,
    quote: computeQuote({
      skuId: sku.id,
      companyId,
      baseUnitPriceCents: sku.base_price_cents,
      floorPriceCents: sku.floor_price_cents,
      effectiveAt: at,
      tier,
      promotions: promotions.get(sku.id) ?? [],
      exceptions: exceptions.get(sku.id) ?? [],
      policy,
    }),
  }));
  return { companyId, evaluatedAt: at.toISOString(), policy, quotes };
}

// --- P15 shared floor/exception/promotion loaders ---------------------------

export interface PromotionDisplayInfo {
  id: string;
  name: string;
  discountType: 'FIXED_UNIT_PRICE' | 'PERCENTAGE';
  tierStackable: boolean;
}

/**
 * Loads every ACTIVE floor exception scoped to the given SKUs, mapped to the
 * engine shape. Used by order pricing (plan/confirmation revalidation) and the
 * customer catalogue projection; config CRUD keeps using listFloorExceptions.
 */
export async function loadActiveFloorExceptionsForSkus(
  db: Pick<DbPool, 'query'>,
  skuIds: string[]
): Promise<Map<string, FloorException[]>> {
  const result = new Map<string, FloorException[]>();
  if (skuIds.length === 0) return result;
  const rows = await db.query<FloorExceptionRow>(
    `${EXCEPTION_SELECT} WHERE e.sku_id = ANY($1::uuid[]) AND e.status = 'ACTIVE' ORDER BY e.id`,
    [skuIds]
  );
  for (const row of rows.rows) {
    const list = result.get(row.sku_id) ?? [];
    list.push(mapFloorException(row));
    result.set(row.sku_id, list);
  }
  return result;
}

export async function loadFloorPricesForSkus(
  db: Pick<DbPool, 'query'>,
  skuIds: string[]
): Promise<Map<string, number | null>> {
  const result = new Map<string, number | null>();
  if (skuIds.length === 0) return result;
  const rows = await db.query<{ id: string; floor_price_cents: number | null }>(
    'SELECT id, floor_price_cents FROM product_skus WHERE id = ANY($1::uuid[])',
    [skuIds]
  );
  for (const row of rows.rows) result.set(row.id, row.floor_price_cents);
  return result;
}

export async function loadPromotionDisplayInfo(
  db: Pick<DbPool, 'query'>,
  promotionIds: string[]
): Promise<Map<string, PromotionDisplayInfo>> {
  const result = new Map<string, PromotionDisplayInfo>();
  if (promotionIds.length === 0) return result;
  const ids = [...new Set(promotionIds)];
  const rows = await db.query<{
    id: string;
    name: string;
    discount_type: 'FIXED_UNIT_PRICE' | 'PERCENTAGE';
    tier_stackable: boolean;
  }>('SELECT id, name, discount_type, tier_stackable FROM promotions WHERE id = ANY($1::uuid[])', [ids]);
  for (const row of rows.rows) {
    result.set(row.id, {
      id: row.id,
      name: row.name,
      discountType: row.discount_type,
      tierStackable: row.tier_stackable,
    });
  }
  return result;
}

// --- Pricing policy version ledger ------------------------------------------

async function nextPolicyVersion(
  client: PoolClient,
  policyType: string,
  policyId: string,
  snapshot: Record<string, unknown>,
  auth: AuthContext,
  reason: string
): Promise<number> {
  const current = await client.query<{ version: number }>(
    `SELECT COALESCE(MAX(version), 0)::int AS version FROM pricing_policy_versions
     WHERE policy_type = $1 AND policy_id = $2`,
    [policyType, policyId]
  );
  const version = Number(current.rows[0]?.version ?? 0) + 1;
  await client.query(
    `INSERT INTO pricing_policy_versions
      (id, policy_type, policy_id, version, snapshot, reason, created_by_user_id, created_by_label)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8)`,
    [
      randomUUID(),
      policyType,
      policyId,
      version,
      JSON.stringify(snapshot),
      reason.slice(0, 1000),
      auth.user.id,
      auth.user.username,
    ]
  );
  return version;
}

// --- P12: base price ---------------------------------------------------------

export interface SetBasePriceInput {
  basePriceCents?: unknown;
  reason?: unknown;
  idempotencyKey?: unknown;
}

export async function setBasePrice(
  pool: DbPool,
  auth: AuthContext,
  skuId: string,
  input: SetBasePriceInput
): Promise<{ skuId: string; skuCode: string; basePriceCents: number; floorPriceCents: number | null; priceHistoryId: string }> {
  assertPermission(auth, CATALOG_PERMISSIONS.basePriceWrite, 'Changing a base price requires pricing.base.write.');
  const id = requireUuid(skuId, 'skuId');
  const basePriceCents = requirePrice(input.basePriceCents, 'basePriceCents', false)!;
  const reason = optionalText(input.reason, 'reason', 500);
  void input.idempotencyKey;
  return withTransaction(pool, async client => {
    const current = await client.query<{
      id: string;
      sku_code: string;
      base_price_cents: number;
      floor_price_cents: number | null;
    }>('SELECT id, sku_code, base_price_cents, floor_price_cents FROM product_skus WHERE id = $1 FOR UPDATE', [id]);
    if (!current.rows[0]) throw new HttpError(404, 'sku_not_found', 'SKU not found.');
    const sku = current.rows[0];
    if (sku.floor_price_cents !== null && basePriceCents < sku.floor_price_cents) {
      throw new HttpError(
        409,
        'floor_exceeds_base_price',
        `Base price ${basePriceCents} is below the configured floor price ${sku.floor_price_cents}; adjust the floor first.`,
        undefined,
        { basePriceCents, floorPriceCents: sku.floor_price_cents }
      );
    }
    if (basePriceCents === sku.base_price_cents) {
      return { skuId: sku.id, skuCode: sku.sku_code, basePriceCents, floorPriceCents: sku.floor_price_cents, priceHistoryId: '' };
    }
    await client.query('UPDATE product_skus SET base_price_cents = $2, updated_at = now() WHERE id = $1', [
      id,
      basePriceCents,
    ]);
    const historyId = randomUUID();
    await client.query(
      `INSERT INTO sku_price_history
        (id, sku_id, old_base_price_cents, new_base_price_cents, change_source, reason,
         changed_by_user_id, changed_by_label)
       VALUES ($1, $2, $3, $4, 'MANUAL', $5, $6, $7)`,
      [historyId, id, sku.base_price_cents, basePriceCents, reason, auth.user.id, auth.user.username]
    );
    await recordCatalogEvent(client, {
      entityType: 'SKU',
      entityId: id,
      skuId: id,
      fieldName: 'basePriceCents',
      before: sku.base_price_cents,
      after: basePriceCents,
      changeSource: 'MANUAL',
      auth,
      reason: reason || null,
    });
    await nextPolicyVersion(
      client,
      'BASE_PRICE',
      id,
      { basePriceCents, oldBasePriceCents: sku.base_price_cents, floorPriceCents: sku.floor_price_cents, reason },
      auth,
      reason || 'Base price change'
    );
    await writeAudit(client, {
      ...actor(auth),
      action: 'UPDATE_BASE_PRICE',
      targetType: 'product_sku',
      targetId: id,
      details: {
        skuCode: sku.sku_code,
        oldBasePriceCents: sku.base_price_cents,
        newBasePriceCents: basePriceCents,
        reason,
        priceHistoryId: historyId,
      },
    });
    return { skuId: id, skuCode: sku.sku_code, basePriceCents, floorPriceCents: sku.floor_price_cents, priceHistoryId: historyId };
  });
}

// --- P12: floor price --------------------------------------------------------

export interface SetFloorPriceInput {
  floorPriceCents?: unknown;
  reason?: unknown;
  stepUpToken?: unknown;
}

export async function setFloorPrice(
  pool: DbPool,
  auth: AuthContext,
  config: AuthConfig,
  skuId: string,
  input: SetFloorPriceInput
): Promise<{
  skuId: string;
  skuCode: string;
  basePriceCents: number;
  floorPriceCents: number | null;
  historyId: string;
  stepUpChallengeId: string;
}> {
  assertPermission(auth, CATALOG_PERMISSIONS.floorPriceWrite, 'Changing a floor price requires pricing.floor.write.');
  const id = requireUuid(skuId, 'skuId');
  const floorPriceCents = requirePrice(input.floorPriceCents, 'floorPriceCents', true);
  const reason = requireText(input.reason, 'reason', 500, 1);
  const token = typeof input.stepUpToken === 'string' ? input.stepUpToken : undefined;
  return withTransaction(pool, async client => {
    const challenge = await consumeStepUpInTransaction(client, auth, config.securityEncryptionKey, {
      action: STEP_UP_ACTIONS.FLOOR_PRICE_CHANGE,
      target: `sku:${id}`,
      params: { floorPriceCents },
      token,
    });
    const current = await client.query<{
      id: string;
      sku_code: string;
      base_price_cents: number;
      floor_price_cents: number | null;
    }>('SELECT id, sku_code, base_price_cents, floor_price_cents FROM product_skus WHERE id = $1 FOR UPDATE', [id]);
    if (!current.rows[0]) throw new HttpError(404, 'sku_not_found', 'SKU not found.');
    const sku = current.rows[0];
    if (floorPriceCents !== null && floorPriceCents > sku.base_price_cents) {
      throw new HttpError(
        409,
        'floor_exceeds_base_price',
        `Floor price ${floorPriceCents} is above the base price ${sku.base_price_cents}; lower the floor or raise the base price first.`,
        undefined,
        { floorPriceCents, basePriceCents: sku.base_price_cents }
      );
    }
    if (sku.floor_price_cents === floorPriceCents) {
      return {
        skuId: sku.id,
        skuCode: sku.sku_code,
        basePriceCents: sku.base_price_cents,
        floorPriceCents,
        historyId: '',
        stepUpChallengeId: challenge.challengeId,
      };
    }
    await client.query('UPDATE product_skus SET floor_price_cents = $2, updated_at = now() WHERE id = $1', [
      id,
      floorPriceCents,
    ]);
    const historyId = randomUUID();
    await client.query(
      `INSERT INTO sku_floor_price_history
        (id, sku_id, old_floor_price_cents, new_floor_price_cents, change_source, reason,
         changed_by_user_id, changed_by_label, step_up_challenge_id)
       VALUES ($1, $2, $3, $4, 'MANUAL', $5, $6, $7, $8)`,
      [historyId, id, sku.floor_price_cents, floorPriceCents, reason, auth.user.id, auth.user.username, challenge.challengeId]
    );
    await recordCatalogEvent(client, {
      entityType: 'SKU',
      entityId: id,
      skuId: id,
      fieldName: 'floorPriceCents',
      before: sku.floor_price_cents,
      after: floorPriceCents,
      changeSource: 'MANUAL',
      auth,
      reason,
    });
    await nextPolicyVersion(
      client,
      'FLOOR_PRICE',
      id,
      { floorPriceCents, oldFloorPriceCents: sku.floor_price_cents, basePriceCents: sku.base_price_cents, reason },
      auth,
      reason
    );
    // Mandatory admin notification via transactional outbox (P16 worker delivers).
    await client.query(
      `INSERT INTO domain_outbox
        (id, event_type, category_id, aggregate_type, aggregate_id, payload, dedupe_key, mandatory)
       VALUES ($1, 'PRICE_FLOOR_CHANGED', 'approval', 'product_sku', $2, $3::jsonb, $4, true)`,
      [
        randomUUID(),
        id,
        JSON.stringify({
          skuId: id,
          skuCode: sku.sku_code,
          oldFloorPriceCents: sku.floor_price_cents,
          newFloorPriceCents: floorPriceCents,
          // Notification template PRICE_FLOOR_CHANGED renders these three
          // fields; omitting them made the mandatory event dead-letter.
          actorName: auth.user.username,
          oldPriceUsd:
            sku.floor_price_cents === null || sku.floor_price_cents === undefined
              ? '—'
              : formatUsdCents(Number(sku.floor_price_cents)),
          newPriceUsd:
            floorPriceCents === null ? '—' : formatUsdCents(Number(floorPriceCents)),
          changedByUserId: auth.user.id,
          changedByLabel: auth.user.username,
          reason,
          historyId,
          deepLink: '/?tab=inventory',
        }),
        `pricing:floor:${historyId}`,
      ]
    );
    await writeAudit(client, {
      ...actor(auth),
      action: 'UPDATE_FLOOR_PRICE',
      targetType: 'product_sku',
      targetId: id,
      details: {
        skuCode: sku.sku_code,
        oldFloorPriceCents: sku.floor_price_cents,
        newFloorPriceCents: floorPriceCents,
        reason,
        historyId,
        stepUpChallengeId: challenge.challengeId,
      },
    });
    return {
      skuId: id,
      skuCode: sku.sku_code,
      basePriceCents: sku.base_price_cents,
      floorPriceCents,
      historyId,
      stepUpChallengeId: challenge.challengeId,
    };
  });
}

export async function listSkuPriceHistory(
  pool: DbPool,
  skuId: string
): Promise<{
  skuId: string;
  floorPriceHistory: Array<Record<string, unknown>>;
  basePriceHistory: Array<Record<string, unknown>>;
}> {
  const id = requireUuid(skuId, 'skuId');
  const sku = await pool.query('SELECT id FROM product_skus WHERE id = $1', [id]);
  if (!sku.rowCount) throw new HttpError(404, 'sku_not_found', 'SKU not found.');
  const floor = await pool.query(
    `SELECT id, sku_id, old_floor_price_cents, new_floor_price_cents, change_source, reason,
            changed_by_user_id, changed_by_label, step_up_challenge_id, created_at
     FROM sku_floor_price_history WHERE sku_id = $1 ORDER BY created_at DESC, id DESC LIMIT 200`,
    [id]
  );
  const base = await pool.query(
    `SELECT id, sku_id, old_base_price_cents, new_base_price_cents, change_source, import_batch_id,
            reason, changed_by_user_id, changed_by_label, created_at
     FROM sku_price_history WHERE sku_id = $1 ORDER BY created_at DESC, id DESC LIMIT 200`,
    [id]
  );
  return {
    skuId: id,
    floorPriceHistory: floor.rows.map(row => ({
      id: row.id,
      skuId: row.sku_id,
      oldFloorPriceCents: row.old_floor_price_cents,
      newFloorPriceCents: row.new_floor_price_cents,
      changeSource: row.change_source,
      reason: row.reason,
      changedBy: row.changed_by_label,
      changedByUserId: row.changed_by_user_id,
      stepUpChallengeId: row.step_up_challenge_id,
      createdAt: new Date(row.created_at).toISOString(),
    })),
    basePriceHistory: base.rows.map(row => ({
      id: row.id,
      skuId: row.sku_id,
      oldBasePriceCents: row.old_base_price_cents,
      newBasePriceCents: row.new_base_price_cents,
      changeSource: row.change_source,
      importBatchId: row.import_batch_id,
      reason: row.reason,
      changedBy: row.changed_by_label,
      changedByUserId: row.changed_by_user_id,
      createdAt: new Date(row.created_at).toISOString(),
    })),
  };
}

export async function listPricingHistory(
  pool: DbPool,
  filters: { skuId?: string; limit?: number } = {}
): Promise<{ basePriceHistory: Array<Record<string, unknown>>; floorPriceHistory: Array<Record<string, unknown>> }> {
  const limit = filters.limit && filters.limit > 0 && filters.limit <= 200 ? filters.limit : 100;
  const whereSku = filters.skuId ? 'WHERE h.sku_id = $1' : '';
  const values = filters.skuId ? [requireUuid(filters.skuId, 'skuId'), limit] : [limit];
  const limitClause = filters.skuId ? 'LIMIT $2' : 'LIMIT $1';
  const base = await pool.query(
    `SELECT h.*, s.sku_code FROM sku_price_history h JOIN product_skus s ON s.id = h.sku_id
     ${whereSku} ORDER BY h.created_at DESC, h.id DESC ${limitClause}`,
    values
  );
  const floor = await pool.query(
    `SELECT h.*, s.sku_code FROM sku_floor_price_history h JOIN product_skus s ON s.id = h.sku_id
     ${whereSku} ORDER BY h.created_at DESC, h.id DESC ${limitClause}`,
    values
  );
  return {
    basePriceHistory: base.rows.map(row => ({
      id: row.id,
      skuId: row.sku_id,
      skuCode: row.sku_code,
      oldBasePriceCents: row.old_base_price_cents,
      newBasePriceCents: row.new_base_price_cents,
      changeSource: row.change_source,
      importBatchId: row.import_batch_id,
      reason: row.reason,
      changedBy: row.changed_by_label,
      createdAt: new Date(row.created_at).toISOString(),
    })),
    floorPriceHistory: floor.rows.map(row => ({
      id: row.id,
      skuId: row.sku_id,
      skuCode: row.sku_code,
      oldFloorPriceCents: row.old_floor_price_cents,
      newFloorPriceCents: row.new_floor_price_cents,
      changeSource: row.change_source,
      reason: row.reason,
      changedBy: row.changed_by_label,
      stepUpChallengeId: row.step_up_challenge_id,
      createdAt: new Date(row.created_at).toISOString(),
    })),
  };
}

// --- P14: floor exceptions ---------------------------------------------------

export interface CreateFloorExceptionInput {
  skuId?: unknown;
  companyId?: unknown;
  tierId?: unknown;
  promotionId?: unknown;
  allowedMinUnitPriceCents?: unknown;
  validFrom?: unknown;
  validUntil?: unknown;
  reason?: unknown;
  stepUpToken?: unknown;
}

function exceptionStepUpParams(input: {
  skuId: string;
  companyId: string | null;
  tierId: string | null;
  promotionId: string | null;
  allowedMinUnitPriceCents: number;
  validFrom: string;
  validUntil: string;
  reason: string;
}): Record<string, unknown> {
  return { ...input };
}

export async function createFloorException(
  pool: DbPool,
  auth: AuthContext,
  config: AuthConfig,
  input: CreateFloorExceptionInput
): Promise<Record<string, unknown>> {
  assertPermission(
    auth,
    'pricing.exception.approve',
    'Creating a floor-price exception requires pricing.exception.approve (highest administrator only).'
  );
  const skuId = requireUuid(input.skuId, 'skuId');
  const companyId =
    input.companyId === undefined || input.companyId === null || input.companyId === ''
      ? null
      : requireUuid(input.companyId, 'companyId');
  const tierId =
    input.tierId === undefined || input.tierId === null || input.tierId === ''
      ? null
      : requireUuid(input.tierId, 'tierId');
  const promotionId =
    input.promotionId === undefined || input.promotionId === null || input.promotionId === ''
      ? null
      : requireUuid(input.promotionId, 'promotionId');
  const allowedMinUnitPriceCents = requirePrice(input.allowedMinUnitPriceCents, 'allowedMinUnitPriceCents', false)!;
  const validFrom = requireInstant(input.validFrom, 'validFrom');
  const validUntil = requireInstant(input.validUntil, 'validUntil');
  const reason = requireText(input.reason, 'reason', 1000, 1);
  if (validFrom >= validUntil) {
    throw new HttpError(400, 'invalid_request', 'validFrom must be strictly earlier than validUntil.');
  }
  const token = typeof input.stepUpToken === 'string' ? input.stepUpToken : undefined;
  return withTransaction(pool, async client => {
    const challenge = await consumeStepUpInTransaction(client, auth, config.securityEncryptionKey, {
      action: STEP_UP_ACTIONS.FLOOR_EXCEPTION_APPROVE,
      target: `sku:${skuId}`,
      params: exceptionStepUpParams({
        skuId,
        companyId,
        tierId,
        promotionId,
        allowedMinUnitPriceCents,
        validFrom,
        validUntil,
        reason,
      }),
      token,
    });
    const sku = await client.query<{ id: string; sku_code: string; base_price_cents: number; floor_price_cents: number | null }>(
      'SELECT id, sku_code, base_price_cents, floor_price_cents FROM product_skus WHERE id = $1 FOR UPDATE',
      [skuId]
    );
    if (!sku.rows[0]) throw new HttpError(404, 'sku_not_found', 'SKU not found.');
    if (sku.rows[0].floor_price_cents === null) {
      throw new HttpError(409, 'floor_not_configured', 'The SKU has no floor price; an exception is not applicable.');
    }
    if (companyId) {
      const company = await client.query('SELECT 1 FROM customer_companies WHERE id = $1', [companyId]);
      if (!company.rowCount) throw new HttpError(400, 'invalid_company', 'Company does not exist.');
    }
    if (tierId) {
      const tier = await client.query('SELECT 1 FROM customer_tiers WHERE id = $1', [tierId]);
      if (!tier.rowCount) throw new HttpError(400, 'invalid_tier', 'Tier does not exist.');
    }
    if (promotionId) {
      const promotion = await client.query<{ status: string }>('SELECT status FROM promotions WHERE id = $1', [promotionId]);
      if (!promotion.rows[0]) throw new HttpError(400, 'invalid_promotion', 'Promotion does not exist.');
      const scoped = await client.query('SELECT 1 FROM promotion_skus WHERE promotion_id = $1 AND sku_id = $2', [promotionId, skuId]);
      if (!scoped.rowCount) {
        throw new HttpError(400, 'invalid_promotion', 'The promotion is not scoped to this SKU.');
      }
    }
    const exceptionId = randomUUID();
    const candidate: FloorException = {
      id: exceptionId,
      status: 'active',
      skuIds: [skuId],
      companyId,
      tierId,
      promotionId,
      minUnitPriceCents: allowedMinUnitPriceCents,
      startsAt: validFrom,
      endsAt: validUntil,
      approvedByUserId: auth.user.id,
      approvedByRole: 'admin',
      approvedAt: new Date().toISOString(),
    };
    const issues = validateFloorExceptionConfig(candidate, { floorPriceCents: sku.rows[0].floor_price_cents });
    if (issues.length > 0) {
      const [first] = issues;
      throw new HttpError(422, first!.code, first!.message, undefined, {
        issues: issues.map(issue => ({ code: issue.code, field: issue.field, message: issue.message })),
      });
    }
    await client.query(
      `INSERT INTO floor_price_exceptions
        (id, sku_id, company_id, tier_id, promotion_id, allowed_min_unit_price_cents,
         valid_from, valid_until, reason, status, created_by_user_id, created_by_label,
         step_up_challenge_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'ACTIVE', $10, $11, $12)`,
      [
        exceptionId,
        skuId,
        companyId,
        tierId,
        promotionId,
        allowedMinUnitPriceCents,
        validFrom,
        validUntil,
        reason,
        auth.user.id,
        auth.user.username,
        challenge.challengeId,
      ]
    );
    await nextPolicyVersion(
      client,
      'FLOOR_EXCEPTION',
      exceptionId,
      {
        skuId,
        companyId,
        tierId,
        promotionId,
        allowedMinUnitPriceCents,
        validFrom,
        validUntil,
        reason,
        floorPriceCents: sku.rows[0].floor_price_cents,
      },
      auth,
      reason
    );
    await writeAudit(client, {
      ...actor(auth),
      action: 'CREATE_FLOOR_PRICE_EXCEPTION',
      targetType: 'floor_price_exception',
      targetId: exceptionId,
      details: {
        skuId,
        skuCode: sku.rows[0].sku_code,
        companyId,
        tierId,
        promotionId,
        allowedMinUnitPriceCents,
        validFrom,
        validUntil,
        reason,
        stepUpChallengeId: challenge.challengeId,
      },
    });
    return exceptionDto(await loadExceptionRow(client, exceptionId));
  });
}

export interface ExceptionListFilter {
  skuId?: string;
  status?: string;
  companyId?: string;
}

export async function listFloorExceptions(
  pool: DbPool,
  filters: ExceptionListFilter = {}
): Promise<Array<Record<string, unknown>>> {
  const conditions: string[] = [];
  const values: unknown[] = [];
  let index = 1;
  if (filters.skuId) {
    conditions.push(`e.sku_id = $${index++}`);
    values.push(requireUuid(filters.skuId, 'skuId'));
  }
  if (filters.status) {
    const status = filters.status.trim().toUpperCase();
    if (status !== 'ACTIVE' && status !== 'REVOKED') {
      throw new HttpError(400, 'invalid_request', 'status must be ACTIVE or REVOKED.');
    }
    conditions.push(`e.status = $${index++}`);
    values.push(status);
  }
  if (filters.companyId) {
    conditions.push(`e.company_id = $${index++}`);
    values.push(requireUuid(filters.companyId, 'companyId'));
  }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const rows = await pool.query<FloorExceptionRow>(
    `${EXCEPTION_SELECT} ${where} ORDER BY e.created_at DESC, e.id DESC LIMIT 200`,
    values
  );
  return rows.rows.map(row => exceptionDto(row));
}

async function loadExceptionRow(
  db: Pick<DbPool, 'query'>,
  id: string
): Promise<FloorExceptionRow> {
  const rows = await db.query<FloorExceptionRow>(`${EXCEPTION_SELECT} WHERE e.id = $1`, [id]);
  if (!rows.rows[0]) throw new HttpError(404, 'exception_not_found', 'Floor-price exception not found.');
  return rows.rows[0];
}

function exceptionDto(row: FloorExceptionRow): Record<string, unknown> {
  return {
    id: row.id,
    skuId: row.sku_id,
    companyId: row.company_id,
    tierId: row.tier_id,
    promotionId: row.promotion_id,
    allowedMinUnitPriceCents: row.allowed_min_unit_price_cents,
    validFrom: new Date(row.valid_from).toISOString(),
    validUntil: new Date(row.valid_until).toISOString(),
    reason: row.reason,
    status: row.status,
    createdBy: row.created_by_label,
    createdByUserId: row.created_by_user_id,
    stepUpChallengeId: row.step_up_challenge_id,
    revokedBy: row.revoked_by_label,
    revokedAt: row.revoked_at ? new Date(row.revoked_at).toISOString() : null,
    revokeReason: row.revoke_reason,
    createdAt: new Date(row.created_at).toISOString(),
    approverIsAdmin: row.approver_is_admin,
  };
}

export async function revokeFloorException(
  pool: DbPool,
  auth: AuthContext,
  config: AuthConfig,
  exceptionId: string,
  input: { reason?: unknown; stepUpToken?: unknown }
): Promise<Record<string, unknown>> {
  assertPermission(
    auth,
    'pricing.exception.approve',
    'Revoking a floor-price exception requires pricing.exception.approve (highest administrator only).'
  );
  const id = requireUuid(exceptionId, 'exceptionId');
  const reason = requireText(input.reason, 'reason', 500, 1);
  const token = typeof input.stepUpToken === 'string' ? input.stepUpToken : undefined;
  return withTransaction(pool, async client => {
    const challenge = await consumeStepUpInTransaction(client, auth, config.securityEncryptionKey, {
      action: STEP_UP_ACTIONS.FLOOR_EXCEPTION_APPROVE,
      target: `floor_exception:${id}`,
      params: { operation: 'REVOKE', reason },
      token,
    });
    const current = await client.query<FloorExceptionRow>(`${EXCEPTION_SELECT} WHERE e.id = $1 FOR UPDATE OF e`, [id]);
    if (!current.rows[0]) throw new HttpError(404, 'exception_not_found', 'Floor-price exception not found.');
    if (current.rows[0].status !== 'ACTIVE') {
      throw new HttpError(409, 'exception_not_active', 'Only an ACTIVE exception can be revoked.');
    }
    await client.query(
      `UPDATE floor_price_exceptions SET
         status = 'REVOKED', revoked_by_user_id = $2, revoked_by_label = $3,
         revoked_at = now(), revoke_reason = $4
       WHERE id = $1 AND status = 'ACTIVE'`,
      [id, auth.user.id, auth.user.username, reason]
    );
    await nextPolicyVersion(
      client,
      'FLOOR_EXCEPTION',
      id,
      { status: 'REVOKED', reason, operation: 'REVOKE' },
      auth,
      reason
    );
    await writeAudit(client, {
      ...actor(auth),
      action: 'REVOKE_FLOOR_PRICE_EXCEPTION',
      targetType: 'floor_price_exception',
      targetId: id,
      details: { reason, stepUpChallengeId: challenge.challengeId },
    });
    return exceptionDto(await loadExceptionRow(client, id));
  });
}

// --- P13: customer tiers -----------------------------------------------------

interface TierRow {
  id: string;
  code: string;
  name: string;
  name_en: string;
  discount_bp: number;
  min_purchase_cents: string;
  active: boolean;
  sort_order: number;
  replaced_by_tier_id: string | null;
  disabled_at: Date | null;
  created_at: Date;
  updated_at: Date;
  company_count?: string;
}

function tierDto(row: TierRow): Record<string, unknown> {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    nameEn: row.name_en,
    discountBp: row.discount_bp,
    minPurchaseCents: Number(row.min_purchase_cents),
    active: row.active,
    sortOrder: row.sort_order,
    replacedByTierId: row.replaced_by_tier_id,
    disabledAt: row.disabled_at ? new Date(row.disabled_at).toISOString() : null,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
    ...(row.company_count !== undefined ? { companyCount: Number(row.company_count) } : {}),
  };
}

const TIER_SELECT = `
  SELECT t.*, (SELECT count(*)::text FROM customer_companies c WHERE c.tier_id = t.id) AS company_count
  FROM customer_tiers t
`;

export async function listTiers(pool: DbPool): Promise<Array<Record<string, unknown>>> {
  const rows = await pool.query<TierRow>(`${TIER_SELECT} ORDER BY t.sort_order, t.min_purchase_cents, t.id`);
  return rows.rows.map(tierDto);
}

export interface TierInput {
  code?: unknown;
  name?: unknown;
  nameEn?: unknown;
  discountBp?: unknown;
  minPurchaseCents?: unknown;
  sortOrder?: unknown;
  active?: unknown;
}

async function validateTierInput(
  db: Pick<DbPool, 'query'>,
  input: {
    code?: unknown;
    name?: unknown;
    nameEn?: unknown;
    discountBp?: unknown;
    minPurchaseCents?: unknown;
    sortOrder?: unknown;
  },
  existingId?: string
): Promise<{
  code?: string;
  name?: string;
  nameEn?: string;
  discountBp: number;
  minPurchaseCents: number;
  sortOrder: number | undefined;
}> {
  const policy = await loadPricingPolicy(db);
  const discountBp = input.discountBp === undefined ? 0 : input.discountBp;
  if (typeof discountBp !== 'number' || !Number.isInteger(discountBp) || discountBp < 0 || discountBp > 10_000) {
    throw new HttpError(400, 'invalid_request', 'discountBp must be a whole number from 0 to 10000.');
  }
  const tierIssues = validateTierDiscountConfig({ tierId: existingId ?? 'new-tier', discountBps: discountBp }, { policy });
  if (tierIssues.length > 0) {
    const [first] = tierIssues;
    throw new HttpError(422, first!.code, first!.message, undefined, {
      policy: { tierMaxDiscountBps: policy.tierMaxDiscountBps },
    });
  }
  const minPurchaseCents = input.minPurchaseCents;
  if (
    typeof minPurchaseCents !== 'number' ||
    !Number.isInteger(minPurchaseCents) ||
    minPurchaseCents < 0 ||
    minPurchaseCents > MAX_PURCHASE_CENTS
  ) {
    throw new HttpError(400, 'invalid_request', 'minPurchaseCents must be a whole number from 0 to 9000000000000.');
  }
  let code: string | undefined;
  if (input.code !== undefined) {
    code = requireText(input.code, 'code', 40, 2).toLowerCase();
    if (!/^[a-z0-9][a-z0-9_-]{1,39}$/.test(code)) {
      throw new HttpError(400, 'invalid_request', 'code must match ^[a-z0-9][a-z0-9_-]{1,39}$.');
    }
  }
  const name = input.name === undefined ? undefined : requireText(input.name, 'name', 80, 1);
  const nameEn = input.nameEn === undefined ? undefined : requireText(input.nameEn, 'nameEn', 80, 1);
  let sortOrder: number | undefined;
  if (input.sortOrder !== undefined) {
    if (typeof input.sortOrder !== 'number' || !Number.isInteger(input.sortOrder) || input.sortOrder < -1_000_000 || input.sortOrder > 1_000_000) {
      throw new HttpError(400, 'invalid_request', 'sortOrder must be an integer.');
    }
    sortOrder = input.sortOrder;
  }
  return { code, name, nameEn, discountBp, minPurchaseCents, sortOrder };
}

export async function createTier(
  pool: DbPool,
  auth: AuthContext,
  input: TierInput
): Promise<Record<string, unknown>> {
  assertPermission(auth, 'pricing.tier.manage', 'Managing customer tiers requires pricing.tier.manage.');
  if (input.code === undefined || input.name === undefined || input.nameEn === undefined) {
    throw new HttpError(400, 'invalid_request', 'code, name and nameEn are required.');
  }
  if (input.minPurchaseCents === undefined || input.discountBp === undefined) {
    throw new HttpError(400, 'invalid_request', 'minPurchaseCents and discountBp are required.');
  }
  return withTransaction(pool, async client => {
    const validated = await validateTierInput(client, input);
    const duplicate = await client.query(
      'SELECT 1 FROM customer_tiers WHERE code = $1 OR (active AND min_purchase_cents = $2)',
      [validated.code, validated.minPurchaseCents]
    );
    if (duplicate.rowCount) {
      throw new HttpError(409, 'tier_conflict', 'A tier with this code or active threshold already exists.');
    }
    const id = randomUUID();
    await client.query(
      `INSERT INTO customer_tiers
        (id, code, name, name_en, discount_bp, min_purchase_cents, active, sort_order, created_by_user_id)
       VALUES ($1, $2, $3, $4, $5, $6, true, $7, $8)`,
      [id, validated.code, validated.name, validated.nameEn, validated.discountBp, validated.minPurchaseCents, validated.sortOrder ?? 0, auth.user.id]
    );
    await nextPolicyVersion(
      client,
      'TIER',
      id,
      {
        code: validated.code,
        name: validated.name,
        nameEn: validated.nameEn,
        discountBp: validated.discountBp,
        minPurchaseCents: validated.minPurchaseCents,
        sortOrder: validated.sortOrder ?? 0,
      },
      auth,
      'Create customer tier'
    );
    await writeAudit(client, {
      ...actor(auth),
      action: 'CREATE_CUSTOMER_TIER',
      targetType: 'customer_tier',
      targetId: id,
      details: {
        code: validated.code,
        discountBp: validated.discountBp,
        minPurchaseCents: validated.minPurchaseCents,
      },
    });
    const row = await client.query<TierRow>(`${TIER_SELECT} WHERE t.id = $1`, [id]);
    return tierDto(row.rows[0]!);
  });
}

export async function updateTier(
  pool: DbPool,
  auth: AuthContext,
  tierId: string,
  input: TierInput
): Promise<Record<string, unknown>> {
  assertPermission(auth, 'pricing.tier.manage', 'Managing customer tiers requires pricing.tier.manage.');
  const id = requireUuid(tierId, 'tierId');
  return withTransaction(pool, async client => {
    const current = await client.query<TierRow>('SELECT * FROM customer_tiers WHERE id = $1 FOR UPDATE', [id]);
    if (!current.rows[0]) throw new HttpError(404, 'tier_not_found', 'Customer tier not found.');
    if (!current.rows[0].active) {
      throw new HttpError(409, 'tier_inactive', 'A deactivated tier cannot be edited; create or reactivate another tier.');
    }
    const validated = await validateTierInput(
      client,
      {
        code: input.code,
        name: input.name,
        nameEn: input.nameEn,
        discountBp: input.discountBp === undefined ? current.rows[0].discount_bp : input.discountBp,
        minPurchaseCents:
          input.minPurchaseCents === undefined
            ? Number(current.rows[0].min_purchase_cents)
            : input.minPurchaseCents,
        sortOrder: input.sortOrder,
      },
      id
    );
    const conflict = await client.query(
      `SELECT 1 FROM customer_tiers
       WHERE id <> $1 AND active AND (code = $2 OR min_purchase_cents = $3)`,
      [id, validated.code ?? current.rows[0].code, validated.minPurchaseCents]
    );
    if (conflict.rowCount) {
      throw new HttpError(409, 'tier_conflict', 'A tier with this code or active threshold already exists.');
    }
    await client.query(
      `UPDATE customer_tiers SET
         code = $2, name = $3, name_en = $4, discount_bp = $5, min_purchase_cents = $6,
         sort_order = $7, updated_at = now()
       WHERE id = $1`,
      [
        id,
        validated.code ?? current.rows[0].code,
        validated.name ?? current.rows[0].name,
        validated.nameEn ?? current.rows[0].name_en,
        validated.discountBp,
        validated.minPurchaseCents,
        validated.sortOrder ?? current.rows[0].sort_order,
      ]
    );
    await nextPolicyVersion(
      client,
      'TIER',
      id,
      {
        code: validated.code ?? current.rows[0].code,
        name: validated.name ?? current.rows[0].name,
        nameEn: validated.nameEn ?? current.rows[0].name_en,
        discountBp: validated.discountBp,
        minPurchaseCents: validated.minPurchaseCents,
      },
      auth,
      'Update customer tier'
    );
    await writeAudit(client, {
      ...actor(auth),
      action: 'UPDATE_CUSTOMER_TIER',
      targetType: 'customer_tier',
      targetId: id,
      details: {
        oldDiscountBp: current.rows[0].discount_bp,
        newDiscountBp: validated.discountBp,
        oldMinPurchaseCents: Number(current.rows[0].min_purchase_cents),
        newMinPurchaseCents: validated.minPurchaseCents,
      },
    });
    const row = await client.query<TierRow>(`${TIER_SELECT} WHERE t.id = $1`, [id]);
    return tierDto(row.rows[0]!);
  });
}

export async function deactivateTier(
  pool: DbPool,
  auth: AuthContext,
  tierId: string,
  input: { replacementTierId?: unknown; reason?: unknown }
): Promise<Record<string, unknown>> {
  assertPermission(auth, 'pricing.tier.manage', 'Managing customer tiers requires pricing.tier.manage.');
  const id = requireUuid(tierId, 'tierId');
  const replacementTierId = requireUuid(input.replacementTierId, 'replacementTierId');
  const reason = requireText(input.reason, 'reason', 1000, 1);
  if (replacementTierId === id) {
    throw new HttpError(400, 'invalid_request', 'replacementTierId must differ from the deactivated tier.');
  }
  return withTransaction(pool, async client => {
    // Deterministic lock order by tier id to avoid deadlocks between concurrent migrations.
    const locked = await client.query<TierRow>(
      'SELECT * FROM customer_tiers WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE',
      [[id, replacementTierId]]
    );
    const oldTier = locked.rows.find(row => row.id === id);
    const replacement = locked.rows.find(row => row.id === replacementTierId);
    if (!oldTier) throw new HttpError(404, 'tier_not_found', 'Customer tier not found.');
    if (!replacement) throw new HttpError(404, 'replacement_tier_not_found', 'Replacement tier not found.');
    if (!replacement.active) {
      throw new HttpError(409, 'replacement_tier_inactive', 'The replacement tier must be active.');
    }
    if (!oldTier.active) {
      throw new HttpError(409, 'tier_inactive', 'This tier is already inactive.');
    }
    const affected = await client.query<{ id: string }>(
      'SELECT id FROM customer_companies WHERE tier_id = $1 ORDER BY id FOR UPDATE',
      [id]
    );
    const batchId = randomUUID();
    await client.query(
      `INSERT INTO tier_migration_batches
        (id, from_tier_id, to_tier_id, affected_company_count, reason, performed_by_user_id, performed_by_label)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [batchId, id, replacementTierId, affected.rows.length, reason, auth.user.id, auth.user.username]
    );
    await client.query(
      `UPDATE customer_tiers SET
         active = false, replaced_by_tier_id = $2, disabled_at = now(), disabled_by_user_id = $3,
         updated_at = now()
       WHERE id = $1`,
      [id, replacementTierId, auth.user.id]
    );
    for (const company of affected.rows) {
      await client.query(
        'UPDATE customer_companies SET tier_id = $2 WHERE id = $1',
        [company.id, replacementTierId]
      );
      await client.query(
        `INSERT INTO customer_tier_history
          (id, company_id, previous_tier_id, new_tier_id, change_reason, note,
           changed_by_user_id, changed_by_label, migration_batch_id)
         VALUES ($1, $2, $3, $4, 'TIER_DISABLED_MIGRATION', $5, $6, $7, $8)`,
        [randomUUID(), company.id, id, replacementTierId, reason, auth.user.id, auth.user.username, batchId]
      );
    }
    await nextPolicyVersion(
      client,
      'TIER',
      id,
      { active: false, replacedByTierId: replacementTierId, reason, migrationBatchId: batchId, affectedCompanyCount: affected.rows.length },
      auth,
      reason
    );
    await writeAudit(client, {
      ...actor(auth),
      action: 'DEACTIVATE_CUSTOMER_TIER',
      targetType: 'customer_tier',
      targetId: id,
      details: {
        replacementTierId,
        reason,
        migrationBatchId: batchId,
        affectedCompanyCount: affected.rows.length,
      },
    });
    const row = await client.query<TierRow>(`${TIER_SELECT} WHERE t.id = $1`, [id]);
    return {
      tier: tierDto(row.rows[0]!),
      migration: {
        batchId,
        fromTierId: id,
        toTierId: replacementTierId,
        affectedCompanyCount: affected.rows.length,
        reason,
      },
    };
  });
}

// --- P14: promotions ---------------------------------------------------------

export type PromotionStatus = 'DRAFT' | 'ACTIVE' | 'DISABLED';

interface PromotionRow {
  id: string;
  name: string;
  note: string;
  discount_type: 'FIXED_UNIT_PRICE' | 'PERCENTAGE';
  fixed_unit_price_cents: number | null;
  discount_bp: number | null;
  starts_at: Date;
  ends_at: Date;
  timezone: string;
  tier_stackable: boolean;
  status: PromotionStatus;
  disabled_at: Date | null;
  created_by_user_id: string;
  created_by_label: string;
  created_at: Date;
  updated_at: Date;
  sku_ids?: string[];
}

function promotionDto(row: PromotionRow): Record<string, unknown> {
  return {
    id: row.id,
    name: row.name,
    note: row.note,
    discountType: row.discount_type,
    fixedUnitPriceCents: row.fixed_unit_price_cents,
    discountBp: row.discount_bp,
    startsAt: new Date(row.starts_at).toISOString(),
    endsAt: new Date(row.ends_at).toISOString(),
    timezone: row.timezone,
    tierStackable: row.tier_stackable,
    status: row.status,
    disabledAt: row.disabled_at ? new Date(row.disabled_at).toISOString() : null,
    skuIds: row.sku_ids ?? [],
    createdBy: row.created_by_label,
    createdByUserId: row.created_by_user_id,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

async function loadPromotionRows(
  db: Pick<DbPool, 'query'>,
  ids?: string[]
): Promise<PromotionRow[]> {
  const where = ids ? 'WHERE p.id = ANY($1::uuid[])' : '';
  const rows = await db.query<PromotionRow>(
    `SELECT p.*, ARRAY(
       SELECT ps.sku_id::text FROM promotion_skus ps WHERE ps.promotion_id = p.id ORDER BY ps.sku_id
     ) AS sku_ids
     FROM promotions p ${where} ORDER BY p.created_at DESC, p.id DESC`,
    ids ? [ids] : []
  );
  return rows.rows;
}

function toEnginePromotion(row: PromotionRow, policy: PricingPolicy): Promotion {
  const base = {
    id: row.id,
    skuIds: row.sku_ids ?? [],
    startsAt: new Date(row.starts_at).toISOString(),
    endsAt: new Date(row.ends_at).toISOString(),
    stackWithTier: row.tier_stackable,
    status: row.status === 'ACTIVE' ? ('active' as const) : ('inactive' as const),
  };
  if (row.discount_type === 'FIXED_UNIT_PRICE') {
    return { ...base, kind: 'fixed_unit_price', fixedUnitPriceCents: Number(row.fixed_unit_price_cents) };
  }
  void policy;
  return { ...base, kind: 'discount_bps', discountBps: Number(row.discount_bp) };
}

export interface PromotionInput {
  name?: unknown;
  note?: unknown;
  discountType?: unknown;
  fixedUnitPriceCents?: unknown;
  discountBp?: unknown;
  startsAt?: unknown;
  endsAt?: unknown;
  timezone?: unknown;
  tierStackable?: unknown;
  status?: unknown;
  skuIds?: unknown;
}

function parsePromotionInput(
  input: PromotionInput,
  existing?: PromotionRow
): {
  name: string;
  note: string;
  discountType: 'FIXED_UNIT_PRICE' | 'PERCENTAGE';
  fixedUnitPriceCents: number | null;
  discountBp: number | null;
  startsAt: string;
  endsAt: string;
  timezone: string;
  tierStackable: boolean;
  status: PromotionStatus;
  skuIds: string[];
} {
  const name = input.name === undefined && existing ? existing.name : requireText(input.name, 'name', 120, 1);
  const note =
    input.note === undefined
      ? existing?.note ?? ''
      : optionalText(input.note, 'note', 1000);
  const discountTypeRaw =
    input.discountType === undefined
      ? existing?.discount_type
      : String(input.discountType).trim().toUpperCase();
  if (discountTypeRaw !== 'FIXED_UNIT_PRICE' && discountTypeRaw !== 'PERCENTAGE') {
    throw new HttpError(400, 'invalid_request', "discountType must be 'FIXED_UNIT_PRICE' or 'PERCENTAGE'.");
  }
  let fixedUnitPriceCents: number | null =
    input.fixedUnitPriceCents === undefined
      ? existing?.fixed_unit_price_cents ?? null
      : input.fixedUnitPriceCents === null
        ? null
        : requirePrice(input.fixedUnitPriceCents, 'fixedUnitPriceCents', false);
  let discountBp: number | null =
    input.discountBp === undefined
      ? existing?.discount_bp ?? null
      : input.discountBp === null
        ? null
        : (() => {
            const value = input.discountBp;
            if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 10_000) {
              throw new HttpError(400, 'invalid_request', 'discountBp must be an integer from 1 to 10000.');
            }
            return value;
          })();
  if (discountTypeRaw === 'FIXED_UNIT_PRICE') {
    if (fixedUnitPriceCents === null || discountBp !== null) {
      throw new HttpError(400, 'invalid_request', 'A fixed-unit-price promotion requires fixedUnitPriceCents only.');
    }
  } else {
    if (discountBp === null || fixedUnitPriceCents !== null) {
      throw new HttpError(400, 'invalid_request', 'A PERCENTAGE promotion requires discountBp only.');
    }
  }
  const startsAt = input.startsAt === undefined && existing ? new Date(existing.starts_at).toISOString() : requireInstant(input.startsAt, 'startsAt');
  const endsAt = input.endsAt === undefined && existing ? new Date(existing.ends_at).toISOString() : requireInstant(input.endsAt, 'endsAt');
  if (startsAt >= endsAt) {
    throw new HttpError(400, 'invalid_request', 'startsAt must be strictly earlier than endsAt.');
  }
  const timezone =
    input.timezone === undefined
      ? existing?.timezone ?? 'UTC'
      : requireText(input.timezone, 'timezone', 64, 1);
  let tierStackable =
    input.tierStackable === undefined ? existing?.tier_stackable ?? false : input.tierStackable;
  if (typeof tierStackable !== 'boolean') {
    throw new HttpError(400, 'invalid_request', 'tierStackable must be a boolean.');
  }
  const statusRaw =
    input.status === undefined ? existing?.status ?? 'DRAFT' : String(input.status).trim().toUpperCase();
  if (statusRaw !== 'DRAFT' && statusRaw !== 'ACTIVE' && statusRaw !== 'DISABLED') {
    throw new HttpError(400, 'invalid_request', "status must be 'DRAFT', 'ACTIVE' or 'DISABLED'.");
  }
  let skuIds: string[];
  if (input.skuIds === undefined) {
    skuIds = existing?.sku_ids ?? [];
  } else {
    if (!Array.isArray(input.skuIds) || input.skuIds.length === 0) {
      throw new HttpError(400, 'invalid_request', 'skuIds must be a non-empty array of SKU UUIDs.');
    }
    skuIds = [...new Set(input.skuIds.map(value => requireUuid(value, 'skuIds[]')))];
  }
  if (skuIds.length === 0) {
    throw new HttpError(400, 'invalid_request', 'A promotion must be scoped to at least one SKU.');
  }
  if (skuIds.length > 500) {
    throw new HttpError(400, 'invalid_request', 'A promotion can cover at most 500 SKUs.');
  }
  return {
    name,
    note,
    discountType: discountTypeRaw,
    fixedUnitPriceCents,
    discountBp,
    startsAt,
    endsAt,
    timezone,
    tierStackable: tierStackable as boolean,
    status: statusRaw,
    skuIds,
  };
}

async function validatePromotionAgainstCatalog(
  client: PoolClient,
  candidate: PromotionRow,
  allPromotions: PromotionRow[],
  policy: PricingPolicy
): Promise<void> {
  // Lock the affected SKUs and validate base-price constraints per SKU.
  const skuRows = await client.query<{ id: string; sku_code: string; base_price_cents: number }>(
    'SELECT id, sku_code, base_price_cents FROM product_skus WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE',
    [candidate.sku_ids ?? []]
  );
  const found = new Map(skuRows.rows.map(row => [row.id, row]));
  for (const skuId of candidate.sku_ids ?? []) {
    if (!found.has(skuId)) {
      throw new HttpError(400, 'invalid_sku', `SKU ${skuId} does not exist.`);
    }
  }
  const engineCandidate = toEnginePromotion(candidate, policy);
  for (const sku of skuRows.rows) {
    const scoped = toEnginePromotion({ ...candidate, sku_ids: [sku.id] }, policy);
    const issues = validatePromotionConfig(scoped, { baseUnitPriceCents: sku.base_price_cents, policy });
    if (issues.length > 0) {
      const [first] = issues;
      throw new HttpError(422, first!.code, `${sku.sku_code}: ${first!.message}`, undefined, {
        skuCode: sku.sku_code,
        issues: issues.map(issue => ({ code: issue.code, field: issue.field, message: issue.message })),
      });
    }
  }
  if (candidate.status === 'ACTIVE') {
    const others = allPromotions.filter(row => row.id !== candidate.id && row.status === 'ACTIVE');
    const overlaps = findPromotionOverlaps([...others.map(row => toEnginePromotion(row, policy)), engineCandidate], { policy });
    if (overlaps.length > 0) {
      throw new HttpError(
        409,
        'promotion_overlap',
        'The promotion window overlaps another active promotion for the same SKU.',
        undefined,
        { overlaps }
      );
    }
  }
}

export async function listPromotions(pool: DbPool): Promise<Array<Record<string, unknown>>> {
  const rows = await loadPromotionRows(pool);
  return rows.map(promotionDto);
}

export async function createPromotion(
  pool: DbPool,
  auth: AuthContext,
  input: PromotionInput
): Promise<Record<string, unknown>> {
  assertPermission(auth, 'promotions.manage', 'Managing promotions requires promotions.manage.');
  const parsed = parsePromotionInput(input);
  return withTransaction(pool, async client => {
    const policy = await loadPricingPolicy(client);
    const id = randomUUID();
    const candidate: PromotionRow = {
      id,
      name: parsed.name,
      note: parsed.note,
      discount_type: parsed.discountType,
      fixed_unit_price_cents: parsed.fixedUnitPriceCents,
      discount_bp: parsed.discountBp,
      starts_at: new Date(parsed.startsAt),
      ends_at: new Date(parsed.endsAt),
      timezone: parsed.timezone,
      tier_stackable: parsed.tierStackable,
      status: parsed.status,
      disabled_at: null,
      created_by_user_id: auth.user.id,
      created_by_label: auth.user.username,
      created_at: new Date(),
      updated_at: new Date(),
      sku_ids: parsed.skuIds,
    };
    const existing = await loadPromotionRows(client);
    await validatePromotionAgainstCatalog(client, candidate, existing, policy);
    await client.query(
      `INSERT INTO promotions
        (id, name, note, discount_type, fixed_unit_price_cents, discount_bp, starts_at, ends_at,
         timezone, tier_stackable, status, created_by_user_id, created_by_label)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
      [
        id,
        parsed.name,
        parsed.note,
        parsed.discountType,
        parsed.fixedUnitPriceCents,
        parsed.discountBp,
        parsed.startsAt,
        parsed.endsAt,
        parsed.timezone,
        parsed.tierStackable,
        parsed.status,
        auth.user.id,
        auth.user.username,
      ]
    );
    for (const skuId of parsed.skuIds) {
      await client.query('INSERT INTO promotion_skus (promotion_id, sku_id) VALUES ($1, $2)', [id, skuId]);
    }
    await nextPolicyVersion(client, 'PROMOTION', id, { ...promotionDto(candidate), operation: 'CREATE' }, auth, 'Create promotion');
    await writeAudit(client, {
      ...actor(auth),
      action: 'CREATE_PROMOTION',
      targetType: 'promotion',
      targetId: id,
      details: {
        name: parsed.name,
        discountType: parsed.discountType,
        fixedUnitPriceCents: parsed.fixedUnitPriceCents,
        discountBp: parsed.discountBp,
        startsAt: parsed.startsAt,
        endsAt: parsed.endsAt,
        tierStackable: parsed.tierStackable,
        status: parsed.status,
        skuIds: parsed.skuIds,
      },
    });
    const row = (await loadPromotionRows(client, [id]))[0]!;
    return promotionDto(row);
  });
}

export async function updatePromotion(
  pool: DbPool,
  auth: AuthContext,
  promotionId: string,
  input: PromotionInput
): Promise<Record<string, unknown>> {
  assertPermission(auth, 'promotions.manage', 'Managing promotions requires promotions.manage.');
  const id = requireUuid(promotionId, 'promotionId');
  return withTransaction(pool, async client => {
    const currentRows = await loadPromotionRows(client, [id]);
    const current = currentRows[0];
    if (!current) throw new HttpError(404, 'promotion_not_found', 'Promotion not found.');
    if (current.status === 'DISABLED') {
      throw new HttpError(409, 'promotion_disabled', 'A disabled promotion cannot be edited.');
    }
    const parsed = parsePromotionInput(input, current);
    const policy = await loadPricingPolicy(client);
    const candidate: PromotionRow = {
      ...current,
      name: parsed.name,
      note: parsed.note,
      discount_type: parsed.discountType,
      fixed_unit_price_cents: parsed.fixedUnitPriceCents,
      discount_bp: parsed.discountBp,
      starts_at: new Date(parsed.startsAt),
      ends_at: new Date(parsed.endsAt),
      timezone: parsed.timezone,
      tier_stackable: parsed.tierStackable,
      status: parsed.status,
      sku_ids: parsed.skuIds,
    };
    const all = await loadPromotionRows(client);
    await validatePromotionAgainstCatalog(client, candidate, all, policy);
    await client.query('SELECT 1 FROM promotions WHERE id = $1 FOR UPDATE', [id]);
    await client.query(
      `UPDATE promotions SET
         name = $2, note = $3, discount_type = $4, fixed_unit_price_cents = $5, discount_bp = $6,
         starts_at = $7, ends_at = $8, timezone = $9, tier_stackable = $10, status = $11::text,
         disabled_at = CASE WHEN $11::text = 'DISABLED' THEN COALESCE(disabled_at, now()) ELSE NULL END,
         disabled_by_user_id = CASE WHEN $11::text = 'DISABLED' THEN COALESCE(disabled_by_user_id, $12::uuid) ELSE NULL END,
         updated_at = now()
       WHERE id = $1`,
      [
        id,
        parsed.name,
        parsed.note,
        parsed.discountType,
        parsed.fixedUnitPriceCents,
        parsed.discountBp,
        parsed.startsAt,
        parsed.endsAt,
        parsed.timezone,
        parsed.tierStackable,
        parsed.status,
        auth.user.id,
      ]
    );
    await client.query('DELETE FROM promotion_skus WHERE promotion_id = $1', [id]);
    for (const skuId of parsed.skuIds) {
      await client.query('INSERT INTO promotion_skus (promotion_id, sku_id) VALUES ($1, $2)', [id, skuId]);
    }
    await nextPolicyVersion(client, 'PROMOTION', id, { ...promotionDto(candidate), operation: 'UPDATE' }, auth, 'Update promotion');
    await writeAudit(client, {
      ...actor(auth),
      action: 'UPDATE_PROMOTION',
      targetType: 'promotion',
      targetId: id,
      details: {
        name: parsed.name,
        status: parsed.status,
        discountType: parsed.discountType,
        fixedUnitPriceCents: parsed.fixedUnitPriceCents,
        discountBp: parsed.discountBp,
        startsAt: parsed.startsAt,
        endsAt: parsed.endsAt,
        tierStackable: parsed.tierStackable,
        skuIds: parsed.skuIds,
      },
    });
    return promotionDto((await loadPromotionRows(client, [id]))[0]!);
  });
}

export async function setPromotionStatus(
  pool: DbPool,
  auth: AuthContext,
  promotionId: string,
  input: { status?: unknown; reason?: unknown }
): Promise<Record<string, unknown>> {
  assertPermission(auth, 'promotions.manage', 'Managing promotions requires promotions.manage.');
  const id = requireUuid(promotionId, 'promotionId');
  const statusRaw = typeof input.status === 'string' ? input.status.trim().toUpperCase() : '';
  if (statusRaw !== 'DRAFT' && statusRaw !== 'ACTIVE' && statusRaw !== 'DISABLED') {
    throw new HttpError(400, 'invalid_request', "status must be 'DRAFT', 'ACTIVE' or 'DISABLED'.");
  }
  const reason = optionalText(input.reason, 'reason', 500);
  return withTransaction(pool, async client => {
    const currentRows = await loadPromotionRows(client, [id]);
    const current = currentRows[0];
    if (!current) throw new HttpError(404, 'promotion_not_found', 'Promotion not found.');
    if (current.status === statusRaw) return promotionDto(current);
    if (current.status === 'DISABLED' && statusRaw !== 'ACTIVE') {
      throw new HttpError(409, 'promotion_disabled', 'A disabled promotion can only be reactivated as ACTIVE.');
    }
    const policy = await loadPricingPolicy(client);
    const candidate: PromotionRow = { ...current, status: statusRaw };
    if (statusRaw === 'ACTIVE') {
      const all = await loadPromotionRows(client);
      await validatePromotionAgainstCatalog(client, candidate, all, policy);
    }
    await client.query('SELECT 1 FROM promotions WHERE id = $1 FOR UPDATE', [id]);
    await client.query(
      `UPDATE promotions SET
         status = $2::text,
         disabled_at = CASE WHEN $2::text = 'DISABLED' THEN now() ELSE NULL END,
         disabled_by_user_id = CASE WHEN $2::text = 'DISABLED' THEN $3::uuid ELSE NULL END,
         updated_at = now()
       WHERE id = $1`,
      [id, statusRaw, auth.user.id]
    );
    await nextPolicyVersion(
      client,
      'PROMOTION',
      id,
      { status: statusRaw, previousStatus: current.status, reason },
      auth,
      reason || `Promotion status ${current.status} -> ${statusRaw}`
    );
    await writeAudit(client, {
      ...actor(auth),
      action: 'SET_PROMOTION_STATUS',
      targetType: 'promotion',
      targetId: id,
      details: { previousStatus: current.status, status: statusRaw, reason },
    });
    return promotionDto((await loadPromotionRows(client, [id]))[0]!);
  });
}

export async function listPolicyVersions(
  pool: DbPool,
  filters: { policyType?: string; policyId?: string; limit?: number } = {}
): Promise<Array<Record<string, unknown>>> {
  const conditions: string[] = [];
  const values: unknown[] = [];
  let index = 1;
  if (filters.policyType) {
    const allowed = ['BASE_PRICE', 'FLOOR_PRICE', 'TIER', 'PROMOTION', 'FLOOR_EXCEPTION', 'ENGINE_CONFIG'];
    if (!allowed.includes(filters.policyType)) {
      throw new HttpError(400, 'invalid_request', 'Unknown policyType.');
    }
    conditions.push(`policy_type = $${index++}`);
    values.push(filters.policyType);
  }
  if (filters.policyId) {
    conditions.push(`policy_id = $${index++}`);
    values.push(filters.policyId);
  }
  const limit = filters.limit && filters.limit > 0 && filters.limit <= 200 ? filters.limit : 100;
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const rows = await pool.query(
    `SELECT * FROM pricing_policy_versions ${where}
     ORDER BY created_at DESC, policy_type, policy_id, version DESC LIMIT $${index}`,
    [...values, limit]
  );
  return rows.rows.map(row => ({
    id: row.id,
    policyType: row.policy_type,
    policyId: row.policy_id,
    version: row.version,
    effectiveFrom: new Date(row.effective_from).toISOString(),
    snapshot: row.snapshot,
    reason: row.reason,
    createdBy: row.created_by_label,
    createdAt: new Date(row.created_at).toISOString(),
  }));
}

export { stepUpRequiredError };
