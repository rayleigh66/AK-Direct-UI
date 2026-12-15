import type { DbPool } from '../db/pool.js';
import { HttpError } from '../http/errors.js';

/**
 * P04 image workbench helpers: filename matching and category inference.
 * Matching is only a SUGGESTION (R03-Q04); nothing here writes to the database
 * and a binding happens only when an explicit human-confirmed upload/bind
 * request supplies a product/SKU.
 */

export const IMAGE_CATEGORIES = ['GALLERY', 'ANGLE', 'DETAIL', 'SCENE', 'COLOR'] as const;
export type ImageCategory = (typeof IMAGE_CATEGORIES)[number];

export type ImageMatchKind = 'SKU_CODE' | 'PRODUCT_CODE' | 'NONE';

export interface ImageMatchCandidate {
  productId: string;
  productCode: string;
  skuId: string | null;
  skuCode: string | null;
}

export interface ImageMatchSuggestion {
  filename: string;
  matchKind: ImageMatchKind;
  suggestedProductId: string | null;
  suggestedProductCode: string | null;
  suggestedSkuId: string | null;
  suggestedSkuCode: string | null;
  confidence: 'exact' | 'prefix' | 'none';
  imageCategory: ImageCategory;
  reason: 'ambiguous' | 'unmatched' | null;
  candidates: ImageMatchCandidate[];
}

export function normalizeImageCategory(value: unknown, fallback: ImageCategory = 'GALLERY'): ImageCategory {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value !== 'string') {
    throw new HttpError(400, 'invalid_image_category', `category must be one of ${IMAGE_CATEGORIES.join(', ')}.`);
  }
  const upper = value.trim().toUpperCase();
  if (!(IMAGE_CATEGORIES as readonly string[]).includes(upper)) {
    throw new HttpError(400, 'invalid_image_category', `category must be one of ${IMAGE_CATEGORIES.join(', ')}.`);
  }
  return upper as ImageCategory;
}

/** Strips any path component and the final extension, keeping the human name. */
export function baseImageFilename(value: string): string {
  const withoutPath = value.replace(/\\/g, '/').split('/').pop() ?? '';
  const trimmed = withoutPath.trim();
  const dot = trimmed.lastIndexOf('.');
  return dot > 0 ? trimmed.slice(0, dot) : trimmed;
}

export function sanitizeOriginalFilename(value: unknown, fallback: string): string {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value !== 'string') {
    throw new HttpError(400, 'invalid_filename', 'filename must be text.');
  }
  const base = value.replace(/\\/g, '/').split('/').pop() ?? '';
  // Strip control characters and path traversal remnants; keep a readable name.
  const cleaned = base.replace(/[\u0000-\u001f\u007f]/g, '').replace(/\.\.+/g, '.').trim();
  const name = cleaned.slice(0, 255);
  return name || fallback;
}

export function inferImageCategoryFromFilename(filename: string): ImageCategory {
  const stem = baseImageFilename(filename).toLowerCase();
  const token = (words: string[]) =>
    new RegExp(`(?:^|[-_ .])(${words.join('|')})(?:[-_ .]|$)`).test(stem);
  if (token(['color', 'colour', 'swatch'])) return 'COLOR';
  if (token(['detail', 'closeup', 'close-up', 'macro'])) return 'DETAIL';
  if (token(['scene', 'lifestyle', 'life', 'context'])) return 'SCENE';
  if (token(['angle', 'side', 'back', 'front', 'top', 'bottom', 'three-quarter'])) return 'ANGLE';
  return 'GALLERY';
}

interface CatalogCodeIndex {
  skus: Array<{ skuId: string; skuCode: string; productId: string; productCode: string }>;
  products: Array<{ productId: string; productCode: string; skus: Array<{ skuId: string; skuCode: string }> }>;
}

async function loadCatalogCodeIndex(db: Pick<DbPool, 'query'>): Promise<CatalogCodeIndex> {
  const [productRows, skuRows] = await Promise.all([
    db.query<{ id: string; product_code: string }>(
      'SELECT id, product_code FROM products ORDER BY product_code'
    ),
    db.query<{ id: string; sku_code: string; product_id: string; product_code: string }>(
      `SELECT s.id, s.sku_code, s.product_id, p.product_code
       FROM product_skus s JOIN products p ON p.id = s.product_id
       ORDER BY s.sku_code`
    ),
  ]);
  const skuByProduct = new Map<string, Array<{ skuId: string; skuCode: string }>>();
  const skus = skuRows.rows.map(row => {
    const entry = { skuId: row.id, skuCode: row.sku_code, productId: row.product_id, productCode: row.product_code };
    const list = skuByProduct.get(row.product_id) ?? [];
    list.push({ skuId: row.id, skuCode: row.sku_code });
    skuByProduct.set(row.product_id, list);
    return entry;
  });
  return {
    skus,
    products: productRows.rows.map(row => ({
      productId: row.id,
      productCode: row.product_code,
      skus: skuByProduct.get(row.id) ?? [],
    })),
  };
}

function matchWithIndex(filename: string, index: CatalogCodeIndex): ImageMatchSuggestion {
  const stem = baseImageFilename(filename).trim();
  const upper = stem.toUpperCase();
  const imageCategory = inferImageCategoryFromFilename(filename);
  const none = (reason: 'ambiguous' | 'unmatched', candidates: ImageMatchCandidate[] = []): ImageMatchSuggestion => ({
    filename,
    matchKind: 'NONE',
    suggestedProductId: null,
    suggestedProductCode: null,
    suggestedSkuId: null,
    suggestedSkuCode: null,
    confidence: 'none',
    imageCategory,
    reason,
    candidates,
  });

  // 1. Exact SKU code.
  const exactSku = index.skus.filter(sku => sku.skuCode.toUpperCase() === upper);
  if (exactSku.length === 1) {
    const sku = exactSku[0]!;
    return {
      filename,
      matchKind: 'SKU_CODE',
      suggestedProductId: sku.productId,
      suggestedProductCode: sku.productCode,
      suggestedSkuId: sku.skuId,
      suggestedSkuCode: sku.skuCode,
      confidence: 'exact',
      imageCategory,
      reason: null,
      candidates: [
        { productId: sku.productId, productCode: sku.productCode, skuId: sku.skuId, skuCode: sku.skuCode },
      ],
    };
  }
  if (exactSku.length > 1) return none('ambiguous', exactSku.map(toCandidate));

  // 2. Exact product code.
  const exactProduct = index.products.filter(product => product.productCode.toUpperCase() === upper);
  if (exactProduct.length === 1) {
    const product = exactProduct[0]!;
    return {
      filename,
      matchKind: 'PRODUCT_CODE',
      suggestedProductId: product.productId,
      suggestedProductCode: product.productCode,
      suggestedSkuId: null,
      suggestedSkuCode: null,
      confidence: 'exact',
      imageCategory,
      reason: null,
      candidates: product.skus.map(sku => ({
        productId: product.productId,
        productCode: product.productCode,
        skuId: sku.skuId,
        skuCode: sku.skuCode,
      })),
    };
  }
  if (exactProduct.length > 1) {
    return none('ambiguous', exactProduct.map(product => toCandidate({ ...product, skuId: null, skuCode: null })));
  }

  // 3. Prefix match: `<code>-...` or `<code>_...` (a separator is required, so
  //    `AKT-1` never guesses at `AKT-10`). The longest matching code wins.
  const skuPrefixes = index.skus
    .filter(sku => {
      const code = sku.skuCode.toUpperCase();
      return upper.startsWith(`${code}-`) || upper.startsWith(`${code}_`);
    })
    .sort((left, right) => right.skuCode.length - left.skuCode.length);
  if (skuPrefixes.length > 0) {
    const longest = skuPrefixes[0]!.skuCode.length;
    const best = skuPrefixes.filter(sku => sku.skuCode.length === longest);
    if (best.length > 1) return none('ambiguous', best.map(toCandidate));
    const sku = best[0]!;
    return {
      filename,
      matchKind: 'SKU_CODE',
      suggestedProductId: sku.productId,
      suggestedProductCode: sku.productCode,
      suggestedSkuId: sku.skuId,
      suggestedSkuCode: sku.skuCode,
      confidence: 'prefix',
      imageCategory,
      reason: null,
      candidates: [
        { productId: sku.productId, productCode: sku.productCode, skuId: sku.skuId, skuCode: sku.skuCode },
      ],
    };
  }
  const productPrefixes = index.products
    .filter(product => {
      const code = product.productCode.toUpperCase();
      return upper.startsWith(`${code}-`) || upper.startsWith(`${code}_`);
    })
    .sort((left, right) => right.productCode.length - left.productCode.length);
  if (productPrefixes.length > 0) {
    const longest = productPrefixes[0]!.productCode.length;
    const best = productPrefixes.filter(product => product.productCode.length === longest);
    if (best.length > 1) {
      return none(
        'ambiguous',
        best.map(product => toCandidate({ ...product, skuId: null, skuCode: null }))
      );
    }
    const product = best[0]!;
    return {
      filename,
      matchKind: 'PRODUCT_CODE',
      suggestedProductId: product.productId,
      suggestedProductCode: product.productCode,
      suggestedSkuId: null,
      suggestedSkuCode: null,
      confidence: 'prefix',
      imageCategory,
      reason: null,
      candidates: product.skus.map(sku => ({
        productId: product.productId,
        productCode: product.productCode,
        skuId: sku.skuId,
        skuCode: sku.skuCode,
      })),
    };
  }
  return none('unmatched');
}

function toCandidate(sku: {
  productId: string;
  productCode: string;
  skuId: string | null;
  skuCode: string | null;
}): ImageMatchCandidate {
  return {
    productId: sku.productId,
    productCode: sku.productCode,
    skuId: sku.skuId,
    skuCode: sku.skuCode,
  };
}

/**
 * Suggests product/SKU bindings for a batch of filenames. Read-only; never
 * persists a binding. Filenames are matched case-insensitively against the
 * full product/SKU code index; ambiguous or unknown names return NONE.
 */
export async function suggestImageMatches(
  pool: Pick<DbPool, 'query'>,
  filenames: unknown
): Promise<ImageMatchSuggestion[]> {
  if (!Array.isArray(filenames) || filenames.length === 0) {
    throw new HttpError(400, 'invalid_request', 'filenames must be a non-empty array.');
  }
  if (filenames.length > 500) {
    throw new HttpError(413, 'too_many_filenames', 'At most 500 filenames can be matched at once.');
  }
  const names = filenames.map((value, index) => {
    if (typeof value !== 'string' || !value.trim() || value.length > 255) {
      throw new HttpError(400, 'invalid_request', `filenames[${index}] must be a non-empty string of at most 255 characters.`);
    }
    return value.trim();
  });
  const index = await loadCatalogCodeIndex(pool);
  return names.map(name => matchWithIndex(name, index));
}

/**
 * Suggestion for one filename within a known product (used to populate the
 * 010 `media_upload_items` suggestion columns on an explicit upload). The
 * caller still supplies the explicit binding; this never binds by itself.
 */
export async function suggestForKnownProduct(
  db: Pick<DbPool, 'query'>,
  productId: string,
  filename: string
): Promise<{
  matchKind: ImageMatchKind;
  suggestedProductId: string | null;
  suggestedProductCode: string | null;
  suggestedSkuId: string | null;
  suggestedSkuCode: string | null;
  imageCategory: ImageCategory;
}> {
  const imageCategory = inferImageCategoryFromFilename(filename);
  const product = await db.query<{ id: string; product_code: string }>(
    'SELECT id, product_code FROM products WHERE id = $1',
    [productId]
  );
  if (!product.rows[0]) {
    return {
      matchKind: 'NONE',
      suggestedProductId: null,
      suggestedProductCode: null,
      suggestedSkuId: null,
      suggestedSkuCode: null,
      imageCategory,
    };
  }
  const skus = await db.query<{ id: string; sku_code: string }>(
    'SELECT id, sku_code FROM product_skus WHERE product_id = $1 ORDER BY sku_code',
    [productId]
  );
  const stem = baseImageFilename(filename).toUpperCase();
  const exact = skus.rows.find(sku => sku.sku_code.toUpperCase() === stem);
  if (exact) {
    return {
      matchKind: 'SKU_CODE',
      suggestedProductId: product.rows[0].id,
      suggestedProductCode: product.rows[0].product_code,
      suggestedSkuId: exact.id,
      suggestedSkuCode: exact.sku_code,
      imageCategory,
    };
  }
  const skuPrefix = skus.rows
    .filter(sku => {
      const code = sku.sku_code.toUpperCase();
      return stem.startsWith(`${code}-`) || stem.startsWith(`${code}_`);
    })
    .sort((left, right) => right.sku_code.length - left.sku_code.length)[0];
  if (skuPrefix) {
    return {
      matchKind: 'SKU_CODE',
      suggestedProductId: product.rows[0].id,
      suggestedProductCode: product.rows[0].product_code,
      suggestedSkuId: skuPrefix.id,
      suggestedSkuCode: skuPrefix.sku_code,
      imageCategory,
    };
  }
  const productCode = product.rows[0].product_code.toUpperCase();
  if (stem === productCode || stem.startsWith(`${productCode}-`) || stem.startsWith(`${productCode}_`)) {
    return {
      matchKind: 'PRODUCT_CODE',
      suggestedProductId: product.rows[0].id,
      suggestedProductCode: product.rows[0].product_code,
      suggestedSkuId: null,
      suggestedSkuCode: null,
      imageCategory,
    };
  }
  return {
    matchKind: 'NONE',
    suggestedProductId: null,
    suggestedProductCode: null,
    suggestedSkuId: null,
    suggestedSkuCode: null,
    imageCategory,
  };
}
