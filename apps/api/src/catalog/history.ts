import { randomUUID } from 'node:crypto';
import type { DbPool } from '../db/pool.js';
import { HttpError } from '../http/errors.js';
import type { AuthContext } from '../auth/types.js';

export type HistoryQueryable = Pick<DbPool, 'query'>;

export type CatalogEntityType =
  | 'PRODUCT'
  | 'SKU'
  | 'TRANSLATION'
  | 'PACKAGING_DEFAULT'
  | 'SKU_PACKAGING_OVERRIDE'
  | 'IMAGE';

export type CatalogChangeSource =
  | 'MANUAL'
  | 'IMPORT'
  | 'IMAGE_WORKBENCH'
  | 'PUBLISH'
  | 'SYSTEM';

export type ImageHistoryAction =
  | 'UPLOADED'
  | 'BOUND'
  | 'UNBOUND'
  | 'REPLACED'
  | 'PRIMARY_CHANGED'
  | 'REORDERED'
  | 'REMOVED'
  | 'RESTORED'
  | 'METADATA_CHANGED';

export interface CatalogEventInput {
  entityType: CatalogEntityType;
  entityId: string;
  productId?: string | null;
  skuId?: string | null;
  fieldName: string;
  before?: unknown;
  after?: unknown;
  changeSource: CatalogChangeSource;
  importBatchId?: string | null;
  /** Internal actor for the change. Omit only for system-generated events. */
  auth?: AuthContext | null;
  actorLabel?: string;
  reason?: string | null;
}

function jsonValue(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  return JSON.stringify(value);
}

/**
 * Appends one immutable field-change event. Must be called with the same
 * transaction client as the business write so history and data commit or roll
 * back together. Callers pass only fields that actually changed.
 */
export async function recordCatalogEvent(
  db: HistoryQueryable,
  input: CatalogEventInput
): Promise<void> {
  const actorType = input.auth ? 'internal' : 'system';
  const actorId = input.auth?.user.id ?? null;
  const actorLabel = input.auth?.user.username ?? input.actorLabel ?? 'system';
  await db.query(
    `INSERT INTO catalog_change_events
      (id, entity_type, entity_id, product_id, sku_id, field_name, before_data, after_data,
       change_source, import_batch_id, actor_type, actor_id, actor_label, reason)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9, $10, $11, $12, $13, $14)`,
    [
      randomUUID(),
      input.entityType,
      input.entityId,
      input.productId ?? null,
      input.skuId ?? null,
      input.fieldName,
      jsonValue(input.before),
      jsonValue(input.after),
      input.changeSource,
      input.importBatchId ?? null,
      actorType,
      actorId,
      actorLabel,
      input.reason ?? null,
    ]
  );
}

/**
 * Records one event per actually changed field. `before`/`after` are flat
 * objects (or keyed by field); missing keys are treated as null. Returns the
 * list of fields that differed.
 */
export async function recordFieldChanges(
  db: HistoryQueryable,
  options: {
    entityType: CatalogEntityType;
    entityId: string;
    productId?: string | null;
    skuId?: string | null;
    fields: string[];
    before: Record<string, unknown>;
    after: Record<string, unknown>;
    changeSource: CatalogChangeSource;
    importBatchId?: string | null;
    auth?: AuthContext | null;
    reason?: string | null;
  }
): Promise<string[]> {
  const changed: string[] = [];
  for (const field of options.fields) {
    const beforeValue = options.before[field] ?? null;
    const afterValue = options.after[field] ?? null;
    if (JSON.stringify(beforeValue) === JSON.stringify(afterValue)) continue;
    changed.push(field);
    await recordCatalogEvent(db, {
      entityType: options.entityType,
      entityId: options.entityId,
      productId: options.productId,
      skuId: options.skuId,
      fieldName: field,
      before: beforeValue,
      after: afterValue,
      changeSource: options.changeSource,
      importBatchId: options.importBatchId,
      auth: options.auth,
      reason: options.reason,
    });
  }
  return changed;
}

export interface ImageHistoryInput {
  productId: string;
  imageId: string;
  action: ImageHistoryAction;
  before?: unknown;
  after?: unknown;
  auth?: AuthContext | null;
  actorLabel?: string;
}

export async function recordImageHistory(
  db: HistoryQueryable,
  input: ImageHistoryInput
): Promise<void> {
  const actorType = input.auth ? 'internal' : 'system';
  const actorId = input.auth?.user.id ?? null;
  const actorLabel = input.auth?.user.username ?? input.actorLabel ?? 'system';
  await db.query(
    `INSERT INTO product_image_history
      (id, product_id, image_id, action, before_data, after_data, actor_type, actor_id, actor_label)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7, $8, $9)`,
    [
      randomUUID(),
      input.productId,
      input.imageId,
      input.action,
      jsonValue(input.before),
      jsonValue(input.after),
      actorType,
      actorId,
      actorLabel,
    ]
  );
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function pagination(input: { limit?: unknown; offset?: unknown }): { limit: number; offset: number } {
  const rawLimit = input.limit === undefined ? 50 : Number(input.limit);
  const rawOffset = input.offset === undefined ? 0 : Number(input.offset);
  if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 200) {
    throw new HttpError(400, 'invalid_request', 'limit must be an integer from 1 to 200.');
  }
  if (!Number.isInteger(rawOffset) || rawOffset < 0) {
    throw new HttpError(400, 'invalid_request', 'offset must be a non-negative whole number.');
  }
  return { limit: rawLimit, offset: rawOffset };
}

export interface CatalogHistoryEventDto {
  id: string;
  entityType: string;
  entityId: string;
  productId: string | null;
  skuId: string | null;
  fieldName: string;
  before: unknown;
  after: unknown;
  changeSource: string;
  importBatchId: string | null;
  actorType: string;
  actorId: string | null;
  actorLabel: string;
  reason: string | null;
  createdAt: string;
}

interface CatalogEventRow {
  id: string;
  entity_type: string;
  entity_id: string;
  product_id: string | null;
  sku_id: string | null;
  field_name: string;
  before_data: unknown;
  after_data: unknown;
  change_source: string;
  import_batch_id: string | null;
  actor_type: string;
  actor_id: string | null;
  actor_label: string;
  reason: string | null;
  created_at: Date;
}

function catalogEventDto(row: CatalogEventRow): CatalogHistoryEventDto {
  return {
    id: row.id,
    entityType: row.entity_type,
    entityId: row.entity_id,
    productId: row.product_id,
    skuId: row.sku_id,
    fieldName: row.field_name,
    before: row.before_data,
    after: row.after_data,
    changeSource: row.change_source,
    importBatchId: row.import_batch_id,
    actorType: row.actor_type,
    actorId: row.actor_id,
    actorLabel: row.actor_label,
    reason: row.reason,
    createdAt: new Date(row.created_at).toISOString(),
  };
}

async function requireProductExists(db: HistoryQueryable, productId: string): Promise<void> {
  if (!UUID_PATTERN.test(productId)) {
    throw new HttpError(404, 'product_not_found', 'Product not found.');
  }
  const found = await db.query('SELECT 1 FROM products WHERE id = $1', [productId]);
  if (!found.rowCount) throw new HttpError(404, 'product_not_found', 'Product not found.');
}

const ENTITY_TYPES: ReadonlySet<string> = new Set([
  'PRODUCT',
  'SKU',
  'TRANSLATION',
  'PACKAGING_DEFAULT',
  'SKU_PACKAGING_OVERRIDE',
  'IMAGE',
]);

export interface PriceHistoryEventDto {
  id: string;
  skuId: string;
  skuCode: string;
  oldBasePriceCents: number | null;
  newBasePriceCents: number;
  changeSource: string;
  importBatchId: string | null;
  reason: string;
  changedByUserId: string;
  changedByLabel: string;
  createdAt: string;
}

export interface FloorPriceHistoryEventDto {
  id: string;
  skuId: string;
  skuCode: string;
  oldFloorPriceCents: number | null;
  newFloorPriceCents: number | null;
  changeSource: string;
  reason: string;
  changedByUserId: string;
  changedByLabel: string;
  createdAt: string;
}

interface PriceHistoryRow {
  id: string;
  sku_id: string;
  sku_code: string;
  old_base_price_cents: number | null;
  new_base_price_cents: number;
  change_source: string;
  import_batch_id: string | null;
  reason: string;
  changed_by_user_id: string;
  changed_by_label: string;
  created_at: Date;
}

interface FloorHistoryRow {
  id: string;
  sku_id: string;
  sku_code: string;
  old_floor_price_cents: number | null;
  new_floor_price_cents: number | null;
  change_source: string;
  reason: string;
  changed_by_user_id: string;
  changed_by_label: string;
  created_at: Date;
}

const HISTORY_SUBLIST_LIMIT = 200;

async function listPriceHistory(
  pool: DbPool,
  where: { productId?: string; skuId?: string }
): Promise<PriceHistoryEventDto[]> {
  const column = where.skuId ? 'h.sku_id = $1' : 's.product_id = $1';
  const value = where.skuId ?? where.productId;
  const rows = await pool.query<PriceHistoryRow>(
    `SELECT h.*, s.sku_code FROM sku_price_history h
     JOIN product_skus s ON s.id = h.sku_id
     WHERE ${column} ORDER BY h.created_at DESC, h.id DESC LIMIT ${HISTORY_SUBLIST_LIMIT}`,
    [value]
  );
  return rows.rows.map(row => ({
    id: row.id,
    skuId: row.sku_id,
    skuCode: row.sku_code,
    oldBasePriceCents: row.old_base_price_cents,
    newBasePriceCents: row.new_base_price_cents,
    changeSource: row.change_source,
    importBatchId: row.import_batch_id,
    reason: row.reason,
    changedByUserId: row.changed_by_user_id,
    changedByLabel: row.changed_by_label,
    createdAt: new Date(row.created_at).toISOString(),
  }));
}

async function listFloorHistory(
  pool: DbPool,
  where: { productId?: string; skuId?: string }
): Promise<FloorPriceHistoryEventDto[]> {
  const column = where.skuId ? 'h.sku_id = $1' : 's.product_id = $1';
  const value = where.skuId ?? where.productId;
  const rows = await pool.query<FloorHistoryRow>(
    `SELECT h.*, s.sku_code FROM sku_floor_price_history h
     JOIN product_skus s ON s.id = h.sku_id
     WHERE ${column} ORDER BY h.created_at DESC, h.id DESC LIMIT ${HISTORY_SUBLIST_LIMIT}`,
    [value]
  );
  return rows.rows.map(row => ({
    id: row.id,
    skuId: row.sku_id,
    skuCode: row.sku_code,
    oldFloorPriceCents: row.old_floor_price_cents,
    newFloorPriceCents: row.new_floor_price_cents,
    changeSource: row.change_source,
    reason: row.reason,
    changedByUserId: row.changed_by_user_id,
    changedByLabel: row.changed_by_label,
    createdAt: new Date(row.created_at).toISOString(),
  }));
}

/** Unified, append-only field/packaging/translation/SKU/publish/image history. */
export async function listProductHistory(
  pool: DbPool,
  productId: string,
  query: { limit?: unknown; offset?: unknown; entityType?: string; skuId?: string }
): Promise<{
  events: CatalogHistoryEventDto[];
  total: number;
  limit: number;
  offset: number;
  imageEvents: ImageHistoryEventDto[];
  priceHistory: PriceHistoryEventDto[];
  floorPriceHistory: FloorPriceHistoryEventDto[];
}> {
  await requireProductExists(pool, productId);
  const { limit, offset } = pagination(query);
  const conditions = ['product_id = $1'];
  const values: unknown[] = [productId];
  let index = 2;
  if (query.entityType) {
    if (!ENTITY_TYPES.has(query.entityType)) {
      throw new HttpError(400, 'invalid_request', 'Unknown entityType filter.');
    }
    conditions.push(`entity_type = $${index++}`);
    values.push(query.entityType);
  }
  if (query.skuId) {
    if (!UUID_PATTERN.test(query.skuId)) {
      throw new HttpError(400, 'invalid_request', 'skuId must be a UUID.');
    }
    conditions.push(`sku_id = $${index++}`);
    values.push(query.skuId);
  }
  const where = conditions.join(' AND ');
  const total = await pool.query<{ count: string }>(
    `SELECT count(*)::text AS count FROM catalog_change_events WHERE ${where}`,
    values
  );
  const rows = await pool.query<CatalogEventRow>(
    `SELECT * FROM catalog_change_events WHERE ${where}
     ORDER BY created_at DESC, id DESC
     LIMIT $${index++} OFFSET $${index}`,
    [...values, limit, offset]
  );
  const imageEvents = await pool.query<ImageEventRow>(
    `SELECT * FROM product_image_history WHERE product_id = $1
     ORDER BY created_at DESC, id DESC LIMIT ${HISTORY_SUBLIST_LIMIT}`,
    [productId]
  );
  return {
    events: rows.rows.map(catalogEventDto),
    total: Number(total.rows[0]?.count ?? 0),
    limit,
    offset,
    imageEvents: imageEvents.rows.map(imageEventDto),
    priceHistory: await listPriceHistory(pool, { productId }),
    floorPriceHistory: await listFloorHistory(pool, { productId }),
  };
}

export interface ImageHistoryEventDto {
  id: string;
  productId: string;
  imageId: string;
  action: string;
  before: unknown;
  after: unknown;
  actorType: string;
  actorId: string | null;
  actorLabel: string;
  createdAt: string;
}

interface ImageEventRow {
  id: string;
  product_id: string;
  image_id: string;
  action: string;
  before_data: unknown;
  after_data: unknown;
  actor_type: string;
  actor_id: string | null;
  actor_label: string;
  created_at: Date;
}

function imageEventDto(row: ImageEventRow): ImageHistoryEventDto {
  return {
    id: row.id,
    productId: row.product_id,
    imageId: row.image_id,
    action: row.action,
    before: row.before_data,
    after: row.after_data,
    actorType: row.actor_type,
    actorId: row.actor_id,
    actorLabel: row.actor_label,
    createdAt: new Date(row.created_at).toISOString(),
  };
}

export async function listImageHistory(
  pool: DbPool,
  productId: string,
  query: { limit?: unknown; offset?: unknown; imageId?: string }
): Promise<{
  events: ImageHistoryEventDto[];
  total: number;
  limit: number;
  offset: number;
}> {
  await requireProductExists(pool, productId);
  const { limit, offset } = pagination(query);
  const conditions = ['product_id = $1'];
  const values: unknown[] = [productId];
  let index = 2;
  if (query.imageId) {
    if (!UUID_PATTERN.test(query.imageId)) {
      throw new HttpError(400, 'invalid_request', 'imageId must be a UUID.');
    }
    conditions.push(`image_id = $${index++}`);
    values.push(query.imageId);
  }
  const where = conditions.join(' AND ');
  const total = await pool.query<{ count: string }>(
    `SELECT count(*)::text AS count FROM product_image_history WHERE ${where}`,
    values
  );
  const rows = await pool.query<ImageEventRow>(
    `SELECT * FROM product_image_history WHERE ${where}
     ORDER BY created_at DESC, id DESC
     LIMIT $${index++} OFFSET $${index}`,
    [...values, limit, offset]
  );
  return {
    events: rows.rows.map(imageEventDto),
    total: Number(total.rows[0]?.count ?? 0),
    limit,
    offset,
  };
}

/** SKU-scoped history: catalog events + base-price and floor-price ledgers. */
export async function listSkuHistory(
  pool: DbPool,
  skuId: string,
  query: { limit?: unknown; offset?: unknown; entityType?: string }
): Promise<{
  skuId: string;
  productId: string;
  events: CatalogHistoryEventDto[];
  total: number;
  limit: number;
  offset: number;
  priceHistory: PriceHistoryEventDto[];
  floorPriceHistory: FloorPriceHistoryEventDto[];
}> {
  if (!UUID_PATTERN.test(skuId)) {
    throw new HttpError(404, 'sku_not_found', 'SKU not found.');
  }
  const sku = await pool.query<{ id: string; product_id: string }>(
    'SELECT id, product_id FROM product_skus WHERE id = $1',
    [skuId]
  );
  if (!sku.rows[0]) throw new HttpError(404, 'sku_not_found', 'SKU not found.');
  const { limit, offset } = pagination(query);
  const conditions = ['sku_id = $1'];
  const values: unknown[] = [skuId];
  let index = 2;
  if (query.entityType) {
    if (!ENTITY_TYPES.has(query.entityType)) {
      throw new HttpError(400, 'invalid_request', 'Unknown entityType filter.');
    }
    conditions.push(`entity_type = $${index++}`);
    values.push(query.entityType);
  }
  const where = conditions.join(' AND ');
  const total = await pool.query<{ count: string }>(
    `SELECT count(*)::text AS count FROM catalog_change_events WHERE ${where}`,
    values
  );
  const rows = await pool.query<CatalogEventRow>(
    `SELECT * FROM catalog_change_events WHERE ${where}
     ORDER BY created_at DESC, id DESC
     LIMIT $${index++} OFFSET $${index}`,
    [...values, limit, offset]
  );
  return {
    skuId,
    productId: sku.rows[0].product_id,
    events: rows.rows.map(catalogEventDto),
    total: Number(total.rows[0]?.count ?? 0),
    limit,
    offset,
    priceHistory: await listPriceHistory(pool, { skuId }),
    floorPriceHistory: await listFloorHistory(pool, { skuId }),
  };
}
