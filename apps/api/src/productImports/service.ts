import { createHash, randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { DbPool } from '../db/pool.js';
import { withTransaction } from '../db/transaction.js';
import { writeAudit } from '../audit/audit.js';
import { HttpError } from '../http/errors.js';
import type { AuthContext } from '../auth/types.js';
import { assertPermission, CATALOG_PERMISSIONS } from '../catalog/permissions.js';
import {
  recordCatalogEvent,
  recordFieldChanges,
} from '../catalog/history.js';
import {
  inspectPublishRequirements,
  loadProductTranslations,
  parseProductTranslations,
  type ProductTranslationsDto,
  type SkuTranslationsDto,
} from '../catalog/service.js';

/**
 * P05 product import: CSV/XLSX rows are parsed by the browser and submitted as
 * JSON sheets. The server validates every cell, computes a per-row diff against
 * the current database state, stores an immutable preview batch, and applies a
 * clean batch atomically on commit. Preview is bound to the actor and payload
 * digest through the idempotency key; commit re-checks permissions, preview
 * expiry, current data (staleness), publish conditions and idempotency.
 */

export const IMPORT_TEMPLATE_VERSION = 'v1';
export const CLEAR_TOKEN = '__CLEAR__';
export const IMPORT_PREVIEW_TTL_MINUTES = 30;
export const MAX_IMPORT_ROWS = 2_000;

const MAX_UNIT_PRICE_CENTS = 100_000_000;
const SHEET_ORDER = ['Products', 'SKUs', 'Packaging', 'Instructions'] as const;
type SheetName = (typeof SHEET_ORDER)[number];
const SHEET_BY_CANONICAL: Record<string, SheetName> = {
  products: 'Products',
  skus: 'SKUs',
  packaging: 'Packaging',
  instructions: 'Instructions',
};

export type ImportFormat = 'CSV' | 'XLSX';
export type ImportMode = 'UPSERT' | 'CREATE' | 'UPDATE';
type EntityType = 'PRODUCT' | 'SKU' | 'PACKAGING' | 'SKU_PACKAGING' | 'INSTRUCTION';
type RowAction = 'CREATE' | 'UPDATE' | 'NO_CHANGE' | 'ERROR' | 'SKIP';
type Operation = 'CREATE' | 'UPDATE' | 'SKIP';

export interface PreviewProductImportInput {
  sourceName?: unknown;
  format?: unknown;
  mode?: unknown;
  sheets?: unknown;
  idempotencyKey: string;
}

export interface ProductImportRowDto {
  rowNumber: number;
  sheetName: SheetName;
  entityType: EntityType;
  operation: Operation;
  action: RowAction;
  productCode: string | null;
  skuCode: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  rawData: Record<string, unknown>;
  normalizedData: Record<string, unknown>;
  beforeData: Record<string, unknown> | null;
  diff: Record<string, { before: unknown; after: unknown }>;
  priceChange: boolean;
  resultingProductId: string | null;
  resultingSkuId: string | null;
}

export interface ProductImportBatchDto {
  id: string;
  status: 'PREVIEWED' | 'COMMITTED' | 'FAILED' | 'CANCELLED';
  sourceName: string | null;
  sourceFormat: ImportFormat;
  templateVersion: string;
  rowCount: number;
  createdBy: string | null;
  createdAt: string;
  previewExpiresAt: string;
  committedAt: string | null;
  committedBy: string | null;
  failureCode: string | null;
  failureMessage: string | null;
}

export interface ProductImportSummaryDto {
  create: number;
  update: number;
  noChange: number;
  error: number;
  skip: number;
  priceChanges: number;
}

export interface ProductImportPreviewDto {
  batch: ProductImportBatchDto;
  rows: ProductImportRowDto[];
  summary: ProductImportSummaryDto;
}

export interface ProductImportCommitResultDto {
  batchId: string;
  status: 'COMMITTED';
  alreadyCommitted: boolean;
  committedAt: string;
  summary: ProductImportSummaryDto;
  createdProductIds: string[];
  updatedProductIds: string[];
  createdSkuIds: string[];
  updatedSkuIds: string[];
}

// --- Template metadata -------------------------------------------------------

export const PRODUCT_IMPORT_TEMPLATE = {
  templateVersion: IMPORT_TEMPLATE_VERSION,
  clearToken: CLEAR_TOKEN,
  sheets: {
    Products: {
      columns: [
        'productCode',
        'brand',
        'title',
        'titleEn',
        'category',
        'style',
        'material',
        'capacityOrSize',
        'description',
        'descriptionEn',
        'seriesId',
        'titleZhCN',
        'titleEs',
        'titleFr',
        'descriptionZhCN',
        'descriptionEs',
        'descriptionFr',
        'operation',
      ],
      required: ['productCode', 'brand', 'title', 'titleEn', 'category'],
      notes:
        'operation = CREATE | UPDATE (empty = infer from existing data). Blank cells never overwrite existing values on update; use __CLEAR__ to clear optional fields. New products are always created as drafts (never published by import).',
      sample: {
        productCode: 'AKD-0001',
        brand: 'brand-aoking',
        title: '示例双肩包',
        titleEn: 'Sample Backpack',
        category: 'Business Backpacks',
        style: 'Business',
        material: 'Polyester',
        capacityOrSize: '20L',
        description: '',
        descriptionEn: '',
        seriesId: '',
        titleZhCN: '',
        titleEs: '',
        titleFr: '',
        descriptionZhCN: '',
        descriptionEs: '',
        descriptionFr: '',
        operation: 'CREATE',
      },
    },
    SKUs: {
      columns: [
        'skuCode',
        'productCode',
        'colorName',
        'colorNameEn',
        'colorHex',
        'basePriceCents',
        'sellableStatus',
        'sortOrder',
        'operation',
      ],
      required: ['skuCode', 'productCode', 'colorName', 'colorNameEn', 'colorHex', 'basePriceCents'],
      notes:
        'basePriceCents is an integer USD cents value (e.g. 3800 = USD 38.00) and requires pricing.base.write. Blank cells never overwrite existing values on update; required fields cannot be cleared. MOQ is fixed at 10 PCS and is not importable.',
      sample: {
        skuCode: 'AKD-0001-BLK',
        productCode: 'AKD-0001',
        colorName: '哑光黑',
        colorNameEn: 'Matte Black',
        colorHex: '#1c1c1e',
        basePriceCents: 3800,
        sellableStatus: 'active',
        sortOrder: 0,
        operation: 'CREATE',
      },
    },
    Packaging: {
      columns: [
        'productCode',
        'skuCode',
        'packagingType',
        'unitsPerCarton',
        'cartonLengthCm',
        'cartonWidthCm',
        'cartonHeightCm',
        'cartonGrossWeightKg',
        'cartonNetWeightKg',
        'hsCode',
        'customsNameEn',
        'customsNameZh',
        'customsMaterial',
        'customsOriginCountry',
        'customsUnit',
        'customsUsage',
        'declarationElements',
      ],
      required: ['productCode'],
      notes:
        'Without skuCode the row updates the product packaging/customs defaults; with skuCode it updates that SKU override. Blank cells leave stored values unchanged; __CLEAR__ clears a text default/override, unsets a numeric default or restores inheritance for a numeric SKU override. declarationElements accepts a JSON object string; __CLEAR__ clears it.',
      sample: {
        productCode: 'AKD-0001',
        skuCode: '',
        packagingType: 'Carton',
        unitsPerCarton: 20,
        cartonLengthCm: 60,
        cartonWidthCm: 40,
        cartonHeightCm: 30,
        cartonGrossWeightKg: 12.5,
        cartonNetWeightKg: 11.8,
        hsCode: '4202920000',
        customsNameEn: 'Backpack',
        customsNameZh: '双肩包',
        customsMaterial: 'Polyester',
        customsOriginCountry: 'CHN',
        customsUnit: 'PCS',
        customsUsage: '',
        declarationElements: '{}',
      },
    },
    Instructions: {
      columns: ['area', 'instruction'],
      required: [],
      notes: 'Reference-only sheet: rows are validated and echoed in the preview but never persisted.',
      sample: { area: 'packaging', instruction: 'Products sheet first, then SKUs, then Packaging.' },
    },
  },
} as const;

function csvEscape(value: unknown): string {
  const text = value === null || value === undefined ? '' : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** Builds the CSV template for one sheet (header + sample row). */
export function buildImportTemplateCsv(sheet: SheetName): string {
  const definition = PRODUCT_IMPORT_TEMPLATE.sheets[sheet];
  const columns = [...definition.columns] as string[];
  const sample = definition.sample as Record<string, unknown>;
  const header = columns.map(csvEscape).join(',');
  const row = columns.map(column => csvEscape(sample[column] ?? '')).join(',');
  return `${header}\r\n${row}\r\n`;
}

// --- Helpers -----------------------------------------------------------------

function canonicalKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function buildCellMap(row: Record<string, unknown>): Map<string, unknown> {
  const map = new Map<string, unknown>();
  for (const [key, value] of Object.entries(row)) {
    map.set(canonicalKey(key), value);
  }
  return map;
}

function readCell(map: Map<string, unknown>, aliases: readonly string[]): unknown {
  for (const alias of aliases) {
    if (map.has(alias)) {
      const value = map.get(alias);
      if (value !== undefined) return value;
    }
  }
  return undefined;
}

function isBlank(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  if (typeof value === 'string') return value.trim() === '';
  return false;
}

function isClearToken(value: unknown): boolean {
  return typeof value === 'string' && value.trim().toUpperCase() === CLEAR_TOKEN;
}

function hasFormulaPrefix(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const trimmed = value.trimStart();
  if (trimmed.startsWith('=') || trimmed.startsWith('+') || trimmed.startsWith('@')) return true;
  if (trimmed.startsWith('\t') || trimmed.startsWith('\r')) return true;
  if (trimmed.startsWith('-') && !/^-\s*\d/.test(trimmed)) return true;
  return false;
}

class RowError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

function fail(code: string, message: string): never {
  throw new RowError(code, message);
}

function parseTextCell(
  value: unknown,
  field: string,
  options: { max?: number; required?: boolean; allowClear?: boolean } = {}
): { provided: boolean; clear: boolean; value: string } {
  const max = options.max ?? 4000;
  if (isBlank(value)) {
    if (options.required) fail('missing_required_field', `${field} is required.`);
    return { provided: false, clear: false, value: '' };
  }
  if (isClearToken(value)) {
    if (options.required || !options.allowClear) {
      fail('cannot_clear_required_field', `${field} cannot be cleared.`);
    }
    return { provided: true, clear: true, value: '' };
  }
  if (typeof value !== 'string' && typeof value !== 'number') {
    fail('invalid_field', `${field} must be text.`);
  }
  const text = String(value).trim();
  if (text.length > max) fail('invalid_field', `${field} is too long (max ${max} characters).`);
  return { provided: true, clear: false, value: text };
}

function parseIntegerCell(
  value: unknown,
  field: string,
  options: { min: number; max: number; required?: boolean }
): { provided: boolean; value: number | null } {
  if (isBlank(value)) {
    if (options.required) fail('missing_required_field', `${field} is required.`);
    return { provided: false, value: null };
  }
  if (isClearToken(value)) {
    if (options.required) fail('cannot_clear_required_field', `${field} cannot be cleared.`);
    return { provided: true, value: null };
  }
  const parsed = typeof value === 'number' ? value : Number(String(value).trim());
  if (!Number.isInteger(parsed) || parsed < options.min || parsed > options.max) {
    fail(
      'invalid_field',
      `${field} must be a whole number from ${options.min} to ${options.max}.`
    );
  }
  return { provided: true, value: parsed };
}

function parseDecimalCell(
  value: unknown,
  field: string,
  options: { max: number; decimals: number }
): { provided: boolean; value: number | null } {
  if (isBlank(value)) return { provided: false, value: null };
  if (isClearToken(value)) return { provided: true, value: null };
  const text = typeof value === 'number' ? String(value) : String(value).trim();
  const pattern = new RegExp(`^\\d{1,7}(\\.\\d{1,${options.decimals}})?$`);
  if (!pattern.test(text)) {
    fail(
      'invalid_field',
      `${field} must be a positive number with at most ${options.decimals} decimal places.`
    );
  }
  const parsed = Number(text);
  if (!Number.isFinite(parsed) || parsed <= 0 || parsed > options.max) {
    fail('invalid_field', `${field} must be greater than 0 and at most ${options.max}.`);
  }
  return { provided: true, value: parsed };
}

function parseJsonCell(
  value: unknown,
  field: string
): { provided: boolean; clear: boolean; value: Record<string, unknown> | null } {
  if (isBlank(value)) return { provided: false, clear: false, value: null };
  if (isClearToken(value)) return { provided: true, clear: true, value: null };
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    const serialized = JSON.stringify(value);
    if (serialized.length > 4000) fail('invalid_field', `${field} is too large.`);
    return { provided: true, clear: false, value: value as Record<string, unknown> };
  }
  if (typeof value !== 'string') fail('invalid_field', `${field} must be a JSON object.`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    fail('invalid_field', `${field} must be valid JSON.`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    fail('invalid_field', `${field} must be a JSON object.`);
  }
  const serialized = JSON.stringify(parsed);
  if (serialized.length > 4000) fail('invalid_field', `${field} is too large.`);
  return { provided: true, clear: false, value: parsed as Record<string, unknown> };
}

function diffBetween(
  before: Record<string, unknown> | null,
  after: Record<string, unknown>
): Record<string, { before: unknown; after: unknown }> {
  const diff: Record<string, { before: unknown; after: unknown }> = {};
  for (const [key, value] of Object.entries(after)) {
    const previous = before ? before[key] ?? null : null;
    if (JSON.stringify(previous) === JSON.stringify(value)) continue;
    diff[key] = { before: previous, after: value };
  }
  return diff;
}

function summaryOf(rows: ProductImportRowDto[]): ProductImportSummaryDto {
  return {
    create: rows.filter(row => row.action === 'CREATE').length,
    update: rows.filter(row => row.action === 'UPDATE').length,
    noChange: rows.filter(row => row.action === 'NO_CHANGE').length,
    error: rows.filter(row => row.action === 'ERROR').length,
    skip: rows.filter(row => row.action === 'SKIP').length,
    priceChanges: rows.filter(row => row.priceChange).length,
  };
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, entry]) => entry !== undefined)
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
  return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`).join(',')}}`;
}

function payloadDigest(
  sourceName: string | null,
  format: ImportFormat,
  mode: ImportMode,
  sheets: Record<SheetName, Array<Record<string, unknown>>>
): string {
  return createHash('sha256')
    .update(`aoking-direct:v1:product-import:${canonicalJson({ sourceName, format, mode, sheets })}`, 'utf8')
    .digest('hex');
}

const PRODUCT_CODE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const SKU_CODE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const HEX_RE = /^#[0-9A-Fa-f]{6}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function normalizeSheets(raw: unknown): Record<SheetName, Array<Record<string, unknown>>> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new HttpError(400, 'invalid_import', 'sheets must be an object keyed by sheet name.');
  }
  const result: Record<SheetName, Array<Record<string, unknown>>> = {
    Products: [],
    SKUs: [],
    Packaging: [],
    Instructions: [],
  };
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const canonical = SHEET_BY_CANONICAL[canonicalKey(key)];
    if (!canonical) {
      throw new HttpError(400, 'invalid_sheet', `Unknown sheet '${key}'. Allowed sheets: ${SHEET_ORDER.join(', ')}.`);
    }
    if (value === undefined || value === null) continue;
    if (!Array.isArray(value)) {
      throw new HttpError(400, 'invalid_sheet', `Sheet '${canonical}' must be an array of row objects.`);
    }
    if (result[canonical].length > 0) {
      throw new HttpError(400, 'invalid_sheet', `Sheet '${canonical}' appears more than once.`);
    }
    for (const [index, row] of value.entries()) {
      if (!row || typeof row !== 'object' || Array.isArray(row)) {
        throw new HttpError(400, 'invalid_sheet', `Sheet '${canonical}' row ${index + 1} must be an object.`);
      }
      result[canonical].push(row as Record<string, unknown>);
    }
  }
  return result;
}

// --- Row types used for commit ----------------------------------------------

interface ProductAfter {
  productCode: string;
  brandId: string;
  title: string;
  titleEn: string;
  description: string;
  descriptionEn: string;
  category: string;
  style: string;
  material: string;
  capacityOrSize: string;
  seriesId: string | null;
  translations: ProductTranslationsDto;
  translationDeletes: string[];
}

interface SkuAfter {
  skuId?: string;
  productId: string;
  productCode: string;
  skuCode: string;
  colorName: string;
  colorNameEn: string;
  colorHex: string;
  basePriceCents: number;
  sellableStatus: 'active' | 'discontinued';
  sortOrder: number;
}

interface PackagingAfter {
  mode: 'defaults' | 'override';
  productId: string;
  productCode: string;
  skuId: string | null;
  skuCode: string | null;
  values: Record<string, unknown>;
  deleteRow: boolean;
}

// --- Preview -----------------------------------------------------------------

function batchDto(row: Record<string, any>): ProductImportBatchDto {
  return {
    id: row.id,
    status: row.status,
    sourceName: row.source_name ?? null,
    sourceFormat: row.source_format,
    templateVersion: row.template_version,
    rowCount: row.row_count,
    createdBy: row.created_by_label ?? null,
    createdAt: new Date(row.created_at).toISOString(),
    previewExpiresAt: new Date(row.preview_expires_at).toISOString(),
    committedAt: row.committed_at ? new Date(row.committed_at).toISOString() : null,
    committedBy: row.committed_by_label ?? null,
    failureCode: row.failure_code ?? null,
    failureMessage: row.failure_message ?? null,
  };
}

function rowDto(row: Record<string, any>): ProductImportRowDto {
  return {
    rowNumber: row.row_number,
    sheetName: row.sheet_name,
    entityType: row.entity_type,
    operation: row.operation,
    action: row.action,
    productCode: row.product_code ?? null,
    skuCode: row.sku_code ?? null,
    errorCode: row.error_code ?? null,
    errorMessage: row.error_message ?? null,
    rawData: row.raw_data ?? {},
    normalizedData: row.normalized_data ?? {},
    beforeData: row.before_data ?? null,
    diff: row.diff ?? {},
    priceChange: Boolean(row.price_change),
    resultingProductId: row.resulting_product_id ?? null,
    resultingSkuId: row.resulting_sku_id ?? null,
  };
}

async function loadBatchDto(
  db: PoolClient | DbPool,
  batchId: string
): Promise<ProductImportPreviewDto> {
  const batch = await db.query('SELECT * FROM product_import_batches WHERE id = $1', [batchId]);
  if (!batch.rows[0]) throw new HttpError(404, 'import_not_found', 'Product import batch not found.');
  const rows = await db.query(
    'SELECT * FROM product_import_rows WHERE batch_id = $1 ORDER BY row_number',
    [batchId]
  );
  const mapped = rows.rows.map(rowDto);
  return { batch: batchDto(batch.rows[0]), rows: mapped, summary: summaryOf(mapped) };
}

export async function getProductImport(
  pool: DbPool,
  auth: AuthContext,
  batchId: string
): Promise<ProductImportPreviewDto> {
  void auth;
  if (!UUID_RE.test(batchId)) throw new HttpError(404, 'import_not_found', 'Product import batch not found.');
  return loadBatchDto(pool, batchId);
}

interface ProductSnapshotRow {
  id: string;
  brand_id: string;
  product_code: string;
  title: string;
  title_en: string;
  description: string;
  description_en: string;
  category: string;
  style: string;
  material: string;
  capacity_or_size: string;
  series_id: string | null;
  published: boolean;
}

interface SkuSnapshotRow {
  id: string;
  product_id: string;
  sku_code: string;
  color_name: string;
  color_name_en: string;
  color_hex: string;
  base_price_cents: number;
  sellable_status: 'active' | 'discontinued';
  sort_order: number;
}

interface PackagingSnapshotRow {
  product_id?: string;
  sku_id?: string;
  packaging_type: string | null;
  units_per_carton: number | null;
  carton_length_cm: string | null;
  carton_width_cm: string | null;
  carton_height_cm: string | null;
  carton_gross_weight_kg: string | null;
  carton_net_weight_kg: string | null;
  hs_code: string | null;
  customs_name_en: string | null;
  customs_name_zh: string | null;
  customs_material: string | null;
  customs_origin_country: string | null;
  customs_unit: string | null;
  customs_usage: string | null;
  declaration_elements: unknown;
}

const PRODUCT_SNAPSHOT_FIELDS = [
  'productCode',
  'brandId',
  'title',
  'titleEn',
  'description',
  'descriptionEn',
  'category',
  'style',
  'material',
  'capacityOrSize',
  'seriesId',
] as const;

const SKU_SNAPSHOT_FIELDS = [
  'skuCode',
  'productId',
  'colorName',
  'colorNameEn',
  'colorHex',
  'basePriceCents',
  'sellableStatus',
  'sortOrder',
] as const;

function productSnapshot(row: ProductSnapshotRow): Record<string, unknown> {
  return {
    productCode: row.product_code,
    brandId: row.brand_id,
    title: row.title,
    titleEn: row.title_en,
    description: row.description,
    descriptionEn: row.description_en,
    category: row.category,
    style: row.style ?? '',
    material: row.material,
    capacityOrSize: row.capacity_or_size,
    seriesId: row.series_id,
  };
}

function skuSnapshot(row: SkuSnapshotRow): Record<string, unknown> {
  return {
    skuCode: row.sku_code,
    productId: row.product_id,
    colorName: row.color_name,
    colorNameEn: row.color_name_en,
    colorHex: row.color_hex,
    basePriceCents: row.base_price_cents,
    sellableStatus: row.sellable_status,
    sortOrder: row.sort_order ?? 0,
  };
}

const PACKAGING_FIELDS = [
  'packagingType',
  'unitsPerCarton',
  'cartonLengthCm',
  'cartonWidthCm',
  'cartonHeightCm',
  'cartonGrossWeightKg',
  'cartonNetWeightKg',
  'hsCode',
  'customsNameEn',
  'customsNameZh',
  'customsMaterial',
  'customsOriginCountry',
  'customsUnit',
  'customsUsage',
  'declarationElements',
] as const;

function packagingSnapshot(row: PackagingSnapshotRow | undefined, defaults: boolean): Record<string, unknown> | null {
  if (!row) return null;
  const num = (value: unknown) => (value === null || value === undefined ? null : Number(value));
  const textOrNull = (value: unknown) => (value === null || value === undefined ? null : String(value));
  return {
    packagingType: textOrNull(row.packaging_type),
    unitsPerCarton: row.units_per_carton ?? null,
    cartonLengthCm: num(row.carton_length_cm),
    cartonWidthCm: num(row.carton_width_cm),
    cartonHeightCm: num(row.carton_height_cm),
    cartonGrossWeightKg: num(row.carton_gross_weight_kg),
    cartonNetWeightKg: num(row.carton_net_weight_kg),
    hsCode: textOrNull(row.hs_code),
    customsNameEn: textOrNull(row.customs_name_en),
    customsNameZh: textOrNull(row.customs_name_zh),
    customsMaterial: textOrNull(row.customs_material),
    customsOriginCountry: textOrNull(row.customs_origin_country),
    customsUnit: textOrNull(row.customs_unit),
    customsUsage: textOrNull(row.customs_usage),
    declarationElements:
      row.declaration_elements === null || row.declaration_elements === undefined
        ? null
        : row.declaration_elements,
    ...(defaults ? {} : {}),
  };
}

function canonicalSnapshot(snapshot: Record<string, unknown> | null): string {
  return canonicalJson(snapshot);
}

/**
 * Creates a server-side preview batch. Rows are validated and diffed against
 * the current catalogue; ERROR rows are persisted for diagnosis but block
 * commit. Price columns require `pricing.base.write`; preview never writes
 * catalogue data.
 */
export async function previewProductImport(
  pool: DbPool,
  auth: AuthContext,
  input: PreviewProductImportInput
): Promise<ProductImportPreviewDto> {
  assertPermission(auth, CATALOG_PERMISSIONS.write, 'Importing products requires catalog.write.');
  const idempotencyKey = (() => {
    const raw = typeof input.idempotencyKey === 'string' ? input.idempotencyKey.trim() : '';
    if (raw.length < 8 || raw.length > 128) {
      throw new HttpError(400, 'invalid_idempotency_key', 'idempotencyKey must contain between 8 and 128 characters.');
    }
    return raw;
  })();
  const sourceName =
    input.sourceName === undefined || input.sourceName === null || input.sourceName === ''
      ? null
      : typeof input.sourceName === 'string'
        ? input.sourceName.trim().slice(0, 255)
        : (() => {
            throw new HttpError(400, 'invalid_request', 'sourceName must be text.');
          })();
  const format = typeof input.format === 'string' ? input.format.trim().toUpperCase() : '';
  if (format !== 'CSV' && format !== 'XLSX') {
    throw new HttpError(400, 'invalid_import', "format must be 'CSV' or 'XLSX'.");
  }
  const modeRaw = typeof input.mode === 'string' ? input.mode.trim().toUpperCase() : 'UPSERT';
  if (modeRaw !== 'UPSERT' && modeRaw !== 'CREATE' && modeRaw !== 'UPDATE') {
    throw new HttpError(400, 'invalid_import', "mode must be 'UPSERT', 'CREATE' or 'UPDATE'.");
  }
  const mode = modeRaw as ImportMode;
  const sheets = normalizeSheets(input.sheets);
  const totalRows = SHEET_ORDER.reduce((sum, sheet) => sum + sheets[sheet].length, 0);
  if (totalRows === 0) {
    throw new HttpError(400, 'empty_import', 'The import file has no data rows.');
  }
  if (totalRows > MAX_IMPORT_ROWS) {
    throw new HttpError(413, 'import_too_large', `A maximum of ${MAX_IMPORT_ROWS} rows is supported.`);
  }
  const digest = payloadDigest(sourceName, format as ImportFormat, mode, sheets);

  // Preview permissions: a non-blank price value needs pricing.base.write. The
  // rejection happens before any batch row is written.
  const priceAliases = ['basepricecents', 'pricecents', 'baseprice'];
  const rowsWithPrice = sheets.SKUs.some(row => {
    const map = buildCellMap(row);
    return priceAliases.some(alias => map.has(alias) && !isBlank(map.get(alias)));
  });
  if (rowsWithPrice) {
    assertPermission(
      auth,
      CATALOG_PERMISSIONS.basePriceWrite,
      'Importing base price fields requires pricing.base.write.'
    );
  }

  // Idempotency: replay only for the same actor + identical canonical payload.
  const existing = await pool.query('SELECT * FROM product_import_batches WHERE idempotency_key = $1', [
    idempotencyKey,
  ]);
  if (existing.rows[0]) {
    if (
      existing.rows[0].created_by_user_id !== auth.user.id ||
      existing.rows[0].payload_digest !== digest
    ) {
      throw new HttpError(
        409,
        'idempotency_conflict',
        'This idempotencyKey was already used with a different payload or actor.'
      );
    }
    return loadBatchDto(pool, existing.rows[0].id);
  }

  try {
    return await withTransaction(pool, async client => {
      const batchId = randomUUID();
      const rowsToInsert: Array<Record<string, unknown>> = [];
      let rowNumber = 0;

      // --- Reference data ---------------------------------------------------
      const brandsResult = await client.query<{ id: string; code: string; name: string; active: boolean }>(
        'SELECT id, code, name, active FROM brands'
      );
      const brandById = new Map(brandsResult.rows.map(row => [row.id, row]));
      const brandByCode = new Map(brandsResult.rows.map(row => [row.code.toUpperCase(), row]));
      const seriesRows = await client.query<{ id: string }>('SELECT id FROM series_definitions');
      const seriesIds = new Set(seriesRows.rows.map(row => row.id));

      const collectCodes = (aliases: readonly string[]) => {
        const codes = new Set<string>();
        for (const sheet of ['Products', 'SKUs', 'Packaging'] as const) {
          for (const row of sheets[sheet]) {
            const map = buildCellMap(row);
            const value = readCell(map, aliases);
            if (!isBlank(value) && !isClearToken(value)) {
              codes.add(String(value).trim().toUpperCase());
            }
          }
        }
        return [...codes];
      };
      const productCodes = collectCodes(['productcode']);
      const skuCodes = collectCodes(['skucode']);
      const existingProducts = new Map<string, ProductSnapshotRow>();
      if (productCodes.length > 0) {
        const found = await client.query<ProductSnapshotRow>(
          'SELECT * FROM products WHERE product_code = ANY($1::text[])',
          [productCodes]
        );
        for (const row of found.rows) existingProducts.set(row.product_code, row);
      }
      const existingSkus = new Map<string, SkuSnapshotRow>();
      if (skuCodes.length > 0) {
        const found = await client.query<SkuSnapshotRow>(
          'SELECT * FROM product_skus WHERE sku_code = ANY($1::text[])',
          [skuCodes]
        );
        for (const row of found.rows) existingSkus.set(row.sku_code, row);
      }
      const productSnapshots = new Map<string, Record<string, unknown>>();
      const skuSnapshots = new Map<string, Record<string, unknown>>();
      const translationsByProduct = new Map<string, ProductTranslationsDto>();
      for (const [code, row] of existingProducts) {
        productSnapshots.set(code, productSnapshot(row));
        translationsByProduct.set(code, await loadProductTranslations(client, row.id));
      }

      // Batch-local view of created/updated entities so later rows can refer
      // to earlier rows within the same import.
      const batchProducts = new Map<
        string,
        { id: string; action: 'CREATE' | 'UPDATE'; after?: ProductAfter; published: boolean }
      >();
      for (const [code, row] of existingProducts) {
        batchProducts.set(code, { id: row.id, action: 'UPDATE', published: row.published });
      }
      const batchSkus = new Map<
        string,
        { id: string; productId: string; productCode: string; action: 'CREATE' | 'UPDATE'; sellableStatus: string }
      >();
      for (const [code, row] of existingSkus) {
        batchSkus.set(code, {
          id: row.id,
          productId: row.product_id,
          productCode:
            [...existingProducts.values()].find(product => product.id === row.product_id)?.product_code ??
            '',
          action: 'UPDATE',
          sellableStatus: row.sellable_status,
        });
      }

      const pushRow = (row: Omit<ProductImportRowDto, 'rowNumber'>) => {
        rowNumber += 1;
        rowsToInsert.push({
          batch_id: batchId,
          row_number: rowNumber,
          sheet_name: row.sheetName,
          entity_type: row.entityType,
          operation: row.operation,
          product_code: row.productCode,
          sku_code: row.skuCode,
          action: row.action,
          error_code: row.errorCode,
          error_message: row.errorMessage,
          raw_data: JSON.stringify(row.rawData),
          normalized_data: JSON.stringify(row.normalizedData),
          before_data: row.beforeData === null ? null : JSON.stringify(row.beforeData),
          diff: JSON.stringify(row.diff),
          price_change: row.priceChange,
          resulting_product_id: row.resultingProductId,
          resulting_sku_id: row.resultingSkuId,
        });
      };

      const errorRow = (
        sheetName: SheetName,
        entityType: EntityType,
        rawData: Record<string, unknown>,
        productCode: string | null,
        skuCode: string | null,
        error: RowError,
        operation: Operation = 'UPDATE'
      ) => {
        // DB constraints require non-null product_code for PRODUCT rows and
        // non-null sku_code for SKU rows; use a bounded sentinel when the
        // offending row omitted the key so the diagnostic row can be stored.
        const storedProductCode =
          productCode === null || productCode === ''
            ? entityType === 'PRODUCT'
              ? '(missing)'
              : null
            : productCode.slice(0, 64);
        const storedSkuCode =
          skuCode === null || skuCode === ''
            ? entityType === 'SKU'
              ? '(missing)'
              : null
            : skuCode.slice(0, 64);
        pushRow({
          sheetName,
          entityType,
          operation,
          action: 'ERROR',
          productCode: storedProductCode,
          skuCode: storedSkuCode,
          errorCode: error.code,
          errorMessage: error.message.slice(0, 1000),
          rawData,
          normalizedData: {},
          beforeData: null,
          diff: {},
          priceChange: false,
          resultingProductId: null,
          resultingSkuId: null,
        });
      };

      const rowHasFormula = (row: Record<string, unknown>): boolean =>
        Object.values(row).some(value => hasFormulaPrefix(value));

      // --- Products --------------------------------------------------------
      for (const raw of sheets.Products) {
        let productCode: string | null = null;
        let operationGuess: Operation = 'UPDATE';
        try {
          const map = buildCellMap(raw);
          const codeCell = readCell(map, ['productcode']);
          productCode = isBlank(codeCell) ? null : String(codeCell).trim().toUpperCase();
          if (rowHasFormula(raw)) fail('formula_injection', 'A cell starts with a formula-injection prefix (= + - @).');
          if (!productCode) fail('missing_required_field', 'productCode is required.');
          if (!PRODUCT_CODE_RE.test(productCode)) {
            fail('invalid_field', 'productCode contains unsupported characters.');
          }
          if (isClearToken(readCell(map, ['productcode']))) {
            fail('cannot_clear_required_field', 'productCode cannot be cleared.');
          }
          const existingRow = existingProducts.get(productCode);
          const batchProduct = batchProducts.get(productCode);
          const alreadyInBatch = rowsToInsert.some(
            row => row.sheet_name === 'Products' && row.product_code === productCode && row.action !== 'ERROR'
          );
          const operationCell = readCell(map, ['operation', 'mode']);
          let explicit: 'CREATE' | 'UPDATE' | null = null;
          if (!isBlank(operationCell)) {
            const op = String(operationCell).trim().toUpperCase();
            if (op !== 'CREATE' && op !== 'UPDATE') {
              fail('invalid_field', "operation must be 'CREATE' or 'UPDATE'.");
            }
            explicit = op;
          }
          let operation: 'CREATE' | 'UPDATE';
          if (explicit) operation = explicit;
          else if (mode === 'CREATE') operation = 'CREATE';
          else if (mode === 'UPDATE') operation = 'UPDATE';
          else operation = existingRow || batchProduct?.action === 'CREATE' ? 'UPDATE' : 'CREATE';
          operationGuess = operation;
          if (alreadyInBatch) {
            fail('duplicate_import_row', `Product ${productCode} appears more than once in the batch.`);
          }
          if (operation === 'CREATE' && existingRow) {
            fail('duplicate_product_code', `Product code ${productCode} already exists.`);
          }
          if (operation === 'UPDATE' && !existingRow) {
            fail('product_not_found', `Product ${productCode} does not exist.`);
          }

          const readOptional = (aliases: readonly string[], field: string, max = 4000) =>
            parseTextCell(readCell(map, aliases), field, { max, allowClear: true });

          if (operation === 'CREATE') {
            const brandCell = readCell(map, ['brand', 'brandid', 'brandcode']);
            const brandText = isBlank(brandCell) ? '' : String(brandCell).trim();
            if (!brandText) fail('missing_required_field', 'brand is required.');
            const brand =
              brandById.get(brandText) ?? brandByCode.get(brandText.toUpperCase()) ?? null;
            if (!brand || !brand.active) fail('invalid_brand', `Brand '${brandText}' does not exist or is inactive.`);
            const title = parseTextCell(readCell(map, ['title']), 'title', { max: 300, required: true });
            const titleEn = parseTextCell(readCell(map, ['titleen']), 'titleEn', { max: 300, required: true });
            const category = parseTextCell(readCell(map, ['category']), 'category', { max: 120, required: true });
            if (isClearToken(readCell(map, ['title'])) || isClearToken(readCell(map, ['titleen'])) || isClearToken(readCell(map, ['category']))) {
              fail('cannot_clear_required_field', 'title, titleEn and category are required for a new product.');
            }
            const description = readOptional(['description'], 'description');
            const descriptionEn = readOptional(['descriptionen'], 'descriptionEn');
            const style = readOptional(['style'], 'style', 200);
            const material = readOptional(['material'], 'material', 200);
            const capacityOrSize = readOptional(['capacityorsize'], 'capacityOrSize', 200);
            const seriesCell = readCell(map, ['seriesid', 'series']);
            let seriesId: string | null = null;
            if (!isBlank(seriesCell) && !isClearToken(seriesCell)) {
              seriesId = String(seriesCell).trim();
              if (!seriesIds.has(seriesId)) fail('invalid_series', `Series '${seriesId}' does not exist.`);
            }
            const after: ProductAfter = {
              productCode,
              brandId: brand.id,
              title: title.value,
              titleEn: titleEn.value,
              description: description.clear ? '' : description.value,
              descriptionEn: descriptionEn.clear ? '' : descriptionEn.value,
              category: category.value,
              style: style.clear ? '' : style.value,
              material: material.clear ? '' : material.value,
              capacityOrSize: capacityOrSize.clear ? '' : capacityOrSize.value,
              seriesId,
              translations: {},
              translationDeletes: [],
            };
            // Optional zh-CN/es/fr title+description translations.
            for (const [locale, titleAliases, descAliases] of [
              ['zh-CN', ['titlezhcn'], ['descriptionzhcn']],
              ['es', ['titlees'], ['descriptiones']],
              ['fr', ['titlefr'], ['descriptionfr']],
            ] as const) {
              const tCell = readCell(map, titleAliases);
              const dCell = readCell(map, descAliases);
              if (isBlank(tCell) && isBlank(dCell)) continue;
              if (isClearToken(tCell)) continue;
              const t = parseTextCell(tCell, `title for ${locale}`, { max: 200, required: true });
              const d = parseTextCell(dCell, `description for ${locale}`, { max: 4000, allowClear: true });
              after.translations[locale] = {
                title: t.value,
                description: d.clear ? '' : d.value,
                style: after.style,
                material: after.material,
                capacityOrSize: after.capacityOrSize,
                category: after.category,
              };
            }
            const normalized = { ...after };
            const diff: Record<string, { before: unknown; after: unknown }> = {};
            for (const [key, value] of Object.entries(normalized)) {
              if (key === 'translationDeletes') continue;
              if (key === 'translations' && Object.keys(value as object).length === 0) continue;
              diff[key] = { before: null, after: value };
            }
            const id = randomUUID();
            batchProducts.set(productCode, { id, action: 'CREATE', after, published: false });
            pushRow({
              sheetName: 'Products',
              entityType: 'PRODUCT',
              operation: 'CREATE',
              action: 'CREATE',
              productCode,
              skuCode: null,
              errorCode: null,
              errorMessage: null,
              rawData: raw,
              normalizedData: normalized,
              beforeData: null,
              diff,
              priceChange: false,
              resultingProductId: id,
              resultingSkuId: null,
            });
          } else {
            const current = existingRow!;
            const before = productSnapshot(current);
            const after: ProductAfter = {
              productCode,
              brandId: current.brand_id,
              title: current.title,
              titleEn: current.title_en,
              description: current.description,
              descriptionEn: current.description_en,
              category: current.category,
              style: current.style ?? '',
              material: current.material,
              capacityOrSize: current.capacity_or_size,
              seriesId: current.series_id,
              translations: { ...(translationsByProduct.get(productCode) ?? {}) },
              translationDeletes: [],
            };
            const brandCell = readCell(map, ['brand', 'brandid', 'brandcode']);
            if (!isBlank(brandCell)) {
              if (isClearToken(brandCell)) fail('cannot_clear_required_field', 'brand cannot be cleared.');
              const brandText = String(brandCell).trim();
              const brand = brandById.get(brandText) ?? brandByCode.get(brandText.toUpperCase()) ?? null;
              if (!brand || !brand.active) fail('invalid_brand', `Brand '${brandText}' does not exist or is inactive.`);
              after.brandId = brand.id;
            }
            for (const [field, aliases, required, max] of [
              ['title', ['title'], true, 300],
              ['titleEn', ['titleen'], true, 300],
              ['category', ['category'], true, 120],
              ['description', ['description'], false, 4000],
              ['descriptionEn', ['descriptionen'], false, 4000],
              ['style', ['style'], false, 200],
              ['material', ['material'], false, 200],
              ['capacityOrSize', ['capacityorsize'], false, 200],
            ] as const) {
              const parsed = parseTextCell(readCell(map, aliases), field, {
                max,
                required: false,
                allowClear: !required,
              });
              if (!parsed.provided) continue;
              if (isClearToken(readCell(map, aliases)) && required) {
                fail('cannot_clear_required_field', `${field} cannot be cleared.`);
              }
              (after as unknown as Record<string, unknown>)[field] = parsed.clear ? '' : parsed.value;
            }
            const seriesCell = readCell(map, ['seriesid', 'series']);
            if (!isBlank(seriesCell)) {
              if (isClearToken(seriesCell)) after.seriesId = null;
              else {
                const seriesId = String(seriesCell).trim();
                if (!seriesIds.has(seriesId)) fail('invalid_series', `Series '${seriesId}' does not exist.`);
                after.seriesId = seriesId;
              }
            }
            // Optional locale translations (upsert or delete via __CLEAR__).
            for (const [locale, titleAliases, descAliases] of [
              ['zh-CN', ['titlezhcn'], ['descriptionzhcn']],
              ['es', ['titlees'], ['descriptiones']],
              ['fr', ['titlefr'], ['descriptionfr']],
            ] as const) {
              const tCell = readCell(map, titleAliases);
              const dCell = readCell(map, descAliases);
              if (isBlank(tCell) && isBlank(dCell)) continue;
              if (isClearToken(tCell)) {
                delete after.translations[locale];
                if (!after.translationDeletes.includes(locale)) after.translationDeletes.push(locale);
                continue;
              }
              const existingTranslation = after.translations[locale];
              const t = parseTextCell(tCell, `title for ${locale}`, {
                max: 200,
                required: existingTranslation === undefined,
              });
              if (!t.provided && !existingTranslation) {
                fail('translation_title_required', `title for ${locale} is required when creating a translation.`);
              }
              const d = parseTextCell(dCell, `description for ${locale}`, { max: 4000, allowClear: true });
              after.translations[locale] = {
                title: t.provided ? t.value : existingTranslation!.title,
                description: d.provided ? (d.clear ? '' : d.value) : existingTranslation?.description ?? '',
                style: after.style,
                material: after.material,
                capacityOrSize: after.capacityOrSize,
                category: after.category,
              };
              after.translationDeletes = after.translationDeletes.filter(item => item !== locale);
            }
            const normalized = { ...after };
            const beforeComparable: Record<string, unknown> = {
              ...before,
              translations: translationsByProduct.get(productCode) ?? {},
            };
            const afterComparable: Record<string, unknown> = {
              productCode: after.productCode,
              brandId: after.brandId,
              title: after.title,
              titleEn: after.titleEn,
              description: after.description,
              descriptionEn: after.descriptionEn,
              category: after.category,
              style: after.style,
              material: after.material,
              capacityOrSize: after.capacityOrSize,
              seriesId: after.seriesId,
              translations: after.translations,
            };
            const diff = diffBetween(beforeComparable, afterComparable);
            const action: RowAction = Object.keys(diff).length === 0 ? 'NO_CHANGE' : 'UPDATE';
            batchProducts.set(productCode, {
              id: current.id,
              action: 'UPDATE',
              after,
              published: current.published,
            });
            pushRow({
              sheetName: 'Products',
              entityType: 'PRODUCT',
              operation: 'UPDATE',
              action,
              productCode,
              skuCode: null,
              errorCode: null,
              errorMessage: null,
              rawData: raw,
              normalizedData: normalized,
              beforeData: beforeComparable,
              diff,
              priceChange: false,
              resultingProductId: current.id,
              resultingSkuId: null,
            });
          }
        } catch (error) {
          if (!(error instanceof RowError)) throw error;
          errorRow('Products', 'PRODUCT', raw, productCode, null, error, operationGuess);
        }
      }

      // --- SKUs ------------------------------------------------------------
      for (const raw of sheets.SKUs) {
        let productCode: string | null = null;
        let skuCode: string | null = null;
        let operationGuess: Operation = 'UPDATE';
        try {
          const map = buildCellMap(raw);
          const codeCell = readCell(map, ['skucode']);
          skuCode = isBlank(codeCell) ? null : String(codeCell).trim().toUpperCase();
          const productCell0 = readCell(map, ['productcode']);
          productCode = isBlank(productCell0) ? null : String(productCell0).trim().toUpperCase();
          if (rowHasFormula(raw)) fail('formula_injection', 'A cell starts with a formula-injection prefix (= + - @).');
          if (!skuCode) fail('missing_required_field', 'skuCode is required.');
          if (isClearToken(codeCell)) fail('cannot_clear_required_field', 'skuCode cannot be cleared.');
          if (!SKU_CODE_RE.test(skuCode)) fail('invalid_field', 'skuCode contains unsupported characters.');
          if (!productCode) fail('missing_required_field', 'productCode is required.');
          if (isClearToken(readCell(map, ['productcode']))) fail('cannot_clear_required_field', 'productCode cannot be cleared.');
          const batchProduct = batchProducts.get(productCode);
          if (!batchProduct) {
            fail('product_not_found', `Product ${productCode} does not exist and was not created in this batch.`);
          }
          const existingRow = existingSkus.get(skuCode);
          const alreadyInBatch = rowsToInsert.some(
            row => row.sheet_name === 'SKUs' && row.sku_code === skuCode && row.action !== 'ERROR'
          );
          if (alreadyInBatch) {
            fail('duplicate_import_row', `SKU ${skuCode} appears more than once in the batch.`);
          }
          const operationCell = readCell(map, ['operation', 'mode']);
          let explicit: 'CREATE' | 'UPDATE' | null = null;
          if (!isBlank(operationCell)) {
            const op = String(operationCell).trim().toUpperCase();
            if (op !== 'CREATE' && op !== 'UPDATE') fail('invalid_field', "operation must be 'CREATE' or 'UPDATE'.");
            explicit = op;
          }
          let operation: 'CREATE' | 'UPDATE';
          if (explicit) operation = explicit;
          else if (mode === 'CREATE') operation = 'CREATE';
          else if (mode === 'UPDATE') operation = 'UPDATE';
          else operation = existingRow ? 'UPDATE' : 'CREATE';
          operationGuess = operation;
          if (operation === 'CREATE' && existingRow) {
            fail('duplicate_sku_code', `SKU code ${skuCode} already exists.`);
          }
          if (operation === 'UPDATE' && !existingRow) {
            fail('sku_not_found', `SKU ${skuCode} does not exist.`);
          }
          if (operation === 'UPDATE' && existingRow && existingRow.product_id !== batchProduct.id) {
            fail('sku_product_mismatch', `SKU ${skuCode} belongs to a different product.`);
          }
          for (const forbidden of [
            { aliases: ['published', 'publish'], field: 'published' },
            { aliases: ['floorpricecents', 'floorprice', 'floorpriceusd'], field: 'floorPrice' },
            { aliases: ['basepriceusd', 'priceusd'], field: 'basePriceUsd' },
          ]) {
            const value = readCell(map, forbidden.aliases);
            if (!isBlank(value) && !isClearToken(value)) {
              fail('field_not_importable', `${forbidden.field} cannot be imported; use the dedicated workflow.`);
            }
          }
          const moqCell = readCell(map, ['moq', 'minorderquantity']);
          if (!isBlank(moqCell) && !isClearToken(moqCell)) {
            const moq = Number(String(moqCell).trim());
            if (!Number.isInteger(moq) || moq !== 10) {
              fail('moq_not_importable', 'MOQ is fixed at 10 PCS and cannot be changed by import.');
            }
          }

          if (operation === 'CREATE') {
            const colorName = parseTextCell(readCell(map, ['colorname']), 'colorName', { max: 120, required: true });
            const colorNameEn = parseTextCell(readCell(map, ['colornameen']), 'colorNameEn', { max: 120, required: true });
            const colorHexCell = readCell(map, ['colorhex']);
            const colorHex = isBlank(colorHexCell) ? '' : String(colorHexCell).trim();
            if (!HEX_RE.test(colorHex)) fail('invalid_field', 'colorHex must look like #RRGGBB.');
            const price = parseIntegerCell(readCell(map, ['basepricecents', 'pricecents', 'baseprice']), 'basePriceCents', {
              min: 1,
              max: MAX_UNIT_PRICE_CENTS,
              required: true,
            });
            if (price.value === null) fail('missing_required_field', 'basePriceCents is required for a new SKU.');
            const statusCell = readCell(map, ['sellablestatus', 'status']);
            let sellableStatus: 'active' | 'discontinued' = 'active';
            if (!isBlank(statusCell)) {
              const value = String(statusCell).trim().toLowerCase();
              if (value !== 'active' && value !== 'discontinued') {
                fail('invalid_field', "sellableStatus must be 'active' or 'discontinued'.");
              }
              sellableStatus = value;
            }
            if (batchProduct.published && sellableStatus === 'active') {
              fail(
                'publish_condition_violation',
                'A new active SKU on a published product needs a bound image; imports cannot bind images. Create it as discontinued or unpublish first.'
              );
            }
            const sortOrder = parseIntegerCell(readCell(map, ['sortorder']), 'sortOrder', {
              min: 0,
              max: 1_000_000,
            });
            const skuId = randomUUID();
            const after: SkuAfter = {
              skuId,
              productId: batchProduct.id,
              productCode,
              skuCode,
              colorName: colorName.value,
              colorNameEn: colorNameEn.value,
              colorHex,
              basePriceCents: price.value!,
              sellableStatus,
              sortOrder: sortOrder.value ?? 0,
            };
            batchSkus.set(skuCode, {
              id: skuId,
              productId: batchProduct.id,
              productCode,
              action: 'CREATE',
              sellableStatus,
            });
            const diff: Record<string, { before: unknown; after: unknown }> = {};
            for (const field of SKU_SNAPSHOT_FIELDS) diff[field] = { before: null, after: (after as unknown as Record<string, unknown>)[field] };
            pushRow({
              sheetName: 'SKUs',
              entityType: 'SKU',
              operation: 'CREATE',
              action: 'CREATE',
              productCode,
              skuCode,
              errorCode: null,
              errorMessage: null,
              rawData: raw,
              normalizedData: after as unknown as Record<string, unknown>,
              beforeData: null,
              diff,
              priceChange: true,
              resultingProductId: batchProduct.id,
              resultingSkuId: skuId,
            });
          } else {
            const current = existingRow!;
            const before = skuSnapshot(current);
            const after: SkuAfter = {
              skuId: current.id,
              productId: current.product_id,
              productCode,
              skuCode: current.sku_code,
              colorName: current.color_name,
              colorNameEn: current.color_name_en,
              colorHex: current.color_hex,
              basePriceCents: current.base_price_cents,
              sellableStatus: current.sellable_status,
              sortOrder: current.sort_order ?? 0,
            };
            const colorName = parseTextCell(readCell(map, ['colorname']), 'colorName', { max: 120, allowClear: false });
            if (colorName.provided) {
              if (colorName.clear) fail('cannot_clear_required_field', 'colorName cannot be cleared.');
              after.colorName = colorName.value;
            }
            const colorNameEn = parseTextCell(readCell(map, ['colornameen']), 'colorNameEn', { max: 120, allowClear: false });
            if (colorNameEn.provided) {
              if (colorNameEn.clear) fail('cannot_clear_required_field', 'colorNameEn cannot be cleared.');
              after.colorNameEn = colorNameEn.value;
            }
            const colorHexCell = readCell(map, ['colorhex']);
            if (!isBlank(colorHexCell)) {
              if (isClearToken(colorHexCell)) fail('cannot_clear_required_field', 'colorHex cannot be cleared.');
              const value = String(colorHexCell).trim();
              if (!HEX_RE.test(value)) fail('invalid_field', 'colorHex must look like #RRGGBB.');
              after.colorHex = value;
            }
            const price = parseIntegerCell(readCell(map, ['basepricecents', 'pricecents', 'baseprice']), 'basePriceCents', {
              min: 1,
              max: MAX_UNIT_PRICE_CENTS,
            });
            if (price.provided) {
              if (price.value === null) fail('cannot_clear_required_field', 'basePriceCents cannot be cleared.');
              after.basePriceCents = price.value;
            }
            const statusCell = readCell(map, ['sellablestatus', 'status']);
            if (!isBlank(statusCell)) {
              if (isClearToken(statusCell)) fail('cannot_clear_required_field', 'sellableStatus cannot be cleared.');
              const value = String(statusCell).trim().toLowerCase();
              if (value !== 'active' && value !== 'discontinued') {
                fail('invalid_field', "sellableStatus must be 'active' or 'discontinued'.");
              }
              after.sellableStatus = value;
            }
            const sortOrder = parseIntegerCell(readCell(map, ['sortorder']), 'sortOrder', {
              min: 0,
              max: 1_000_000,
            });
            if (sortOrder.provided && sortOrder.value !== null) after.sortOrder = sortOrder.value;
            const afterForDiff = {
              skuCode: after.skuCode,
              colorName: after.colorName,
              colorNameEn: after.colorNameEn,
              colorHex: after.colorHex,
              basePriceCents: after.basePriceCents,
              sellableStatus: after.sellableStatus,
              sortOrder: after.sortOrder,
            };
            const beforeForDiff = {
              skuCode: before.skuCode,
              colorName: before.colorName,
              colorNameEn: before.colorNameEn,
              colorHex: before.colorHex,
              basePriceCents: before.basePriceCents,
              sellableStatus: before.sellableStatus,
              sortOrder: before.sortOrder,
            };
            const diff = diffBetween(beforeForDiff, afterForDiff);
            const action: RowAction = Object.keys(diff).length === 0 ? 'NO_CHANGE' : 'UPDATE';
            const priceChange = after.basePriceCents !== current.base_price_cents;
            batchSkus.set(skuCode, {
              id: current.id,
              productId: current.product_id,
              productCode,
              action: 'UPDATE',
              sellableStatus: after.sellableStatus,
            });
            pushRow({
              sheetName: 'SKUs',
              entityType: 'SKU',
              operation: 'UPDATE',
              action,
              productCode,
              skuCode,
              errorCode: null,
              errorMessage: null,
              rawData: raw,
              normalizedData: after as unknown as Record<string, unknown>,
              beforeData: before,
              diff,
              priceChange,
              resultingProductId: current.product_id,
              resultingSkuId: current.id,
            });
          }
        } catch (error) {
          if (!(error instanceof RowError)) throw error;
          errorRow('SKUs', 'SKU', raw, productCode, skuCode, error, operationGuess);
        }
      }

      // --- Packaging -------------------------------------------------------
      const readPackagingField = (
        map: Map<string, unknown>,
        field: (typeof PACKAGING_FIELDS)[number],
        mode: 'defaults' | 'override'
      ): { provided: boolean; value: unknown } => {
        const aliases: Record<string, readonly string[]> = {
          packagingType: ['packagingtype'],
          unitsPerCarton: ['unitspercarton'],
          cartonLengthCm: ['cartonlengthcm'],
          cartonWidthCm: ['cartonwidthcm'],
          cartonHeightCm: ['cartonheightcm'],
          cartonGrossWeightKg: ['cartongrossweightkg'],
          cartonNetWeightKg: ['cartonnetweightkg'],
          hsCode: ['hscode'],
          customsNameEn: ['customsnameen'],
          customsNameZh: ['customsnamezh'],
          customsMaterial: ['customsmaterial'],
          customsOriginCountry: ['customsorigincountry'],
          customsUnit: ['customsunit'],
          customsUsage: ['customsusage'],
          declarationElements: ['declarationelements'],
        };
        const value = readCell(map, aliases[field]!);
        if (isBlank(value)) return { provided: false, value: null };
        const clear = isClearToken(value);
        if (field === 'unitsPerCarton') {
          if (clear) return { provided: true, value: null };
          return { provided: true, value: parseIntegerCell(value, 'unitsPerCarton', { min: 1, max: 100_000 }).value };
        }
        if (
          field === 'cartonLengthCm' ||
          field === 'cartonWidthCm' ||
          field === 'cartonHeightCm' ||
          field === 'cartonGrossWeightKg' ||
          field === 'cartonNetWeightKg'
        ) {
          if (clear) return { provided: true, value: null };
          const max = field.includes('Weight') ? 100_000 : 1_000;
          const decimals = field.includes('Weight') ? 3 : 2;
          return { provided: true, value: parseDecimalCell(value, field, { max, decimals }).value };
        }
        if (field === 'declarationElements') {
          const parsed = parseJsonCell(value, 'declarationElements');
          if (parsed.clear) return { provided: true, value: mode === 'override' ? null : {} };
          return { provided: true, value: parsed.value };
        }
        if (clear) {
          return { provided: true, value: mode === 'override' ? '' : '' };
        }
        if (typeof value !== 'string' && typeof value !== 'number') {
          fail('invalid_field', `${field} must be text.`);
        }
        const text = String(value).trim();
        if (field === 'customsOriginCountry') {
          const upper = text.toUpperCase();
          if (upper !== '' && !/^[A-Z]{3}$/.test(upper)) {
            fail('invalid_field', 'customsOriginCountry must be empty or an ISO 3166-1 alpha-3 code.');
          }
          return { provided: true, value: upper };
        }
        const max = field === 'hsCode' || field === 'customsUnit' ? 32 : field === 'packagingType' ? 80 : 200;
        if (text.length > max) fail('invalid_field', `${field} is too long (max ${max}).`);
        return { provided: true, value: text };
      };

      const packagingTargets = new Map<string, PackagingSnapshotRow | undefined>();

      for (const raw of sheets.Packaging) {
        let productCode: string | null = null;
        let skuCode: string | null = null;
        try {
          const map = buildCellMap(raw);
          const productCell = readCell(map, ['productcode']);
          productCode = isBlank(productCell) ? null : String(productCell).trim().toUpperCase();
          const skuCell0 = readCell(map, ['skucode']);
          skuCode = isBlank(skuCell0) ? null : String(skuCell0).trim().toUpperCase();
          if (rowHasFormula(raw)) fail('formula_injection', 'A cell starts with a formula-injection prefix (= + - @).');
          if (!productCode) fail('missing_required_field', 'productCode is required.');
          if (isClearToken(productCell)) fail('cannot_clear_required_field', 'productCode cannot be cleared.');
          const batchProduct = batchProducts.get(productCode);
          if (!batchProduct) {
            fail('product_not_found', `Product ${productCode} does not exist and was not created in this batch.`);
          }
          const skuCell = readCell(map, ['skucode']);
          skuCode = isBlank(skuCell) ? null : String(skuCell).trim().toUpperCase();
          const overrideMode = skuCode !== null;
          let skuId: string | null = null;
          if (overrideMode) {
            if (isClearToken(skuCell)) fail('cannot_clear_required_field', 'skuCode cannot be cleared.');
            const batchSku = batchSkus.get(skuCode!);
            if (!batchSku || batchSku.productId !== batchProduct.id) {
              fail('sku_not_found', `SKU ${skuCode} does not exist for product ${productCode}.`);
            }
            skuId = batchSku.id;
          }
          const mode = overrideMode ? ('override' as const) : ('defaults' as const);
          const cacheKey = `${overrideMode ? 'sku' : 'product'}:${skuId ?? batchProduct.id}`;
          let currentRow = packagingTargets.get(cacheKey);
          if (currentRow === undefined) {
            if (overrideMode) {
              const found = await client.query<PackagingSnapshotRow>(
                'SELECT * FROM sku_packaging_overrides WHERE sku_id = $1',
                [skuId]
              );
              currentRow = found.rows[0];
            } else {
              const found = await client.query<PackagingSnapshotRow>(
                'SELECT * FROM product_packaging_defaults WHERE product_id = $1',
                [batchProduct.id]
              );
              currentRow = found.rows[0];
            }
            packagingTargets.set(cacheKey, currentRow);
          }
          const before = packagingSnapshot(currentRow, !overrideMode);
          const values: Record<string, unknown> = before ? { ...before } : {};
          let providedAny = false;
          for (const field of PACKAGING_FIELDS) {
            const parsed = readPackagingField(map, field, mode);
            if (!parsed.provided) continue;
            providedAny = true;
            values[field] = parsed.value;
          }
          if (!providedAny) fail('empty_row', 'No packaging field was provided.');
          // Product defaults normalise missing fields to their empty shape.
          if (!overrideMode) {
            const empty = {
              packagingType: '',
              unitsPerCarton: null,
              cartonLengthCm: null,
              cartonWidthCm: null,
              cartonHeightCm: null,
              cartonGrossWeightKg: null,
              cartonNetWeightKg: null,
              hsCode: '',
              customsNameEn: '',
              customsNameZh: '',
              customsMaterial: '',
              customsOriginCountry: '',
              customsUnit: '',
              customsUsage: '',
              declarationElements: {},
            };
            for (const [key, value] of Object.entries(empty)) {
              if (values[key] === undefined || values[key] === null) values[key] = value;
            }
          }
          const gross = values.cartonGrossWeightKg as number | null;
          const net = values.cartonNetWeightKg as number | null;
          if (gross !== null && gross !== undefined && net !== null && net !== undefined && gross < net) {
            fail('invalid_field', 'cartonGrossWeightKg must be greater than or equal to cartonNetWeightKg.');
          }
          const deleteRow =
            overrideMode &&
            PACKAGING_FIELDS.every(field => values[field] === null || values[field] === undefined);
          const after = deleteRow ? null : values;
          const diff = diffBetween(before, after ?? {});
          if (deleteRow) {
            for (const field of PACKAGING_FIELDS) {
              if (before && before[field] !== null && before[field] !== undefined) {
                diff[field] = { before: before[field], after: null };
              }
            }
          }
          const action: RowAction = Object.keys(diff).length === 0 ? 'NO_CHANGE' : overrideMode && !before ? 'CREATE' : 'UPDATE';
          packagingTargets.set(cacheKey, deleteRow ? undefined : (after as unknown as PackagingSnapshotRow));
          const afterPackaging: PackagingAfter = {
            mode,
            productId: batchProduct.id,
            productCode,
            skuId,
            skuCode,
            values: after ?? {},
            deleteRow,
          };
          pushRow({
            sheetName: 'Packaging',
            entityType: overrideMode ? 'SKU_PACKAGING' : 'PACKAGING',
            operation: overrideMode ? 'UPDATE' : 'UPDATE',
            action: action === 'UPDATE' && !before ? 'CREATE' : action,
            productCode,
            skuCode,
            errorCode: null,
            errorMessage: null,
            rawData: raw,
            normalizedData: afterPackaging as unknown as Record<string, unknown>,
            beforeData: before,
            diff,
            priceChange: false,
            resultingProductId: batchProduct.id,
            resultingSkuId: skuId,
          });
        } catch (error) {
          if (!(error instanceof RowError)) throw error;
          errorRow('Packaging', skuCode ? 'SKU_PACKAGING' : 'PACKAGING', raw, productCode, skuCode, error, 'UPDATE');
        }
      }

      // --- Instructions (reference only) -----------------------------------
      for (const raw of sheets.Instructions) {
        pushRow({
          sheetName: 'Instructions',
          entityType: 'INSTRUCTION',
          operation: 'SKIP',
          action: 'SKIP',
          productCode: null,
          skuCode: null,
          errorCode: null,
          errorMessage: null,
          rawData: raw,
          normalizedData: {},
          beforeData: null,
          diff: {},
          priceChange: false,
          resultingProductId: null,
          resultingSkuId: null,
        });
      }

      // --- Publish-condition simulation for published products -------------
      const touchedPublishedProducts = new Set<string>();
      for (const row of rowsToInsert) {
        if (row.action === 'ERROR') continue;
        if (row.sheet_name !== 'Products' && row.sheet_name !== 'SKUs' && row.sheet_name !== 'Packaging') continue;
        const code = row.product_code as string | null;
        if (!code) continue;
        const existingProduct = existingProducts.get(code);
        if (existingProduct?.published) touchedPublishedProducts.add(existingProduct.id);
      }
      for (const productId of touchedPublishedProducts) {
        const existingProduct = [...existingProducts.values()].find(product => product.id === productId)!;
        const currentSkus = await client.query<{ id: string; sku_code: string; sellable_status: string; image_id: string | null }>(
          'SELECT id, sku_code, sellable_status, image_id FROM product_skus WHERE product_id = $1 ORDER BY sku_code',
          [productId]
        );
        const currentImages = await client.query<{ id: string; is_primary: boolean }>(
          'SELECT id, is_primary FROM product_images WHERE product_id = $1 AND removed_at IS NULL',
          [productId]
        );
        const finalSkus = new Map<string, { id: string; sku_code: string; image_id: string | null }>();
        for (const sku of currentSkus.rows) {
          if (sku.sellable_status === 'active') {
            finalSkus.set(sku.id, { id: sku.id, sku_code: sku.sku_code, image_id: sku.image_id });
          }
        }
        for (const row of rowsToInsert) {
          if (row.action === 'ERROR') continue;
          if (row.sheet_name !== 'SKUs') continue;
          if (row.product_code !== existingProduct.product_code) continue;
          const data = row.normalized_data as unknown as SkuAfter;
          if (row.action === 'CREATE') {
            if (data.sellableStatus === 'active') {
              finalSkus.set(data.skuId!, { id: data.skuId!, sku_code: data.skuCode, image_id: null });
            }
          } else {
            if (data.sellableStatus === 'active') {
              finalSkus.set(data.skuId!, {
                id: data.skuId!,
                sku_code: data.skuCode,
                image_id: currentSkus.rows.find(sku => sku.id === data.skuId)?.image_id ?? null,
              });
            } else {
              finalSkus.delete(data.skuId!);
            }
          }
        }
        const failures = await inspectPublishRequirements(client, productId, {
          activeSkus: [...finalSkus.values()].sort((left, right) => left.sku_code.localeCompare(right.sku_code)),
          activeImages: currentImages.rows,
        });
        if (failures.failures.length > 0) {
          const reasonText = failures.failures.map(failure => failure.message).join(' ');
          for (const row of rowsToInsert) {
            if (row.action === 'ERROR') continue;
            if (row.product_code !== existingProduct.product_code) continue;
            if (row.sheet_name === 'Instructions') continue;
            row.action = 'ERROR';
            row.error_code = 'publish_condition_violation';
            row.error_message = `Updating published product ${existingProduct.product_code} would violate publish requirements: ${reasonText}`.slice(0, 1000);
          }
        }
      }

      // --- Persist batch + rows --------------------------------------------
      await client.query(
        `INSERT INTO product_import_batches
          (id, idempotency_key, payload_digest, template_version, source_name, source_format,
           row_count, status, created_by_user_id, created_by_label, preview_expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'PREVIEWED', $8, $9, now() + interval '30 minutes')`,
        [
          batchId,
          idempotencyKey,
          digest,
          IMPORT_TEMPLATE_VERSION,
          sourceName,
          format,
          rowsToInsert.length,
          auth.user.id,
          auth.user.username,
        ]
      );
      for (const row of rowsToInsert) {
        await client.query(
          `INSERT INTO product_import_rows
            (batch_id, row_number, sheet_name, entity_type, operation, product_code, sku_code,
             action, error_code, error_message, raw_data, normalized_data, before_data, diff,
             price_change, resulting_product_id, resulting_sku_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12::jsonb, $13::jsonb,
                   $14::jsonb, $15, $16, $17)`,
          [
            row.batch_id,
            row.row_number,
            row.sheet_name,
            row.entity_type,
            row.operation,
            row.product_code,
            row.sku_code,
            row.action,
            row.error_code,
            row.error_message,
            row.raw_data,
            row.normalized_data,
            row.before_data,
            row.diff,
            row.price_change,
            row.resulting_product_id,
            row.resulting_sku_id,
          ]
        );
      }
      await writeAudit(client, {
        actorType: 'internal',
        actorId: auth.user.id,
        actorLabel: auth.user.username,
        action: 'PREVIEW_PRODUCT_IMPORT',
        targetType: 'product_import_batch',
        targetId: batchId,
        details: {
          rows: rowsToInsert.length,
          errors: rowsToInsert.filter(row => row.action === 'ERROR').length,
          format,
          mode,
          sourceName,
        },
      });
      return loadBatchDto(client, batchId);
    });
  } catch (error) {
    if (
      error &&
      typeof error === 'object' &&
      'code' in error &&
      (error as { code?: string }).code === '23505'
    ) {
      const replay = await pool.query('SELECT * FROM product_import_batches WHERE idempotency_key = $1', [
        idempotencyKey,
      ]);
      if (
        replay.rows[0] &&
        replay.rows[0].created_by_user_id === auth.user.id &&
        replay.rows[0].payload_digest === digest
      ) {
        return loadBatchDto(pool, replay.rows[0].id);
      }
      throw new HttpError(
        409,
        'idempotency_conflict',
        'This idempotencyKey was already used with a different payload or actor.'
      );
    }
    throw error;
  }
}

// --- Commit ------------------------------------------------------------------

async function requireBatchForWrite(
  client: PoolClient,
  auth: AuthContext,
  batchId: string
): Promise<Record<string, any>> {
  if (!UUID_RE.test(batchId)) throw new HttpError(404, 'import_not_found', 'Product import batch not found.');
  const batch = await client.query('SELECT * FROM product_import_batches WHERE id = $1 FOR UPDATE', [batchId]);
  if (!batch.rows[0]) throw new HttpError(404, 'import_not_found', 'Product import batch not found.');
  const isAdmin = auth.user.roles.includes('admin');
  if (batch.rows[0].created_by_user_id !== auth.user.id && !isAdmin) {
    throw new HttpError(403, 'forbidden', 'Only the preview creator or an administrator can change this import batch.');
  }
  return batch.rows[0] as Record<string, any>;
}

function batchInfo(batch: Record<string, any>): ProductImportBatchDto {
  return batchDto(batch);
}

export async function cancelProductImport(
  pool: DbPool,
  auth: AuthContext,
  batchId: string
): Promise<{ batch: ProductImportBatchDto }> {
  assertPermission(auth, CATALOG_PERMISSIONS.write, 'Cancelling a product import requires catalog.write.');
  return withTransaction(pool, async client => {
    const batch = await requireBatchForWrite(client, auth, batchId);
    if (batch.status === 'COMMITTED') {
      throw new HttpError(409, 'import_already_committed', 'A committed import cannot be cancelled.');
    }
    if (batch.status !== 'CANCELLED') {
      await client.query(
        "UPDATE product_import_batches SET status = 'CANCELLED' WHERE id = $1",
        [batchId]
      );
      await writeAudit(client, {
        actorType: 'internal',
        actorId: auth.user.id,
        actorLabel: auth.user.username,
        action: 'CANCEL_PRODUCT_IMPORT',
        targetType: 'product_import_batch',
        targetId: batchId,
        details: {},
      });
    }
    const updated = await client.query('SELECT * FROM product_import_batches WHERE id = $1', [batchId]);
    return { batch: batchInfo(updated.rows[0]) };
  });
}

async function readStoredCommitResult(
  client: PoolClient,
  batchId: string
): Promise<ProductImportCommitResultDto | null> {
  const stored = await client.query<{ result: ProductImportCommitResultDto }>(
    'SELECT result FROM product_import_commit_results WHERE batch_id = $1',
    [batchId]
  );
  return stored.rows[0]?.result ?? null;
}

interface CommitRow {
  row_number: number;
  entity_type: EntityType;
  action: RowAction;
  product_code: string | null;
  sku_code: string | null;
  before_data: Record<string, unknown> | null;
  normalized_data: Record<string, any>;
  resulting_product_id: string | null;
  resulting_sku_id: string | null;
}

/**
 * Applies a clean preview batch in one transaction. Re-checks:
 *   - catalog.write (route) and pricing.base.write when the batch changes prices;
 *   - preview expiry, creator binding, no ERROR rows;
 *   - current data still equals the previewed `before_data` (else 409 preview_stale);
 *   - every touched published product still satisfies the publish conditions;
 *   - new products are drafts; published products keep their published flag.
 * The immutable result is stored so a repeated commit returns the first outcome.
 */
export async function commitProductImport(
  pool: DbPool,
  auth: AuthContext,
  batchId: string
): Promise<{ result: ProductImportCommitResultDto }> {
  assertPermission(auth, CATALOG_PERMISSIONS.write, 'Committing a product import requires catalog.write.');
  return withTransaction(pool, async client => {
    const batch = await requireBatchForWrite(client, auth, batchId);
    if (batch.status === 'COMMITTED') {
      const stored = await readStoredCommitResult(client, batchId);
      const committedAt = batch.committed_at
        ? new Date(batch.committed_at).toISOString()
        : new Date().toISOString();
      const result: ProductImportCommitResultDto = stored
        ? { ...stored, alreadyCommitted: true }
        : {
            batchId,
            status: 'COMMITTED',
            alreadyCommitted: true,
            committedAt,
            summary: { create: 0, update: 0, noChange: 0, error: 0, skip: 0, priceChanges: 0 },
            createdProductIds: [],
            updatedProductIds: [],
            createdSkuIds: [],
            updatedSkuIds: [],
          };
      return { result };
    }
    if (batch.status === 'CANCELLED') {
      throw new HttpError(409, 'import_cancelled', 'This import batch was cancelled.');
    }
    if (batch.status === 'FAILED') {
      throw new HttpError(409, 'import_failed', 'This import batch failed and cannot be committed.');
    }
    const nowRow = await client.query<{ now: Date }>('SELECT now() AS now');
    if (new Date(batch.preview_expires_at).getTime() <= nowRow.rows[0]!.now.getTime()) {
      throw new HttpError(409, 'preview_expired', 'This preview has expired; create a new preview before committing.');
    }
    const rowsResult = await client.query<CommitRow>(
      `SELECT row_number, entity_type, action, product_code, sku_code, before_data, normalized_data,
              resulting_product_id, resulting_sku_id
       FROM product_import_rows WHERE batch_id = $1 ORDER BY row_number`,
      [batchId]
    );
    const rows = rowsResult.rows;
    const errorRows = rows.filter(row => row.action === 'ERROR');
    if (errorRows.length > 0) {
      throw new HttpError(409, 'import_has_errors', 'The import batch contains error rows; fix them and create a new preview.', undefined, {
        errorRows: errorRows.map(row => ({
          rowNumber: row.row_number,
          productCode: row.product_code,
          skuCode: row.sku_code,
        })),
      });
    }
    const hasPriceChange = rows.some(
      row =>
        row.entity_type === 'SKU' &&
        (row.action === 'CREATE' || row.action === 'UPDATE') &&
        (row.before_data === null || Number(row.before_data.basePriceCents) !== Number(row.normalized_data.basePriceCents))
    );
    if (hasPriceChange) {
      assertPermission(
        auth,
        CATALOG_PERMISSIONS.basePriceWrite,
        'Committing base price changes requires pricing.base.write.'
      );
    }

    // --- Staleness checks (compare current state with previewed before_data) --
    // Products created earlier in this same batch do not exist in the DB yet,
    // so SKU/packaging staleness checks must treat them as expected-new.
    const batchCreatedProductIds = new Set(
      rows
        .filter(row => row.entity_type === 'PRODUCT' && row.action === 'CREATE')
        .map(row => row.resulting_product_id)
        .filter((id): id is string => Boolean(id))
    );
    const stale: Array<{ rowNumber: number; reason: string }> = [];
    for (const row of rows) {
      if (row.action === 'NO_CHANGE' || row.action === 'SKIP') continue;
      if (row.entity_type === 'PRODUCT') {
        if (!row.product_code) continue;
        const current = await client.query<ProductSnapshotRow>(
          'SELECT * FROM products WHERE product_code = $1',
          [row.product_code]
        );
        if (row.action === 'CREATE') {
          if (current.rows[0]) stale.push({ rowNumber: row.row_number, reason: 'product now exists' });
        } else {
          // Compare only the catalogue fields captured in before_data;
          // translations are tracked separately and do not block staleness.
          const expectedBefore: Record<string, unknown> = {};
          for (const field of PRODUCT_SNAPSHOT_FIELDS) {
            expectedBefore[field] = (row.before_data as Record<string, unknown> | null)?.[field] ?? null;
          }
          if (
            !current.rows[0] ||
            canonicalSnapshot(productSnapshot(current.rows[0])) !== canonicalSnapshot(expectedBefore)
          ) {
            stale.push({ rowNumber: row.row_number, reason: 'product changed since preview' });
          }
        }
      } else if (row.entity_type === 'SKU') {
        if (!row.sku_code) continue;
        const current = await client.query<SkuSnapshotRow>(
          'SELECT * FROM product_skus WHERE sku_code = $1',
          [row.sku_code]
        );
        if (row.action === 'CREATE') {
          if (current.rows[0]) stale.push({ rowNumber: row.row_number, reason: 'SKU now exists' });
          else {
            const productId = row.normalized_data.productId as string;
            if (!batchCreatedProductIds.has(productId)) {
              const product = await client.query('SELECT 1 FROM products WHERE id = $1', [productId]);
              if (!product.rowCount) stale.push({ rowNumber: row.row_number, reason: 'product no longer exists' });
            }
          }
        } else {
          if (!current.rows[0] || canonicalSnapshot(skuSnapshot(current.rows[0])) !== canonicalSnapshot(row.before_data)) {
            stale.push({ rowNumber: row.row_number, reason: 'SKU changed since preview' });
          }
        }
      } else if (row.entity_type === 'PACKAGING' || row.entity_type === 'SKU_PACKAGING') {
        const data = row.normalized_data as unknown as PackagingAfter;
        if (data.mode === 'defaults') {
          const current = await client.query<PackagingSnapshotRow>(
            'SELECT * FROM product_packaging_defaults WHERE product_id = $1',
            [data.productId]
          );
          if (canonicalSnapshot(packagingSnapshot(current.rows[0], true)) !== canonicalSnapshot(row.before_data)) {
            stale.push({ rowNumber: row.row_number, reason: 'product packaging changed since preview' });
          }
        } else {
          const current = await client.query<PackagingSnapshotRow>(
            'SELECT * FROM sku_packaging_overrides WHERE sku_id = $1',
            [data.skuId]
          );
          if (canonicalSnapshot(packagingSnapshot(current.rows[0], false)) !== canonicalSnapshot(row.before_data)) {
            stale.push({ rowNumber: row.row_number, reason: 'SKU packaging changed since preview' });
          }
        }
      }
    }
    if (stale.length > 0) {
      throw new HttpError(
        409,
        'preview_stale',
        'The catalogue changed after this preview; create a new preview before committing.',
        undefined,
        { staleRows: stale }
      );
    }

    // --- Apply ------------------------------------------------------------
    const createdProductIds: string[] = [];
    const updatedProductIds: string[] = [];
    const createdSkuIds: string[] = [];
    const updatedSkuIds: string[] = [];
    const affectedPublishedProducts = new Set<string>();
    const importReason = `Product import batch ${batchId}`.slice(0, 500);

    for (const row of rows) {
      if (row.action === 'NO_CHANGE' || row.action === 'SKIP') continue;
      if (row.entity_type === 'PRODUCT') {
        const after = row.normalized_data as unknown as ProductAfter;
        if (row.action === 'CREATE') {
          const id = row.resulting_product_id ?? randomUUID();
          await client.query(
            `INSERT INTO products
              (id, brand_id, product_code, title, title_en, description, description_en,
               category, style, material, capacity_or_size, series_id, published, created_by)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, false, $13)`,
            [
              id,
              after.brandId,
              after.productCode,
              after.title,
              after.titleEn,
              after.description,
              after.descriptionEn,
              after.category,
              after.style,
              after.material,
              after.capacityOrSize,
              after.seriesId,
              auth.user.id,
            ]
          );
          for (const [locale, translation] of Object.entries(after.translations ?? {})) {
            await client.query(
              `INSERT INTO product_translations
                (product_id, locale, title, description, style, material, capacity_or_size, category, updated_by_user_id)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
              [
                id,
                locale,
                translation.title,
                translation.description,
                translation.style,
                translation.material,
                translation.capacityOrSize,
                translation.category,
                auth.user.id,
              ]
            );
          }
          await recordCatalogEvent(client, {
            entityType: 'PRODUCT',
            entityId: id,
            productId: id,
            fieldName: 'product',
            before: null,
            after: after,
            changeSource: 'IMPORT',
            importBatchId: batchId,
            auth,
            reason: importReason,
          });
          await writeAudit(client, {
            actorType: 'internal',
            actorId: auth.user.id,
            actorLabel: auth.user.username,
            action: 'IMPORT_CREATE_PRODUCT',
            targetType: 'product',
            targetId: id,
            details: { batchId, productCode: after.productCode },
          });
          createdProductIds.push(id);
        } else {
          const id = row.resulting_product_id ?? row.normalized_data.productId ?? '';
          const before = row.before_data ?? {};
          await client.query(
            `UPDATE products SET
               brand_id = $2, title = $3, title_en = $4, description = $5, description_en = $6,
               category = $7, style = $8, material = $9, capacity_or_size = $10, series_id = $11,
               updated_at = now()
             WHERE id = $1`,
            [
              id,
              after.brandId,
              after.title,
              after.titleEn,
              after.description,
              after.descriptionEn,
              after.category,
              after.style,
              after.material,
              after.capacityOrSize,
              after.seriesId,
            ]
          );
          for (const locale of after.translationDeletes ?? []) {
            await client.query('DELETE FROM product_translations WHERE product_id = $1 AND locale = $2', [id, locale]);
          }
          for (const [locale, translation] of Object.entries(after.translations ?? {})) {
            const serialized = JSON.stringify(translation);
            if (JSON.stringify((before.translations as Record<string, unknown> | undefined)?.[locale] ?? null) === serialized) {
              continue;
            }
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
                id,
                locale,
                translation.title,
                translation.description,
                translation.style,
                translation.material,
                translation.capacityOrSize,
                translation.category,
                auth.user.id,
              ]
            );
          }
          const changed = await recordFieldChanges(client, {
            entityType: 'PRODUCT',
            entityId: id,
            productId: id,
            fields: [...PRODUCT_SNAPSHOT_FIELDS],
            before: before as Record<string, unknown>,
            after: {
              productCode: after.productCode,
              brandId: after.brandId,
              title: after.title,
              titleEn: after.titleEn,
              description: after.description,
              descriptionEn: after.descriptionEn,
              category: after.category,
              style: after.style,
              material: after.material,
              capacityOrSize: after.capacityOrSize,
              seriesId: after.seriesId,
            },
            changeSource: 'IMPORT',
            importBatchId: batchId,
            auth,
            reason: importReason,
          });
          for (const locale of CATALOG_LOCALES_KEYS) {
            const beforeTranslation = (before.translations as Record<string, unknown> | undefined)?.[locale] ?? null;
            const afterTranslation = after.translations?.[locale] ?? null;
            if (JSON.stringify(beforeTranslation) === JSON.stringify(afterTranslation)) continue;
            await recordCatalogEvent(client, {
              entityType: 'TRANSLATION',
              entityId: id,
              productId: id,
              fieldName: `translations.${locale}`,
              before: beforeTranslation,
              after: afterTranslation,
              changeSource: 'IMPORT',
              importBatchId: batchId,
              auth,
              reason: importReason,
            });
          }
          await writeAudit(client, {
            actorType: 'internal',
            actorId: auth.user.id,
            actorLabel: auth.user.username,
            action: 'IMPORT_UPDATE_PRODUCT',
            targetType: 'product',
            targetId: id,
            details: { batchId, productCode: after.productCode, changedFields: changed },
          });
          updatedProductIds.push(id);
          if (after.productCode && (row.before_data as Record<string, unknown>)?.productCode) {
            const currentPublished = await client.query<{ published: boolean }>(
              'SELECT published FROM products WHERE id = $1',
              [id]
            );
            if (currentPublished.rows[0]?.published) affectedPublishedProducts.add(id);
          }
        }
      } else if (row.entity_type === 'SKU') {
        const after = row.normalized_data as unknown as SkuAfter;
        if (row.action === 'CREATE') {
          const skuId = row.resulting_sku_id ?? randomUUID();
          await client.query(
            `INSERT INTO product_skus
              (id, product_id, sku_code, color_name, color_name_en, color_hex,
               base_price_cents, sellable_status, image_id, sort_order)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NULL, $9)`,
            [
              skuId,
              after.productId,
              after.skuCode,
              after.colorName,
              after.colorNameEn,
              after.colorHex,
              after.basePriceCents,
              after.sellableStatus,
              after.sortOrder,
            ]
          );
          await client.query(
            `INSERT INTO sku_price_history
              (id, sku_id, old_base_price_cents, new_base_price_cents, change_source,
               import_batch_id, reason, changed_by_user_id, changed_by_label)
             VALUES ($1, $2, NULL, $3, 'IMPORT', $4, $5, $6, $7)`,
            [randomUUID(), skuId, after.basePriceCents, batchId, importReason, auth.user.id, auth.user.username]
          );
          await recordCatalogEvent(client, {
            entityType: 'SKU',
            entityId: skuId,
            productId: after.productId,
            skuId,
            fieldName: 'sku',
            before: null,
            after: after,
            changeSource: 'IMPORT',
            importBatchId: batchId,
            auth,
            reason: importReason,
          });
          await writeAudit(client, {
            actorType: 'internal',
            actorId: auth.user.id,
            actorLabel: auth.user.username,
            action: 'IMPORT_CREATE_SKU',
            targetType: 'product_sku',
            targetId: skuId,
            details: { batchId, skuCode: after.skuCode, productCode: after.productCode },
          });
          createdSkuIds.push(skuId);
          const product = await client.query<{ published: boolean }>(
            'SELECT published FROM products WHERE id = $1',
            [after.productId]
          );
          if (product.rows[0]?.published) affectedPublishedProducts.add(after.productId);
        } else {
          const skuId = row.resulting_sku_id ?? after.skuId!;
          const before = (row.before_data ?? {}) as Record<string, unknown>;
          await client.query(
            `UPDATE product_skus SET
               color_name = $2, color_name_en = $3, color_hex = $4, base_price_cents = $5,
               sellable_status = $6, sort_order = $7, updated_at = now()
             WHERE id = $1`,
            [
              skuId,
              after.colorName,
              after.colorNameEn,
              after.colorHex,
              after.basePriceCents,
              after.sellableStatus,
              after.sortOrder,
            ]
          );
          if (Number(before.basePriceCents) !== after.basePriceCents) {
            await client.query(
              `INSERT INTO sku_price_history
                (id, sku_id, old_base_price_cents, new_base_price_cents, change_source,
                 import_batch_id, reason, changed_by_user_id, changed_by_label)
               VALUES ($1, $2, $3, $4, 'IMPORT', $5, $6, $7, $8)`,
              [
                randomUUID(),
                skuId,
                Number(before.basePriceCents),
                after.basePriceCents,
                batchId,
                importReason,
                auth.user.id,
                auth.user.username,
              ]
            );
          }
          const changed = await recordFieldChanges(client, {
            entityType: 'SKU',
            entityId: skuId,
            productId: after.productId,
            skuId,
            fields: ['colorName', 'colorNameEn', 'colorHex', 'basePriceCents', 'sellableStatus', 'sortOrder'],
            before: before as Record<string, unknown>,
            after: {
              colorName: after.colorName,
              colorNameEn: after.colorNameEn,
              colorHex: after.colorHex,
              basePriceCents: after.basePriceCents,
              sellableStatus: after.sellableStatus,
              sortOrder: after.sortOrder,
            },
            changeSource: 'IMPORT',
            importBatchId: batchId,
            auth,
            reason: importReason,
          });
          await writeAudit(client, {
            actorType: 'internal',
            actorId: auth.user.id,
            actorLabel: auth.user.username,
            action: 'IMPORT_UPDATE_SKU',
            targetType: 'product_sku',
            targetId: skuId,
            details: { batchId, skuCode: after.skuCode, changedFields: changed },
          });
          updatedSkuIds.push(skuId);
          const product = await client.query<{ published: boolean }>(
            'SELECT published FROM products WHERE id = $1',
            [after.productId]
          );
          if (product.rows[0]?.published) affectedPublishedProducts.add(after.productId);
        }
      } else if (row.entity_type === 'PACKAGING' || row.entity_type === 'SKU_PACKAGING') {
        const data = row.normalized_data as unknown as PackagingAfter;
        const before = row.before_data ?? {};
        const values = data.values;
        if (data.mode === 'defaults') {
          await client.query(
            `INSERT INTO product_packaging_defaults
              (product_id, packaging_type, units_per_carton, carton_length_cm, carton_width_cm,
               carton_height_cm, carton_gross_weight_kg, carton_net_weight_kg, hs_code,
               customs_name_en, customs_name_zh, customs_material, customs_origin_country,
               customs_unit, customs_usage, declaration_elements, updated_by_user_id)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16::jsonb, $17)
             ON CONFLICT (product_id) DO UPDATE SET
               packaging_type = EXCLUDED.packaging_type, units_per_carton = EXCLUDED.units_per_carton,
               carton_length_cm = EXCLUDED.carton_length_cm, carton_width_cm = EXCLUDED.carton_width_cm,
               carton_height_cm = EXCLUDED.carton_height_cm, carton_gross_weight_kg = EXCLUDED.carton_gross_weight_kg,
               carton_net_weight_kg = EXCLUDED.carton_net_weight_kg, hs_code = EXCLUDED.hs_code,
               customs_name_en = EXCLUDED.customs_name_en, customs_name_zh = EXCLUDED.customs_name_zh,
               customs_material = EXCLUDED.customs_material, customs_origin_country = EXCLUDED.customs_origin_country,
               customs_unit = EXCLUDED.customs_unit, customs_usage = EXCLUDED.customs_usage,
               declaration_elements = EXCLUDED.declaration_elements,
               updated_by_user_id = EXCLUDED.updated_by_user_id, updated_at = now()`,
            [
              data.productId,
              values.packagingType ?? '',
              values.unitsPerCarton ?? null,
              values.cartonLengthCm ?? null,
              values.cartonWidthCm ?? null,
              values.cartonHeightCm ?? null,
              values.cartonGrossWeightKg ?? null,
              values.cartonNetWeightKg ?? null,
              values.hsCode ?? '',
              values.customsNameEn ?? '',
              values.customsNameZh ?? '',
              values.customsMaterial ?? '',
              values.customsOriginCountry ?? '',
              values.customsUnit ?? '',
              values.customsUsage ?? '',
              JSON.stringify(values.declarationElements ?? {}),
              auth.user.id,
            ]
          );
          await recordFieldChanges(client, {
            entityType: 'PACKAGING_DEFAULT',
            entityId: data.productId,
            productId: data.productId,
            fields: [...PACKAGING_FIELDS],
            before: before as Record<string, unknown>,
            after: values,
            changeSource: 'IMPORT',
            importBatchId: batchId,
            auth,
            reason: importReason,
          });
        } else {
          if (data.deleteRow) {
            await client.query('DELETE FROM sku_packaging_overrides WHERE sku_id = $1', [data.skuId]);
          } else {
            await client.query(
              `INSERT INTO sku_packaging_overrides
                (sku_id, packaging_type, units_per_carton, carton_length_cm, carton_width_cm,
                 carton_height_cm, carton_gross_weight_kg, carton_net_weight_kg, hs_code,
                 customs_name_en, customs_name_zh, customs_material, customs_origin_country,
                 customs_unit, customs_usage, declaration_elements, updated_by_user_id)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16::jsonb, $17)
               ON CONFLICT (sku_id) DO UPDATE SET
                 packaging_type = EXCLUDED.packaging_type, units_per_carton = EXCLUDED.units_per_carton,
                 carton_length_cm = EXCLUDED.carton_length_cm, carton_width_cm = EXCLUDED.carton_width_cm,
                 carton_height_cm = EXCLUDED.carton_height_cm, carton_gross_weight_kg = EXCLUDED.carton_gross_weight_kg,
                 carton_net_weight_kg = EXCLUDED.carton_net_weight_kg, hs_code = EXCLUDED.hs_code,
                 customs_name_en = EXCLUDED.customs_name_en, customs_name_zh = EXCLUDED.customs_name_zh,
                 customs_material = EXCLUDED.customs_material, customs_origin_country = EXCLUDED.customs_origin_country,
                 customs_unit = EXCLUDED.customs_unit, customs_usage = EXCLUDED.customs_usage,
                 declaration_elements = EXCLUDED.declaration_elements,
                 updated_by_user_id = EXCLUDED.updated_by_user_id, updated_at = now()`,
              [
                data.skuId,
                values.packagingType ?? null,
                values.unitsPerCarton ?? null,
                values.cartonLengthCm ?? null,
                values.cartonWidthCm ?? null,
                values.cartonHeightCm ?? null,
                values.cartonGrossWeightKg ?? null,
                values.cartonNetWeightKg ?? null,
                values.hsCode ?? null,
                values.customsNameEn ?? null,
                values.customsNameZh ?? null,
                values.customsMaterial ?? null,
                values.customsOriginCountry ?? null,
                values.customsUnit ?? null,
                values.customsUsage ?? null,
                values.declarationElements === null || values.declarationElements === undefined
                  ? null
                  : JSON.stringify(values.declarationElements),
                auth.user.id,
              ]
            );
          }
          await recordFieldChanges(client, {
            entityType: 'SKU_PACKAGING_OVERRIDE',
            entityId: data.skuId!,
            productId: data.productId,
            skuId: data.skuId,
            fields: [...PACKAGING_FIELDS],
            before: before as Record<string, unknown>,
            after: data.deleteRow ? Object.fromEntries(PACKAGING_FIELDS.map(field => [field, null])) : values,
            changeSource: 'IMPORT',
            importBatchId: batchId,
            auth,
            reason: importReason,
          });
        }
        await writeAudit(client, {
          actorType: 'internal',
          actorId: auth.user.id,
          actorLabel: auth.user.username,
          action: data.mode === 'defaults' ? 'IMPORT_UPDATE_PRODUCT_PACKAGING' : 'IMPORT_UPDATE_SKU_PACKAGING',
          targetType: data.mode === 'defaults' ? 'product' : 'product_sku',
          targetId: data.mode === 'defaults' ? data.productId : (data.skuId ?? data.productId),
          details: { batchId, productCode: data.productCode, skuCode: data.skuCode },
        });
      }
    }

    // --- Re-verify publish conditions on every affected published product ---
    for (const productId of affectedPublishedProducts) {
      const product = await client.query<{ published: boolean; product_code: string }>(
        'SELECT published, product_code FROM products WHERE id = $1',
        [productId]
      );
      if (!product.rows[0]?.published) continue;
      const { failures } = await inspectPublishRequirements(client, productId);
      if (failures.length > 0) {
        throw new HttpError(
          409,
          'publish_condition_violation',
          `The import would leave published product ${product.rows[0].product_code} without required images/SKUs; whole batch rejected.`,
          undefined,
          {
            productId,
            productCode: product.rows[0].product_code,
            reasons: failures.map(failure => ({
              code: failure.code,
              message: failure.message,
              ...(failure.skuCodes ? { skuCodes: failure.skuCodes } : {}),
            })),
          }
        );
      }
    }

    const committedAt = new Date().toISOString();
    const summary: ProductImportSummaryDto = {
      create: rows.filter(row => row.action === 'CREATE').length,
      update: rows.filter(row => row.action === 'UPDATE').length,
      noChange: rows.filter(row => row.action === 'NO_CHANGE').length,
      error: 0,
      skip: rows.filter(row => row.action === 'SKIP').length,
      priceChanges: rows.filter(
        row =>
          row.action === 'CREATE' ||
          (row.entity_type === 'SKU' &&
            row.action === 'UPDATE' &&
            Number((row.before_data as Record<string, unknown> | null)?.basePriceCents) !==
              Number(row.normalized_data.basePriceCents))
      ).length,
    };
    const result: ProductImportCommitResultDto = {
      batchId,
      status: 'COMMITTED',
      alreadyCommitted: false,
      committedAt,
      summary,
      createdProductIds,
      updatedProductIds,
      createdSkuIds,
      updatedSkuIds,
    };
    await client.query(
      `UPDATE product_import_batches
       SET status = 'COMMITTED', committed_at = now(), committed_by_user_id = $2,
           committed_by_label = $3
       WHERE id = $1`,
      [batchId, auth.user.id, auth.user.username]
    );
    await client.query(
      `INSERT INTO product_import_commit_results (batch_id, committed_at, result)
       VALUES ($1, now(), $2::jsonb)`,
      [batchId, JSON.stringify(result)]
    );
    await writeAudit(client, {
      actorType: 'internal',
      actorId: auth.user.id,
      actorLabel: auth.user.username,
      action: 'IMPORT_PRODUCTS',
      targetType: 'product_import_batch',
      targetId: batchId,
      details: {
        summary,
        createdProductIds,
        updatedProductIds,
        createdSkuIds,
        updatedSkuIds,
      },
    });
    return { result };
  });
}

const CATALOG_LOCALES_KEYS = ['en', 'zh-CN', 'es', 'fr'] as const;
