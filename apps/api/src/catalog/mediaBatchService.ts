import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { DbPool } from '../db/pool.js';
import { withTransaction } from '../db/transaction.js';
import { writeAudit } from '../audit/audit.js';
import { HttpError } from '../http/errors.js';
import type { AuthContext } from '../auth/types.js';
import { readImageDimensions, removeStoredImage, storeImage } from '../media/storage.js';
import { assertPermission, CATALOG_PERMISSIONS } from './permissions.js';
import { recordCatalogEvent, recordImageHistory } from './history.js';
import {
  normalizeImageCategory,
  sanitizeOriginalFilename,
  suggestImageMatches,
  type ImageCategory,
  type ImageMatchKind,
} from './mediaWorkbench.js';

/**
 * P04 image workbench batch flow (010 `media_upload_batches` /
 * `media_upload_items`): upload or paste stages files, filename matching only
 * fills SUGGESTION columns, and a human confirm call creates the
 * `product_images` row and optionally binds a SKU colour image.
 */

const BATCH_SOURCES = ['UPLOAD', 'PASTE', 'FILE_NAME_MATCH'] as const;
type BatchSource = (typeof BATCH_SOURCES)[number];

function parseSource(value: unknown): BatchSource {
  if (value === undefined || value === null || value === '') return 'UPLOAD';
  if (typeof value !== 'string' || !(BATCH_SOURCES as readonly string[]).includes(value.trim().toUpperCase())) {
    throw new HttpError(400, 'invalid_request', `source must be one of ${BATCH_SOURCES.join(', ')}.`);
  }
  return value.trim().toUpperCase() as BatchSource;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface MediaBatchDto {
  id: string;
  source: BatchSource;
  status: 'STAGED' | 'PARTIALLY_CONFIRMED' | 'CONFIRMED' | 'CANCELLED';
  itemCount: number;
  note: string | null;
  createdByUserId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface MediaItemDto {
  id: string;
  batchId: string;
  originalFilename: string;
  mimeType: string;
  byteSize: number;
  widthPx: number | null;
  heightPx: number | null;
  matchKind: ImageMatchKind;
  suggestedProductId: string | null;
  suggestedProductCode: string | null;
  suggestedSkuId: string | null;
  suggestedSkuCode: string | null;
  imageCategory: ImageCategory;
  status: 'STAGED' | 'BOUND' | 'REJECTED' | 'SKIPPED';
  boundImageId: string | null;
  boundSkuId: string | null;
  matchedProductId: string | null;
  matchedSkuId: string | null;
  errorCode: string | null;
  confirmedByUserId: string | null;
  confirmedAt: string | null;
  createdAt: string;
}

interface BatchRow {
  id: string;
  source: BatchSource;
  status: MediaBatchDto['status'];
  item_count: number;
  note: string | null;
  created_by_user_id: string;
  created_at: Date;
  updated_at: Date;
}

interface ItemRow {
  id: string;
  batch_id: string;
  original_filename: string;
  storage_key: string;
  mime_type: string;
  byte_size: number;
  sha256: string;
  width_px: number | null;
  height_px: number | null;
  match_kind: ImageMatchKind;
  suggested_product_id: string | null;
  suggested_sku_id: string | null;
  matched_product_id: string | null;
  matched_sku_id: string | null;
  image_category: ImageCategory;
  status: MediaItemDto['status'];
  bound_image_id: string | null;
  bound_sku_id: string | null;
  error_code: string | null;
  confirmed_by_user_id: string | null;
  confirmed_at: Date | null;
  created_at: Date;
  suggested_product_code?: string | null;
  suggested_sku_code?: string | null;
}

const ITEM_SELECT = `
  SELECT i.*,
         sp.product_code AS suggested_product_code,
         ss.sku_code AS suggested_sku_code
  FROM media_upload_items i
  LEFT JOIN products sp ON sp.id = i.suggested_product_id
  LEFT JOIN product_skus ss ON ss.id = i.suggested_sku_id
`;

function batchDto(row: BatchRow): MediaBatchDto {
  return {
    id: row.id,
    source: row.source,
    status: row.status,
    itemCount: row.item_count,
    note: row.note,
    createdByUserId: row.created_by_user_id,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

function itemDto(row: ItemRow): MediaItemDto {
  return {
    id: row.id,
    batchId: row.batch_id,
    originalFilename: row.original_filename,
    mimeType: row.mime_type,
    byteSize: row.byte_size,
    widthPx: row.width_px,
    heightPx: row.height_px,
    matchKind: row.match_kind,
    suggestedProductId: row.suggested_product_id,
    suggestedProductCode: row.suggested_product_code ?? null,
    suggestedSkuId: row.suggested_sku_id,
    suggestedSkuCode: row.suggested_sku_code ?? null,
    imageCategory: row.image_category,
    status: row.status,
    boundImageId: row.bound_image_id,
    boundSkuId: row.bound_sku_id,
    matchedProductId: row.matched_product_id,
    matchedSkuId: row.matched_sku_id,
    errorCode: row.error_code,
    confirmedByUserId: row.confirmed_by_user_id,
    confirmedAt: row.confirmed_at ? new Date(row.confirmed_at).toISOString() : null,
    createdAt: new Date(row.created_at).toISOString(),
  };
}

async function loadBatch(db: Pick<DbPool, 'query'> | PoolClient, batchId: string): Promise<MediaBatchDto> {
  if (!UUID_RE.test(batchId)) throw new HttpError(404, 'media_batch_not_found', 'Media batch not found.');
  const rows = await db.query<BatchRow>('SELECT * FROM media_upload_batches WHERE id = $1', [batchId]);
  if (!rows.rows[0]) throw new HttpError(404, 'media_batch_not_found', 'Media batch not found.');
  return batchDto(rows.rows[0]);
}

async function loadItems(db: Pick<DbPool, 'query'> | PoolClient, batchId: string): Promise<MediaItemDto[]> {
  const rows = await db.query<ItemRow>(
    `${ITEM_SELECT} WHERE i.batch_id = $1 ORDER BY i.created_at, i.id`,
    [batchId]
  );
  return rows.rows.map(itemDto);
}

async function refreshBatchStatus(client: PoolClient, batchId: string): Promise<void> {
  const counts = await client.query<{ staged: string; bound: string; total: string }>(
    `SELECT
       count(*) FILTER (WHERE status = 'STAGED')::text AS staged,
       count(*) FILTER (WHERE status = 'BOUND')::text AS bound,
       count(*)::text AS total
     FROM media_upload_items WHERE batch_id = $1`,
    [batchId]
  );
  const staged = Number(counts.rows[0]?.staged ?? 0);
  const bound = Number(counts.rows[0]?.bound ?? 0);
  const total = Number(counts.rows[0]?.total ?? 0);
  const status: MediaBatchDto['status'] =
    total > 0 && bound === total ? 'CONFIRMED' : bound > 0 ? 'PARTIALLY_CONFIRMED' : 'STAGED';
  await client.query(
    'UPDATE media_upload_batches SET status = $2, item_count = $3, updated_at = now() WHERE id = $1',
    [batchId, status, total]
  );
}

export async function createMediaBatch(
  pool: DbPool,
  auth: AuthContext,
  body: { source?: unknown; note?: unknown } = {}
): Promise<{ batch: MediaBatchDto }> {
  assertPermission(auth, CATALOG_PERMISSIONS.mediaWrite, 'Creating an image batch requires media.write.');
  const source = parseSource(body.source);
  const note =
    body.note === undefined || body.note === null || body.note === ''
      ? null
      : typeof body.note === 'string'
        ? body.note.trim().slice(0, 500)
        : (() => {
            throw new HttpError(400, 'invalid_request', 'note must be text.');
          })();
  return withTransaction(pool, async client => {
    const id = randomUUID();
    await client.query(
      `INSERT INTO media_upload_batches (id, source, status, item_count, note, created_by_user_id)
       VALUES ($1, $2, 'STAGED', 0, $3, $4)`,
      [id, source, note, auth.user.id]
    );
    await writeAudit(client, {
      actorType: 'internal',
      actorId: auth.user.id,
      actorLabel: auth.user.username,
      action: 'CREATE_MEDIA_BATCH',
      targetType: 'media_upload_batch',
      targetId: id,
      details: { source, note },
    });
    return { batch: await loadBatch(client, id) };
  });
}

export async function getMediaBatch(
  pool: DbPool,
  _auth: AuthContext,
  batchId: string
): Promise<{ batch: MediaBatchDto; items: MediaItemDto[] }> {
  const batch = await loadBatch(pool, batchId);
  return { batch, items: await loadItems(pool, batchId) };
}

export interface StageMediaItemInput {
  filename?: unknown;
  category?: unknown;
}

export async function stageMediaItem(
  pool: DbPool,
  auth: AuthContext,
  batchId: string,
  buffer: Buffer,
  declaredMime: string | undefined,
  mediaRoot: string,
  input: StageMediaItemInput
): Promise<{ item: MediaItemDto; batch: MediaBatchDto }> {
  assertPermission(
    auth,
    CATALOG_PERMISSIONS.mediaWrite,
    'Uploading images to a media batch requires media.write.'
  );
  if (!UUID_RE.test(batchId)) throw new HttpError(404, 'media_batch_not_found', 'Media batch not found.');
  const batchCheck = await pool.query<BatchRow>('SELECT * FROM media_upload_batches WHERE id = $1', [batchId]);
  if (!batchCheck.rows[0]) throw new HttpError(404, 'media_batch_not_found', 'Media batch not found.');
  if (batchCheck.rows[0].status === 'CANCELLED') {
    throw new HttpError(409, 'media_batch_cancelled', 'This media batch was cancelled.');
  }
  if (batchCheck.rows[0].item_count >= 500) {
    throw new HttpError(409, 'media_batch_full', 'A media batch holds at most 500 items.');
  }
  const rawFilename = input.filename;
  if (typeof rawFilename !== 'string' || !rawFilename.trim()) {
    throw new HttpError(400, 'invalid_filename', 'filename is required for a staged image.');
  }
  if (rawFilename.length > 255) {
    throw new HttpError(400, 'invalid_filename', 'filename must be at most 255 characters.');
  }
  const explicitCategory =
    input.category === undefined || input.category === null || input.category === ''
      ? null
      : normalizeImageCategory(input.category, 'GALLERY');
  const stored = await storeImage(buffer, declaredMime, mediaRoot);
  const dimensions = readImageDimensions(buffer);
  try {
    return await withTransaction(pool, async client => {
      const batch = await client.query<BatchRow>(
        'SELECT * FROM media_upload_batches WHERE id = $1 FOR UPDATE',
        [batchId]
      );
      if (!batch.rows[0]) throw new HttpError(404, 'media_batch_not_found', 'Media batch not found.');
      if (batch.rows[0].status === 'CANCELLED') {
        throw new HttpError(409, 'media_batch_cancelled', 'This media batch was cancelled.');
      }
      const filename = sanitizeOriginalFilename(rawFilename, stored.storageKey);
      const [suggestion] = await suggestImageMatches(client, [filename]);
      const itemId = randomUUID();
      const category = explicitCategory ?? suggestion?.imageCategory ?? 'GALLERY';
      await client.query(
        `INSERT INTO media_upload_items
          (id, batch_id, original_filename, storage_key, mime_type, byte_size, sha256,
           width_px, height_px, match_kind, suggested_product_id, suggested_sku_id,
           image_category, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 'STAGED')`,
        [
          itemId,
          batchId,
          filename,
          stored.storageKey,
          stored.mimeType,
          stored.byteSize,
          stored.sha256,
          dimensions?.width ?? null,
          dimensions?.height ?? null,
          suggestion?.matchKind ?? 'NONE',
          suggestion?.suggestedProductId ?? null,
          suggestion?.suggestedSkuId ?? null,
          category,
        ]
      );
      await refreshBatchStatus(client, batchId);
      await writeAudit(client, {
        actorType: 'internal',
        actorId: auth.user.id,
        actorLabel: auth.user.username,
        action: 'STAGE_MEDIA_ITEM',
        targetType: 'media_upload_item',
        targetId: itemId,
        details: {
          batchId,
          originalFilename: filename,
          matchKind: suggestion?.matchKind ?? 'NONE',
          suggestedSkuCode: suggestion?.suggestedSkuCode ?? null,
          imageCategory: category,
        },
      });
      const itemRows = await client.query<ItemRow>(`${ITEM_SELECT} WHERE i.id = $1`, [itemId]);
      return { item: itemDto(itemRows.rows[0]!), batch: await loadBatch(client, batchId) };
    });
  } catch (error) {
    await removeStoredImage(mediaRoot, stored.storageKey);
    throw error;
  }
}

/** Re-runs filename matching for STAGED items; suggestions only, never binds. */
export async function matchMediaBatch(
  pool: DbPool,
  auth: AuthContext,
  batchId: string,
  body: { itemIds?: unknown } = {}
): Promise<{ batch: MediaBatchDto; items: MediaItemDto[] }> {
  assertPermission(auth, CATALOG_PERMISSIONS.mediaWrite, 'Matching media batch items requires media.write.');
  if (!UUID_RE.test(batchId)) throw new HttpError(404, 'media_batch_not_found', 'Media batch not found.');
  return withTransaction(pool, async client => {
    const batch = await client.query<BatchRow>(
      'SELECT * FROM media_upload_batches WHERE id = $1 FOR UPDATE',
      [batchId]
    );
    if (!batch.rows[0]) throw new HttpError(404, 'media_batch_not_found', 'Media batch not found.');
    if (batch.rows[0].status === 'CANCELLED') {
      throw new HttpError(409, 'media_batch_cancelled', 'This media batch was cancelled.');
    }
    const items = await client.query<ItemRow>(
      "SELECT * FROM media_upload_items WHERE batch_id = $1 AND status = 'STAGED' ORDER BY created_at, id",
      [batchId]
    );
    const requested = Array.isArray(body.itemIds) ? new Set(body.itemIds.map(String)) : null;
    const targets = requested ? items.rows.filter(item => requested.has(item.id)) : items.rows;
    for (const item of targets) {
      const [suggestion] = await suggestImageMatches(client, [item.original_filename]);
      await client.query(
        `UPDATE media_upload_items SET
           match_kind = $2, suggested_product_id = $3, suggested_sku_id = $4,
           image_category = CASE WHEN image_category = 'GALLERY' AND $5 <> 'GALLERY' THEN $5 ELSE image_category END,
           updated_at = now()
         WHERE id = $1`,
        [
          item.id,
          suggestion?.matchKind ?? 'NONE',
          suggestion?.suggestedProductId ?? null,
          suggestion?.suggestedSkuId ?? null,
          suggestion?.imageCategory ?? 'GALLERY',
        ]
      );
    }
    await writeAudit(client, {
      actorType: 'internal',
      actorId: auth.user.id,
      actorLabel: auth.user.username,
      action: 'MATCH_MEDIA_BATCH',
      targetType: 'media_upload_batch',
      targetId: batchId,
      details: { matchedItems: targets.length },
    });
    return { batch: await loadBatch(client, batchId), items: await loadItems(client, batchId) };
  });
}

export interface ConfirmMediaItemInput {
  productId?: unknown;
  skuId?: unknown;
  category?: unknown;
  originalFilename?: unknown;
}

/**
 * Human confirmation: creates the product image from the staged file, binds it
 * to the chosen product (and optionally the SKU colour image) and records
 * history. The suggestion is never trusted automatically; productId/skuId come
 * from this explicit request.
 */
export async function confirmMediaItem(
  pool: DbPool,
  auth: AuthContext,
  itemId: string,
  input: ConfirmMediaItemInput
): Promise<{ item: MediaItemDto; imageId: string; batch: MediaBatchDto }> {
  assertPermission(auth, CATALOG_PERMISSIONS.mediaWrite, 'Confirming a media item requires media.write.');
  if (!UUID_RE.test(itemId)) throw new HttpError(404, 'media_item_not_found', 'Media item not found.');
  const productId = typeof input.productId === 'string' ? input.productId.trim() : '';
  if (!UUID_RE.test(productId)) {
    throw new HttpError(400, 'invalid_request', 'productId is required to confirm an image.');
  }
  const skuId =
    input.skuId === undefined || input.skuId === null || input.skuId === ''
      ? null
      : String(input.skuId).trim();
  if (skuId !== null && !UUID_RE.test(skuId)) {
    throw new HttpError(400, 'invalid_request', 'skuId must be a UUID when provided.');
  }
  return withTransaction(pool, async client => {
    const itemResult = await client.query<ItemRow>(
      'SELECT * FROM media_upload_items WHERE id = $1 FOR UPDATE',
      [itemId]
    );
    if (!itemResult.rows[0]) throw new HttpError(404, 'media_item_not_found', 'Media item not found.');
    const item = itemResult.rows[0];
    if (item.status !== 'STAGED') {
      throw new HttpError(409, 'media_item_not_staged', 'Only a STAGED media item can be confirmed.');
    }
    const batch = await client.query<BatchRow>(
      'SELECT * FROM media_upload_batches WHERE id = $1 FOR UPDATE',
      [item.batch_id]
    );
    if (!batch.rows[0] || batch.rows[0].status === 'CANCELLED') {
      throw new HttpError(409, 'media_batch_cancelled', 'This media batch was cancelled.');
    }
    const product = await client.query<{ id: string; product_code: string; published: boolean }>(
      'SELECT id, product_code, published FROM products WHERE id = $1 FOR UPDATE',
      [productId]
    );
    if (!product.rows[0]) throw new HttpError(404, 'product_not_found', 'Product not found.');
    let sku: { id: string; sku_code: string } | null = null;
    if (skuId) {
      const found = await client.query<{ id: string; sku_code: string }>(
        'SELECT id, sku_code FROM product_skus WHERE id = $1 AND product_id = $2 FOR UPDATE',
        [skuId, productId]
      );
      if (!found.rows[0]) {
        throw new HttpError(422, 'invalid_sku_image', 'The SKU to bind must belong to this product.');
      }
      sku = found.rows[0];
    }
    const category =
      input.category === undefined || input.category === null || input.category === ''
        ? item.image_category
        : normalizeImageCategory(input.category, item.image_category);
    const originalFilename =
      input.originalFilename === undefined || input.originalFilename === null
        ? item.original_filename
        : sanitizeOriginalFilename(input.originalFilename, item.original_filename);
    const aggregates = await client.query<{ next_sort: number; active_images: string }>(
      `SELECT COALESCE(max(sort_order) + 1, 0) AS next_sort, count(*)::text AS active_images
       FROM product_images WHERE product_id = $1 AND removed_at IS NULL`,
      [productId]
    );
    const primary = Number(aggregates.rows[0].active_images) === 0;
    const imageId = randomUUID();
    await client.query(
      `INSERT INTO product_images
        (id, product_id, storage_key, mime_type, byte_size, sha256, sort_order,
         is_primary, uploaded_by, image_category, width_px, height_px,
         original_filename, upload_batch_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
      [
        imageId,
        productId,
        item.storage_key,
        item.mime_type,
        item.byte_size,
        item.sha256,
        aggregates.rows[0].next_sort,
        primary,
        auth.user.id,
        category,
        item.width_px,
        item.height_px,
        originalFilename,
        item.batch_id,
      ]
    );
    let previousImageId: string | null = null;
    if (sku) {
      const previous = await client.query<{ image_id: string | null }>(
        'SELECT image_id FROM product_skus WHERE id = $1 FOR UPDATE',
        [sku.id]
      );
      previousImageId = previous.rows[0]?.image_id ?? null;
      await client.query(
        'UPDATE product_skus SET image_id = $2, updated_at = now() WHERE id = $1',
        [sku.id, imageId]
      );
      if (previousImageId && previousImageId !== imageId) {
        await recordImageHistory(client, {
          productId,
          imageId: previousImageId,
          action: 'REPLACED',
          before: { skuId: sku.id, skuCode: sku.sku_code },
          after: { skuId: sku.id, skuCode: sku.sku_code, imageId },
          auth,
        });
      }
      await recordImageHistory(client, {
        productId,
        imageId,
        action: 'BOUND',
        before: previousImageId ? { imageId: previousImageId } : null,
        after: { skuId: sku.id, skuCode: sku.sku_code },
        auth,
      });
      await recordCatalogEvent(client, {
        entityType: 'SKU',
        entityId: sku.id,
        productId,
        skuId: sku.id,
        fieldName: 'imageId',
        before: previousImageId,
        after: imageId,
        changeSource: 'IMAGE_WORKBENCH',
        auth,
      });
    }
    await recordImageHistory(client, {
      productId,
      imageId,
      action: 'UPLOADED',
      before: null,
      after: {
        imageCategory: category,
        isPrimary: primary,
        originalFilename,
        widthPx: item.width_px,
        heightPx: item.height_px,
        viaBatchId: item.batch_id,
        ...(sku ? { skuId: sku.id, skuCode: sku.sku_code } : {}),
      },
      auth,
    });
    await recordCatalogEvent(client, {
      entityType: 'IMAGE',
      entityId: imageId,
      productId,
      skuId: sku?.id ?? null,
      fieldName: 'image',
      before: null,
      after: {
        imageCategory: category,
        isPrimary: primary,
        originalFilename,
        mimeType: item.mime_type,
        byteSize: item.byte_size,
        ...(sku ? { skuId: sku.id, skuCode: sku.sku_code } : {}),
      },
      changeSource: 'IMAGE_WORKBENCH',
      auth,
    });
    await client.query(
      `UPDATE media_upload_items SET
         status = 'BOUND', matched_product_id = $2, matched_sku_id = $3, image_category = $4,
         bound_image_id = $5, bound_sku_id = $3, error_code = NULL,
         confirmed_by_user_id = $6, confirmed_at = now(), updated_at = now()
       WHERE id = $1`,
      [itemId, productId, sku?.id ?? null, category, imageId, auth.user.id]
    );
    await refreshBatchStatus(client, item.batch_id);
    await writeAudit(client, {
      actorType: 'internal',
      actorId: auth.user.id,
      actorLabel: auth.user.username,
      action: 'CONFIRM_MEDIA_ITEM',
      targetType: 'media_upload_item',
      targetId: itemId,
      details: {
        batchId: item.batch_id,
        productId,
        productCode: product.rows[0].product_code,
        skuId: sku?.id ?? null,
        skuCode: sku?.sku_code ?? null,
        imageId,
        imageCategory: category,
        originalFilename,
      },
    });
    const refreshed = await client.query<ItemRow>(`${ITEM_SELECT} WHERE i.id = $1`, [itemId]);
    return {
      item: itemDto(refreshed.rows[0]!),
      imageId,
      batch: await loadBatch(client, item.batch_id),
    };
  });
}

export async function rejectMediaItem(
  pool: DbPool,
  auth: AuthContext,
  itemId: string,
  body: { reason?: unknown } = {}
): Promise<{ item: MediaItemDto; batch: MediaBatchDto }> {
  assertPermission(auth, CATALOG_PERMISSIONS.mediaWrite, 'Rejecting a media item requires media.write.');
  if (!UUID_RE.test(itemId)) throw new HttpError(404, 'media_item_not_found', 'Media item not found.');
  const reason =
    body.reason === undefined || body.reason === null || body.reason === ''
      ? null
      : typeof body.reason === 'string'
        ? body.reason.trim().slice(0, 200)
        : (() => {
            throw new HttpError(400, 'invalid_request', 'reason must be text.');
          })();
  return withTransaction(pool, async client => {
    const itemResult = await client.query<ItemRow>(
      'SELECT * FROM media_upload_items WHERE id = $1 FOR UPDATE',
      [itemId]
    );
    if (!itemResult.rows[0]) throw new HttpError(404, 'media_item_not_found', 'Media item not found.');
    const item = itemResult.rows[0];
    if (item.status !== 'STAGED') {
      throw new HttpError(409, 'media_item_not_staged', 'Only a STAGED media item can be rejected.');
    }
    await client.query(
      `UPDATE media_upload_items SET
         status = 'REJECTED', error_code = 'REJECTED', confirmed_by_user_id = $2,
         confirmed_at = now(), updated_at = now()
       WHERE id = $1`,
      [itemId, auth.user.id]
    );
    await refreshBatchStatus(client, item.batch_id);
    await writeAudit(client, {
      actorType: 'internal',
      actorId: auth.user.id,
      actorLabel: auth.user.username,
      action: 'REJECT_MEDIA_ITEM',
      targetType: 'media_upload_item',
      targetId: itemId,
      details: { batchId: item.batch_id, originalFilename: item.original_filename, reason },
    });
    const refreshed = await client.query<ItemRow>(`${ITEM_SELECT} WHERE i.id = $1`, [itemId]);
    return { item: itemDto(refreshed.rows[0]!), batch: await loadBatch(client, item.batch_id) };
  });
}

export async function cancelMediaBatch(
  pool: DbPool,
  auth: AuthContext,
  batchId: string
): Promise<{ batch: MediaBatchDto }> {
  assertPermission(auth, CATALOG_PERMISSIONS.mediaWrite, 'Cancelling a media batch requires media.write.');
  if (!UUID_RE.test(batchId)) throw new HttpError(404, 'media_batch_not_found', 'Media batch not found.');
  return withTransaction(pool, async client => {
    const batch = await client.query<BatchRow>(
      'SELECT * FROM media_upload_batches WHERE id = $1 FOR UPDATE',
      [batchId]
    );
    if (!batch.rows[0]) throw new HttpError(404, 'media_batch_not_found', 'Media batch not found.');
    await client.query(
      "UPDATE media_upload_items SET status = 'SKIPPED', updated_at = now() WHERE batch_id = $1 AND status = 'STAGED'",
      [batchId]
    );
    await client.query(
      "UPDATE media_upload_batches SET status = 'CANCELLED', updated_at = now() WHERE id = $1",
      [batchId]
    );
    await writeAudit(client, {
      actorType: 'internal',
      actorId: auth.user.id,
      actorLabel: auth.user.username,
      action: 'CANCEL_MEDIA_BATCH',
      targetType: 'media_upload_batch',
      targetId: batchId,
      details: {},
    });
    return { batch: await loadBatch(client, batchId) };
  });
}

export type { PoolClient };
