import type { DbPool } from '../db/pool.js';
import { withTransaction } from '../db/transaction.js';
import { HttpError } from '../http/errors.js';
import type { AuthContext } from '../auth/types.js';
import { writeAudit } from '../audit/audit.js';
import { assertPermission, CATALOG_PERMISSIONS } from './permissions.js';
import { recordFieldChanges } from './history.js';

/**
 * P03 packaging & customs defaults with SKU overrides.
 *
 * Product defaults (`product_packaging_defaults`) are the base values. A SKU
 * override row (`sku_packaging_overrides`) stores NULL for "inherit product
 * default"; an empty string for a text field is an EXPLICIT clear (U09 clear
 * protocol). Numeric overrides can only be set or inherited, never "cleared"
 * to empty. Effective packaging = override ?? default per field.
 *
 * API input semantics (PUT):
 *   - omitted / undefined: leave the stored value unchanged;
 *   - product defaults: null clears a numeric default to NULL, text null/'' sets
 *     '', declarationElements null/{} sets {}; values are stored as sent;
 *   - SKU overrides: null = inherit (removes the override); text '' = explicit
 *     clear (override stored as ''); numbers: a value or null (inherit);
 *     declarationElements: object or null (inherit).
 */

export const PACKAGING_TEXT_FIELDS = [
  'packagingType',
  'hsCode',
  'customsNameEn',
  'customsNameZh',
  'customsMaterial',
  'customsUnit',
  'customsUsage',
] as const;

export const PACKAGING_NUMERIC_FIELDS = [
  'unitsPerCarton',
  'cartonLengthCm',
  'cartonWidthCm',
  'cartonHeightCm',
  'cartonGrossWeightKg',
  'cartonNetWeightKg',
] as const;

export type PackagingTextField = (typeof PACKAGING_TEXT_FIELDS)[number];
export type PackagingNumericField = (typeof PACKAGING_NUMERIC_FIELDS)[number];
export const PACKAGING_ORIGIN_FIELD = 'customsOriginCountry' as const;
export const PACKAGING_JSON_FIELD = 'declarationElements' as const;

export interface PackagingDto {
  packagingType: string;
  unitsPerCarton: number | null;
  cartonLengthCm: number | null;
  cartonWidthCm: number | null;
  cartonHeightCm: number | null;
  cartonGrossWeightKg: number | null;
  cartonNetWeightKg: number | null;
  cartonCbm: number | null;
  hsCode: string;
  customsNameEn: string;
  customsNameZh: string;
  customsMaterial: string;
  customsOriginCountry: string;
  customsUnit: string;
  customsUsage: string;
  declarationElements: Record<string, unknown>;
}

export interface SkuPackagingOverrideDto {
  packagingType: string | null;
  unitsPerCarton: number | null;
  cartonLengthCm: number | null;
  cartonWidthCm: number | null;
  cartonHeightCm: number | null;
  cartonGrossWeightKg: number | null;
  cartonNetWeightKg: number | null;
  cartonCbm: number | null;
  hsCode: string | null;
  customsNameEn: string | null;
  customsNameZh: string | null;
  customsMaterial: string | null;
  customsOriginCountry: string | null;
  customsUnit: string | null;
  customsUsage: string | null;
  declarationElements: Record<string, unknown> | null;
}

export type PackagingInput = Record<string, unknown>;

export interface PackagingValues {
  packagingType: string | null;
  unitsPerCarton: number | null;
  cartonLengthCm: number | null;
  cartonWidthCm: number | null;
  cartonHeightCm: number | null;
  cartonGrossWeightKg: number | null;
  cartonNetWeightKg: number | null;
  hsCode: string | null;
  customsNameEn: string | null;
  customsNameZh: string | null;
  customsMaterial: string | null;
  customsOriginCountry: string | null;
  customsUnit: string | null;
  customsUsage: string | null;
  declarationElements: Record<string, unknown> | null;
}

const ALL_FIELDS = [
  ...PACKAGING_TEXT_FIELDS,
  ...PACKAGING_NUMERIC_FIELDS,
  PACKAGING_ORIGIN_FIELD,
  PACKAGING_JSON_FIELD,
] as const;

type FieldName = (typeof ALL_FIELDS)[number];

const EMPTY_DEFAULTS: PackagingDto = {
  packagingType: '',
  unitsPerCarton: null,
  cartonLengthCm: null,
  cartonWidthCm: null,
  cartonHeightCm: null,
  cartonGrossWeightKg: null,
  cartonNetWeightKg: null,
  cartonCbm: null,
  hsCode: '',
  customsNameEn: '',
  customsNameZh: '',
  customsMaterial: '',
  customsOriginCountry: '',
  customsUnit: '',
  customsUsage: '',
  declarationElements: {},
};

const DECIMAL_PATTERNS: Record<string, RegExp> = {
  cartonLengthCm: /^\d{1,4}(\.\d{1,2})?$/,
  cartonWidthCm: /^\d{1,4}(\.\d{1,2})?$/,
  cartonHeightCm: /^\d{1,4}(\.\d{1,2})?$/,
  cartonGrossWeightKg: /^\d{1,6}(\.\d{1,3})?$/,
  cartonNetWeightKg: /^\d{1,6}(\.\d{1,3})?$/,
};

const TEXT_MAX: Record<string, number> = {
  packagingType: 80,
  hsCode: 32,
  customsNameEn: 200,
  customsNameZh: 200,
  customsMaterial: 200,
  customsUnit: 32,
  customsUsage: 200,
};

const MAX_DECLARATION_BYTES = 4000;

function present(body: PackagingInput, field: FieldName): boolean {
  return Object.prototype.hasOwnProperty.call(body, field) && body[field] !== undefined;
}

function parseText(field: PackagingTextField, value: unknown, mode: 'defaults' | 'override'): string | null {
  if (value === null) {
    return mode === 'defaults' ? '' : null;
  }
  if (typeof value !== 'string') {
    throw new HttpError(400, 'invalid_packaging', `${field} must be text or null.`);
  }
  const trimmed = value.trim();
  if (trimmed.length > TEXT_MAX[field]!) {
    throw new HttpError(400, 'invalid_packaging', `${field} must be at most ${TEXT_MAX[field]} characters.`);
  }
  return trimmed;
}

function parseOrigin(value: unknown, mode: 'defaults' | 'override'): string | null {
  if (value === null) return mode === 'defaults' ? '' : null;
  if (typeof value !== 'string') {
    throw new HttpError(400, 'invalid_packaging', 'customsOriginCountry must be text or null.');
  }
  const trimmed = value.trim().toUpperCase();
  if (trimmed !== '' && !/^[A-Z]{3}$/.test(trimmed)) {
    throw new HttpError(
      400,
      'invalid_packaging',
      'customsOriginCountry must be an empty value or an ISO 3166-1 alpha-3 code.'
    );
  }
  return trimmed;
}

function parseNumeric(field: PackagingNumericField, value: unknown, mode: 'defaults' | 'override'): number | null {
  if (value === null) return null;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new HttpError(400, 'invalid_packaging', `${field} must be a number or null.`);
  }
  if (field === 'unitsPerCarton') {
    if (!Number.isInteger(value) || value < 1 || value > 100_000) {
      throw new HttpError(400, 'invalid_packaging', 'unitsPerCarton must be an integer from 1 to 100000.');
    }
    return value;
  }
  const pattern = DECIMAL_PATTERNS[field]!;
  const formatted = String(value);
  if (!pattern.test(formatted)) {
    const maxDecimals = field.includes('Weight') ? 3 : 2;
    throw new HttpError(
      400,
      'invalid_packaging',
      `${field} must be a positive number with at most ${maxDecimals} decimal places.`
    );
  }
  const max = field.includes('Weight') ? 100_000 : 1_000;
  const minExclusive = field === 'cartonLengthCm' || field === 'cartonWidthCm' || field === 'cartonHeightCm' || field.includes('Weight');
  if (value <= 0 || (minExclusive && value <= 0) || value > max) {
    throw new HttpError(400, 'invalid_packaging', `${field} must be greater than 0 and at most ${max}.`);
  }
  return value;
}

function parseDeclarationElements(value: unknown, mode: 'defaults' | 'override'): Record<string, unknown> | null {
  if (value === null) return mode === 'defaults' ? {} : null;
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new HttpError(400, 'invalid_packaging', 'declarationElements must be a JSON object or null.');
  }
  const serialized = JSON.stringify(value);
  if (serialized.length > MAX_DECLARATION_BYTES) {
    throw new HttpError(400, 'invalid_packaging', `declarationElements must be at most ${MAX_DECLARATION_BYTES} bytes.`);
  }
  return value as Record<string, unknown>;
}

function applyInput(
  current: PackagingValues,
  body: PackagingInput,
  mode: 'defaults' | 'override'
): PackagingValues {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new HttpError(400, 'invalid_packaging', 'Packaging payload must be a JSON object.');
  }
  const next: PackagingValues = { ...current };
  for (const field of PACKAGING_TEXT_FIELDS) {
    if (present(body, field)) next[field] = parseText(field, body[field], mode);
  }
  if (present(body, PACKAGING_ORIGIN_FIELD)) {
    next.customsOriginCountry = parseOrigin(body[PACKAGING_ORIGIN_FIELD], mode);
  }
  for (const field of PACKAGING_NUMERIC_FIELDS) {
    if (present(body, field)) next[field] = parseNumeric(field, body[field], mode);
  }
  if (present(body, PACKAGING_JSON_FIELD)) {
    next.declarationElements = parseDeclarationElements(body[PACKAGING_JSON_FIELD], mode);
  }
  return next;
}

function assertWeights(before: PackagingValues | null, after: PackagingValues, label: string): void {
  const gross = after.cartonGrossWeightKg;
  const net = after.cartonNetWeightKg;
  if (gross !== null && net !== null && gross < net) {
    throw new HttpError(
      400,
      'invalid_packaging',
      `${label}: cartonGrossWeightKg must be greater than or equal to cartonNetWeightKg.`
    );
  }
  void before;
}

function cbmFromDims(
  length: number | null,
  width: number | null,
  height: number | null
): number | null {
  if (length === null || width === null || height === null) return null;
  return Number(((length * width * height) / 1_000_000).toFixed(6));
}

function numeric(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function nullableText(value: unknown): string | null {
  return value === null || value === undefined ? null : String(value);
}

function parseJsonObject(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

interface ProductPackagingRow {
  product_id: string;
  packaging_type: string;
  units_per_carton: number | null;
  carton_length_cm: string | null;
  carton_width_cm: string | null;
  carton_height_cm: string | null;
  carton_gross_weight_kg: string | null;
  carton_net_weight_kg: string | null;
  carton_cbm: string | null;
  hs_code: string;
  customs_name_en: string;
  customs_name_zh: string;
  customs_material: string;
  customs_origin_country: string | null;
  customs_unit: string;
  customs_usage: string;
  declaration_elements: unknown;
}

interface SkuPackagingRow {
  sku_id: string;
  packaging_type: string | null;
  units_per_carton: number | null;
  carton_length_cm: string | null;
  carton_width_cm: string | null;
  carton_height_cm: string | null;
  carton_gross_weight_kg: string | null;
  carton_net_weight_kg: string | null;
  carton_cbm: string | null;
  hs_code: string | null;
  customs_name_en: string | null;
  customs_name_zh: string | null;
  customs_material: string | null;
  customs_origin_country: string | null;
  customs_unit: string | null;
  customs_usage: string | null;
  declaration_elements: unknown;
}

function productRowToValues(row: ProductPackagingRow | undefined): PackagingValues {
  if (!row) {
    return {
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
  }
  return {
    packagingType: row.packaging_type,
    unitsPerCarton: numeric(row.units_per_carton),
    cartonLengthCm: numeric(row.carton_length_cm),
    cartonWidthCm: numeric(row.carton_width_cm),
    cartonHeightCm: numeric(row.carton_height_cm),
    cartonGrossWeightKg: numeric(row.carton_gross_weight_kg),
    cartonNetWeightKg: numeric(row.carton_net_weight_kg),
    hsCode: row.hs_code,
    customsNameEn: row.customs_name_en,
    customsNameZh: row.customs_name_zh,
    customsMaterial: row.customs_material,
    customsOriginCountry: row.customs_origin_country ?? '',
    customsUnit: row.customs_unit,
    customsUsage: row.customs_usage,
    declarationElements: parseJsonObject(row.declaration_elements),
  };
}

function skuRowToValues(row: SkuPackagingRow | undefined): PackagingValues {
  if (!row) {
    return {
      packagingType: null,
      unitsPerCarton: null,
      cartonLengthCm: null,
      cartonWidthCm: null,
      cartonHeightCm: null,
      cartonGrossWeightKg: null,
      cartonNetWeightKg: null,
      hsCode: null,
      customsNameEn: null,
      customsNameZh: null,
      customsMaterial: null,
      customsOriginCountry: null,
      customsUnit: null,
      customsUsage: null,
      declarationElements: null,
    };
  }
  return {
    packagingType: row.packaging_type,
    unitsPerCarton: numeric(row.units_per_carton),
    cartonLengthCm: numeric(row.carton_length_cm),
    cartonWidthCm: numeric(row.carton_width_cm),
    cartonHeightCm: numeric(row.carton_height_cm),
    cartonGrossWeightKg: numeric(row.carton_gross_weight_kg),
    cartonNetWeightKg: numeric(row.carton_net_weight_kg),
    hsCode: row.hs_code,
    customsNameEn: row.customs_name_en,
    customsNameZh: row.customs_name_zh,
    customsMaterial: row.customs_material,
    customsOriginCountry: row.customs_origin_country,
    customsUnit: row.customs_unit,
    customsUsage: row.customs_usage,
    declarationElements:
      row.declaration_elements === null || row.declaration_elements === undefined
        ? null
        : parseJsonObject(row.declaration_elements),
  };
}

function valuesToDefaults(values: PackagingValues): PackagingDto {
  return {
    packagingType: values.packagingType ?? '',
    unitsPerCarton: values.unitsPerCarton,
    cartonLengthCm: values.cartonLengthCm,
    cartonWidthCm: values.cartonWidthCm,
    cartonHeightCm: values.cartonHeightCm,
    cartonGrossWeightKg: values.cartonGrossWeightKg,
    cartonNetWeightKg: values.cartonNetWeightKg,
    cartonCbm: cbmFromDims(values.cartonLengthCm, values.cartonWidthCm, values.cartonHeightCm),
    hsCode: values.hsCode ?? '',
    customsNameEn: values.customsNameEn ?? '',
    customsNameZh: values.customsNameZh ?? '',
    customsMaterial: values.customsMaterial ?? '',
    customsOriginCountry: values.customsOriginCountry ?? '',
    customsUnit: values.customsUnit ?? '',
    customsUsage: values.customsUsage ?? '',
    declarationElements: values.declarationElements ?? {},
  };
}

function valuesToOverride(values: PackagingValues): SkuPackagingOverrideDto {
  return {
    packagingType: values.packagingType,
    unitsPerCarton: values.unitsPerCarton,
    cartonLengthCm: values.cartonLengthCm,
    cartonWidthCm: values.cartonWidthCm,
    cartonHeightCm: values.cartonHeightCm,
    cartonGrossWeightKg: values.cartonGrossWeightKg,
    cartonNetWeightKg: values.cartonNetWeightKg,
    cartonCbm: cbmFromDims(values.cartonLengthCm, values.cartonWidthCm, values.cartonHeightCm),
    hsCode: values.hsCode,
    customsNameEn: values.customsNameEn,
    customsNameZh: values.customsNameZh,
    customsMaterial: values.customsMaterial,
    customsOriginCountry: values.customsOriginCountry,
    customsUnit: values.customsUnit,
    customsUsage: values.customsUsage,
    declarationElements: values.declarationElements,
  };
}

function mergeEffective(defaults: PackagingValues, override: PackagingValues | null): PackagingDto {
  const pick = <K extends keyof PackagingValues>(key: K): PackagingValues[K] =>
    override && override[key] !== null ? override[key] : defaults[key];
  const effective: PackagingValues = {
    packagingType: pick('packagingType'),
    unitsPerCarton: pick('unitsPerCarton'),
    cartonLengthCm: pick('cartonLengthCm'),
    cartonWidthCm: pick('cartonWidthCm'),
    cartonHeightCm: pick('cartonHeightCm'),
    cartonGrossWeightKg: pick('cartonGrossWeightKg'),
    cartonNetWeightKg: pick('cartonNetWeightKg'),
    hsCode: pick('hsCode'),
    customsNameEn: pick('customsNameEn'),
    customsNameZh: pick('customsNameZh'),
    customsMaterial: pick('customsMaterial'),
    customsOriginCountry: pick('customsOriginCountry'),
    customsUnit: pick('customsUnit'),
    customsUsage: pick('customsUsage'),
    declarationElements: pick('declarationElements'),
  };
  return valuesToDefaults(effective);
}

function hasAnyOverride(values: PackagingValues): boolean {
  return ALL_FIELDS.some(field => values[field] !== null && values[field] !== undefined);
}

function serializeValues(values: PackagingValues): Record<string, unknown> {
  const output: Record<string, unknown> = {};
  for (const field of ALL_FIELDS) output[field] = values[field] ?? null;
  return output;
}

/** Reads product packaging defaults. Returns empty defaults when no row exists. */
export async function loadProductPackaging(
  db: Pick<DbPool, 'query'>,
  productId: string
): Promise<PackagingDto> {
  const result = await db.query<ProductPackagingRow>(
    'SELECT * FROM product_packaging_defaults WHERE product_id = $1',
    [productId]
  );
  return valuesToDefaults(productRowToValues(result.rows[0]));
}

/** Reads a SKU override row, its effective merged view and the product defaults. */
export async function loadSkuPackaging(
  db: Pick<DbPool, 'query'>,
  productId: string,
  skuId: string
): Promise<{
  packaging: SkuPackagingOverrideDto | null;
  effectivePackaging: PackagingDto;
  defaults: PackagingValues;
  overrideValues: PackagingValues;
}> {
  const defaultsRow = await db.query<ProductPackagingRow>(
    'SELECT * FROM product_packaging_defaults WHERE product_id = $1',
    [productId]
  );
  const overrideRow = await db.query<SkuPackagingRow>(
    'SELECT * FROM sku_packaging_overrides WHERE sku_id = $1',
    [skuId]
  );
  const defaults = productRowToValues(defaultsRow.rows[0]);
  const overrideValues = skuRowToValues(overrideRow.rows[0]);
  const hasOverride = Boolean(overrideRow.rows[0]);
  return {
    packaging: hasOverride ? valuesToOverride(overrideValues) : null,
    effectivePackaging: mergeEffective(defaults, hasOverride ? overrideValues : null),
    defaults,
    overrideValues,
  };
}

async function loadProductPackagingValues(
  db: Pick<DbPool, 'query'>,
  productId: string
): Promise<PackagingValues> {
  const result = await db.query<ProductPackagingRow>(
    'SELECT * FROM product_packaging_defaults WHERE product_id = $1',
    [productId]
  );
  return productRowToValues(result.rows[0]);
}

/**
 * Updates product packaging/customs defaults. Omitted fields are unchanged;
 * null clears numeric defaults, '' clears text, {} clears declaration elements.
 */
export async function updateProductPackaging(
  pool: DbPool,
  auth: AuthContext,
  productId: string,
  body: PackagingInput
): Promise<PackagingDto> {
  assertPermission(
    auth,
    CATALOG_PERMISSIONS.write,
    'Editing product packaging/customs requires catalog.write.'
  );
  return withTransaction(pool, async client => {
    const product = await client.query<{ id: string }>(
      'SELECT id FROM products WHERE id = $1 FOR UPDATE',
      [productId]
    );
    if (!product.rows[0]) throw new HttpError(404, 'product_not_found', 'Product not found.');
    const before = await loadProductPackagingValues(client, productId);
    const after = applyInput(before, body, 'defaults');
    assertWeights(before, after, 'Product packaging defaults');
    const existing = await client.query('SELECT 1 FROM product_packaging_defaults WHERE product_id = $1', [
      productId,
    ]);
    const params = [
      after.packagingType,
      after.unitsPerCarton,
      after.cartonLengthCm,
      after.cartonWidthCm,
      after.cartonHeightCm,
      after.cartonGrossWeightKg,
      after.cartonNetWeightKg,
      after.hsCode,
      after.customsNameEn,
      after.customsNameZh,
      after.customsMaterial,
      after.customsOriginCountry,
      after.customsUnit,
      after.customsUsage,
      JSON.stringify(after.declarationElements ?? {}),
    ];
    if (existing.rowCount) {
      await client.query(
        `UPDATE product_packaging_defaults SET
           packaging_type = $2, units_per_carton = $3, carton_length_cm = $4,
           carton_width_cm = $5, carton_height_cm = $6, carton_gross_weight_kg = $7,
           carton_net_weight_kg = $8, hs_code = $9, customs_name_en = $10,
           customs_name_zh = $11, customs_material = $12, customs_origin_country = $13,
           customs_unit = $14, customs_usage = $15, declaration_elements = $16::jsonb,
           updated_by_user_id = $17, updated_at = now()
         WHERE product_id = $1`,
        [productId, ...params, auth.user.id]
      );
    } else {
      await client.query(
        `INSERT INTO product_packaging_defaults
          (product_id, packaging_type, units_per_carton, carton_length_cm, carton_width_cm,
           carton_height_cm, carton_gross_weight_kg, carton_net_weight_kg, hs_code,
           customs_name_en, customs_name_zh, customs_material, customs_origin_country,
           customs_unit, customs_usage, declaration_elements, updated_by_user_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16::jsonb, $17)`,
        [productId, ...params, auth.user.id]
      );
    }
    const changed = await recordFieldChanges(client, {
      entityType: 'PACKAGING_DEFAULT',
      entityId: productId,
      productId,
      fields: [...ALL_FIELDS],
      before: serializeValues(before),
      after: serializeValues(after),
      changeSource: 'MANUAL',
      auth,
    });
    await writeAudit(client, {
      actorType: 'internal',
      actorId: auth.user.id,
      actorLabel: auth.user.username,
      action: 'UPDATE_PRODUCT_PACKAGING',
      targetType: 'product',
      targetId: productId,
      details: { changedFields: changed },
    });
    const result = await client.query<ProductPackagingRow>(
      'SELECT * FROM product_packaging_defaults WHERE product_id = $1',
      [productId]
    );
    return valuesToDefaults(productRowToValues(result.rows[0]));
  });
}

/**
 * Updates one SKU's packaging/customs overrides. null = inherit product
 * default; '' explicitly clears a text override; numbers can only be set or
 * inherited; {} explicitly stores an empty declaration object.
 */
export async function updateSkuPackaging(
  pool: DbPool,
  auth: AuthContext,
  skuId: string,
  body: PackagingInput
): Promise<{ packaging: SkuPackagingOverrideDto | null; effectivePackaging: PackagingDto }> {
  assertPermission(
    auth,
    CATALOG_PERMISSIONS.write,
    'Editing SKU packaging/customs requires catalog.write.'
  );
  return withTransaction(pool, async client => {
    // Parent -> child lock order, consistent with every other SKU write.
    const pointer = await client.query<{ product_id: string }>(
      'SELECT product_id FROM product_skus WHERE id = $1',
      [skuId]
    );
    if (!pointer.rows[0]) throw new HttpError(404, 'sku_not_found', 'SKU not found.');
    const productId = pointer.rows[0].product_id;
    await client.query('SELECT 1 FROM products WHERE id = $1 FOR UPDATE', [productId]);
    const sku = await client.query<{ id: string; sku_code: string }>(
      'SELECT id, sku_code FROM product_skus WHERE id = $1 FOR UPDATE',
      [skuId]
    );
    if (!sku.rows[0]) throw new HttpError(404, 'sku_not_found', 'SKU not found.');

    const defaultsBefore = await loadProductPackagingValues(client, productId);
    const overrideBeforeRow = await client.query<SkuPackagingRow>(
      'SELECT * FROM sku_packaging_overrides WHERE sku_id = $1',
      [skuId]
    );
    const overrideBefore = skuRowToValues(overrideBeforeRow.rows[0]);
    const overrideAfter = applyInput(overrideBefore, body, 'override');
    assertWeights(overrideBeforeRow.rows[0] ? overrideBefore : null, overrideAfter, 'SKU packaging override');
    const effectiveBefore = mergeEffective(
      defaultsBefore,
      overrideBeforeRow.rows[0] ? overrideBefore : null
    );
    const effectiveAfter = mergeEffective(
      defaultsBefore,
      hasAnyOverride(overrideAfter) ? overrideAfter : null
    );
    if (
      effectiveAfter.cartonGrossWeightKg !== null &&
      effectiveAfter.cartonNetWeightKg !== null &&
      effectiveAfter.cartonGrossWeightKg < effectiveAfter.cartonNetWeightKg
    ) {
      throw new HttpError(
        400,
        'invalid_packaging',
        'Effective packaging: cartonGrossWeightKg must be greater than or equal to cartonNetWeightKg.'
      );
    }

    if (hasAnyOverride(overrideAfter)) {
      const params = [
        overrideAfter.packagingType,
        overrideAfter.unitsPerCarton,
        overrideAfter.cartonLengthCm,
        overrideAfter.cartonWidthCm,
        overrideAfter.cartonHeightCm,
        overrideAfter.cartonGrossWeightKg,
        overrideAfter.cartonNetWeightKg,
        overrideAfter.hsCode,
        overrideAfter.customsNameEn,
        overrideAfter.customsNameZh,
        overrideAfter.customsMaterial,
        overrideAfter.customsOriginCountry,
        overrideAfter.customsUnit,
        overrideAfter.customsUsage,
        overrideAfter.declarationElements === null
          ? null
          : JSON.stringify(overrideAfter.declarationElements),
      ];
      if (overrideBeforeRow.rows[0]) {
        await client.query(
          `UPDATE sku_packaging_overrides SET
             packaging_type = $2, units_per_carton = $3, carton_length_cm = $4,
             carton_width_cm = $5, carton_height_cm = $6, carton_gross_weight_kg = $7,
             carton_net_weight_kg = $8, hs_code = $9, customs_name_en = $10,
             customs_name_zh = $11, customs_material = $12, customs_origin_country = $13,
             customs_unit = $14, customs_usage = $15, declaration_elements = $16::jsonb,
             updated_by_user_id = $17, updated_at = now()
           WHERE sku_id = $1`,
          [skuId, ...params, auth.user.id]
        );
      } else {
        await client.query(
          `INSERT INTO sku_packaging_overrides
            (sku_id, packaging_type, units_per_carton, carton_length_cm, carton_width_cm,
             carton_height_cm, carton_gross_weight_kg, carton_net_weight_kg, hs_code,
             customs_name_en, customs_name_zh, customs_material, customs_origin_country,
             customs_unit, customs_usage, declaration_elements, updated_by_user_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16::jsonb, $17)`,
          [skuId, ...params, auth.user.id]
        );
      }
    } else if (overrideBeforeRow.rows[0]) {
      await client.query('DELETE FROM sku_packaging_overrides WHERE sku_id = $1', [skuId]);
    }

    const beforeFlat: Record<string, unknown> = {
      ...serializeValues(overrideBeforeRow.rows[0] ? overrideBefore : skuRowToValues(undefined)),
      effective: effectiveBefore,
    };
    const afterFlat: Record<string, unknown> = {
      ...serializeValues(overrideAfter),
      effective: effectiveAfter,
    };
    const changed = await recordFieldChanges(client, {
      entityType: 'SKU_PACKAGING_OVERRIDE',
      entityId: skuId,
      productId,
      skuId,
      fields: [...ALL_FIELDS, 'effective'],
      before: beforeFlat,
      after: afterFlat,
      changeSource: 'MANUAL',
      auth,
    });
    await writeAudit(client, {
      actorType: 'internal',
      actorId: auth.user.id,
      actorLabel: auth.user.username,
      action: 'UPDATE_SKU_PACKAGING',
      targetType: 'product_sku',
      targetId: skuId,
      details: { skuCode: sku.rows[0].sku_code, productId, changedFields: changed },
    });

    const loaded = await loadSkuPackaging(client, productId, skuId);
    return { packaging: loaded.packaging, effectivePackaging: loaded.effectivePackaging };
  });
}

/**
 * Bulk packaging lookup used by product list/detail DTO builders. Returns
 * defaults for every product plus overrides keyed by SKU id.
 */
export async function loadPackagingForProduct(
  db: Pick<DbPool, 'query'>,
  productId: string
): Promise<{
  defaults: PackagingDto;
  defaultsValues: PackagingValues;
  overrides: Map<string, SkuPackagingOverrideDto>;
  overrideValues: Map<string, PackagingValues>;
}> {
  const defaultsRow = await db.query<ProductPackagingRow>(
    'SELECT * FROM product_packaging_defaults WHERE product_id = $1',
    [productId]
  );
  const overrideRows = await db.query<SkuPackagingRow>(
    `SELECT o.* FROM sku_packaging_overrides o
     JOIN product_skus s ON s.id = o.sku_id
     WHERE s.product_id = $1`,
    [productId]
  );
  const defaultsValues = productRowToValues(defaultsRow.rows[0]);
  const overrides = new Map<string, SkuPackagingOverrideDto>();
  const overrideValues = new Map<string, PackagingValues>();
  for (const row of overrideRows.rows) {
    const values = skuRowToValues(row);
    overrides.set(row.sku_id, valuesToOverride(values));
    overrideValues.set(row.sku_id, values);
  }
  return {
    defaults: valuesToDefaults(defaultsValues),
    defaultsValues,
    overrides,
    overrideValues,
  };
}

export function mergedEffectivePackaging(
  defaults: PackagingValues,
  override: PackagingValues | undefined
): PackagingDto {
  return mergeEffective(defaults, override ?? null);
}

/** Exposed for tests/imports: validates a raw packaging input for a mode. */
export function validatePackagingInput(
  body: PackagingInput,
  mode: 'defaults' | 'override',
  base?: PackagingValues
): PackagingValues {
  const current =
    base ??
    (mode === 'defaults'
      ? productRowToValues(undefined)
      : skuRowToValues(undefined));
  const after = applyInput(current, body, mode);
  assertWeights(null, after, mode === 'defaults' ? 'Product packaging defaults' : 'SKU packaging override');
  return after;
}

/** Exposed helper to keep the empty default shape in one place. */
export function emptyPackagingDefaults(): PackagingDto {
  return { ...EMPTY_DEFAULTS, declarationElements: {} };
}
