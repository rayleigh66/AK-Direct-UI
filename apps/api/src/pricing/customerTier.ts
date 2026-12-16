import type { DbPool } from '../db/pool.js';
import { HttpError } from '../http/errors.js';

/**
 * P13 customer tier progress (R04-Q04): current tier, discount, rolling
 * effective purchase amount, next tier + gap and downgrade conditions/time.
 *
 * Read-only projection over `customer_companies`, `customer_tiers`,
 * `purchase_ledger`, `customer_tier_history` and `threshold_settings`
 * (`PRICING/tier_*`). It never mutates a tier: automatic promotion/retention/
 * downgrade is executed by finance's `recalculateCompanyTier` inside the
 * settlement/refund/reversal/offline-purchase transactions; this projection
 * uses the same window/threshold rules so the displayed progress agrees with
 * the next recalculation.
 */

type Queryable = Pick<DbPool, 'query'>;

const DEFAULTS = {
  windowMonths: 12,
  noPurchaseMonths: 18,
  intervalMonths: 12,
} as const;

const MS_PER_MONTH = 30.4375 * 24 * 3600 * 1000;

export interface CustomerTierProgressDto {
  tier: {
    id: string;
    code: string;
    name: string;
    nameEn: string;
    discountBps: number;
    minPurchaseCents: number;
    sortOrder: number;
    active: boolean;
  } | null;
  discountBps: number;
  rollingPurchaseCents: number;
  windowMonths: number;
  windowStart: string;
  windowEnd: string;
  nextTier: {
    id: string;
    code: string;
    name: string;
    nameEn: string;
    minPurchaseCents: number;
    gapCents: number;
    discountBps: number;
  } | null;
  isHighestTier: boolean;
  downgrade: {
    noPurchaseMonths: number;
    intervalMonths: number;
    monthsSinceLastPurchase: number | null;
    lastPurchaseAt: string | null;
    referenceAt: string | null;
    noPurchaseDueAt: string | null;
    lastDowngradeAt: string | null;
    nextReviewAt: string | null;
  } | null;
  noHistory: boolean;
  evaluatedAt: string;
}

interface TierRow {
  id: string;
  code: string;
  name: string;
  name_en: string;
  discount_bp: number;
  min_purchase_cents: string | number;
  sort_order: number;
  active: boolean;
}

function iso(value: Date | string | null | undefined): string | null {
  return value ? new Date(value).toISOString() : null;
}

async function thresholdInt(db: Queryable, key: string, fallback: number): Promise<number> {
  const rows = await db.query<{ value: unknown }>(
    `SELECT value FROM threshold_settings WHERE category = 'PRICING' AND threshold_key = $1`,
    [key]
  );
  const raw = rows.rows[0]?.value;
  const parsed = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : NaN;
  return Number.isFinite(parsed) && parsed > 0 && Number.isInteger(parsed) ? parsed : fallback;
}

function tierDto(row: TierRow) {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    nameEn: row.name_en,
    discountBps: Number(row.discount_bp),
    minPurchaseCents: Number(row.min_purchase_cents),
    sortOrder: Number(row.sort_order),
    active: row.active === true,
  };
}

export async function getCustomerTierProgress(
  db: Queryable,
  companyId: string
): Promise<CustomerTierProgressDto> {
  const company = await db.query<{
    id: string;
    tier_id: string | null;
    tier_assigned_at: Date | null;
    tier_achieved_at: Date | null;
  }>(
    `SELECT id, tier_id, tier_assigned_at, tier_achieved_at
     FROM customer_companies WHERE id = $1`,
    [companyId]
  );
  if (!company.rows[0]) throw new HttpError(404, 'company_not_found', 'Customer company not found.');
  const companyRow = company.rows[0];

  const windowMonths = await thresholdInt(db, 'tier_purchase_window_months', DEFAULTS.windowMonths);
  const noPurchaseMonths = await thresholdInt(
    db,
    'tier_downgrade_no_purchase_months',
    DEFAULTS.noPurchaseMonths
  );
  const intervalMonths = await thresholdInt(
    db,
    'tier_downgrade_interval_months',
    DEFAULTS.intervalMonths
  );

  const clock = await db.query<{
    now: Date;
    window_start: Date;
    window_end: Date;
    window_start_date: string;
    window_end_date: string;
  }>(
    `SELECT now() AS now,
            (now() - make_interval(months => $1::int)) AS window_start,
            now() AS window_end,
            to_char((now() - make_interval(months => $1::int)) AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS window_start_date,
            to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS window_end_date`,
    [windowMonths]
  );
  const now = new Date(clock.rows[0].now);

  const purchase = await db.query<{ total: string | number; last_positive: Date | null; row_count: string }>(
    `SELECT COALESCE(SUM(amount_cents), 0) AS total,
            MAX(effective_at) FILTER (WHERE amount_cents > 0) AS last_positive,
            count(*)::text AS row_count
       FROM purchase_ledger
      WHERE company_id = $1 AND effective_at >= $2 AND effective_at <= $3`,
    [companyId, clock.rows[0].window_start, clock.rows[0].window_end]
  );
  const rawPurchase = Number(purchase.rows[0]?.total ?? 0);
  const rollingPurchaseCents = Math.max(0, Number.isFinite(rawPurchase) ? rawPurchase : 0);

  const allPurchases = await db.query<{ last_positive: Date | null; row_count: string }>(
    `SELECT MAX(effective_at) FILTER (WHERE amount_cents > 0) AS last_positive,
            count(*)::text AS row_count
       FROM purchase_ledger WHERE company_id = $1`,
    [companyId]
  );
  const totalLedgerRows = Number(allPurchases.rows[0]?.row_count ?? 0);
  const lastPurchaseAt = allPurchases.rows[0]?.last_positive ?? null;

  const tierRows = await db.query<TierRow>(
    `SELECT id, code, name, name_en, discount_bp, min_purchase_cents, sort_order, active
       FROM customer_tiers
      ORDER BY min_purchase_cents ASC, sort_order ASC, code ASC`
  );
  const allTiers = tierRows.rows.map(tierDto);
  const activeTiers = allTiers.filter(tier => tier.active);

  const currentTier = companyRow.tier_id
    ? allTiers.find(tier => tier.id === companyRow.tier_id) ?? null
    : null;

  // Next tier: the lowest active tier strictly above the current tier (or, for
  // a customer without a tier yet, the lowest active threshold above the
  // rolling purchase amount).
  let next: (typeof allTiers)[number] | null = null;
  if (currentTier) {
    next = activeTiers.find(tier => tier.minPurchaseCents > currentTier.minPurchaseCents) ?? null;
  } else {
    next =
      activeTiers.find(tier => tier.minPurchaseCents > rollingPurchaseCents) ??
      activeTiers.find(tier => tier.minPurchaseCents > 0) ??
      null;
  }
  const nextTier = next
    ? {
        id: next.id,
        code: next.code,
        name: next.name,
        nameEn: next.nameEn,
        minPurchaseCents: next.minPurchaseCents,
        gapCents: Math.max(0, next.minPurchaseCents - rollingPurchaseCents),
        discountBps: next.discountBps,
      }
    : null;
  const isHighestTier = currentTier !== null && nextTier === null;

  // Downgrade conditions. Mirrors finance recalculateCompanyTier:
  //  - only customers holding a tier above a lower active tier can downgrade;
  //  - the reference instant is the last positive purchase, else the tier
  //    achievement/assignment instant;
  //  - no-purchase window (18 months default) and the further-downgrade
  //    interval (12 months default) must both have elapsed.
  let downgrade: CustomerTierProgressDto['downgrade'] = null;
  const hasLowerActiveTier =
    currentTier !== null && activeTiers.some(tier => tier.minPurchaseCents < currentTier.minPurchaseCents);
  if (currentTier && hasLowerActiveTier) {
    const referenceAt = lastPurchaseAt ?? companyRow.tier_achieved_at ?? companyRow.tier_assigned_at;
    const lastDowngrade = await db.query<{ created_at: Date | null }>(
      `SELECT created_at FROM customer_tier_history
        WHERE company_id = $1 AND change_reason = 'NO_PURCHASE_DOWNGRADE'
        ORDER BY created_at DESC LIMIT 1`,
      [companyId]
    );
    const lastDowngradeAt = lastDowngrade.rows[0]?.created_at ?? null;
    let noPurchaseDueAt: Date | null = null;
    let intervalDueAt: Date | null = null;
    if (referenceAt) {
      const due = await db.query<{ no_purchase_due: Date; interval_due: Date | null }>(
        `SELECT ($1::timestamptz + make_interval(months => $2::int)) AS no_purchase_due,
                CASE WHEN $3::timestamptz IS NULL THEN NULL
                     ELSE ($3::timestamptz + make_interval(months => $4::int)) END AS interval_due`,
        [referenceAt, noPurchaseMonths, lastDowngradeAt, intervalMonths]
      );
      noPurchaseDueAt = new Date(due.rows[0].no_purchase_due);
      intervalDueAt = due.rows[0].interval_due ? new Date(due.rows[0].interval_due) : null;
    }
    let nextReviewAt: Date | null = null;
    if (noPurchaseDueAt) {
      nextReviewAt =
        intervalDueAt && intervalDueAt.getTime() > noPurchaseDueAt.getTime()
          ? intervalDueAt
          : noPurchaseDueAt;
    }
    downgrade = {
      noPurchaseMonths,
      intervalMonths,
      monthsSinceLastPurchase: referenceAt
        ? Math.round(((now.getTime() - new Date(referenceAt).getTime()) / MS_PER_MONTH) * 10) / 10
        : null,
      lastPurchaseAt: iso(lastPurchaseAt),
      referenceAt: iso(referenceAt),
      noPurchaseDueAt: iso(noPurchaseDueAt),
      lastDowngradeAt: iso(lastDowngradeAt),
      nextReviewAt: iso(nextReviewAt),
    };
  }

  const noHistory = currentTier === null && rollingPurchaseCents === 0 && totalLedgerRows === 0;

  return {
    tier: currentTier,
    discountBps: currentTier?.discountBps ?? 0,
    rollingPurchaseCents,
    windowMonths,
    windowStart: clock.rows[0].window_start_date,
    windowEnd: clock.rows[0].window_end_date,
    nextTier,
    isHighestTier,
    downgrade,
    noHistory,
    evaluatedAt: now.toISOString(),
  };
}
