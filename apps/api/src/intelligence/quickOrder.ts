/**
 * P32 quick order / reorder / list-import backend (customer self-service,
 * plus a sales read-only preview for their currently assigned customers).
 *
 * Every preview revalidates CURRENT state at request time:
 *  - current auto price from the pricing engine (`computeCompanyQuotes`):
 *    base → tier → promotion → SKU floor → valid exception; **the historical
 *    paid price is never reused** (it is only shown as reference information
 *    in reorder history);
 *  - product published, SKU active, brand currently granted;
 *  - active inventory freeze; available stock = on_hand - reserved - unsellable;
 *  - MOQ (minimum 10) and quantity integers.
 *
 * `add-to-cart` first previews ALL lines and rejects the whole batch when any
 * line is ineligible (so no partial write for validation reasons). It then
 * calls the authoritative cart service (`setCartItem`) per line in order,
 * which re-checks stock/freeze/brand/quantity and bumps the cart revision; the
 * customer client must send the current `expectedRevision`. If a concurrent
 * change conflicts mid-batch, lines added before the conflict remain in the
 * cart and the error reports the current cart — the client should refresh and
 * preview again.
 */

import type { AuthContext } from '../auth/types.js';
import { brandAccess } from '../catalog/visibility.js';
import { getCart, setCartItem } from '../cart/service.js';
import type { DbPool } from '../db/pool.js';
import { HttpError } from '../http/errors.js';
import { MAX_ORDER_QUANTITY, SKU_MOQ } from '../orders/validation.js';
import { computeCompanyQuotes } from '../pricing/service.js';
import { hasReadAll } from '../analytics/service.js';

const MAX_PREVIEW_LINES = 100;
const MAX_IMPORT_ROWS = 500;

function bad(code: string, message: string): HttpError {
  return new HttpError(400, code, message);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function roundUpToMoq(quantity: number): number {
  if (!Number.isFinite(quantity) || quantity <= 0) return SKU_MOQ;
  if (quantity <= SKU_MOQ) return SKU_MOQ;
  const rounded = Math.ceil(quantity);
  return Math.min(MAX_ORDER_QUANTITY, rounded);
}

export interface QuickOrderReason {
  code: string;
  message: string;
}

export interface QuickOrderLine {
  skuId: string;
  skuCode: string;
  productId: string;
  productTitle: string;
  productTitleEn: string;
  colorName: string;
  colorNameEn: string;
  brandId: string;
  quantity: number;
  eligible: boolean;
  reasons: QuickOrderReason[];
  /** Current price from the pricing engine; null when blocked by pricing or ineligible. */
  unitPriceCents: number | null;
  lineTotalCents: number | null;
  priceSource: string | null;
  pricingBlockers: Array<{ code: string; message?: string }>;
  stockAvailable: number;
  frozen: boolean;
  moq: number;
  minQuantity: number;
  lastOrderedAt?: string | null;
  lastQuantity?: number | null;
  lastPaidUnitPriceCents?: number | null;
}

export interface QuickOrderPreview {
  companyId: string;
  generatedAt: string;
  currency: 'USD';
  lines: QuickOrderLine[];
  totals: {
    lines: number;
    eligibleLines: number;
    blockedLines: number;
    eligibleTotalCents: number;
    allEligible: boolean;
  };
  notes: string[];
}

interface CurrentSkuRow {
  sku_id: string;
  sku_code: string;
  product_id: string;
  product_title: string;
  product_title_en: string;
  color_name: string;
  color_name_en: string;
  brand_id: string;
  published: boolean;
  sellable_status: string;
  brand_granted: boolean;
  base_price_cents: number;
  available: string;
  freeze_id: string | null;
}

async function loadCurrentSkus(
  pool: DbPool,
  companyId: string,
  skuIds: string[]
): Promise<Map<string, CurrentSkuRow>> {
  const result = await pool.query<CurrentSkuRow>(
    `SELECT s.id AS sku_id, s.sku_code, p.id AS product_id, p.title AS product_title,
            p.title_en AS product_title_en, s.color_name, s.color_name_en, p.brand_id,
            p.published, s.sellable_status, ${brandAccess('$2')} AS brand_granted,
            s.base_price_cents,
            GREATEST(COALESCE(
              (SELECT SUM(b.on_hand - b.reserved - b.unsellable)
               FROM inventory_balances b WHERE b.sku_id = s.id), 0
            ), 0)::text AS available,
            (SELECT f.id FROM inventory_sku_freezes f
             WHERE f.sku_id = s.id AND f.status = 'ACTIVE' LIMIT 1) AS freeze_id
     FROM product_skus s
     JOIN products p ON p.id = s.product_id
     WHERE s.id = ANY($1::uuid[])`,
    [skuIds, companyId]
  );
  return new Map(result.rows.map(row => [row.sku_id, row]));
}

async function resolveCompany(
  pool: DbPool,
  auth: AuthContext,
  requestedCompanyId: unknown
): Promise<string> {
  const explicit = typeof requestedCompanyId === 'string' && requestedCompanyId.trim()
    ? requestedCompanyId.trim().toLowerCase()
    : null;
  let companyId: string;
  if (auth.user.type === 'customer') {
    if (!auth.user.companyId) throw new HttpError(403, 'forbidden', 'A customer company is required.');
    companyId = auth.user.companyId;
    if (explicit && explicit !== companyId) {
      throw new HttpError(403, 'forbidden', 'Customers can only quick-order for their own company.');
    }
  } else {
    if (!explicit || !UUID_RE.test(explicit)) {
      throw bad('invalid_company', 'companyId is required for internal quick-order previews.');
    }
    companyId = explicit;
  }
  const result = await pool.query<{ status: string; assigned_sales_user_id: string | null }>(
    'SELECT status, assigned_sales_user_id FROM customer_companies WHERE id = $1',
    [companyId]
  );
  const company = result.rows[0];
  if (!company) throw new HttpError(404, 'company_not_found', 'Customer company not found.');
  if (auth.user.type !== 'customer' && !hasReadAll(auth) && company.assigned_sales_user_id !== auth.user.id) {
    throw new HttpError(404, 'company_not_found', 'Customer company not found.');
  }
  if (company.status !== 'active') {
    throw new HttpError(403, 'account_inactive', 'The customer account is not active.');
  }
  return companyId;
}

interface NormalizedLineInput {
  skuId: string;
  quantity: number;
}

function normalizeItems(raw: unknown): NormalizedLineInput[] {
  if (!Array.isArray(raw) || raw.length === 0) throw bad('invalid_items', 'items must be a non-empty array.');
  if (raw.length > MAX_PREVIEW_LINES) {
    throw bad('invalid_items', `At most ${MAX_PREVIEW_LINES} lines are allowed per preview.`);
  }
  const seen = new Set<string>();
  const items: NormalizedLineInput[] = [];
  for (const entry of raw) {
    const row = asRecord(entry);
    if (!row) throw bad('invalid_items', 'Each item must be an object with skuId and quantity.');
    const skuId = typeof row.skuId === 'string' ? row.skuId.trim().toLowerCase() : '';
    if (!UUID_RE.test(skuId)) throw bad('invalid_items', 'Each item skuId must be a UUID.');
    if (seen.has(skuId)) throw bad('invalid_items', 'Duplicate skuId in items.');
    seen.add(skuId);
    const quantity = Number(row.quantity);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_ORDER_QUANTITY) {
      throw bad('invalid_quantity', `quantity must be an integer between 1 and ${MAX_ORDER_QUANTITY}.`);
    }
    items.push({ skuId, quantity });
  }
  return items;
}

async function buildLines(
  pool: DbPool,
  companyId: string,
  items: NormalizedLineInput[],
  history?: Map<string, { lastOrderedAt: string; lastQuantity: number; lastPaidUnitPriceCents: number | null }>
): Promise<QuickOrderLine[]> {
  const skuIds = items.map(item => item.skuId);
  const current = await loadCurrentSkus(pool, companyId, skuIds);
  const quotes = await computeCompanyQuotes(pool, companyId, skuIds);
  const quoteBySku = new Map(quotes.quotes.map(entry => [entry.skuId, entry.quote]));
  return items.map(item => {
    const reasons: QuickOrderReason[] = [];
    const sku = current.get(item.skuId);
    if (!sku) {
      reasons.push({ code: 'sku_not_found', message: 'SKU does not exist.' });
      return {
        skuId: item.skuId,
        skuCode: item.skuId,
        productId: '',
        productTitle: '',
        productTitleEn: '',
        colorName: '',
        colorNameEn: '',
        brandId: '',
        quantity: item.quantity,
        eligible: false,
        reasons,
        unitPriceCents: null,
        lineTotalCents: null,
        priceSource: null,
        pricingBlockers: [],
        stockAvailable: 0,
        frozen: false,
        moq: SKU_MOQ,
        minQuantity: SKU_MOQ,
      };
    }
    if (item.quantity < SKU_MOQ) {
      reasons.push({ code: 'below_moq', message: `Minimum order quantity is ${SKU_MOQ}.` });
    }
    if (!sku.brand_granted) {
      reasons.push({ code: 'brand_not_authorized', message: 'Your company is no longer authorized for this brand.' });
    }
    if (!sku.published) {
      reasons.push({ code: 'product_unavailable', message: 'This product is no longer published.' });
    }
    if (sku.sellable_status !== 'active') {
      reasons.push({ code: 'sku_unavailable', message: 'This SKU is discontinued.' });
    }
    const frozen = sku.freeze_id !== null;
    if (frozen) {
      reasons.push({ code: 'sku_frozen', message: 'This SKU is temporarily frozen for inventory review.' });
    }
    const stockAvailable = Number(sku.available);
    if (item.quantity > stockAvailable) {
      reasons.push({
        code: 'insufficient_stock',
        message: `Only ${stockAvailable} PCS are currently available.`,
      });
    }
    const quote = quoteBySku.get(item.skuId);
    const pricingBlockers = quote && quote.status === 'blocked'
      ? (quote.blockers ?? []).map(blocker => ({ code: String(blocker.code ?? 'PRICING_BLOCKED'), message: blocker.message }))
      : [];
    if (!quote || quote.status !== 'ok' || quote.unitPriceCents === null) {
      reasons.push({ code: 'price_unavailable', message: 'A valid current price cannot be quoted for this SKU.' });
    } else if (!Number.isInteger(quote.unitPriceCents) || quote.unitPriceCents <= 0) {
      reasons.push({ code: 'price_unavailable', message: 'A valid current price cannot be quoted for this SKU.' });
    }
    const unitPriceCents = quote && quote.status === 'ok' && quote.unitPriceCents !== null ? quote.unitPriceCents : null;
    const eligible = reasons.length === 0;
    const historyEntry = history?.get(item.skuId);
    return {
      skuId: item.skuId,
      skuCode: sku.sku_code,
      productId: sku.product_id,
      productTitle: sku.product_title,
      productTitleEn: sku.product_title_en,
      colorName: sku.color_name,
      colorNameEn: sku.color_name_en,
      brandId: sku.brand_id,
      quantity: item.quantity,
      eligible,
      reasons,
      unitPriceCents,
      lineTotalCents: eligible && unitPriceCents !== null ? unitPriceCents * item.quantity : null,
      priceSource: quote && quote.status === 'ok' ? quote.priceSource : null,
      pricingBlockers,
      stockAvailable,
      frozen,
      moq: SKU_MOQ,
      minQuantity: SKU_MOQ,
      ...(historyEntry
        ? {
            lastOrderedAt: historyEntry.lastOrderedAt,
            lastQuantity: historyEntry.lastQuantity,
            lastPaidUnitPriceCents: historyEntry.lastPaidUnitPriceCents,
          }
        : {}),
    };
  });
}

function summarize(companyId: string, lines: QuickOrderLine[]): QuickOrderPreview {
  const eligible = lines.filter(line => line.eligible);
  return {
    companyId,
    generatedAt: new Date().toISOString(),
    currency: 'USD',
    lines,
    totals: {
      lines: lines.length,
      eligibleLines: eligible.length,
      blockedLines: lines.length - eligible.length,
      eligibleTotalCents: eligible.reduce((sum, line) => sum + (line.lineTotalCents ?? 0), 0),
      allEligible: eligible.length === lines.length && lines.length > 0,
    },
    notes: [
      'Prices are CURRENT auto prices from the pricing engine (base → tier → promotion → SKU floor → valid exception). Historical paid prices are shown only as reference and are never reused.',
      `MOQ is ${SKU_MOQ} PCS; stock availability = on_hand - reserved - unsellable and is revalidated again when adding to the cart.`,
      'Eligibility is informational for previews; the authoritative re-check happens when adding to the cart or submitting an order.',
    ],
  };
}

/** Preview arbitrary SKU/quantity lines with current price/MOQ/stock revalidation. */
export async function previewQuickOrder(
  pool: DbPool,
  auth: AuthContext,
  body: unknown
): Promise<QuickOrderPreview> {
  const input = asRecord(body);
  if (!input) throw bad('invalid_request', 'Request body must be an object.');
  const companyId = await resolveCompany(pool, auth, input.companyId);
  const items = normalizeItems(input.items);
  const lines = await buildLines(pool, companyId, items);
  return summarize(companyId, lines);
}

interface ReorderRow {
  sku_id: string;
  sku_code: string;
  quantity: number;
  unit_price_cents: number | null;
  confirmed_at: Date;
}

/**
 * Reorder suggestions from the customer's own confirmed order history (latest
 * confirmation per SKU), revalidated against current price/stock/brand/MOQ.
 */
export async function getQuickOrderReorder(
  pool: DbPool,
  auth: AuthContext,
  query: { companyId?: unknown; limit?: unknown }
): Promise<QuickOrderPreview & { historyWindow: 'all_confirmed_orders' }> {
  const companyId = await resolveCompany(pool, auth, query.companyId);
  const rawLimit = query.limit === undefined || query.limit === '' ? 50 : Number(query.limit);
  if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > MAX_PREVIEW_LINES) {
    throw bad('invalid_limit', `limit must be an integer between 1 and ${MAX_PREVIEW_LINES}.`);
  }
  const history = await pool.query<ReorderRow>(
    `SELECT DISTINCT ON (ofl.sku_id)
            ofl.sku_id, ofl.sku_code, ofl.quantity, ofl.unit_price_cents, o.confirmed_at
     FROM order_final_lines ofl
     JOIN orders o ON o.id = ofl.order_id
     WHERE o.company_id = $1 AND o.soft_deleted_at IS NULL AND o.confirmed_at IS NOT NULL
     ORDER BY ofl.sku_id, o.confirmed_at DESC
     LIMIT $2`,
    [companyId, rawLimit]
  );
  const sorted = [...history.rows].sort((a, b) => b.confirmed_at.getTime() - a.confirmed_at.getTime());
  const historyMap = new Map(
    sorted.map(row => [
      row.sku_id,
      {
        lastOrderedAt: row.confirmed_at.toISOString(),
        lastQuantity: Number(row.quantity),
        lastPaidUnitPriceCents: row.unit_price_cents === null ? null : Number(row.unit_price_cents),
      },
    ])
  );
  const items = sorted.map(row => ({ skuId: row.sku_id, quantity: roundUpToMoq(Number(row.quantity)) }));
  const lines = items.length > 0 ? await buildLines(pool, companyId, items, historyMap) : [];
  const preview = summarize(companyId, lines);
  return { ...preview, historyWindow: 'all_confirmed_orders' };
}

export interface ListImportRowError {
  row: number;
  raw: string;
  message: string;
}

/**
 * Parse a pasted/imported SKU list. Accepted row formats (comma, tab or
 * whitespace separated): `SKU,quantity`, `SKU quantity`, or `SKU` (quantity
 * defaults to MOQ). A header row like `sku_code,quantity` is ignored. Blank
 * lines and lines starting with `#` are skipped. Never executes anything;
 * SKU codes are resolved against the catalogue afterwards.
 */
export function parseQuickOrderList(text: unknown): {
  rows: Array<{ skuCode: string; quantity: number }>;
  errors: ListImportRowError[];
} {
  if (typeof text !== 'string') throw bad('invalid_list', 'text must be a string.');
  if (text.length > 64_000) throw bad('invalid_list', 'text is too large (max 64000 characters).');
  const lines = text.split(/\r?\n/);
  const rows: Array<{ skuCode: string; quantity: number }> = [];
  const errors: ListImportRowError[] = [];
  const seen = new Map<string, number>();
  for (let index = 0; index < lines.length; index += 1) {
    const rawLine = lines[index] ?? '';
    const trimmed = rawLine.trim();
    if (trimmed.length === 0 || trimmed.startsWith('#')) continue;
    const cells = trimmed.split(/[\t,;]+|\s{1,}/).map(cell => cell.trim()).filter(Boolean);
    if (cells.length === 0) continue;
    if (/^(sku|sku_code|skucode|code)$/i.test(cells[0] ?? '') && cells.length <= 2) continue;
    const skuCode = (cells[0] ?? '').trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(skuCode)) {
      errors.push({ row: index + 1, raw: rawLine.slice(0, 120), message: 'Invalid SKU code format.' });
      continue;
    }
    let quantity = SKU_MOQ;
    if (cells.length >= 2) {
      const parsed = Number(cells[1]);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_ORDER_QUANTITY) {
        errors.push({ row: index + 1, raw: rawLine.slice(0, 120), message: `Quantity must be an integer between 1 and ${MAX_ORDER_QUANTITY}.` });
        continue;
      }
      quantity = parsed;
    }
    if (cells.length > 2) {
      errors.push({ row: index + 1, raw: rawLine.slice(0, 120), message: 'Expected at most two columns (sku, quantity).' });
      continue;
    }
    if (rows.length >= MAX_IMPORT_ROWS) {
      errors.push({ row: index + 1, raw: rawLine.slice(0, 120), message: `At most ${MAX_IMPORT_ROWS} rows are accepted.` });
      break;
    }
    const duplicate = seen.get(skuCode.toUpperCase());
    if (duplicate !== undefined) {
      errors.push({ row: index + 1, raw: rawLine.slice(0, 120), message: `Duplicate SKU code (first seen on line ${duplicate}).` });
      continue;
    }
    seen.set(skuCode.toUpperCase(), index + 1);
    rows.push({ skuCode, quantity });
  }
  return { rows, errors };
}

/**
 * Preview a pasted/imported list: resolve SKU codes to current SKUs (unknown
 * codes are reported as errors) and run the same current-price/stock check.
 */
export async function previewQuickOrderList(
  pool: DbPool,
  auth: AuthContext,
  body: unknown
): Promise<QuickOrderPreview & { importErrors: ListImportRowError[] }> {
  const input = asRecord(body);
  if (!input) throw bad('invalid_request', 'Request body must be an object.');
  const companyId = await resolveCompany(pool, auth, input.companyId);
  let rows: Array<{ skuCode: string; quantity: number }>;
  let importErrors: ListImportRowError[] = [];
  if (Array.isArray(input.rows)) {
    if (input.rows.length === 0 || input.rows.length > MAX_IMPORT_ROWS) {
      throw bad('invalid_list', `rows must contain 1..${MAX_IMPORT_ROWS} entries.`);
    }
    rows = [];
    input.rows.forEach((entry, index) => {
      const row = asRecord(entry);
      const skuCode = typeof row?.skuCode === 'string' ? row.skuCode.trim() : '';
      const quantity = row?.quantity === undefined ? SKU_MOQ : Number(row.quantity);
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(skuCode)) {
        importErrors.push({ row: index + 1, raw: JSON.stringify(entry).slice(0, 120), message: 'Invalid SKU code format.' });
        return;
      }
      if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_ORDER_QUANTITY) {
        importErrors.push({ row: index + 1, raw: JSON.stringify(entry).slice(0, 120), message: 'Invalid quantity.' });
        return;
      }
      rows.push({ skuCode, quantity });
    });
  } else {
    const parsed = parseQuickOrderList(input.text);
    rows = parsed.rows;
    importErrors = parsed.errors;
  }
  if (rows.length === 0) {
    return {
      ...summarize(companyId, []),
      importErrors,
      notes: ['No valid import rows were found.', ...summarize(companyId, []).notes],
    };
  }
  const codes = rows.map(row => row.skuCode.toUpperCase());
  const skuRows = await pool.query<{ id: string; sku_code: string }>(
    `SELECT id, sku_code FROM product_skus WHERE UPPER(sku_code) = ANY($1::text[])`,
    [codes]
  );
  const byCode = new Map(skuRows.rows.map(row => [row.sku_code.toUpperCase(), row]));
  const items: NormalizedLineInput[] = [];
  const unresolved: QueueError[] = [];
  rows.forEach((row, index) => {
    const found = byCode.get(row.skuCode.toUpperCase());
    if (!found) {
      unresolved.push({ row: index + 1, raw: `${row.skuCode},${row.quantity}`, message: `Unknown SKU code: ${row.skuCode}.` });
      return;
    }
    items.push({ skuId: found.id, quantity: row.quantity });
  });
  const lines = items.length > 0 ? await buildLines(pool, companyId, items) : [];
  const preview = summarize(companyId, lines);
  return {
    ...preview,
    importErrors: [...importErrors, ...unresolved],
    notes: [
      'Unresolved or malformed import rows are reported in importErrors and are not added; valid rows are priced with the current price and revalidated for MOQ/stock/freeze/brand.',
      ...preview.notes,
    ],
  };
}

interface QueueError {
  row: number;
  raw: string;
  message: string;
}

/**
 * Batch add to the customer cart. Customer only. All lines are pre-validated
 * with current price/MOQ/stock; if any line is blocked, nothing is written and
 * 409 `quick_order_blocked` returns the preview. Otherwise lines are applied
 * through the authoritative cart service in order.
 */
export async function addQuickOrderToCart(
  pool: DbPool,
  auth: AuthContext,
  body: unknown
): Promise<{
  cart: Awaited<ReturnType<typeof getCart>>;
  addedSkuIds: string[];
  preview: QuickOrderPreview;
}> {
  if (auth.user.type !== 'customer') {
    throw new HttpError(403, 'forbidden', 'Only customer accounts can add quick-order lines to the cart.');
  }
  const input = asRecord(body);
  if (!input) throw bad('invalid_request', 'Request body must be an object.');
  const expectedRevision = Number(input.expectedRevision);
  if (!Number.isInteger(expectedRevision) || expectedRevision < 1) {
    throw bad('invalid_request', 'expectedRevision is required and must be a positive integer from GET /api/cart.');
  }
  const items = normalizeItems(input.items);
  const companyId = await resolveCompany(pool, auth, null);
  const lines = await buildLines(pool, companyId, items);
  const preview = summarize(companyId, lines);
  if (!preview.totals.allEligible) {
    throw new HttpError(
      409,
      'quick_order_blocked',
      'One or more lines are not eligible at current price/stock; nothing was added to the cart.',
      undefined,
      { preview }
    );
  }
  let cart = await getCart(pool, auth);
  if (cart.revision !== expectedRevision) {
    throw new HttpError(
      409,
      'cart_revision_conflict',
      'The cart changed since it was loaded; refresh the cart and retry.',
      undefined,
      { cart }
    );
  }
  let revision = expectedRevision;
  const addedSkuIds: string[] = [];
  for (const item of items) {
    cart = await setCartItem(pool, auth, item.skuId, { expectedRevision: revision, quantity: item.quantity });
    revision = cart.revision;
    addedSkuIds.push(item.skuId);
  }
  return { cart, addedSkuIds, preview };
}
