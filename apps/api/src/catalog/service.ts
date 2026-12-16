import { visibleProduct } from './visibility.js';
import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { DbPool } from '../db/pool.js';
import { withTransaction } from '../db/transaction.js';
import { writeAudit } from '../audit/audit.js';
import { HttpError } from '../http/errors.js';
import type { AuthContext } from '../auth/types.js';
import { readImageDimensions, storeImage, removeStoredImage } from '../media/storage.js';
import {
  enforcePendingOrderImpact,
  lockAffectedCompanies,
  recordConfirmedReservationImpact,
  type DestructiveOrderImpactOptions,
} from '../orders/impact.js';
import { assertPermission, CATALOG_PERMISSIONS } from './permissions.js';
import {
  recordCatalogEvent,
  recordFieldChanges,
  recordImageHistory,
} from './history.js';
import {
  emptyPackagingDefaults,
  loadPackagingForProduct,
  mergedEffectivePackaging,
  type PackagingDto,
  type PackagingValues,
  type SkuPackagingOverrideDto,
} from './packaging.js';
import {
  normalizeImageCategory,
  sanitizeOriginalFilename,
  suggestForKnownProduct,
  type ImageCategory,
} from './mediaWorkbench.js';
import { computeCompanyQuotes, loadPromotionDisplayInfo } from '../pricing/service.js';
import {
  buildCustomerSkuPricing,
  type CustomerSkuPricing,
} from '../pricing/customerPricing.js';
import { getCustomerTierProgress } from '../pricing/customerTier.js';

export type Queryable = Pick<DbPool, 'query'>;

export type Locale = 'en' | 'zh-CN' | 'es' | 'fr';
export const CATALOG_LOCALES: readonly Locale[] = ['en', 'zh-CN', 'es', 'fr'];

export interface ProductTranslationDto {
  title: string;
  description: string;
  style: string;
  material: string;
  capacityOrSize: string;
  category: string;
}

export interface SkuTranslationDto {
  colorName: string;
}

export type ProductTranslationsDto = Partial<Record<Locale, ProductTranslationDto>>;
export type SkuTranslationsDto = Partial<Record<Locale, SkuTranslationDto>>;

export interface ProductRow {
  id: string;
  brand_id: string;
  brand_code: string;
  brand_name: string;
  product_code: string;
  title: string;
  title_en: string;
  description: string;
  description_en: string;
  category: string;
  material: string;
  capacity_or_size: string;
  style: string;
  series_id: string | null;
  published: boolean;
  published_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

export interface SkuRow {
  id: string;
  product_id: string;
  sku_code: string;
  color_name: string;
  color_name_en: string;
  color_hex: string;
  base_price_cents: number;
  sellable_status: 'active' | 'discontinued';
  image_id: string | null;
  sort_order: number;
  floor_price_cents: number | null;
  created_at: Date;
  updated_at: Date;
}

export interface ImageRow {
  id: string;
  product_id: string;
  storage_key: string;
  mime_type: string;
  byte_size: number;
  sha256: string;
  sort_order: number;
  is_primary: boolean;
  removed_at: Date | null;
  image_category: string;
  width_px: number | null;
  height_px: number | null;
  original_filename: string | null;
  removed_by_user_id?: string | null;
  removed_reason?: string | null;
  upload_batch_id?: string | null;
  created_at: Date;
}

export interface SkuDto {
  id: string;
  productId: string;
  skuCode: string;
  colorName: string;
  colorNameEn: string;
  colorHex: string;
  basePriceCents: number;
  sellableStatus: 'active' | 'discontinued';
  imageId: string | null;
  imageUrl: string | null;
  sortOrder: number;
  floorPriceCents: number | null;
  translations: SkuTranslationsDto;
  packaging: SkuPackagingOverrideDto | null;
  effectivePackaging: PackagingDto;
}

export interface ImageDto {
  id: string;
  productId: string;
  url: string;
  mimeType: string;
  byteSize: number;
  sortOrder: number;
  isPrimary: boolean;
  category: ImageCategory;
  widthPx: number | null;
  heightPx: number | null;
  originalFilename: string | null;
  createdAt: string;
}

export interface ProductDto {
  id: string;
  brandId: string;
  brandCode: string;
  brandName: string;
  productCode: string;
  title: string;
  titleEn: string;
  description: string;
  descriptionEn: string;
  category: string;
  style: string;
  material: string;
  capacityOrSize: string;
  seriesId: string | null;
  tagIds: string[];
  translations: ProductTranslationsDto;
  packaging: PackagingDto;
  published: boolean;
  publishedAt: string | null;
  skus: SkuDto[];
  images: ImageDto[];
  createdAt: string;
  updatedAt: string;
}

export interface CustomerSkuDto
  extends Omit<SkuDto, 'packaging' | 'effectivePackaging' | 'floorPriceCents'> {
  available: number;
  frozen: boolean;
  /** P15 customer-safe effective pricing (no floor / exception internals). */
  pricing: CustomerSkuPricing;
}

export interface CustomerProductDto extends Omit<ProductDto, 'skus' | 'packaging'> {
  skus: CustomerSkuDto[];
}

const TONES = ['orange', 'blue', 'sky', 'green', 'grey', 'purple'];
const TAG_CODE = /^[A-Z][A-Z0-9_]{1,39}$/;
const HEX = /^#[0-9A-Fa-f]{6}$/;
const MAX_PRICE_CENTS = 100_000_000;
const MAX_TEXT = 4000;

function actor(auth: AuthContext) {
  return {
    actorType: auth.user.type,
    actorId: auth.user.id,
    actorLabel: auth.user.username,
  };
}

function requiredText(value: unknown, field: string, max = MAX_TEXT): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new HttpError(400, 'invalid_request', `${field} is required.`);
  }
  const trimmed = value.trim();
  if (trimmed.length > max) throw new HttpError(400, 'invalid_request', `${field} is too long.`);
  return trimmed;
}

function optionalText(value: unknown, field: string, max = MAX_TEXT): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw new HttpError(400, 'invalid_request', `${field} must be text.`);
  const trimmed = value.trim();
  if (trimmed.length > max) throw new HttpError(400, 'invalid_request', `${field} is too long.`);
  return trimmed;
}

function integer(value: unknown, field: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new HttpError(400, 'invalid_request', `${field} must be an integer from ${min} to ${max}.`);
  }
  return value;
}

function optionalInteger(value: unknown, field: string, min: number, max: number): number | undefined {
  if (value === undefined || value === null) return undefined;
  return integer(value, field, min, max);
}

function booleanValue(value: unknown, field: string): boolean {
  if (typeof value !== 'boolean') {
    throw new HttpError(400, 'invalid_request', `${field} must be a boolean.`);
  }
  return value;
}

async function queryRows<T>(
  db: Queryable,
  text: string,
  values: unknown[] = []
): Promise<T[]> {
  const result = await db.query(text, values);
  return result.rows as T[];
}

async function loadSkus(db: Queryable, productId: string): Promise<SkuRow[]> {
  return queryRows<SkuRow>(
    db,
    `SELECT * FROM product_skus WHERE product_id = $1 ORDER BY created_at, id`,
    [productId]
  );
}

async function loadImages(db: Queryable, productId: string, includeRemoved = false): Promise<ImageRow[]> {
  return queryRows<ImageRow>(
    db,
    `SELECT * FROM product_images
     WHERE product_id = $1 ${includeRemoved ? '' : 'AND removed_at IS NULL'}
     ORDER BY sort_order, created_at, id`,
    [productId]
  );
}

async function loadTagIds(db: Queryable, productId: string): Promise<string[]> {
  const rows = await queryRows<{ tag_id: string }>(
    db,
    'SELECT tag_id FROM product_feature_tags WHERE product_id = $1 ORDER BY tag_id',
    [productId]
  );
  return rows.map(row => row.tag_id);
}

function imageDto(row: ImageRow): ImageDto {
  return {
    id: row.id,
    productId: row.product_id,
    url: `/api/media/${row.id}`,
    mimeType: row.mime_type,
    byteSize: row.byte_size,
    sortOrder: row.sort_order,
    isPrimary: row.is_primary,
    category: normalizeImageCategory(row.image_category, 'GALLERY'),
    widthPx: row.width_px ?? null,
    heightPx: row.height_px ?? null,
    originalFilename: row.original_filename ?? null,
    createdAt: new Date(row.created_at).toISOString(),
  };
}

export interface SkuExtras {
  translations: SkuTranslationsDto;
  packaging: SkuPackagingOverrideDto | null;
  effectivePackaging: PackagingDto;
}

function skuDto(row: SkuRow, extras?: SkuExtras): SkuDto {
  return {
    id: row.id,
    productId: row.product_id,
    skuCode: row.sku_code,
    colorName: row.color_name,
    colorNameEn: row.color_name_en,
    colorHex: row.color_hex,
    basePriceCents: row.base_price_cents,
    sellableStatus: row.sellable_status,
    imageId: row.image_id,
    imageUrl: row.image_id ? `/api/media/${row.image_id}` : null,
    sortOrder: row.sort_order ?? 0,
    floorPriceCents: row.floor_price_cents ?? null,
    translations: extras?.translations ?? {},
    packaging: extras?.packaging ?? null,
    effectivePackaging: extras?.effectivePackaging ?? emptyPackagingDefaults(),
  };
}

interface ProductDtoExtras {
  translations: ProductTranslationsDto;
  packaging: PackagingDto;
  skuExtras: Map<string, SkuExtras>;
  customer?: boolean;
  frozenSkuIds?: Set<string>;
  availableBySku?: Map<string, number>;
}

function productDto(
  row: ProductRow,
  skus: SkuRow[],
  images: ImageRow[],
  tagIds: string[],
  extras: ProductDtoExtras
): ProductDto {
  return {
    id: row.id,
    brandId: row.brand_id,
    brandCode: row.brand_code,
    brandName: row.brand_name,
    productCode: row.product_code,
    title: row.title,
    titleEn: row.title_en,
    description: row.description,
    descriptionEn: row.description_en,
    category: row.category,
    style: row.style ?? '',
    material: row.material,
    capacityOrSize: row.capacity_or_size,
    seriesId: row.series_id,
    tagIds,
    translations: extras.translations,
    packaging: extras.packaging,
    published: row.published,
    publishedAt: row.published_at ? new Date(row.published_at).toISOString() : null,
    skus: skus.map(sku => skuDto(sku, extras.skuExtras.get(sku.id))),
    images: images.map(imageDto),
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

const PRODUCT_SELECT = `
  SELECT p.*, b.code AS brand_code, COALESCE(b.name_en, b.name) AS brand_name
  FROM products p
  JOIN brands b ON b.id = p.brand_id
`;

async function getProductRow(db: Queryable, id: string): Promise<ProductRow> {
  const rows = await queryRows<ProductRow>(db, `${PRODUCT_SELECT} WHERE p.id = $1`, [id]);
  if (!rows[0]) throw new HttpError(404, 'product_not_found', 'Product not found.');
  return rows[0];
}

interface ProductTranslationRow {
  product_id: string;
  locale: Locale;
  title: string;
  description: string;
  style: string;
  material: string;
  capacity_or_size: string;
  category: string;
}

interface SkuTranslationRow {
  sku_id: string;
  locale: Locale;
  color_name: string;
}

function translationDto(row: ProductTranslationRow): ProductTranslationDto {
  return {
    title: row.title,
    description: row.description,
    style: row.style,
    material: row.material,
    capacityOrSize: row.capacity_or_size,
    category: row.category,
  };
}

export async function loadProductTranslations(
  db: Queryable,
  productId: string
): Promise<ProductTranslationsDto> {
  const rows = await queryRows<ProductTranslationRow>(
    db,
    'SELECT * FROM product_translations WHERE product_id = $1 ORDER BY locale',
    [productId]
  );
  const result: ProductTranslationsDto = {};
  for (const row of rows) {
    if ((CATALOG_LOCALES as readonly string[]).includes(row.locale)) {
      result[row.locale] = translationDto(row);
    }
  }
  return result;
}

async function loadSkuTranslations(
  db: Queryable,
  productId: string
): Promise<Map<string, SkuTranslationsDto>> {
  const rows = await queryRows<SkuTranslationRow>(
    db,
    `SELECT t.sku_id, t.locale, t.color_name
     FROM sku_translations t JOIN product_skus s ON s.id = t.sku_id
     WHERE s.product_id = $1 ORDER BY t.locale`,
    [productId]
  );
  const map = new Map<string, SkuTranslationsDto>();
  for (const row of rows) {
    if (!(CATALOG_LOCALES as readonly string[]).includes(row.locale)) continue;
    const current = map.get(row.sku_id) ?? {};
    current[row.locale] = { colorName: row.color_name };
    map.set(row.sku_id, current);
  }
  return map;
}

/**
 * Sequential on purpose: `db` may be a single transaction client, and pg does
 * not support concurrent queries on one client.
 */
async function buildProductDto(db: Queryable, row: ProductRow): Promise<ProductDto> {
  const skus = await loadSkus(db, row.id);
  const images = await loadImages(db, row.id);
  const tags = await loadTagIds(db, row.id);
  const translations = await loadProductTranslations(db, row.id);
  const skuTranslations = await loadSkuTranslations(db, row.id);
  const packaging = await loadPackagingForProduct(db, row.id);
  const skuExtras = new Map<string, SkuExtras>();
  for (const sku of skus) {
    skuExtras.set(sku.id, {
      translations: skuTranslations.get(sku.id) ?? {},
      packaging: packaging.overrides.get(sku.id) ?? null,
      effectivePackaging: mergedEffectivePackaging(
        packaging.defaultsValues,
        packaging.overrideValues.get(sku.id)
      ),
    });
  }
  return productDto(row, skus, images, tags, {
    translations,
    packaging: packaging.defaults,
    skuExtras,
  });
}

export async function listAdminProducts(pool: DbPool): Promise<ProductDto[]> {
  const rows = await queryRows<ProductRow>(pool, `${PRODUCT_SELECT} ORDER BY p.created_at DESC, p.id`);
  return Promise.all(rows.map(row => buildProductDto(pool, row)));
}

export async function getAdminProduct(pool: DbPool, id: string): Promise<ProductDto> {
  return buildProductDto(pool, await getProductRow(pool, id));
}

async function validateBrand(db: Queryable, brandId: string): Promise<void> {
  const rows = await queryRows(db, 'SELECT 1 FROM brands WHERE id = $1 AND active = true', [brandId]);
  if (!rows[0]) throw new HttpError(400, 'invalid_brand', 'Brand is invalid or inactive.');
}

async function validateSeries(db: Queryable, seriesId: string | null): Promise<void> {
  if (!seriesId) return;
  const rows = await queryRows(db, 'SELECT 1 FROM series_definitions WHERE id = $1', [seriesId]);
  if (!rows[0]) throw new HttpError(400, 'invalid_series', 'Series does not exist.');
}

async function validateTags(db: Queryable, tagIds: string[]): Promise<string[]> {
  const unique = [...new Set(tagIds)];
  if (!unique.length) return [];
  const rows = await queryRows<{ id: string }>(
    db,
    'SELECT id FROM feature_tags WHERE id = ANY($1::text[])',
    [unique]
  );
  if (rows.length !== unique.length) {
    throw new HttpError(400, 'invalid_tag', 'One or more feature tags do not exist.');
  }
  return unique;
}

async function replaceTags(
  client: PoolClient,
  productId: string,
  tagIds: string[]
): Promise<void> {
  await client.query('DELETE FROM product_feature_tags WHERE product_id = $1', [productId]);
  for (const tagId of tagIds) {
    await client.query(
      'INSERT INTO product_feature_tags (product_id, tag_id) VALUES ($1, $2)',
      [productId, tagId]
    );
  }
}

function normalizeLocale(value: unknown): Locale {
  if (typeof value !== 'string' || !(CATALOG_LOCALES as readonly string[]).includes(value)) {
    throw new HttpError(
      400,
      'invalid_locale',
      `locale must be one of ${CATALOG_LOCALES.join(', ')}.`
    );
  }
  return value as Locale;
}

function optionalStringField(value: unknown, field: string, max = MAX_TEXT): string {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') {
    throw new HttpError(400, 'invalid_translation', `${field} must be text.`);
  }
  const trimmed = value.trim();
  if (trimmed.length > max) {
    throw new HttpError(400, 'invalid_translation', `${field} is too long.`);
  }
  return trimmed;
}

export function parseProductTranslations(
  value: unknown
): Partial<Record<Locale, ProductTranslationDto | null>> {
  if (value === undefined) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new HttpError(400, 'invalid_translation', 'translations must be an object keyed by locale.');
  }
  const result: Partial<Record<Locale, ProductTranslationDto | null>> = {};
  for (const [rawLocale, rawEntry] of Object.entries(value as Record<string, unknown>)) {
    const locale = normalizeLocale(rawLocale);
    if (rawEntry === null) {
      result[locale] = null;
      continue;
    }
    if (!rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) {
      throw new HttpError(400, 'invalid_translation', `translations.${locale} must be an object or null.`);
    }
    const entry = rawEntry as Record<string, unknown>;
    const title = requiredText(entry.title, `translations.${locale}.title`, 200);
    result[locale] = {
      title,
      description: optionalStringField(entry.description, `translations.${locale}.description`),
      style: optionalStringField(entry.style, `translations.${locale}.style`, 200),
      material: optionalStringField(entry.material, `translations.${locale}.material`, 200),
      capacityOrSize: optionalStringField(entry.capacityOrSize, `translations.${locale}.capacityOrSize`, 200),
      category: optionalStringField(entry.category, `translations.${locale}.category`, 120),
    };
  }
  return result;
}

export function parseSkuTranslations(
  value: unknown
): Partial<Record<Locale, SkuTranslationDto | null>> {
  if (value === undefined) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new HttpError(400, 'invalid_translation', 'translations must be an object keyed by locale.');
  }
  const result: Partial<Record<Locale, SkuTranslationDto | null>> = {};
  for (const [rawLocale, rawEntry] of Object.entries(value as Record<string, unknown>)) {
    const locale = normalizeLocale(rawLocale);
    if (rawEntry === null) {
      result[locale] = null;
      continue;
    }
    if (!rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) {
      throw new HttpError(400, 'invalid_translation', `translations.${locale} must be an object or null.`);
    }
    const entry = rawEntry as Record<string, unknown>;
    result[locale] = {
      colorName: requiredText(entry.colorName, `translations.${locale}.colorName`, 80),
    };
  }
  return result;
}

async function applyProductTranslations(
  client: PoolClient,
  auth: AuthContext,
  productId: string,
  parsed: Partial<Record<Locale, ProductTranslationDto | null>>,
  changeSource: 'MANUAL' | 'IMPORT' = 'MANUAL',
  importBatchId: string | null = null
): Promise<void> {
  const beforeRows = await queryRows<ProductTranslationRow>(
    client,
    'SELECT * FROM product_translations WHERE product_id = $1',
    [productId]
  );
  const beforeMap = new Map(beforeRows.map(row => [row.locale, translationDto(row)]));
  for (const locale of CATALOG_LOCALES) {
    if (!(locale in parsed)) continue;
    const entry = parsed[locale];
    const before = beforeMap.get(locale) ?? null;
    if (entry === null || entry === undefined) {
      if (before !== null) {
        await client.query('DELETE FROM product_translations WHERE product_id = $1 AND locale = $2', [
          productId,
          locale,
        ]);
        await recordCatalogEvent(client, {
          entityType: 'TRANSLATION',
          entityId: productId,
          productId,
          fieldName: `translations.${locale}`,
          before,
          after: null,
          changeSource,
          importBatchId,
          auth: changeSource === 'IMPORT' ? auth : auth,
        });
      }
      continue;
    }
    if (JSON.stringify(before) === JSON.stringify(entry)) continue;
    await client.query(
      `INSERT INTO product_translations
        (product_id, locale, title, description, style, material, capacity_or_size, category, updated_by_user_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (product_id, locale) DO UPDATE SET
         title = EXCLUDED.title, description = EXCLUDED.description, style = EXCLUDED.style,
         material = EXCLUDED.material, capacity_or_size = EXCLUDED.capacity_or_size,
         category = EXCLUDED.category, updated_by_user_id = EXCLUDED.updated_by_user_id,
         updated_at = now()`,
      [
        productId,
        locale,
        entry.title,
        entry.description,
        entry.style,
        entry.material,
        entry.capacityOrSize,
        entry.category,
        auth.user.id,
      ]
    );
    await recordCatalogEvent(client, {
      entityType: 'TRANSLATION',
      entityId: productId,
      productId,
      fieldName: `translations.${locale}`,
      before,
      after: entry,
      changeSource,
      importBatchId,
      auth,
    });
  }
}

async function applySkuTranslations(
  client: PoolClient,
  auth: AuthContext,
  productId: string,
  skuId: string,
  parsed: Partial<Record<Locale, SkuTranslationDto | null>>,
  changeSource: 'MANUAL' | 'IMPORT' = 'MANUAL',
  importBatchId: string | null = null
): Promise<void> {
  const beforeRows = await queryRows<SkuTranslationRow>(
    client,
    'SELECT * FROM sku_translations WHERE sku_id = $1',
    [skuId]
  );
  const beforeMap = new Map(beforeRows.map(row => [row.locale, { colorName: row.color_name }]));
  for (const locale of CATALOG_LOCALES) {
    if (!(locale in parsed)) continue;
    const entry = parsed[locale];
    const before = beforeMap.get(locale) ?? null;
    if (entry === null || entry === undefined) {
      if (before !== null) {
        await client.query('DELETE FROM sku_translations WHERE sku_id = $1 AND locale = $2', [skuId, locale]);
        await recordCatalogEvent(client, {
          entityType: 'TRANSLATION',
          entityId: skuId,
          productId,
          skuId,
          fieldName: `translations.${locale}`,
          before,
          after: null,
          changeSource,
          importBatchId,
          auth,
        });
      }
      continue;
    }
    if (JSON.stringify(before) === JSON.stringify(entry)) continue;
    await client.query(
      `INSERT INTO sku_translations (sku_id, locale, color_name, updated_by_user_id)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (sku_id, locale) DO UPDATE SET
         color_name = EXCLUDED.color_name, updated_by_user_id = EXCLUDED.updated_by_user_id,
         updated_at = now()`,
      [skuId, locale, entry.colorName, auth.user.id]
    );
    await recordCatalogEvent(client, {
      entityType: 'TRANSLATION',
      entityId: skuId,
      productId,
      skuId,
      fieldName: `translations.${locale}`,
      before,
      after: entry,
      changeSource,
      importBatchId,
      auth,
    });
  }
}

export interface CreateProductInput {
  brandId: string;
  productCode: string;
  title: string;
  titleEn: string;
  description?: string;
  descriptionEn?: string;
  category: string;
  style?: string;
  material?: string;
  capacityOrSize?: string;
  seriesId?: string | null;
  tagIds?: string[];
  translations?: unknown;
}

export async function createProduct(
  pool: DbPool,
  auth: AuthContext,
  input: CreateProductInput
): Promise<ProductDto> {
  assertPermission(auth, CATALOG_PERMISSIONS.write, 'Creating a product requires catalog.write.');
  const productCode = requiredText(input.productCode, 'productCode', 64).toUpperCase();
  const title = requiredText(input.title, 'title', 300);
  const titleEn = requiredText(input.titleEn, 'titleEn', 300);
  const category = requiredText(input.category, 'category', 120);
  const style = optionalText(input.style, 'style', 200) ?? '';
  const seriesId = input.seriesId ?? null;
  const tagIds = input.tagIds ?? [];
  const translations = parseProductTranslations(input.translations);

  return withTransaction(pool, async client => {
    await validateBrand(client, input.brandId);
    await validateSeries(client, seriesId);
    const validTags = await validateTags(client, tagIds);
    const duplicate = await client.query('SELECT 1 FROM products WHERE product_code = $1', [
      productCode,
    ]);
    if (duplicate.rowCount) {
      throw new HttpError(409, 'duplicate_product_code', `Product code ${productCode} already exists.`);
    }
    const id = randomUUID();
    const values = {
      brandId: input.brandId,
      productCode,
      title,
      titleEn,
      description: optionalText(input.description, 'description') ?? '',
      descriptionEn: optionalText(input.descriptionEn, 'descriptionEn') ?? '',
      category,
      style,
      material: optionalText(input.material, 'material') ?? '',
      capacityOrSize: optionalText(input.capacityOrSize, 'capacityOrSize') ?? '',
      seriesId,
      tagIds: validTags,
    };
    await client.query(
      `INSERT INTO products
        (id, brand_id, product_code, title, title_en, description, description_en,
         category, style, material, capacity_or_size, series_id, published, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, false, $13)`,
      [
        id,
        input.brandId,
        productCode,
        title,
        titleEn,
        values.description,
        values.descriptionEn,
        category,
        style,
        values.material,
        values.capacityOrSize,
        seriesId,
        auth.user.id,
      ]
    );
    await replaceTags(client, id, validTags);
    await applyProductTranslations(client, auth, id, translations);
    await recordCatalogEvent(client, {
      entityType: 'PRODUCT',
      entityId: id,
      productId: id,
      fieldName: 'product',
      before: null,
      after: values,
      changeSource: 'MANUAL',
      auth,
    });
    await writeAudit(client, {
      ...actor(auth),
      action: 'CREATE_PRODUCT',
      targetType: 'product',
      targetId: id,
      details: { productCode, brandId: input.brandId },
    });
    const rows = await queryRows<ProductRow>(client, `${PRODUCT_SELECT} WHERE p.id = $1`, [id]);
    return buildProductDto(client, rows[0]);
  });
}

export interface UpdateProductInput {
  brandId?: string;
  productCode?: string;
  title?: string;
  titleEn?: string;
  description?: string;
  descriptionEn?: string;
  category?: string;
  style?: string;
  material?: string;
  capacityOrSize?: string;
  seriesId?: string | null;
  tagIds?: string[];
  translations?: unknown;
}

export async function updateProduct(
  pool: DbPool,
  auth: AuthContext,
  productId: string,
  input: UpdateProductInput
): Promise<ProductDto> {
  assertPermission(auth, CATALOG_PERMISSIONS.write, 'Editing a product requires catalog.write.');
  const translations = parseProductTranslations(input.translations);
  return withTransaction(pool, async client => {
    const existing = await client.query<ProductRow>('SELECT * FROM products WHERE id = $1 FOR UPDATE', [
      productId,
    ]);
    if (!existing.rows[0]) throw new HttpError(404, 'product_not_found', 'Product not found.');
    const current = existing.rows[0];

    const productCode =
      input.productCode === undefined
        ? current.product_code
        : requiredText(input.productCode, 'productCode', 64).toUpperCase();
    if (productCode !== current.product_code) {
      const duplicate = await client.query(
        'SELECT 1 FROM products WHERE product_code = $1 AND id <> $2',
        [productCode, productId]
      );
      if (duplicate.rowCount) {
        throw new HttpError(409, 'duplicate_product_code', `Product code ${productCode} already exists.`);
      }
    }
    if (input.brandId !== undefined) await validateBrand(client, input.brandId);
    if (input.seriesId !== undefined) await validateSeries(client, input.seriesId ?? null);
    const tagIds = input.tagIds === undefined ? undefined : await validateTags(client, input.tagIds);
    const currentTags = await loadTagIds(client, productId);

    const next = {
      brandId: input.brandId ?? current.brand_id,
      productCode,
      title: input.title === undefined ? current.title : requiredText(input.title, 'title', 300),
      titleEn: input.titleEn === undefined ? current.title_en : requiredText(input.titleEn, 'titleEn', 300),
      description:
        input.description === undefined
          ? current.description
          : optionalText(input.description, 'description') ?? '',
      descriptionEn:
        input.descriptionEn === undefined
          ? current.description_en
          : optionalText(input.descriptionEn, 'descriptionEn') ?? '',
      category:
        input.category === undefined ? current.category : requiredText(input.category, 'category', 120),
      style: input.style === undefined ? current.style ?? '' : optionalText(input.style, 'style', 200) ?? '',
      material:
        input.material === undefined ? current.material : optionalText(input.material, 'material') ?? '',
      capacityOrSize:
        input.capacityOrSize === undefined
          ? current.capacity_or_size
          : optionalText(input.capacityOrSize, 'capacityOrSize') ?? '',
      seriesId: input.seriesId === undefined ? current.series_id : input.seriesId,
      tagIds: tagIds ?? currentTags,
    };

    await client.query(
      `UPDATE products SET
         brand_id = $2, product_code = $3, title = $4, title_en = $5, description = $6,
         description_en = $7, category = $8, style = $9, material = $10,
         capacity_or_size = $11, series_id = $12, updated_at = now()
       WHERE id = $1`,
      [
        productId,
        next.brandId,
        next.productCode,
        next.title,
        next.titleEn,
        next.description,
        next.descriptionEn,
        next.category,
        next.style,
        next.material,
        next.capacityOrSize,
        next.seriesId,
      ]
    );
    if (tagIds !== undefined) await replaceTags(client, productId, tagIds);
    await applyProductTranslations(client, auth, productId, translations);

    const changed = await recordFieldChanges(client, {
      entityType: 'PRODUCT',
      entityId: productId,
      productId,
      fields: [
        'brandId',
        'productCode',
        'title',
        'titleEn',
        'description',
        'descriptionEn',
        'category',
        'style',
        'material',
        'capacityOrSize',
        'seriesId',
        'tagIds',
      ],
      before: {
        brandId: current.brand_id,
        productCode: current.product_code,
        title: current.title,
        titleEn: current.title_en,
        description: current.description,
        descriptionEn: current.description_en,
        category: current.category,
        style: current.style ?? '',
        material: current.material,
        capacityOrSize: current.capacity_or_size,
        seriesId: current.series_id,
        tagIds: currentTags,
      },
      after: next,
      changeSource: 'MANUAL',
      auth,
    });

    await writeAudit(client, {
      ...actor(auth),
      action: 'UPDATE_PRODUCT',
      targetType: 'product',
      targetId: productId,
      details: {
        fields: Object.keys(input).filter(key => input[key as keyof UpdateProductInput] !== undefined),
        changedFields: changed,
      },
    });
    const rows = await queryRows<ProductRow>(client, `${PRODUCT_SELECT} WHERE p.id = $1`, [productId]);
    return buildProductDto(client, rows[0]);
  });
}

interface PublishState {
  activeSkus: Array<{ id: string; sku_code: string; image_id: string | null }>;
  activeImages: Array<{ id: string; is_primary: boolean }>;
  primaryImageId: string | null;
}

async function loadPublishState(db: Queryable, productId: string): Promise<PublishState> {
  const [skus, images] = await Promise.all([
    queryRows<{ id: string; sku_code: string; image_id: string | null }>(
      db,
      `SELECT id, sku_code, image_id FROM product_skus
       WHERE product_id = $1 AND sellable_status = 'active' ORDER BY sku_code, id`,
      [productId]
    ),
    queryRows<{ id: string; is_primary: boolean }>(
      db,
      `SELECT id, is_primary FROM product_images
       WHERE product_id = $1 AND removed_at IS NULL ORDER BY sort_order, created_at, id`,
      [productId]
    ),
  ]);
  return {
    activeSkus: skus,
    activeImages: images,
    primaryImageId: images.find(image => image.is_primary)?.id ?? null,
  };
}

export interface PublishRequirementFailure {
  code: 'publish_requires_sku' | 'publish_requires_image' | 'publish_requires_primary_image' | 'publish_requires_sku_image';
  message: string;
  skuCodes?: string[];
}

/**
 * R03-Q06 / 010 publish invariant shared by publish, image removal/unbinding,
 * SKU creation and import commit:
 *   - at least one active SKU;
 *   - at least one active (not removed) image and an active primary image;
 *   - every active SKU binds an active image of the same product.
 *
 * The legacy specific error codes are preserved (old 4B-03 tests assert
 * `publish_requires_sku` / `publish_requires_image`); `details.reasons` always
 * lists every unmet condition so callers can display all of them at once.
 */
export async function inspectPublishRequirements(
  db: Queryable,
  productId: string,
  override?: { activeSkus?: PublishState['activeSkus']; activeImages?: PublishState['activeImages'] }
): Promise<{ failures: PublishRequirementFailure[]; state: PublishState }> {
  const base = await loadPublishState(db, productId);
  const state: PublishState = {
    activeSkus: override?.activeSkus ?? base.activeSkus,
    activeImages: override?.activeImages ?? base.activeImages,
    primaryImageId: (override?.activeImages ?? base.activeImages).find(image => image.is_primary)?.id ?? null,
  };
  const failures: PublishRequirementFailure[] = [];
  if (state.activeSkus.length === 0) {
    failures.push({
      code: 'publish_requires_sku',
      message: 'A product needs at least one active SKU to be published.',
    });
  }
  if (state.activeImages.length === 0) {
    failures.push({
      code: 'publish_requires_image',
      message: 'A product needs at least one image to be published.',
    });
  } else if (state.primaryImageId === null) {
    failures.push({
      code: 'publish_requires_primary_image',
      message: 'A product needs an active primary image to be published.',
    });
  }
  const validImageIds = new Set(state.activeImages.map(image => image.id));
  const missing = state.activeSkus.filter(sku => !sku.image_id || !validImageIds.has(sku.image_id));
  if (state.activeSkus.length > 0 && missing.length > 0) {
    failures.push({
      code: 'publish_requires_sku_image',
      message: `Every active SKU needs an active bound image; missing: ${missing.map(sku => sku.sku_code).join(', ')}.`,
      skuCodes: missing.map(sku => sku.sku_code),
    });
  }
  return { failures, state };
}

export async function assertPublishable(db: Queryable, productId: string): Promise<void> {
  const { failures } = await inspectPublishRequirements(db, productId);
  if (failures.length === 0) return;
  const [first] = failures;
  throw new HttpError(409, first!.code, first!.message, undefined, {
    reasons: failures.map(failure => ({
      code: failure.code,
      message: failure.message,
      ...(failure.skuCodes ? { skuCodes: failure.skuCodes } : {}),
    })),
    ...(failures.find(failure => failure.code === 'publish_requires_sku_image')?.skuCodes
      ? {
          missingSkuCodes: failures.find(failure => failure.code === 'publish_requires_sku_image')!
            .skuCodes,
        }
      : {}),
  });
}

export async function setProductPublished(
  pool: DbPool,
  auth: AuthContext,
  productId: string,
  published: boolean,
  impactOptions: DestructiveOrderImpactOptions = {}
): Promise<ProductDto> {
  assertPermission(
    auth,
    CATALOG_PERMISSIONS.publish,
    published
      ? 'Publishing a product requires catalog.publish.'
      : 'Unpublishing a product requires catalog.publish.'
  );
  return withTransaction(pool, async client => {
    // Keep the lock order company -> product consistent with order submission.
    if (!published) {
      await lockAffectedCompanies(client, 'product_unpublish', productId);
    }
    const rows = await client.query<ProductRow>('SELECT * FROM products WHERE id = $1 FOR UPDATE', [
      productId,
    ]);
    if (!rows.rows[0]) throw new HttpError(404, 'product_not_found', 'Product not found.');
    const wasPublished = rows.rows[0].published;
    let confirmedReservationOrders = 0;
    if (!published) {
      confirmedReservationOrders = await recordConfirmedReservationImpact(
        client,
        auth,
        'product_unpublish',
        productId
      );
    }

    if (published) {
      await assertPublishable(client, productId);
    }

    const affected = published
      ? []
      : await enforcePendingOrderImpact(client, auth, {
          kind: 'product_unpublish',
          targetId: productId,
          reason: 'the product is no longer available',
          confirmAffectedOrders: impactOptions.confirmAffectedOrders,
          impactToken: impactOptions.impactToken,
        });

    await client.query(
      `UPDATE products SET published = $2,
         published_at = CASE WHEN $2 THEN now() ELSE published_at END,
         updated_at = now()
       WHERE id = $1`,
      [productId, published]
    );
    if (wasPublished !== published) {
      await recordCatalogEvent(client, {
        entityType: 'PRODUCT',
        entityId: productId,
        productId,
        fieldName: 'published',
        before: wasPublished,
        after: published,
        changeSource: 'PUBLISH',
        auth,
      });
    }
    await writeAudit(client, {
      ...actor(auth),
      action: published ? 'PUBLISH_PRODUCT' : 'UNPUBLISH_PRODUCT',
      targetType: 'product',
      targetId: productId,
      details: { published, cancelledPendingOrders: affected.length, confirmedReservationOrders },
    });
    const updated = await queryRows<ProductRow>(client, `${PRODUCT_SELECT} WHERE p.id = $1`, [productId]);
    return buildProductDto(client, updated[0]);
  });
}

export interface CreateSkuInput {
  skuCode: string;
  colorName: string;
  colorNameEn: string;
  colorHex: string;
  basePriceCents: number;
  sellableStatus?: 'active' | 'discontinued';
  imageId?: string | null;
  sortOrder?: number;
  translations?: unknown;
  initialInventory?: { warehouseId: string; onHand: number; unsellable?: number };
}

async function validateSkuImage(
  client: Queryable,
  productId: string,
  imageId: string | null | undefined
): Promise<void> {
  if (!imageId) return;
  const rows = await queryRows(
    client,
    'SELECT 1 FROM product_images WHERE id = $1 AND product_id = $2 AND removed_at IS NULL',
    [imageId, productId]
  );
  if (!rows[0]) throw new HttpError(400, 'invalid_sku_image', 'SKU image must be an active image of the same product.');
}

function optionalSortOrder(value: unknown): number | undefined {
  if (value === undefined || value === null) return undefined;
  return integer(value, 'sortOrder', 0, 1_000_000);
}

async function skuExtrasFor(
  db: Queryable,
  productId: string,
  sku: SkuRow
): Promise<SkuExtras> {
  const translationRows = await queryRows<SkuTranslationRow>(
    db,
    'SELECT * FROM sku_translations WHERE sku_id = $1 ORDER BY locale',
    [sku.id]
  );
  const translations: SkuTranslationsDto = {};
  for (const row of translationRows) {
    if ((CATALOG_LOCALES as readonly string[]).includes(row.locale)) {
      translations[row.locale] = { colorName: row.color_name };
    }
  }
  const packaging = await loadPackagingForProduct(db, productId);
  return {
    translations,
    packaging: packaging.overrides.get(sku.id) ?? null,
    effectivePackaging: mergedEffectivePackaging(
      packaging.defaultsValues,
      packaging.overrideValues.get(sku.id)
    ),
  };
}

export async function createSku(
  pool: DbPool,
  auth: AuthContext,
  productId: string,
  input: CreateSkuInput
): Promise<SkuDto> {
  assertPermission(auth, CATALOG_PERMISSIONS.write, 'Creating a SKU requires catalog.write.');
  assertPermission(
    auth,
    CATALOG_PERMISSIONS.basePriceWrite,
    'Setting a SKU base price requires pricing.base.write.'
  );
  if (input.imageId !== undefined && input.imageId !== null) {
    assertPermission(auth, CATALOG_PERMISSIONS.mediaWrite, 'Binding a SKU image requires media.write.');
  }
  if (input.initialInventory) {
    assertPermission(
      auth,
      CATALOG_PERMISSIONS.inventoryAdjust,
      'Initial stock on SKU creation requires inventory.adjust.'
    );
  }
  const skuCode = requiredText(input.skuCode, 'skuCode', 64).toUpperCase();
  const colorName = requiredText(input.colorName, 'colorName', 120);
  const colorNameEn = requiredText(input.colorNameEn, 'colorNameEn', 120);
  if (!HEX.test(input.colorHex)) {
    throw new HttpError(400, 'invalid_color', 'colorHex must look like #RRGGBB.');
  }
  const price = integer(input.basePriceCents, 'basePriceCents', 1, MAX_PRICE_CENTS);
  const sortOrder = optionalSortOrder(input.sortOrder) ?? 0;
  const translations = parseSkuTranslations(input.translations);
  const sellableStatus = input.sellableStatus ?? 'active';
  if (sellableStatus !== 'active' && sellableStatus !== 'discontinued') {
    throw new HttpError(400, 'invalid_request', "sellableStatus must be 'active' or 'discontinued'.");
  }

  return withTransaction(pool, async client => {
    const product = await client.query<{ published: boolean }>(
      'SELECT published FROM products WHERE id = $1 FOR UPDATE',
      [productId]
    );
    if (!product.rows[0]) throw new HttpError(404, 'product_not_found', 'Product not found.');
    const duplicate = await client.query('SELECT 1 FROM product_skus WHERE sku_code = $1', [skuCode]);
    if (duplicate.rowCount) throw new HttpError(409, 'duplicate_sku_code', `SKU code ${skuCode} already exists.`);
    await validateSkuImage(client, productId, input.imageId);
    if (product.rows[0].published && sellableStatus === 'active' && !input.imageId) {
      throw new HttpError(
        409,
        'publish_requires_sku_image',
        `A new active SKU on a published product needs a bound image; missing: ${skuCode}.`,
        undefined,
        {
          missingSkuCodes: [skuCode],
          reasons: [{ code: 'publish_requires_sku_image', message: 'Every active SKU needs an active bound image.', skuCodes: [skuCode] }],
        }
      );
    }

    const id = randomUUID();
    await client.query(
      `INSERT INTO product_skus
        (id, product_id, sku_code, color_name, color_name_en, color_hex,
         base_price_cents, sellable_status, image_id, sort_order)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [
        id,
        productId,
        skuCode,
        colorName,
        colorNameEn,
        input.colorHex,
        price,
        sellableStatus,
        input.imageId ?? null,
        sortOrder,
      ]
    );
    await applySkuTranslations(client, auth, productId, id, translations);
    if (input.imageId) {
      await recordImageHistory(client, {
        productId,
        imageId: input.imageId,
        action: 'BOUND',
        before: null,
        after: { skuId: id, skuCode },
        auth,
      });
    }

    if (input.initialInventory) {
      const { warehouseId, onHand } = input.initialInventory;
      const unsellable = input.initialInventory.unsellable ?? 0;
      integer(onHand, 'initialInventory.onHand', 0, 100_000_000);
      integer(unsellable, 'initialInventory.unsellable', 0, 100_000_000);
      if (unsellable > onHand) {
        throw new HttpError(400, 'invalid_inventory', 'unsellable cannot exceed onHand.');
      }
      const warehouse = await client.query('SELECT 1 FROM warehouses WHERE id = $1 AND active = true', [
        warehouseId,
      ]);
      if (!warehouse.rowCount) {
        throw new HttpError(400, 'invalid_warehouse', 'Initial stock requires an active warehouse.');
      }
      await client.query(
        `INSERT INTO inventory_balances (sku_id, warehouse_id, on_hand, unsellable, updated_by)
         VALUES ($1, $2, $3, $4, $5)`,
        [id, warehouseId, onHand, unsellable, auth.user.id]
      );
      await client.query(
        `INSERT INTO inventory_movements
          (id, sku_id, warehouse_id, movement_type, delta_on_hand, delta_unsellable,
           on_hand_before, on_hand_after, unsellable_before, unsellable_after,
           reserved_after, reason, actor_type, actor_id, actor_label)
         VALUES ($1, $2, $3, 'initial', $4, $5, 0, $4, 0, $5, 0, $6, 'internal', $7, $8)`,
        [randomUUID(), id, warehouseId, onHand, unsellable, 'Initial stock on SKU creation', auth.user.id, auth.user.username]
      );
    }

    await recordCatalogEvent(client, {
      entityType: 'SKU',
      entityId: id,
      productId,
      skuId: id,
      fieldName: 'sku',
      before: null,
      after: {
        skuCode,
        colorName,
        colorNameEn,
        colorHex: input.colorHex,
        basePriceCents: price,
        sellableStatus,
        imageId: input.imageId ?? null,
        sortOrder,
      },
      changeSource: 'MANUAL',
      auth,
    });
    await writeAudit(client, {
      ...actor(auth),
      action: 'CREATE_SKU',
      targetType: 'product_sku',
      targetId: id,
      details: { productId, skuCode, basePriceCents: price },
    });
    const rows = await queryRows<SkuRow>(client, 'SELECT * FROM product_skus WHERE id = $1', [id]);
    return skuDto(rows[0], await skuExtrasFor(client, productId, rows[0]));
  });
}

export interface UpdateSkuInput {
  skuCode?: string;
  colorName?: string;
  colorNameEn?: string;
  colorHex?: string;
  basePriceCents?: number;
  sellableStatus?: 'active' | 'discontinued';
  imageId?: string | null;
  sortOrder?: number;
  translations?: unknown;
  reason?: string;
  confirmAffectedOrders?: boolean;
  impactToken?: string;
}

export async function updateSku(
  pool: DbPool,
  auth: AuthContext,
  skuId: string,
  input: UpdateSkuInput
): Promise<SkuDto> {
  const priceChange = input.basePriceCents !== undefined;
  const imageChange = input.imageId !== undefined;
  const contentChange =
    input.skuCode !== undefined ||
    input.colorName !== undefined ||
    input.colorNameEn !== undefined ||
    input.colorHex !== undefined ||
    input.sellableStatus !== undefined ||
    input.sortOrder !== undefined ||
    input.translations !== undefined;
  if (priceChange) {
    assertPermission(
      auth,
      CATALOG_PERMISSIONS.basePriceWrite,
      'Changing base price requires pricing.base.write.'
    );
  }
  if (imageChange) {
    assertPermission(auth, CATALOG_PERMISSIONS.mediaWrite, 'Binding a SKU image requires media.write.');
  }
  if (contentChange || (!priceChange && !imageChange)) {
    assertPermission(auth, CATALOG_PERMISSIONS.write, 'Editing SKU content requires catalog.write.');
  }
  const translations = parseSkuTranslations(input.translations);
  const reason =
    input.reason === undefined
      ? ''
      : typeof input.reason === 'string'
        ? input.reason.trim().slice(0, 500)
        : (() => {
            throw new HttpError(400, 'invalid_request', 'reason must be text.');
          })();
  const sortOrder = optionalSortOrder(input.sortOrder);

  return withTransaction(pool, async client => {
    // Lock order is parent -> child everywhere (publish, SKU creation, image
    // operations). Locking the product first serialises concurrent SKU status
    // changes so two "last SKU" decisions cannot both succeed.
    const pointer = await client.query<{ product_id: string }>(
      'SELECT product_id FROM product_skus WHERE id = $1',
      [skuId]
    );
    if (!pointer.rows[0]) throw new HttpError(404, 'sku_not_found', 'SKU not found.');
    const productId = pointer.rows[0].product_id;
    if (input.sellableStatus === 'discontinued') {
      await lockAffectedCompanies(client, 'sku_discontinue', skuId);
    }
    const productLock = await client.query<{ published: boolean }>(
      'SELECT published FROM products WHERE id = $1 FOR UPDATE',
      [productId]
    );
    if (!productLock.rows[0]) throw new HttpError(404, 'sku_not_found', 'SKU not found.');

    const rows = await client.query<SkuRow>('SELECT * FROM product_skus WHERE id = $1 FOR UPDATE', [skuId]);
    if (!rows.rows[0]) throw new HttpError(404, 'sku_not_found', 'SKU not found.');
    const current = rows.rows[0];

    const skuCode =
      input.skuCode === undefined ? current.sku_code : requiredText(input.skuCode, 'skuCode', 64).toUpperCase();
    if (skuCode !== current.sku_code) {
      const duplicate = await client.query(
        'SELECT 1 FROM product_skus WHERE sku_code = $1 AND id <> $2',
        [skuCode, skuId]
      );
      if (duplicate.rowCount) {
        throw new HttpError(409, 'duplicate_sku_code', `SKU code ${skuCode} already exists.`);
      }
    }
    if (input.colorHex !== undefined && !HEX.test(input.colorHex)) {
      throw new HttpError(400, 'invalid_color', 'colorHex must look like #RRGGBB.');
    }
    const nextPrice =
      input.basePriceCents === undefined
        ? current.base_price_cents
        : integer(input.basePriceCents, 'basePriceCents', 1, MAX_PRICE_CENTS);
    if (nextPrice !== current.base_price_cents) {
      if (current.floor_price_cents !== null && nextPrice < current.floor_price_cents) {
        throw new HttpError(
          409,
          'floor_exceeds_base_price',
          `Base price ${nextPrice} is below the configured floor price ${current.floor_price_cents}; adjust the floor first.`,
          undefined,
          { basePriceCents: nextPrice, floorPriceCents: current.floor_price_cents }
        );
      }
    }
    if (input.imageId !== undefined) {
      await validateSkuImage(client, current.product_id, input.imageId);
    }
    const nextStatus = input.sellableStatus ?? current.sellable_status;
    if (nextStatus !== 'active' && nextStatus !== 'discontinued') {
      throw new HttpError(400, 'invalid_request', "sellableStatus must be 'active' or 'discontinued'.");
    }
    const nextImageId = input.imageId === undefined ? current.image_id : input.imageId;
    if (
      productLock.rows[0].published &&
      nextStatus === 'active' &&
      nextImageId === null
    ) {
      throw new HttpError(
        409,
        'publish_requires_sku_image',
        `An active SKU of a published product needs a bound image; missing: ${skuCode}.`,
        undefined,
        {
          missingSkuCodes: [skuCode],
          reasons: [{ code: 'publish_requires_sku_image', message: 'Every active SKU needs an active bound image.', skuCodes: [skuCode] }],
        }
      );
    }
    let affectedPendingOrders = 0;
    let confirmedReservationOrders = 0;
    if (current.sellable_status === 'active' && nextStatus === 'discontinued') {
      confirmedReservationOrders = await recordConfirmedReservationImpact(
        client,
        auth,
        'sku_discontinue',
        skuId
      );
      if (productLock.rows[0].published) {
        const others = await client.query<{ count: string }>(
          `SELECT count(*)::text AS count FROM product_skus
           WHERE product_id = $1 AND sellable_status = 'active' AND id <> $2`,
          [current.product_id, skuId]
        );
        if (Number(others.rows[0].count) === 0) {
          throw new HttpError(
            409,
            'last_active_sku',
            'A published product cannot discontinue its last active SKU. Unpublish the product first.'
          );
        }
      }
      affectedPendingOrders = (
        await enforcePendingOrderImpact(client, auth, {
          kind: 'sku_discontinue',
          targetId: skuId,
          reason: 'this SKU is no longer available',
          confirmAffectedOrders: input.confirmAffectedOrders,
          impactToken: input.impactToken,
        })
      ).length;
    }

    const next = {
      skuCode,
      colorName: input.colorName === undefined ? current.color_name : requiredText(input.colorName, 'colorName', 120),
      colorNameEn:
        input.colorNameEn === undefined ? current.color_name_en : requiredText(input.colorNameEn, 'colorNameEn', 120),
      colorHex: input.colorHex ?? current.color_hex,
      basePriceCents: nextPrice,
      sellableStatus: nextStatus,
      imageId: nextImageId,
      sortOrder: sortOrder ?? current.sort_order ?? 0,
    };

    await client.query(
      `UPDATE product_skus SET
         sku_code = $2, color_name = $3, color_name_en = $4, color_hex = $5,
         base_price_cents = $6, sellable_status = $7, image_id = $8,
         sort_order = $9, updated_at = now()
       WHERE id = $1`,
      [
        skuId,
        next.skuCode,
        next.colorName,
        next.colorNameEn,
        next.colorHex,
        next.basePriceCents,
        next.sellableStatus,
        next.imageId,
        next.sortOrder,
      ]
    );
    await applySkuTranslations(client, auth, productId, skuId, translations);

    // Price history is authoritative in sku_price_history; the same field also
    // appears in catalog_change_events for the unified product history view.
    if (next.basePriceCents !== current.base_price_cents) {
      await client.query(
        `INSERT INTO sku_price_history
          (id, sku_id, old_base_price_cents, new_base_price_cents, change_source,
           reason, changed_by_user_id, changed_by_label)
         VALUES ($1, $2, $3, $4, 'MANUAL', $5, $6, $7)`,
        [
          randomUUID(),
          skuId,
          current.base_price_cents,
          next.basePriceCents,
          reason,
          auth.user.id,
          auth.user.username,
        ]
      );
    }

    // Image binding history (BOUND / UNBOUND / REPLACED) is separate from the
    // generic SKU field-change event below.
    if (current.image_id !== next.imageId) {
      if (current.image_id) {
        await recordImageHistory(client, {
          productId,
          imageId: current.image_id,
          action: next.imageId ? 'REPLACED' : 'UNBOUND',
          before: { skuId, skuCode: current.sku_code },
          after: { skuId, skuCode: next.skuCode, imageId: next.imageId },
          auth,
        });
      }
      if (next.imageId) {
        await recordImageHistory(client, {
          productId,
          imageId: next.imageId,
          action: 'BOUND',
          before: current.image_id ? { imageId: current.image_id } : null,
          after: { skuId, skuCode: next.skuCode },
          auth,
        });
      }
    }

    const changed = await recordFieldChanges(client, {
      entityType: 'SKU',
      entityId: skuId,
      productId,
      skuId,
      fields: ['skuCode', 'colorName', 'colorNameEn', 'colorHex', 'basePriceCents', 'sellableStatus', 'imageId', 'sortOrder'],
      before: {
        skuCode: current.sku_code,
        colorName: current.color_name,
        colorNameEn: current.color_name_en,
        colorHex: current.color_hex,
        basePriceCents: current.base_price_cents,
        sellableStatus: current.sellable_status,
        imageId: current.image_id,
        sortOrder: current.sort_order ?? 0,
      },
      after: next,
      changeSource: 'MANUAL',
      auth: auth,
      reason: reason || null,
    });

    // An image-binding-only PATCH is audited as BIND_SKU_IMAGE so it is not
    // confused with a content/status update in SKU audit queries (the image
    // change is also in product_image_history and catalog_change_events).
    const onlyImageBinding =
      imageChange &&
      !priceChange &&
      !contentChange &&
      Object.keys(translations).length === 0;
    await writeAudit(client, {
      ...actor(auth),
      action: onlyImageBinding ? 'UPDATE_SKU_IMAGE' : 'UPDATE_SKU',
      targetType: 'product_sku',
      targetId: skuId,
      details: {
        skuCode,
        productId: current.product_id,
        changedFields: changed,
        oldBasePriceCents: current.base_price_cents,
        newBasePriceCents: next.basePriceCents,
        cancelledPendingOrders: affectedPendingOrders,
        confirmedReservationOrders,
      },
    });
    const updated = await queryRows<SkuRow>(client, 'SELECT * FROM product_skus WHERE id = $1', [skuId]);
    return skuDto(updated[0], await skuExtrasFor(client, productId, updated[0]));
  });
}

export interface UploadImageOptions {
  category?: unknown;
  originalFilename?: unknown;
  skuId?: unknown;
  skuCode?: unknown;
  source?: unknown;
}

const IMAGE_SOURCES = ['UPLOAD', 'PASTE', 'FILE_NAME_MATCH'] as const;
type ImageSource = (typeof IMAGE_SOURCES)[number];

function imageSource(value: unknown): ImageSource {
  if (value === undefined || value === null || value === '') return 'UPLOAD';
  if (typeof value !== 'string' || !(IMAGE_SOURCES as readonly string[]).includes(value.trim().toUpperCase())) {
    throw new HttpError(400, 'invalid_image_source', `source must be one of ${IMAGE_SOURCES.join(', ')}.`);
  }
  return value.trim().toUpperCase() as ImageSource;
}

async function resolveImageBinding(
  client: Queryable,
  productId: string,
  options: UploadImageOptions
): Promise<{ id: string; sku_code: string } | null> {
  const skuId = options.skuId === undefined || options.skuId === null || options.skuId === '' ? null : String(options.skuId);
  const skuCode =
    options.skuCode === undefined || options.skuCode === null || options.skuCode === ''
      ? null
      : String(options.skuCode).trim().toUpperCase();
  if (!skuId && !skuCode) return null;
  let byId: { id: string; sku_code: string } | null = null;
  let byCode: { id: string; sku_code: string } | null = null;
  if (skuId) {
    const rows = await queryRows<{ id: string; sku_code: string }>(
      client,
      'SELECT id, sku_code FROM product_skus WHERE id = $1 AND product_id = $2',
      [skuId, productId]
    );
    byId = rows[0] ?? null;
  }
  if (skuCode) {
    const rows = await queryRows<{ id: string; sku_code: string }>(
      client,
      'SELECT id, sku_code FROM product_skus WHERE sku_code = $1 AND product_id = $2',
      [skuCode, productId]
    );
    byCode = rows[0] ?? null;
  }
  if (skuId && skuCode && (!byId || !byCode || byId.id !== byCode.id)) {
    throw new HttpError(
      422,
      'invalid_sku_image',
      'The provided skuCode and skuId do not identify the same SKU of this product.'
    );
  }
  const resolved = byId ?? byCode;
  if (!resolved) {
    throw new HttpError(422, 'invalid_sku_image', 'The SKU to bind must belong to this product.');
  }
  return resolved;
}

export async function uploadProductImage(
  pool: DbPool,
  auth: AuthContext,
  productId: string,
  buffer: Buffer,
  declaredMime: string | undefined,
  mediaRoot: string,
  options: UploadImageOptions = {}
): Promise<ImageDto> {
  assertPermission(auth, CATALOG_PERMISSIONS.mediaWrite, 'Uploading images requires media.write.');
  // Reject unknown products before writing a file to the media volume.
  await getProductRow(pool, productId);
  const category = normalizeImageCategory(options.category, 'GALLERY');
  const source = imageSource(options.source);
  const stored = await storeImage(buffer, declaredMime, mediaRoot);
  const dimensions = readImageDimensions(buffer);
  try {
    return await withTransaction(pool, async client => {
      const locked = await client.query<{ published: boolean }>(
        'SELECT published FROM products WHERE id = $1 FOR UPDATE',
        [productId]
      );
      if (!locked.rows[0]) throw new HttpError(404, 'product_not_found', 'Product not found.');
      const originalFilename = sanitizeOriginalFilename(options.originalFilename, stored.storageKey);
      const binding = await resolveImageBinding(client, productId, options);
      const suggestion = await suggestForKnownProduct(client, productId, originalFilename);
      const effectiveCategory = options.category === undefined || options.category === null || options.category === ''
        ? suggestion.imageCategory
        : category;
      const aggregates = await client.query<{ next_sort: number; active_images: string }>(
        `SELECT COALESCE(max(sort_order) + 1, 0) AS next_sort, count(*)::text AS active_images
         FROM product_images WHERE product_id = $1 AND removed_at IS NULL`,
        [productId]
      );
      const primary = Number(aggregates.rows[0].active_images) === 0;
      const id = randomUUID();
      const batchId = randomUUID();
      const itemId = randomUUID();
      // The batch row must exist before product_images references it.
      await client.query(
        `INSERT INTO media_upload_batches (id, source, status, item_count, created_by_user_id)
         VALUES ($1, $2, 'CONFIRMED', 1, $3)`,
        [batchId, source, auth.user.id]
      );
      await client.query(
        `INSERT INTO product_images
          (id, product_id, storage_key, mime_type, byte_size, sha256, sort_order,
           is_primary, uploaded_by, image_category, width_px, height_px,
           original_filename, upload_batch_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
        [
          id,
          productId,
          stored.storageKey,
          stored.mimeType,
          stored.byteSize,
          stored.sha256,
          aggregates.rows[0].next_sort,
          primary,
          auth.user.id,
          effectiveCategory,
          dimensions?.width ?? null,
          dimensions?.height ?? null,
          originalFilename,
          batchId,
        ]
      );
      await client.query(
        `INSERT INTO media_upload_items
          (id, batch_id, original_filename, storage_key, mime_type, byte_size, sha256,
           width_px, height_px, match_kind, suggested_product_id, suggested_sku_id,
           matched_product_id, matched_sku_id, image_category, status, bound_image_id,
           bound_sku_id, confirmed_by_user_id, confirmed_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, 'BOUND', $16, $17, $18, now())`,
        [
          itemId,
          batchId,
          originalFilename,
          stored.storageKey,
          stored.mimeType,
          stored.byteSize,
          stored.sha256,
          dimensions?.width ?? null,
          dimensions?.height ?? null,
          suggestion.matchKind,
          suggestion.suggestedProductId,
          suggestion.suggestedSkuId,
          productId,
          binding?.id ?? null,
          effectiveCategory,
          id,
          binding?.id ?? null,
          auth.user.id,
        ]
      );

      if (binding) {
        const previous = await client.query<{ image_id: string | null }>(
          'SELECT image_id FROM product_skus WHERE id = $1 FOR UPDATE',
          [binding.id]
        );
        const oldImageId = previous.rows[0]?.image_id ?? null;
        await client.query(
          'UPDATE product_skus SET image_id = $2, updated_at = now() WHERE id = $1',
          [binding.id, id]
        );
        if (oldImageId && oldImageId !== id) {
          await recordImageHistory(client, {
            productId,
            imageId: oldImageId,
            action: 'REPLACED',
            before: { skuId: binding.id, skuCode: binding.sku_code },
            after: { skuId: binding.id, skuCode: binding.sku_code, imageId: id },
            auth,
          });
          const oldRow = await client.query<ImageRow>('SELECT * FROM product_images WHERE id = $1', [oldImageId]);
          if (oldRow.rows[0]) {
            await recordCatalogEvent(client, {
              entityType: 'SKU',
              entityId: binding.id,
              productId,
              skuId: binding.id,
              fieldName: 'imageId',
              before: oldImageId,
              after: id,
              changeSource: 'IMAGE_WORKBENCH',
              auth,
            });
          }
        }
        await recordImageHistory(client, {
          productId,
          imageId: id,
          action: 'BOUND',
          before: oldImageId ? { imageId: oldImageId } : null,
          after: { skuId: binding.id, skuCode: binding.sku_code },
          auth,
        });
      }

      await recordImageHistory(client, {
        productId,
        imageId: id,
        action: 'UPLOADED',
        before: null,
        after: {
          imageCategory: effectiveCategory,
          isPrimary: primary,
          originalFilename,
          widthPx: dimensions?.width ?? null,
          heightPx: dimensions?.height ?? null,
          ...(binding ? { skuId: binding.id, skuCode: binding.sku_code } : {}),
        },
        auth,
      });
      await recordCatalogEvent(client, {
        entityType: 'IMAGE',
        entityId: id,
        productId,
        skuId: binding?.id ?? null,
        fieldName: 'image',
        before: null,
        after: {
          imageCategory: effectiveCategory,
          isPrimary: primary,
          originalFilename,
          mimeType: stored.mimeType,
          byteSize: stored.byteSize,
          ...(binding ? { skuId: binding.id, skuCode: binding.sku_code } : {}),
        },
        changeSource: 'IMAGE_WORKBENCH',
        auth,
      });
      await writeAudit(client, {
        ...actor(auth),
        action: 'UPLOAD_PRODUCT_IMAGE',
        targetType: 'product_image',
        targetId: id,
        details: {
          productId,
          mimeType: stored.mimeType,
          byteSize: stored.byteSize,
          imageCategory: effectiveCategory,
          originalFilename,
          skuCode: binding?.sku_code ?? null,
          uploadBatchId: batchId,
        },
      });
      const rows = await queryRows<ImageRow>(client, 'SELECT * FROM product_images WHERE id = $1', [id]);
      return imageDto(rows[0]);
    });
  } catch (error) {
    await removeStoredImage(mediaRoot, stored.storageKey);
    throw error;
  }
}

/** Updates editable image metadata (category / original filename). */
export async function updateProductImage(
  pool: DbPool,
  auth: AuthContext,
  productId: string,
  imageId: string,
  input: { category?: unknown; originalFilename?: unknown }
): Promise<ImageDto> {
  assertPermission(auth, CATALOG_PERMISSIONS.mediaWrite, 'Editing image metadata requires media.write.');
  if (input.category === undefined && input.originalFilename === undefined) {
    throw new HttpError(400, 'invalid_request', 'Provide category or originalFilename to update.');
  }
  return withTransaction(pool, async client => {
    const product = await client.query('SELECT 1 FROM products WHERE id = $1 FOR UPDATE', [productId]);
    if (!product.rowCount) throw new HttpError(404, 'product_not_found', 'Product not found.');
    const image = await client.query<ImageRow>(
      'SELECT * FROM product_images WHERE id = $1 AND product_id = $2 AND removed_at IS NULL FOR UPDATE',
      [imageId, productId]
    );
    if (!image.rows[0]) throw new HttpError(404, 'image_not_found', 'Image not found.');
    const current = image.rows[0];
    const nextCategory =
      input.category === undefined ? current.image_category : normalizeImageCategory(input.category, 'GALLERY');
    const nextFilename =
      input.originalFilename === undefined
        ? current.original_filename
        : sanitizeOriginalFilename(input.originalFilename, current.original_filename ?? current.storage_key);
    if (nextCategory === current.image_category && nextFilename === (current.original_filename ?? null)) {
      return imageDto(current);
    }
    await client.query(
      'UPDATE product_images SET image_category = $3, original_filename = $4 WHERE id = $1 AND product_id = $2',
      [imageId, productId, nextCategory, nextFilename]
    );
    await recordImageHistory(client, {
      productId,
      imageId,
      action: 'METADATA_CHANGED',
      before: { imageCategory: current.image_category, originalFilename: current.original_filename ?? null },
      after: { imageCategory: nextCategory, originalFilename: nextFilename },
      auth,
    });
    await recordCatalogEvent(client, {
      entityType: 'IMAGE',
      entityId: imageId,
      productId,
      fieldName: 'imageMetadata',
      before: { imageCategory: current.image_category, originalFilename: current.original_filename ?? null },
      after: { imageCategory: nextCategory, originalFilename: nextFilename },
      changeSource: 'IMAGE_WORKBENCH',
      auth,
    });
    await writeAudit(client, {
      ...actor(auth),
      action: 'UPDATE_PRODUCT_IMAGE_METADATA',
      targetType: 'product_image',
      targetId: imageId,
      details: { productId, imageCategory: nextCategory, originalFilename: nextFilename },
    });
    const rows = await queryRows<ImageRow>(client, 'SELECT * FROM product_images WHERE id = $1', [imageId]);
    return imageDto(rows[0]);
  });
}

export async function reorderProductImages(
  pool: DbPool,
  auth: AuthContext,
  productId: string,
  imageIds: string[]
): Promise<ImageDto[]> {
  assertPermission(auth, CATALOG_PERMISSIONS.mediaWrite, 'Reordering images requires media.write.');
  return withTransaction(pool, async client => {
    const product = await client.query('SELECT 1 FROM products WHERE id = $1 FOR UPDATE', [productId]);
    if (!product.rowCount) throw new HttpError(404, 'product_not_found', 'Product not found.');
    const beforeRows = await loadImages(client, productId);
    const beforeOrder = beforeRows.map(image => image.id);
    const activeIds = beforeRows.map(image => image.id).sort();
    const requested = [...new Set(imageIds)].sort();
    if (activeIds.length !== requested.length || activeIds.some((id, index) => id !== requested[index])) {
      throw new HttpError(409, 'image_order_mismatch', 'Image order must include every active image exactly once.');
    }
    for (const [index, imageId] of imageIds.entries()) {
      await client.query(
        'UPDATE product_images SET sort_order = $3 WHERE id = $1 AND product_id = $2',
        [imageId, productId, index]
      );
    }
    const afterRows = await loadImages(client, productId);
    for (const image of afterRows) {
      const beforeSort = beforeRows.find(row => row.id === image.id)?.sort_order ?? null;
      if (beforeSort !== image.sort_order) {
        await recordImageHistory(client, {
          productId,
          imageId: image.id,
          action: 'REORDERED',
          before: { sortOrder: beforeSort },
          after: { sortOrder: image.sort_order },
          auth,
        });
      }
    }
    await recordCatalogEvent(client, {
      entityType: 'IMAGE',
      entityId: productId,
      productId,
      fieldName: 'imageOrder',
      before: beforeOrder,
      after: afterRows.map(image => image.id),
      changeSource: 'IMAGE_WORKBENCH',
      auth,
    });
    await writeAudit(client, {
      ...actor(auth),
      action: 'REORDER_PRODUCT_IMAGES',
      targetType: 'product',
      targetId: productId,
      details: { imageIds },
    });
    return afterRows.map(imageDto);
  });
}

export async function setPrimaryImage(
  pool: DbPool,
  auth: AuthContext,
  productId: string,
  imageId: string
): Promise<ImageDto[]> {
  assertPermission(auth, CATALOG_PERMISSIONS.mediaWrite, 'Changing the primary image requires media.write.');
  return withTransaction(pool, async client => {
    // Keep the parent-product lock first, matching every other image/SKU write.
    const product = await client.query('SELECT 1 FROM products WHERE id = $1 FOR UPDATE', [productId]);
    if (!product.rowCount) throw new HttpError(404, 'product_not_found', 'Product not found.');
    const image = await client.query<ImageRow>(
      'SELECT * FROM product_images WHERE id = $1 AND product_id = $2 AND removed_at IS NULL FOR UPDATE',
      [imageId, productId]
    );
    if (!image.rows[0]) throw new HttpError(404, 'image_not_found', 'Image not found.');
    const previous = await client.query<{ id: string }>(
      'SELECT id FROM product_images WHERE product_id = $1 AND removed_at IS NULL AND is_primary = true FOR UPDATE',
      [productId]
    );
    const previousId = previous.rows[0]?.id ?? null;
    if (previousId === imageId) return (await loadImages(client, productId)).map(imageDto);
    await client.query(
      'UPDATE product_images SET is_primary = (id = $2) WHERE product_id = $1 AND removed_at IS NULL',
      [productId, imageId]
    );
    if (previousId) {
      await recordImageHistory(client, {
        productId,
        imageId: previousId,
        action: 'PRIMARY_CHANGED',
        before: { primaryImageId: previousId },
        after: { primaryImageId: imageId },
        auth,
      });
    }
    await recordImageHistory(client, {
      productId,
      imageId,
      action: 'PRIMARY_CHANGED',
      before: { primaryImageId: previousId },
      after: { primaryImageId: imageId },
      auth,
    });
    await recordCatalogEvent(client, {
      entityType: 'IMAGE',
      entityId: imageId,
      productId,
      fieldName: 'primaryImageId',
      before: previousId,
      after: imageId,
      changeSource: 'IMAGE_WORKBENCH',
      auth,
    });
    await writeAudit(client, {
      ...actor(auth),
      action: 'SET_PRIMARY_PRODUCT_IMAGE',
      targetType: 'product_image',
      targetId: imageId,
      details: { productId, previousPrimaryImageId: previousId },
    });
    return (await loadImages(client, productId)).map(imageDto);
  });
}

export async function removeProductImage(
  pool: DbPool,
  auth: AuthContext,
  productId: string,
  imageId: string,
  reason = ''
): Promise<ImageDto[]> {
  assertPermission(auth, CATALOG_PERMISSIONS.mediaWrite, 'Removing images requires media.write.');
  return withTransaction(pool, async client => {
    const product = await client.query<{ published: boolean }>(
      'SELECT published FROM products WHERE id = $1 FOR UPDATE',
      [productId]
    );
    if (!product.rows[0]) throw new HttpError(404, 'product_not_found', 'Product not found.');
    const image = await client.query<ImageRow>(
      'SELECT * FROM product_images WHERE id = $1 AND product_id = $2 AND removed_at IS NULL FOR UPDATE',
      [imageId, productId]
    );
    if (!image.rows[0]) throw new HttpError(404, 'image_not_found', 'Image not found.');
    if (image.rows[0].is_primary) {
      throw new HttpError(409, 'primary_image_required', 'Set another image as primary before removing this one.');
    }
    const activeImages = await loadImages(client, productId);
    if (product.rows[0].published && activeImages.length <= 1) {
      throw new HttpError(409, 'last_image_required', 'Unpublish the product before removing its last image.');
    }
    const boundSkus = await queryRows<{ id: string; sku_code: string; sellable_status: string }>(
      client,
      `SELECT id, sku_code, sellable_status FROM product_skus
       WHERE product_id = $1 AND image_id = $2 ORDER BY sku_code`,
      [productId, imageId]
    );
    if (product.rows[0].published) {
      const missing = boundSkus.filter(sku => sku.sellable_status === 'active');
      if (missing.length > 0) {
        throw new HttpError(
          409,
          'publish_requires_sku_image',
          `The image is bound to active SKU(s) of a published product; rebind or discontinue them first: ${missing
            .map(sku => sku.sku_code)
            .join(', ')}.`,
          undefined,
          {
            missingSkuCodes: missing.map(sku => sku.sku_code),
            reasons: [
              {
                code: 'publish_requires_sku_image',
                message: 'Every active SKU needs an active bound image.',
                skuCodes: missing.map(sku => sku.sku_code),
              },
            ],
          }
        );
      }
    }
    await client.query(
      'UPDATE product_skus SET image_id = NULL, updated_at = now() WHERE product_id = $1 AND image_id = $2',
      [productId, imageId]
    );
    for (const sku of boundSkus) {
      await recordImageHistory(client, {
        productId,
        imageId,
        action: 'UNBOUND',
        before: { skuId: sku.id, skuCode: sku.sku_code },
        after: null,
        auth,
      });
      await recordCatalogEvent(client, {
        entityType: 'SKU',
        entityId: sku.id,
        productId,
        skuId: sku.id,
        fieldName: 'imageId',
        before: imageId,
        after: null,
        changeSource: 'IMAGE_WORKBENCH',
        auth,
      });
    }
    await client.query(
      `UPDATE product_images
       SET removed_at = now(), is_primary = false, removed_by_user_id = $2, removed_reason = $3
       WHERE id = $1`,
      [imageId, auth.user.id, reason.trim().slice(0, 500) || null]
    );
    const beforeSnapshot = {
      imageCategory: image.rows[0].image_category,
      isPrimary: image.rows[0].is_primary,
      originalFilename: image.rows[0].original_filename ?? null,
      boundSkuCodes: boundSkus.map(sku => sku.sku_code),
    };
    await recordImageHistory(client, {
      productId,
      imageId,
      action: 'REMOVED',
      before: beforeSnapshot,
      after: null,
      auth,
    });
    await recordCatalogEvent(client, {
      entityType: 'IMAGE',
      entityId: imageId,
      productId,
      fieldName: 'removed',
      before: beforeSnapshot,
      after: null,
      changeSource: 'IMAGE_WORKBENCH',
      auth,
    });
    await writeAudit(client, {
      ...actor(auth),
      action: 'REMOVE_PRODUCT_IMAGE',
      targetType: 'product_image',
      targetId: imageId,
      details: { productId, boundSkuCodes: boundSkus.map(sku => sku.sku_code), reason: reason || null },
    });
    return (await loadImages(client, productId)).map(imageDto);
  });
}

// --- Taxonomy ---------------------------------------------------------------

export interface SeriesDto {
  id: string;
  nameZh: string;
  nameEn: string;
  sortOrder: number;
  active: boolean;
  productCount: number;
  translations: Partial<Record<Locale, string>>;
}

export interface TagDto {
  id: string;
  nameZh: string;
  nameEn: string;
  tone: string;
  sortOrder: number;
  active: boolean;
  productCount: number;
  translations: Partial<Record<Locale, string>>;
}

interface SeriesRow {
  id: string;
  name_zh: string;
  name_en: string;
  sort_order: number;
  active: boolean;
  product_count: string;
}

interface TagRow {
  id: string;
  name_zh: string;
  name_en: string;
  tone: string;
  sort_order: number;
  active: boolean;
  product_count: string;
}

type TaxonomyTable = 'series_translations' | 'feature_tag_translations' | 'catalog_category_translations';
type TaxonomyKeyColumn = 'series_id' | 'tag_id' | 'category_key';

async function taxonomyTranslationMap(
  db: Queryable,
  table: TaxonomyTable,
  keyColumn: TaxonomyKeyColumn,
  keys: string[]
): Promise<Map<string, Partial<Record<Locale, string>>>> {
  const map = new Map<string, Partial<Record<Locale, string>>>();
  if (keys.length === 0) return map;
  const rows = await queryRows<{ key: string; locale: Locale; name: string }>(
    db,
    `SELECT ${keyColumn} AS key, locale, name FROM ${table} WHERE ${keyColumn} = ANY($1::text[])`,
    [[...new Set(keys)]]
  );
  for (const row of rows) {
    if (!(CATALOG_LOCALES as readonly string[]).includes(row.locale)) continue;
    const current = map.get(row.key) ?? {};
    current[row.locale] = row.name;
    map.set(row.key, current);
  }
  return map;
}

export async function listSeries(pool: DbPool): Promise<SeriesDto[]> {
  const rows = await queryRows<SeriesRow>(
    pool,
    `SELECT s.*, (SELECT count(*)::text FROM products p WHERE p.series_id = s.id) AS product_count
     FROM series_definitions s ORDER BY s.sort_order, s.id`
  );
  const translations = await taxonomyTranslationMap(pool, 'series_translations', 'series_id', rows.map(row => row.id));
  return rows.map(row => ({
    id: row.id,
    nameZh: row.name_zh,
    nameEn: row.name_en,
    sortOrder: row.sort_order,
    active: row.active,
    productCount: Number(row.product_count),
    translations: translations.get(row.id) ?? {},
  }));
}

export async function createSeries(
  pool: DbPool,
  auth: AuthContext,
  input: { nameZh: string; nameEn: string; sortOrder?: number }
): Promise<SeriesDto> {
  const id = `series_${randomUUID()}`;
  const nameZh = requiredText(input.nameZh, 'nameZh', 120);
  const nameEn = requiredText(input.nameEn, 'nameEn', 120);
  const sortOrder = optionalInteger(input.sortOrder, 'sortOrder', 0, 100_000) ?? 0;
  return withTransaction(pool, async client => {
    await client.query(
      'INSERT INTO series_definitions (id, name_zh, name_en, sort_order) VALUES ($1, $2, $3, $4)',
      [id, nameZh, nameEn, sortOrder]
    );
    await writeAudit(client, {
      ...actor(auth),
      action: 'CREATE_SERIES',
      targetType: 'series_definition',
      targetId: id,
      details: { nameZh, nameEn },
    });
    return {
      id,
      nameZh,
      nameEn,
      sortOrder,
      active: true,
      productCount: 0,
      translations: {},
    };
  });
}

export async function updateSeries(
  pool: DbPool,
  auth: AuthContext,
  seriesId: string,
  input: { nameZh?: string; nameEn?: string; sortOrder?: number; active?: boolean }
): Promise<SeriesDto> {
  return withTransaction(pool, async client => {
    const existing = await client.query(
      'SELECT 1 FROM series_definitions WHERE id = $1 FOR UPDATE',
      [seriesId]
    );
    if (!existing.rowCount) throw new HttpError(404, 'series_not_found', 'Series not found.');
    await client.query(
      `UPDATE series_definitions SET
        name_zh = COALESCE($2, name_zh),
        name_en = COALESCE($3, name_en),
        sort_order = COALESCE($4, sort_order),
        active = COALESCE($5, active),
        updated_at = now()
       WHERE id = $1`,
      [
        seriesId,
        input.nameZh === undefined ? null : requiredText(input.nameZh, 'nameZh', 120),
        input.nameEn === undefined ? null : requiredText(input.nameEn, 'nameEn', 120),
        optionalInteger(input.sortOrder, 'sortOrder', 0, 100_000) ?? null,
        input.active === undefined ? null : booleanValue(input.active, 'active'),
      ]
    );
    await writeAudit(client, {
      ...actor(auth),
      action: 'UPDATE_SERIES',
      targetType: 'series_definition',
      targetId: seriesId,
      details: { fields: Object.keys(input) },
    });
    const rows = await queryRows<SeriesRow>(
      client,
      `SELECT s.*, (SELECT count(*)::text FROM products p WHERE p.series_id = s.id) AS product_count
       FROM series_definitions s WHERE s.id = $1`,
      [seriesId]
    );
    const row = rows[0];
    const translations = await taxonomyTranslationMap(client, 'series_translations', 'series_id', [row.id]);
    return {
      id: row.id,
      nameZh: row.name_zh,
      nameEn: row.name_en,
      sortOrder: row.sort_order,
      active: row.active,
      productCount: Number(row.product_count),
      translations: translations.get(row.id) ?? {},
    };
  });
}

export async function listTags(pool: DbPool): Promise<TagDto[]> {
  const rows = await queryRows<TagRow>(
    pool,
    `SELECT t.*, (SELECT count(*)::text AS product_count FROM product_feature_tags pt WHERE pt.tag_id = t.id) AS product_count
     FROM feature_tags t ORDER BY t.sort_order, t.id`
  );
  const translations = await taxonomyTranslationMap(pool, 'feature_tag_translations', 'tag_id', rows.map(row => row.id));
  return rows.map(row => ({
    id: row.id,
    nameZh: row.name_zh,
    nameEn: row.name_en,
    tone: row.tone,
    sortOrder: row.sort_order,
    active: row.active,
    productCount: Number(row.product_count),
    translations: translations.get(row.id) ?? {},
  }));
}

export async function createTag(
  pool: DbPool,
  auth: AuthContext,
  input: { code: string; nameZh: string; nameEn: string; tone?: string; sortOrder?: number }
): Promise<TagDto> {
  const code = requiredText(input.code, 'code', 40).toUpperCase();
  if (!TAG_CODE.test(code)) {
    throw new HttpError(400, 'invalid_tag_code', 'Tag code must be uppercase letters, digits or underscores.');
  }
  const tone = input.tone ?? 'orange';
  if (!TONES.includes(tone)) throw new HttpError(400, 'invalid_tone', 'Unknown tag tone.');
  const nameZh = requiredText(input.nameZh, 'nameZh', 120);
  const nameEn = requiredText(input.nameEn, 'nameEn', 120);
  const sortOrder = optionalInteger(input.sortOrder, 'sortOrder', 0, 100_000) ?? 0;
  return withTransaction(pool, async client => {
    const duplicate = await client.query('SELECT 1 FROM feature_tags WHERE id = $1', [code]);
    if (duplicate.rowCount) throw new HttpError(409, 'duplicate_tag_code', `Tag ${code} already exists.`);
    await client.query(
      'INSERT INTO feature_tags (id, name_zh, name_en, tone, sort_order) VALUES ($1, $2, $3, $4, $5)',
      [code, nameZh, nameEn, tone, sortOrder]
    );
    await writeAudit(client, {
      ...actor(auth),
      action: 'CREATE_FEATURE_TAG',
      targetType: 'feature_tag',
      targetId: code,
      details: { nameZh, nameEn },
    });
    return { id: code, nameZh, nameEn, tone, sortOrder, active: true, productCount: 0, translations: {} };
  });
}

export async function updateTag(
  pool: DbPool,
  auth: AuthContext,
  tagId: string,
  input: { nameZh?: string; nameEn?: string; tone?: string; sortOrder?: number; active?: boolean }
): Promise<TagDto> {
  if (input.tone !== undefined && !TONES.includes(input.tone)) {
    throw new HttpError(400, 'invalid_tone', 'Unknown tag tone.');
  }
  return withTransaction(pool, async client => {
    const existing = await client.query('SELECT 1 FROM feature_tags WHERE id = $1 FOR UPDATE', [tagId]);
    if (!existing.rowCount) throw new HttpError(404, 'tag_not_found', 'Feature tag not found.');
    await client.query(
      `UPDATE feature_tags SET
        name_zh = COALESCE($2, name_zh),
        name_en = COALESCE($3, name_en),
        tone = COALESCE($4, tone),
        sort_order = COALESCE($5, sort_order),
        active = COALESCE($6, active),
        updated_at = now()
       WHERE id = $1`,
      [
        tagId,
        input.nameZh === undefined ? null : requiredText(input.nameZh, 'nameZh', 120),
        input.nameEn === undefined ? null : requiredText(input.nameEn, 'nameEn', 120),
        input.tone ?? null,
        optionalInteger(input.sortOrder, 'sortOrder', 0, 100_000) ?? null,
        input.active === undefined ? null : booleanValue(input.active, 'active'),
      ]
    );
    await writeAudit(client, {
      ...actor(auth),
      action: 'UPDATE_FEATURE_TAG',
      targetType: 'feature_tag',
      targetId: tagId,
      details: { fields: Object.keys(input) },
    });
    const rows = await queryRows<TagRow>(
      client,
      `SELECT t.*, (SELECT count(*)::text FROM product_feature_tags pt WHERE pt.tag_id = t.id) AS product_count
       FROM feature_tags t WHERE t.id = $1`,
      [tagId]
    );
    const row = rows[0];
    const translations = await taxonomyTranslationMap(client, 'feature_tag_translations', 'tag_id', [row.id]);
    return {
      id: row.id,
      nameZh: row.name_zh,
      nameEn: row.name_en,
      tone: row.tone,
      sortOrder: row.sort_order,
      active: row.active,
      productCount: Number(row.product_count),
      translations: translations.get(row.id) ?? {},
    };
  });
}

// --- Customer catalogue -----------------------------------------------------

export interface CustomerCatalogQuery {
  productId?: string;
  brandId?: string;
  seriesId?: string;
  tagId?: string;
  category?: string;
  search?: string;
}

interface CustomerProductRow extends ProductRow {
  active_series: string | null;
  tags: string[];
  images: ImageRow[];
  skus: (SkuRow & { available: number; frozen: boolean })[];
}

function customerCompany(auth: AuthContext) {
  if (auth.user.type !== 'customer' || !auth.user.companyId) {
    throw new HttpError(403, 'forbidden', 'A customer company is required.');
  }
  return auth.user.companyId;
}

export async function listCustomerProducts(
  pool: DbPool,
  auth: AuthContext,
  query: CustomerCatalogQuery
): Promise<CustomerProductDto[]> {
  return listCompanyCatalogue(pool, customerCompany(auth), query);
}

// Shared customer projection, NOT an authentication context. The preview
// router authorizes the actor and the active company before calling this.
async function listCompanyCatalogue(
  pool: Queryable, companyId: string, query: CustomerCatalogQuery
): Promise<CustomerProductDto[]> {
  const values: unknown[] = [companyId];
  const filters = [visibleProduct];
  let index = 2;
  if (query.productId) {
    filters.push(`p.id = $${index++}`);
    values.push(query.productId);
  }
  if (query.brandId) {
    filters.push(`p.brand_id = $${index++}`);
    values.push(query.brandId);
  }
  if (query.seriesId) {
    filters.push(`p.series_id = $${index++} AND EXISTS (SELECT 1 FROM series_definitions sd WHERE sd.id = p.series_id AND sd.active)`);
    values.push(query.seriesId);
  }
  if (query.tagId) {
    filters.push(
      `EXISTS (SELECT 1 FROM product_feature_tags pt JOIN feature_tags t ON t.id = pt.tag_id AND t.active WHERE pt.product_id = p.id AND pt.tag_id = $${index++})`
    );
    values.push(query.tagId);
  }
  if (query.category) {
    filters.push(`p.category = $${index++}`);
    values.push(query.category);
  }
  if (query.search) {
    filters.push(
      `(p.product_code ILIKE $${index} OR p.title ILIKE $${index} OR p.title_en ILIKE $${index})`
    );
    values.push(`%${query.search}%`);
    index++;
  }

  // Keep grants, publication, stock, freeze state and image metadata in one
  // PG snapshot. Only public catalogue fields are exposed to the client.
  const rows = await queryRows<CustomerProductRow>(
    pool,
    `WITH scoped AS (
       ${PRODUCT_SELECT} WHERE ${filters.join(' AND ')}
     )
     SELECT p.*, sd.id AS active_series,
       ARRAY(SELECT t.id FROM product_feature_tags pt
             JOIN feature_tags t ON t.id = pt.tag_id AND t.active
             WHERE pt.product_id = p.id ORDER BY t.id) AS tags,
       COALESCE((SELECT json_agg(i ORDER BY i.sort_order, i.created_at, i.id)
                 FROM product_images i WHERE i.product_id = p.id AND i.removed_at IS NULL), '[]') AS images,
       (SELECT json_agg(sku ORDER BY sku.sort_order, sku.created_at, sku.id) FROM (
         SELECT s.*,
           EXISTS (SELECT 1 FROM inventory_sku_freezes f
                   WHERE f.sku_id = s.id AND f.status = 'ACTIVE') AS frozen,
           CASE WHEN EXISTS (SELECT 1 FROM inventory_sku_freezes f
                             WHERE f.sku_id = s.id AND f.status = 'ACTIVE') THEN 0
                ELSE GREATEST(COALESCE((
                  SELECT SUM(b.on_hand - b.reserved - b.unsellable)
                  FROM inventory_balances b WHERE b.sku_id = s.id
                ), 0), 0)
           END AS available
         FROM product_skus s WHERE s.product_id = p.id AND s.sellable_status = 'active'
       ) sku) AS skus
     FROM scoped p
     LEFT JOIN series_definitions sd ON sd.id = p.series_id AND sd.active
     ORDER BY p.created_at DESC, p.id`,
    values
  );

  // P15: one engine pass over every visible SKU in this response. Prices use
  // the customer's tier and active promotions at the database instant; a
  // policy blocked by a floor falls back to the base price (blockedPolicy).
  const allSkuIds = rows.flatMap(row => row.skus.map(sku => sku.id));
  const quoteResult = await computeCompanyQuotes(pool, companyId, allSkuIds);
  const quoteBySku = new Map(quoteResult.quotes.map(entry => [entry.skuId, entry.quote]));
  const appliedPromotionIds = quoteResult.quotes
    .map(entry => entry.quote.promotion?.id)
    .filter((id): id is string => Boolean(id));
  const promotionInfo = await loadPromotionDisplayInfo(pool, appliedPromotionIds);

  const result: CustomerProductDto[] = [];
  for (const row of rows) {
    const translations = await loadProductTranslations(pool, row.id);
    const skuTranslations = await loadSkuTranslations(pool, row.id);
    const skuExtras = new Map<string, SkuExtras>();
    for (const sku of row.skus) {
      skuExtras.set(sku.id, {
        translations: skuTranslations.get(sku.id) ?? {},
        packaging: null,
        effectivePackaging: emptyPackagingDefaults(),
      });
    }
    const { packaging: _internalPackaging, ...publicProduct } = productDto(
      row,
      row.skus,
      row.images,
      row.tags,
      {
        translations,
        packaging: emptyPackagingDefaults(),
        skuExtras,
        customer: true,
      }
    );
    result.push({
      ...publicProduct,
      seriesId: row.active_series,
      skus: row.skus.map(sku => {
        const {
          packaging: _p,
          effectivePackaging: _e,
          floorPriceCents: _floor,
          ...publicSku
        } = skuDto(sku, skuExtras.get(sku.id));
        const quote = quoteBySku.get(sku.id);
        return {
          ...publicSku,
          available: sku.available,
          frozen: sku.frozen,
          pricing: buildCustomerSkuPricing(quote!, promotionInfo),
        };
      }),
    });
  }
  return result;
}

export async function getCustomerProduct(
  pool: DbPool,
  auth: AuthContext,
  productId: string
): Promise<CustomerProductDto> {
  const products = await listCustomerProducts(pool, auth, { productId });
  if (!products[0]) throw new HttpError(404, 'product_not_found', 'Product not found.');
  return products[0];
}

// Global taxonomy counts include drafts and other companies' brands. Derive
// the customer filters solely from products visible to the requested tenant.
async function companySeries(db: Queryable, companyId: string): Promise<SeriesDto[]> {
  const rows = await queryRows<SeriesRow>(db,
    `SELECT sd.*, count(*)::text AS product_count
     FROM series_definitions sd JOIN products p ON p.series_id = sd.id
     WHERE sd.active AND ${visibleProduct}
     GROUP BY sd.id ORDER BY sd.sort_order, sd.id`, [companyId]);
  const translations = await taxonomyTranslationMap(db, 'series_translations', 'series_id', rows.map(row => row.id));
  return rows.map(row => ({
    id: row.id, nameZh: row.name_zh, nameEn: row.name_en,
    sortOrder: row.sort_order, active: row.active, productCount: Number(row.product_count),
    translations: translations.get(row.id) ?? {},
  }));
}

async function companyTags(db: Queryable, companyId: string): Promise<TagDto[]> {
  const rows = await queryRows<TagRow>(db,
    `SELECT t.*, count(*)::text AS product_count
     FROM feature_tags t JOIN product_feature_tags pt ON pt.tag_id = t.id
     JOIN products p ON p.id = pt.product_id
     WHERE t.active AND ${visibleProduct}
     GROUP BY t.id ORDER BY t.sort_order, t.id`, [companyId]);
  const translations = await taxonomyTranslationMap(db, 'feature_tag_translations', 'tag_id', rows.map(row => row.id));
  return rows.map(row => ({
    id: row.id, nameZh: row.name_zh, nameEn: row.name_en, tone: row.tone,
    sortOrder: row.sort_order, active: row.active, productCount: Number(row.product_count),
    translations: translations.get(row.id) ?? {},
  }));
}

export function listCustomerSeries(pool: DbPool, auth: AuthContext) {
  return companySeries(pool, customerCompany(auth));
}

export function listCustomerTags(pool: DbPool, auth: AuthContext) {
  return companyTags(pool, customerCompany(auth));
}

export async function listBrands(pool: DbPool) {
  const rows = await queryRows<{ id: string; code: string; name: string; name_en: string | null; active: boolean }>(
    pool,
    'SELECT id, code, name, name_en, active FROM brands ORDER BY code'
  );
  return rows.map(row => ({
    id: row.id,
    code: row.code,
    name: row.name,
    nameEn: row.name_en ?? row.name,
    active: row.active,
  }));
}

export async function listCustomerBrands(pool: DbPool, auth: AuthContext) {
  return listCompanyCatalogueBrands(pool, customerCompany(auth));
}

async function listCompanyCatalogueBrands(pool: Queryable, companyId: string) {
  const rows = await queryRows<{ id: string; code: string; name: string; name_en: string | null }>(
    pool,
    `SELECT b.id, b.code, b.name, b.name_en
     FROM brands b JOIN brand_grants g ON g.brand_id = b.id
     JOIN customer_companies c ON c.id = g.company_id AND c.status = 'active'
     WHERE g.company_id = $1 AND b.active = true ORDER BY b.code`,
    [companyId]
  );
  return rows.map(row => ({ id: row.id, code: row.code, name: row.name, nameEn: row.name_en ?? row.name }));
}

// --- Read-only internal catalogue preview -----------------------------------
// P02 uses the existing cross-company confirmer-management grant plus the
// explicit administrator role boundary. P10 will migrate to a dedicated grant.
function requireCataloguePreview(auth: AuthContext) {
  if (auth.user.type !== 'internal' ||
      !auth.user.roles.some(role => role === 'admin' || role === 'business_admin') ||
      !auth.user.permissions.includes('orders.manage_confirmers')) {
    throw new HttpError(403, 'forbidden', 'Catalogue preview is not available for this account.');
  }
}

export async function listCataloguePreviewCompanies(pool: DbPool, auth: AuthContext) {
  requireCataloguePreview(auth);
  const rows = await queryRows<{ id: string; customer_code: string; short_name: string }>(pool,
    `SELECT id, customer_code, short_name FROM customer_companies
     WHERE status = 'active' ORDER BY customer_code`);
  return rows.map(row => ({ id: row.id, code: row.customer_code, name: row.short_name }));
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function getCataloguePreview(pool: DbPool, auth: AuthContext, companyId: string) {
  requireCataloguePreview(auth);
  if (!uuid.test(companyId)) {
    throw new HttpError(404, 'company_not_found', 'Active customer company not found.');
  }
  // A concurrent brand revocation cannot mix old products with new filters.
  return withTransaction(pool, async client => {
    await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
    const active = await queryRows(client,
      `SELECT id FROM customer_companies WHERE id = $1 AND status = 'active'`, [companyId]);
    if (!active.length) throw new HttpError(404, 'company_not_found', 'Active customer company not found.');
    const products = await listCompanyCatalogue(client, companyId, {});
    const brands = await listCompanyCatalogueBrands(client, companyId);
    const series = await companySeries(client, companyId);
    const tags = await companyTags(client, companyId);
    const tier = await getCustomerTierProgress(client, companyId);
    return { products, brands, series, tags, tier };
  });
}

/** Internal read-only tier preview for the catalogue preview screen. */
export async function getCataloguePreviewTier(pool: DbPool, auth: AuthContext, companyId: string) {
  requireCataloguePreview(auth);
  if (!uuid.test(companyId)) {
    throw new HttpError(404, 'company_not_found', 'Active customer company not found.');
  }
  const active = await pool.query(
    `SELECT 1 FROM customer_companies WHERE id = $1 AND status = 'active'`,
    [companyId]
  );
  if (!active.rowCount) throw new HttpError(404, 'company_not_found', 'Active customer company not found.');
  return getCustomerTierProgress(pool, companyId);
}

/** P13 customer self tier progress (`GET /api/catalog/tier` alias). */
export async function getCustomerTier(pool: DbPool, auth: AuthContext) {
  return getCustomerTierProgress(pool, customerCompany(auth));
}

// --- Media access -----------------------------------------------------------

export interface MediaAccessResult {
  productId: string;
  storageKey: string;
  mimeType: string;
  removed: boolean;
}

export async function getMediaForAuth(
  pool: DbPool,
  auth: AuthContext,
  imageId: string,
  previewCompanyId?: unknown
): Promise<MediaAccessResult> {
  let companyId: string | undefined;
  if (previewCompanyId !== undefined) {
    requireCataloguePreview(auth);
    if (typeof previewCompanyId !== 'string' || !uuid.test(previewCompanyId)) {
      throw new HttpError(404, 'image_not_found', 'Image not found.');
    }
    companyId = previewCompanyId;
  } else if (auth.user.type === 'customer') {
    companyId = customerCompany(auth);
  } else if (!auth.user.permissions.includes('catalog.read')) {
    throw new HttpError(403, 'forbidden', 'Catalogue access is required.');
  }

  if (!uuid.test(imageId)) throw new HttpError(404, 'image_not_found', 'Image not found.');
  const rows = await queryRows<Pick<ImageRow, 'product_id' | 'storage_key' | 'mime_type' | 'removed_at'>>(
    pool,
    `SELECT i.product_id, i.storage_key, i.mime_type, i.removed_at
     FROM product_images i JOIN products p ON p.id = i.product_id
     WHERE i.removed_at IS NULL AND ${companyId ? `i.id = $2 AND ${visibleProduct}` : 'i.id = $1'}`,
    companyId ? [companyId, imageId] : [imageId]
  );
  const image = rows[0];
  if (!image) throw new HttpError(404, 'image_not_found', 'Image not found.');

  return {
    productId: image.product_id,
    storageKey: image.storage_key,
    mimeType: image.mime_type,
    removed: Boolean(image.removed_at),
  };
}

// --- V1 translations endpoints (P03) ----------------------------------------

async function requireProductForUpdate(client: PoolClient, productId: string): Promise<void> {
  const rows = await client.query('SELECT 1 FROM products WHERE id = $1 FOR UPDATE', [productId]);
  if (!rows.rowCount) throw new HttpError(404, 'product_not_found', 'Product not found.');
}

export async function setProductTranslations(
  pool: DbPool,
  auth: AuthContext,
  productId: string,
  body: unknown
): Promise<{ translations: ProductTranslationsDto }> {
  assertPermission(auth, CATALOG_PERMISSIONS.write, 'Editing translations requires catalog.write.');
  const payload = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const source = payload.translations !== undefined ? payload.translations : payload;
  const parsed = parseProductTranslations(source);
  if (Object.keys(parsed).length === 0) {
    throw new HttpError(400, 'invalid_translation', 'Provide at least one locale translation.');
  }
  return withTransaction(pool, async client => {
    await requireProductForUpdate(client, productId);
    await applyProductTranslations(client, auth, productId, parsed);
    await writeAudit(client, {
      ...actor(auth),
      action: 'UPDATE_PRODUCT_TRANSLATIONS',
      targetType: 'product',
      targetId: productId,
      details: { locales: Object.keys(parsed) },
    });
    return { translations: await loadProductTranslations(client, productId) };
  });
}

export async function deleteProductTranslation(
  pool: DbPool,
  auth: AuthContext,
  productId: string,
  rawLocale: string
): Promise<{ translations: ProductTranslationsDto }> {
  assertPermission(auth, CATALOG_PERMISSIONS.write, 'Editing translations requires catalog.write.');
  const locale = normalizeLocale(rawLocale);
  return withTransaction(pool, async client => {
    await requireProductForUpdate(client, productId);
    const deleted = await client.query(
      'DELETE FROM product_translations WHERE product_id = $1 AND locale = $2 RETURNING title',
      [productId, locale]
    );
    if (!deleted.rowCount) {
      throw new HttpError(404, 'translation_not_found', `No ${locale} translation exists for this product.`);
    }
    await writeAudit(client, {
      ...actor(auth),
      action: 'DELETE_PRODUCT_TRANSLATION',
      targetType: 'product',
      targetId: productId,
      details: { locale },
    });
    return { translations: await loadProductTranslations(client, productId) };
  });
}

export async function setSkuTranslations(
  pool: DbPool,
  auth: AuthContext,
  skuId: string,
  body: unknown
): Promise<{ translations: SkuTranslationsDto }> {
  assertPermission(auth, CATALOG_PERMISSIONS.write, 'Editing translations requires catalog.write.');
  const payload = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const source = payload.translations !== undefined ? payload.translations : payload;
  const parsed = parseSkuTranslations(source);
  if (Object.keys(parsed).length === 0) {
    throw new HttpError(400, 'invalid_translation', 'Provide at least one locale translation.');
  }
  return withTransaction(pool, async client => {
    const pointer = await client.query<{ product_id: string }>(
      'SELECT product_id FROM product_skus WHERE id = $1',
      [skuId]
    );
    if (!pointer.rows[0]) throw new HttpError(404, 'sku_not_found', 'SKU not found.');
    await requireProductForUpdate(client, pointer.rows[0].product_id);
    await client.query('SELECT 1 FROM product_skus WHERE id = $1 FOR UPDATE', [skuId]);
    await applySkuTranslations(client, auth, pointer.rows[0].product_id, skuId, parsed);
    await writeAudit(client, {
      ...actor(auth),
      action: 'UPDATE_SKU_TRANSLATIONS',
      targetType: 'product_sku',
      targetId: skuId,
      details: { locales: Object.keys(parsed) },
    });
    return { translations: (await skuExtrasFor(client, pointer.rows[0].product_id, (await client.query<SkuRow>('SELECT * FROM product_skus WHERE id = $1', [skuId])).rows[0]!)).translations };
  });
}

export async function deleteSkuTranslation(
  pool: DbPool,
  auth: AuthContext,
  skuId: string,
  rawLocale: string
): Promise<{ translations: SkuTranslationsDto }> {
  assertPermission(auth, CATALOG_PERMISSIONS.write, 'Editing translations requires catalog.write.');
  const locale = normalizeLocale(rawLocale);
  return withTransaction(pool, async client => {
    const pointer = await client.query<{ product_id: string }>(
      'SELECT product_id FROM product_skus WHERE id = $1',
      [skuId]
    );
    if (!pointer.rows[0]) throw new HttpError(404, 'sku_not_found', 'SKU not found.');
    await requireProductForUpdate(client, pointer.rows[0].product_id);
    const deleted = await client.query(
      'DELETE FROM sku_translations WHERE sku_id = $1 AND locale = $2 RETURNING color_name',
      [skuId, locale]
    );
    if (!deleted.rowCount) {
      throw new HttpError(404, 'translation_not_found', `No ${locale} translation exists for this SKU.`);
    }
    await writeAudit(client, {
      ...actor(auth),
      action: 'DELETE_SKU_TRANSLATION',
      targetType: 'product_sku',
      targetId: skuId,
      details: { locale },
    });
    const row = await client.query<SkuRow>('SELECT * FROM product_skus WHERE id = $1', [skuId]);
    return { translations: (await skuExtrasFor(client, pointer.rows[0].product_id, row.rows[0]!)).translations };
  });
}

function parseTaxonomyTranslations(
  body: unknown,
  label: string
): Partial<Record<Locale, string | null>> {
  const payload = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const source = payload.translations !== undefined ? payload.translations : payload;
  if (!source || typeof source !== 'object' || Array.isArray(source)) {
    throw new HttpError(400, 'invalid_translation', 'translations must be an object keyed by locale.');
  }
  const result: Partial<Record<Locale, string | null>> = {};
  for (const [rawLocale, rawEntry] of Object.entries(source as Record<string, unknown>)) {
    const locale = normalizeLocale(rawLocale);
    if (rawEntry === null) {
      result[locale] = null;
      continue;
    }
    if (typeof rawEntry !== 'string' || !rawEntry.trim()) {
      throw new HttpError(400, 'invalid_translation', `${label} translation for ${locale} must be non-empty text or null.`);
    }
    if (rawEntry.trim().length > 120) {
      throw new HttpError(400, 'invalid_translation', `${label} translation for ${locale} is too long.`);
    }
    result[locale] = rawEntry.trim();
  }
  if (Object.keys(result).length === 0) {
    throw new HttpError(400, 'invalid_translation', 'Provide at least one locale translation.');
  }
  return result;
}

async function applyTaxonomyTranslations(
  client: PoolClient,
  auth: AuthContext,
  table: TaxonomyTable,
  keyColumn: TaxonomyKeyColumn,
  key: string,
  parsed: Partial<Record<Locale, string | null>>,
  action: string,
  targetType: string
): Promise<Partial<Record<Locale, string>>> {
  for (const locale of CATALOG_LOCALES) {
    if (!(locale in parsed)) continue;
    const entry = parsed[locale];
    if (entry === null || entry === undefined) {
      await client.query(`DELETE FROM ${table} WHERE ${keyColumn} = $1 AND locale = $2`, [key, locale]);
    } else {
      await client.query(
        `INSERT INTO ${table} (${keyColumn}, locale, name)
         VALUES ($1, $2, $3)
         ON CONFLICT (${keyColumn}, locale) DO UPDATE SET name = EXCLUDED.name, updated_at = now()`,
        [key, locale, entry]
      );
    }
  }
  const map = await taxonomyTranslationMap(client, table, keyColumn, [key]);
  await writeAudit(client, {
    ...actor(auth),
    action,
    targetType,
    targetId: key,
    details: { locales: Object.keys(parsed) },
  });
  return map.get(key) ?? {};
}

async function requireTaxonomyKey(
  client: PoolClient,
  table: 'series_definitions' | 'feature_tags' | 'products',
  key: string
): Promise<void> {
  if (table === 'products') {
    const rows = await client.query('SELECT 1 FROM products WHERE category = $1 LIMIT 1', [key]);
    if (!rows.rowCount) throw new HttpError(404, 'category_not_found', 'Category not found.');
    return;
  }
  const rows = await client.query(`SELECT 1 FROM ${table} WHERE id = $1`, [key]);
  if (!rows.rowCount) {
    throw new HttpError(404, table === 'series_definitions' ? 'series_not_found' : 'tag_not_found', 'Taxonomy entry not found.');
  }
}

export async function setSeriesTranslations(pool: DbPool, auth: AuthContext, seriesId: string, body: unknown) {
  assertPermission(auth, CATALOG_PERMISSIONS.write, 'Editing translations requires catalog.write.');
  const parsed = parseTaxonomyTranslations(body, 'Series');
  return withTransaction(pool, async client => {
    await requireTaxonomyKey(client, 'series_definitions', seriesId);
    const translations = await applyTaxonomyTranslations(
      client,
      auth,
      'series_translations',
      'series_id',
      seriesId,
      parsed,
      'UPDATE_SERIES_TRANSLATIONS',
      'series_definition'
    );
    return { translations };
  });
}

export async function deleteSeriesTranslation(pool: DbPool, auth: AuthContext, seriesId: string, rawLocale: string) {
  assertPermission(auth, CATALOG_PERMISSIONS.write, 'Editing translations requires catalog.write.');
  const locale = normalizeLocale(rawLocale);
  return withTransaction(pool, async client => {
    await requireTaxonomyKey(client, 'series_definitions', seriesId);
    const deleted = await client.query(
      'DELETE FROM series_translations WHERE series_id = $1 AND locale = $2 RETURNING name',
      [seriesId, locale]
    );
    if (!deleted.rowCount) throw new HttpError(404, 'translation_not_found', 'Translation not found.');
    await writeAudit(client, { ...actor(auth), action: 'DELETE_SERIES_TRANSLATION', targetType: 'series_definition', targetId: seriesId, details: { locale } });
    const map = await taxonomyTranslationMap(client, 'series_translations', 'series_id', [seriesId]);
    return { translations: map.get(seriesId) ?? {} };
  });
}

export async function setTagTranslations(pool: DbPool, auth: AuthContext, tagId: string, body: unknown) {
  assertPermission(auth, CATALOG_PERMISSIONS.write, 'Editing translations requires catalog.write.');
  const parsed = parseTaxonomyTranslations(body, 'Tag');
  return withTransaction(pool, async client => {
    await requireTaxonomyKey(client, 'feature_tags', tagId);
    const translations = await applyTaxonomyTranslations(
      client,
      auth,
      'feature_tag_translations',
      'tag_id',
      tagId,
      parsed,
      'UPDATE_TAG_TRANSLATIONS',
      'feature_tag'
    );
    return { translations };
  });
}

export async function deleteTagTranslation(pool: DbPool, auth: AuthContext, tagId: string, rawLocale: string) {
  assertPermission(auth, CATALOG_PERMISSIONS.write, 'Editing translations requires catalog.write.');
  const locale = normalizeLocale(rawLocale);
  return withTransaction(pool, async client => {
    await requireTaxonomyKey(client, 'feature_tags', tagId);
    const deleted = await client.query(
      'DELETE FROM feature_tag_translations WHERE tag_id = $1 AND locale = $2 RETURNING name',
      [tagId, locale]
    );
    if (!deleted.rowCount) throw new HttpError(404, 'translation_not_found', 'Translation not found.');
    await writeAudit(client, { ...actor(auth), action: 'DELETE_TAG_TRANSLATION', targetType: 'feature_tag', targetId: tagId, details: { locale } });
    const map = await taxonomyTranslationMap(client, 'feature_tag_translations', 'tag_id', [tagId]);
    return { translations: map.get(tagId) ?? {} };
  });
}

export async function setCategoryTranslations(pool: DbPool, auth: AuthContext, categoryKey: string, body: unknown) {
  assertPermission(auth, CATALOG_PERMISSIONS.write, 'Editing translations requires catalog.write.');
  const key = requiredText(categoryKey, 'categoryKey', 120);
  const parsed = parseTaxonomyTranslations(body, 'Category');
  return withTransaction(pool, async client => {
    await requireTaxonomyKey(client, 'products', key);
    const translations = await applyTaxonomyTranslations(
      client,
      auth,
      'catalog_category_translations',
      'category_key',
      key,
      parsed,
      'UPDATE_CATEGORY_TRANSLATIONS',
      'catalog_category'
    );
    return { translations };
  });
}

export async function deleteCategoryTranslation(pool: DbPool, auth: AuthContext, categoryKey: string, rawLocale: string) {
  assertPermission(auth, CATALOG_PERMISSIONS.write, 'Editing translations requires catalog.write.');
  const key = requiredText(categoryKey, 'categoryKey', 120);
  const locale = normalizeLocale(rawLocale);
  return withTransaction(pool, async client => {
    await requireTaxonomyKey(client, 'products', key);
    const deleted = await client.query(
      'DELETE FROM catalog_category_translations WHERE category_key = $1 AND locale = $2 RETURNING name',
      [key, locale]
    );
    if (!deleted.rowCount) throw new HttpError(404, 'translation_not_found', 'Translation not found.');
    await writeAudit(client, { ...actor(auth), action: 'DELETE_CATEGORY_TRANSLATION', targetType: 'catalog_category', targetId: key, details: { locale } });
    const map = await taxonomyTranslationMap(client, 'catalog_category_translations', 'category_key', [key]);
    return { translations: map.get(key) ?? {} };
  });
}

export interface CategoryDto {
  key: string;
  productCount: number;
  translations: Partial<Record<Locale, string>>;
}

export async function listCategories(pool: DbPool): Promise<CategoryDto[]> {
  const rows = await queryRows<{ key: string; product_count: string }>(
    pool,
    'SELECT category AS key, count(*)::text AS product_count FROM products GROUP BY category ORDER BY category'
  );
  const translations = await taxonomyTranslationMap(
    pool,
    'catalog_category_translations',
    'category_key',
    rows.map(row => row.key)
  );
  return rows.map(row => ({
    key: row.key,
    productCount: Number(row.product_count),
    translations: translations.get(row.key) ?? {},
  }));
}

// --- Effective packaging read endpoints (P03) -------------------------------

export async function listEffectivePackagingForProduct(pool: DbPool, productId: string) {
  await getProductRow(pool, productId);
  const skus = await loadSkus(pool, productId);
  const packaging = await loadPackagingForProduct(pool, productId);
  return {
    packaging: packaging.defaults,
    skus: skus.map(sku => ({
      skuId: sku.id,
      skuCode: sku.sku_code,
      packaging: packaging.overrides.get(sku.id) ?? null,
      effectivePackaging: mergedEffectivePackaging(
        packaging.defaultsValues,
        packaging.overrideValues.get(sku.id)
      ),
    })),
  };
}

export async function getEffectivePackagingForSku(pool: DbPool, skuId: string) {
  const rows = await queryRows<{ id: string; product_id: string; sku_code: string }>(
    pool,
    'SELECT id, product_id, sku_code FROM product_skus WHERE id = $1',
    [skuId]
  );
  if (!rows[0]) throw new HttpError(404, 'sku_not_found', 'SKU not found.');
  const packaging = await loadPackagingForProduct(pool, rows[0].product_id);
  return {
    skuId: rows[0].id,
    skuCode: rows[0].sku_code,
    packaging: packaging.overrides.get(rows[0].id) ?? null,
    effectivePackaging: mergedEffectivePackaging(
      packaging.defaultsValues,
      packaging.overrideValues.get(rows[0].id)
    ),
  };
}

export { listProductHistory, listImageHistory } from './history.js';
