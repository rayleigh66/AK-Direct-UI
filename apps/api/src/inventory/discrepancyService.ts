import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { DbPool } from '../db/pool.js';
import { withTransaction } from '../db/transaction.js';
import { writeAudit } from '../audit/audit.js';
import { HttpError } from '../http/errors.js';
import type { AuthContext } from '../auth/types.js';
import { assertPermission, CATALOG_PERMISSIONS } from '../catalog/permissions.js';
import { getInventoryRow, listInventory, type InventoryRowDto } from './service.js';

/**
 * P07 stock-count discrepancy and SKU freeze (R09-Q09).
 *
 * Recording a discrepancy NEVER changes `inventory_balances` (on_hand/reserved
 * stay as recorded, so existing locks are preserved). When the physical count
 * is below `reserved`, an ACTIVE SKU freeze is created in the same transaction
 * and blocks new sales until a manager/admin releases it or resolves the
 * discrepancy through the correction workflow (013).
 */

export interface DiscrepancyDto {
  id: string;
  skuId: string;
  skuCode: string;
  productCode: string;
  warehouseId: string;
  warehouseCode: string;
  onHandRecorded: number;
  reservedRecorded: number;
  unsellableRecorded: number;
  countedOnHand: number;
  shortageQuantity: number;
  countedAt: string;
  countedBy: string | null;
  reason: string;
  status: 'OPEN' | 'RESOLVED' | 'DISMISSED';
  freezeRequired: boolean;
  activeFreezeId: string | null;
  resolutionCorrectionId: string | null;
  resolutionNote: string | null;
  resolvedBy: string | null;
  resolvedAt: string | null;
  createdAt: string;
}

export interface FreezeDto {
  id: string;
  skuId: string;
  skuCode: string;
  productCode: string;
  discrepancyId: string | null;
  status: 'ACTIVE' | 'RELEASED';
  reason: string;
  createdBy: string | null;
  createdByUserId: string | null;
  createdAt: string;
  releasedBy: string | null;
  releasedByUserId: string | null;
  releasedAt: string | null;
  releaseReason: string | null;
}

interface DiscrepancyRow {
  id: string;
  sku_id: string;
  sku_code: string;
  product_code: string;
  warehouse_id: string;
  warehouse_code: string;
  on_hand_recorded: number;
  reserved_recorded: number;
  unsellable_recorded: number;
  counted_on_hand: number;
  shortage_quantity: number;
  counted_at: Date;
  counted_by_label: string;
  counted_by_user_id: string;
  reason: string;
  status: 'OPEN' | 'RESOLVED' | 'DISMISSED';
  freeze_required: boolean;
  active_freeze_id: string | null;
  resolution_correction_id: string | null;
  resolution_note: string | null;
  resolved_by_label: string | null;
  resolved_by_user_id: string | null;
  resolved_at: Date | null;
  created_at: Date;
}

interface FreezeRow {
  id: string;
  sku_id: string;
  sku_code: string;
  product_code: string;
  discrepancy_id: string | null;
  status: 'ACTIVE' | 'RELEASED';
  reason: string;
  created_by_label: string;
  created_by_user_id: string | null;
  created_at: Date;
  released_by_label: string | null;
  released_by_user_id: string | null;
  released_at: Date | null;
  release_reason: string | null;
}

const DISCREPANCY_SELECT = `
  SELECT d.*, s.sku_code, p.product_code, w.code AS warehouse_code,
         af.id AS active_freeze_id
  FROM inventory_discrepancies d
  JOIN product_skus s ON s.id = d.sku_id
  JOIN products p ON p.id = s.product_id
  JOIN warehouses w ON w.id = d.warehouse_id
  LEFT JOIN LATERAL (
    SELECT f.id FROM inventory_sku_freezes f
    WHERE f.discrepancy_id = d.id AND f.status = 'ACTIVE' LIMIT 1
  ) af ON true
`;

const FREEZE_SELECT = `
  SELECT f.*, s.sku_code, p.product_code
  FROM inventory_sku_freezes f
  JOIN product_skus s ON s.id = f.sku_id
  JOIN products p ON p.id = s.product_id
`;

function discrepancyDto(row: DiscrepancyRow): DiscrepancyDto {
  return {
    id: row.id,
    skuId: row.sku_id,
    skuCode: row.sku_code,
    productCode: row.product_code,
    warehouseId: row.warehouse_id,
    warehouseCode: row.warehouse_code,
    onHandRecorded: row.on_hand_recorded,
    reservedRecorded: row.reserved_recorded,
    unsellableRecorded: row.unsellable_recorded,
    countedOnHand: row.counted_on_hand,
    shortageQuantity: row.shortage_quantity,
    countedAt: new Date(row.counted_at).toISOString(),
    countedBy: row.counted_by_label,
    reason: row.reason,
    status: row.status,
    freezeRequired: row.freeze_required,
    activeFreezeId: row.active_freeze_id ?? null,
    resolutionCorrectionId: row.resolution_correction_id ?? null,
    resolutionNote: row.resolution_note ?? null,
    resolvedBy: row.resolved_by_label ?? null,
    resolvedAt: row.resolved_at ? new Date(row.resolved_at).toISOString() : null,
    createdAt: new Date(row.created_at).toISOString(),
  };
}

function freezeDto(row: FreezeRow): FreezeDto {
  return {
    id: row.id,
    skuId: row.sku_id,
    skuCode: row.sku_code,
    productCode: row.product_code,
    discrepancyId: row.discrepancy_id,
    status: row.status,
    reason: row.reason,
    createdBy: row.created_by_label,
    createdByUserId: row.created_by_user_id,
    createdAt: new Date(row.created_at).toISOString(),
    releasedBy: row.released_by_label ?? null,
    releasedByUserId: row.released_by_user_id ?? null,
    releasedAt: row.released_at ? new Date(row.released_at).toISOString() : null,
    releaseReason: row.release_reason ?? null,
  };
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const INSTANT_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|([+-])(\d{2}):(\d{2}))$/;

function parseInstant(value: unknown, field: string): Date {
  if (value === undefined || value === null || value === '') return new Date();
  let ms: number | null = null;
  if (value instanceof Date) {
    ms = value.getTime();
    if (!Number.isFinite(ms)) ms = null;
  } else if (typeof value === 'string') {
    const trimmed = value.trim();
    const match = INSTANT_PATTERN.exec(trimmed);
    if (match) {
      const [year, month, day, hour, minute] = [match[1], match[2], match[3], match[4], match[5]].map(Number);
      const second = match[6] ? Number(match[6]) : 0;
      const fraction = match[7] ?? '';
      const millis = fraction ? Number(fraction.padEnd(3, '0').slice(0, 3)) : 0;
      const utc = Date.UTC(year!, month! - 1, day!, hour!, minute!, second, millis);
      const check = new Date(utc);
      if (
        check.getUTCFullYear() === year &&
        check.getUTCMonth() === month! - 1 &&
        check.getUTCDate() === day &&
        hour! <= 23 &&
        minute! <= 59 &&
        second <= 59
      ) {
        let offsetMinutes = 0;
        if (match[8] !== 'Z') {
          const sign = match[9] === '-' ? -1 : 1;
          const offsetHour = Number(match[10]);
          const offsetMinute = Number(match[11]);
          if (offsetHour <= 14 && offsetMinute <= 59) {
            offsetMinutes = sign * (offsetHour * 60 + offsetMinute);
            ms = utc - offsetMinutes * 60_000;
          }
        } else {
          ms = utc;
        }
      }
    }
  }
  if (ms === null || !Number.isFinite(ms)) {
    throw new HttpError(
      400,
      'invalid_request',
      `${field} must be a valid ISO-8601 instant with an explicit Z or ±HH:MM offset.`
    );
  }
  return new Date(ms);
}

function requiredNote(value: unknown, field: string, max = 1000): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new HttpError(400, 'invalid_request', `${field} is required.`);
  }
  const trimmed = value.trim();
  if (trimmed.length > max) throw new HttpError(400, 'invalid_request', `${field} is too long.`);
  return trimmed;
}

function nonNegativeInt(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 1_000_000_000) {
    throw new HttpError(400, 'invalid_request', `${field} must be a non-negative whole number.`);
  }
  return value;
}

async function loadDiscrepancy(
  db: Pick<DbPool, 'query'> | PoolClient,
  id: string
): Promise<DiscrepancyDto> {
  const rows = await db.query<DiscrepancyRow>(`${DISCREPANCY_SELECT} WHERE d.id = $1`, [id]);
  if (!rows.rows[0]) throw new HttpError(404, 'discrepancy_not_found', 'Inventory discrepancy not found.');
  return discrepancyDto(rows.rows[0]);
}

async function loadFreeze(
  db: Pick<DbPool, 'query'> | PoolClient,
  id: string
): Promise<FreezeDto> {
  const rows = await db.query<FreezeRow>(`${FREEZE_SELECT} WHERE f.id = $1`, [id]);
  if (!rows.rows[0]) throw new HttpError(404, 'freeze_not_found', 'SKU freeze not found.');
  return freezeDto(rows.rows[0]);
}

export interface RecordDiscrepancyInput {
  skuId: unknown;
  warehouseId: unknown;
  countedOnHand?: unknown;
  countedQty?: unknown;
  countedAt?: unknown;
  reason: unknown;
}

export interface RecordDiscrepancyResult {
  discrepancy: DiscrepancyDto;
  freeze: FreezeDto | null;
  freezeCreated: boolean;
  inventory: InventoryRowDto;
}

/**
 * Records a physical count below the recorded on_hand. The balance row is not
 * modified; when the count is below `reserved` an ACTIVE freeze is created (or
 * an existing ACTIVE freeze for the SKU is reused) so new sales stop while the
 * reservation lock is preserved.
 */
export async function recordDiscrepancy(
  pool: DbPool,
  auth: AuthContext,
  input: RecordDiscrepancyInput
): Promise<RecordDiscrepancyResult> {
  assertPermission(
    auth,
    CATALOG_PERMISSIONS.inventoryAdjust,
    'Recording a stock-count discrepancy requires inventory.adjust.'
  );
  const skuId = typeof input.skuId === 'string' ? input.skuId.trim() : '';
  const warehouseId = typeof input.warehouseId === 'string' ? input.warehouseId.trim() : '';
  if (!UUID_PATTERN.test(skuId) || !UUID_PATTERN.test(warehouseId)) {
    throw new HttpError(400, 'invalid_request', 'skuId and warehouseId must be UUIDs.');
  }
  const rawCount = input.countedOnHand !== undefined ? input.countedOnHand : input.countedQty;
  const countedOnHand = nonNegativeInt(rawCount, 'countedOnHand');
  const countedAt = parseInstant(input.countedAt, 'countedAt');
  if (countedAt.getTime() > Date.now() + 5 * 60_000) {
    throw new HttpError(400, 'invalid_request', 'countedAt cannot be in the future.');
  }
  const reason = requiredNote(input.reason, 'reason', 1000);

  return withTransaction(pool, async client => {
    const balance = await client.query<{
      on_hand: number;
      reserved: number;
      unsellable: number;
    }>(
      `SELECT on_hand, reserved, unsellable FROM inventory_balances
       WHERE sku_id = $1 AND warehouse_id = $2 FOR UPDATE`,
      [skuId, warehouseId]
    );
    if (!balance.rows[0]) {
      throw new HttpError(404, 'inventory_not_found', 'Inventory row not found for this SKU and warehouse.');
    }
    const current = balance.rows[0];
    if (countedOnHand >= current.on_hand) {
      throw new HttpError(
        422,
        'invalid_count',
        `countedOnHand (${countedOnHand}) must be lower than the recorded on_hand (${current.on_hand}); use a normal stock adjustment for increases or equal counts.`
      );
    }
    const sku = await client.query<{ sku_code: string }>(
      'SELECT sku_code FROM product_skus WHERE id = $1',
      [skuId]
    );
    if (!sku.rows[0]) throw new HttpError(404, 'sku_not_found', 'SKU not found.');

    const shortage = current.on_hand - countedOnHand;
    const freezeRequired = countedOnHand < current.reserved;
    const discrepancyId = randomUUID();
    await client.query(
      `INSERT INTO inventory_discrepancies
        (id, sku_id, warehouse_id, on_hand_recorded, reserved_recorded, unsellable_recorded,
         counted_on_hand, shortage_quantity, counted_at, counted_by_user_id, counted_by_label,
         reason, status, freeze_required)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'OPEN', $13)`,
      [
        discrepancyId,
        skuId,
        warehouseId,
        current.on_hand,
        current.reserved,
        current.unsellable,
        countedOnHand,
        shortage,
        countedAt,
        auth.user.id,
        auth.user.username,
        reason,
        freezeRequired,
      ]
    );

    let freezeId: string | null = null;
    let freezeCreated = false;
    if (freezeRequired) {
      const existing = await client.query<{ id: string }>(
        "SELECT id FROM inventory_sku_freezes WHERE sku_id = $1 AND status = 'ACTIVE' FOR UPDATE",
        [skuId]
      );
      if (existing.rows[0]) {
        freezeId = existing.rows[0].id;
      } else {
        freezeId = randomUUID();
        await client.query(
          `INSERT INTO inventory_sku_freezes
            (id, sku_id, discrepancy_id, status, reason, created_by_user_id, created_by_label)
           VALUES ($1, $2, $3, 'ACTIVE', $4, $5, $6)`,
          [
            freezeId,
            skuId,
            discrepancyId,
            `Stock-count discrepancy ${discrepancyId}: counted ${countedOnHand} below reserved ${current.reserved} (on_hand ${current.on_hand}).`,
            auth.user.id,
            auth.user.username,
          ]
        );
        freezeCreated = true;
      }
    }

    await writeAudit(client, {
      actorType: 'internal',
      actorId: auth.user.id,
      actorLabel: auth.user.username,
      action: 'RECORD_INVENTORY_DISCREPANCY',
      targetType: 'inventory_discrepancy',
      targetId: discrepancyId,
      details: {
        skuId,
        skuCode: sku.rows[0].sku_code,
        warehouseId,
        onHandRecorded: current.on_hand,
        reservedRecorded: current.reserved,
        unsellableRecorded: current.unsellable,
        countedOnHand,
        shortageQuantity: shortage,
        freezeRequired,
        freezeId,
        freezeCreated,
        reason,
      },
    });
    if (freezeCreated && freezeId) {
      await writeAudit(client, {
        actorType: 'internal',
        actorId: auth.user.id,
        actorLabel: auth.user.username,
        action: 'CREATE_INVENTORY_SKU_FREEZE',
        targetType: 'inventory_sku_freeze',
        targetId: freezeId,
        details: { skuId, skuCode: sku.rows[0].sku_code, discrepancyId, reason },
      });
    }

    const inventory = await getInventoryRow(client, skuId, warehouseId);
    return {
      discrepancy: await loadDiscrepancy(client, discrepancyId),
      freeze: freezeId ? await loadFreeze(client, freezeId) : null,
      freezeCreated,
      inventory: inventory!,
    };
  });
}

export async function listDiscrepancies(
  pool: DbPool,
  filters: { status?: string; skuId?: string; warehouseId?: string } = {}
): Promise<DiscrepancyDto[]> {
  const conditions: string[] = [];
  const values: unknown[] = [];
  let index = 1;
  if (filters.status) {
    const status = filters.status.trim().toUpperCase();
    if (!['OPEN', 'RESOLVED', 'DISMISSED'].includes(status)) {
      throw new HttpError(400, 'invalid_request', 'status must be OPEN, RESOLVED or DISMISSED.');
    }
    conditions.push(`d.status = $${index++}`);
    values.push(status);
  }
  if (filters.skuId) {
    if (!UUID_PATTERN.test(filters.skuId)) throw new HttpError(400, 'invalid_request', 'skuId must be a UUID.');
    conditions.push(`d.sku_id = $${index++}`);
    values.push(filters.skuId);
  }
  if (filters.warehouseId) {
    if (!UUID_PATTERN.test(filters.warehouseId)) {
      throw new HttpError(400, 'invalid_request', 'warehouseId must be a UUID.');
    }
    conditions.push(`d.warehouse_id = $${index++}`);
    values.push(filters.warehouseId);
  }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const rows = await pool.query<DiscrepancyRow>(
    `${DISCREPANCY_SELECT} ${where} ORDER BY d.created_at DESC, d.id DESC LIMIT 500`,
    values
  );
  return rows.rows.map(discrepancyDto);
}

export async function listFreezes(
  pool: DbPool,
  filters: { status?: string; skuId?: string } = {}
): Promise<FreezeDto[]> {
  const conditions: string[] = [];
  const values: unknown[] = [];
  let index = 1;
  if (filters.status) {
    const status = filters.status.trim().toUpperCase();
    if (!['ACTIVE', 'RELEASED'].includes(status)) {
      throw new HttpError(400, 'invalid_request', 'status must be ACTIVE or RELEASED.');
    }
    conditions.push(`f.status = $${index++}`);
    values.push(status);
  }
  if (filters.skuId) {
    if (!UUID_PATTERN.test(filters.skuId)) throw new HttpError(400, 'invalid_request', 'skuId must be a UUID.');
    conditions.push(`f.sku_id = $${index++}`);
    values.push(filters.skuId);
  }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const rows = await pool.query<FreezeRow>(
    `${FREEZE_SELECT} ${where} ORDER BY f.created_at DESC, f.id DESC LIMIT 500`,
    values
  );
  return rows.rows.map(freezeDto);
}

export interface ResolveDiscrepancyInput {
  status?: unknown;
  note?: unknown;
  resolutionCorrectionId?: unknown;
  releaseFreeze?: unknown;
}

/**
 * Manager/admin disposition of an OPEN discrepancy:
 *  - DISMISSED: the count was invalid; requires a note.
 *  - RESOLVED: requires an existing APPROVED/EXECUTED `inventory_correction_requests`
 *    row linked to this discrepancy (013 correction workflow; P29).
 * By default the ACTIVE freeze linked to this discrepancy is released in the
 * same transaction (`releaseFreeze: false` keeps it active).
 */
export async function resolveDiscrepancy(
  pool: DbPool,
  auth: AuthContext,
  discrepancyId: string,
  input: ResolveDiscrepancyInput
): Promise<{ discrepancy: DiscrepancyDto; freeze: FreezeDto | null }> {
  assertPermission(
    auth,
    CATALOG_PERMISSIONS.inventoryDiscrepancyManage,
    'Resolving an inventory discrepancy requires inventory.discrepancy.manage.'
  );
  if (!UUID_PATTERN.test(discrepancyId)) {
    throw new HttpError(404, 'discrepancy_not_found', 'Inventory discrepancy not found.');
  }
  const status = typeof input.status === 'string' ? input.status.trim().toUpperCase() : '';
  if (status !== 'RESOLVED' && status !== 'DISMISSED') {
    throw new HttpError(400, 'invalid_request', "status must be 'RESOLVED' or 'DISMISSED'.");
  }
  const note = requiredNote(input.note, 'note', 1000);
  const releaseFreeze = input.releaseFreeze !== false;
  const correctionId =
    input.resolutionCorrectionId === undefined ||
    input.resolutionCorrectionId === null ||
    input.resolutionCorrectionId === ''
      ? null
      : String(input.resolutionCorrectionId).trim();
  if (status === 'RESOLVED') {
    if (!correctionId || !UUID_PATTERN.test(correctionId)) {
      throw new HttpError(
        409,
        'correction_required',
        'Resolving a stock-count discrepancy requires an approved inventory correction request id; P29 correction execution is not yet available, so use DISMISSED or wait for the correction workflow.'
      );
    }
  }

  return withTransaction(pool, async client => {
    const current = await client.query<DiscrepancyRow>(
      'SELECT * FROM inventory_discrepancies WHERE id = $1 FOR UPDATE',
      [discrepancyId]
    );
    if (!current.rows[0]) throw new HttpError(404, 'discrepancy_not_found', 'Inventory discrepancy not found.');
    if (current.rows[0].status !== 'OPEN') {
      throw new HttpError(409, 'discrepancy_not_open', 'Only an OPEN discrepancy can be resolved or dismissed.');
    }
    if (status === 'RESOLVED') {
      const correction = await client.query<{
        id: string;
        status: string;
        discrepancy_id: string | null;
        executed_at: Date | null;
      }>(
        'SELECT id, status, discrepancy_id, executed_at FROM inventory_correction_requests WHERE id = $1',
        [correctionId]
      );
      const row = correction.rows[0];
      if (!row || row.discrepancy_id !== discrepancyId || row.status !== 'APPROVED') {
        throw new HttpError(
          409,
          'correction_required',
          'The referenced correction request must exist, be APPROVED and belong to this discrepancy.'
        );
      }
    }
    await client.query(
      `UPDATE inventory_discrepancies SET
         status = $2, resolution_correction_id = $3, resolution_note = $4,
         resolved_by_user_id = $5, resolved_by_label = $6, resolved_at = now(), updated_at = now()
       WHERE id = $1`,
      [
        discrepancyId,
        status,
        status === 'RESOLVED' ? correctionId : null,
        note,
        auth.user.id,
        auth.user.username,
      ]
    );

    const linkedFreeze = await client.query<FreezeRow>(
      `${FREEZE_SELECT} WHERE f.discrepancy_id = $1 AND f.status = 'ACTIVE' FOR UPDATE OF f`,
      [discrepancyId]
    );
    let freeze: FreezeDto | null = linkedFreeze.rows[0] ? freezeDto(linkedFreeze.rows[0]) : null;
    if (releaseFreeze && linkedFreeze.rows[0]) {
      const freezeId = linkedFreeze.rows[0].id;
      await client.query(
        `UPDATE inventory_sku_freezes SET
           status = 'RELEASED', released_by_user_id = $2, released_by_label = $3,
           released_at = now(), release_reason = $4
         WHERE id = $1 AND status = 'ACTIVE'`,
        [freezeId, auth.user.id, auth.user.username, `Discrepancy ${status}: ${note}`.slice(0, 1000)]
      );
      freeze = await loadFreeze(client, freezeId);
      await writeAudit(client, {
        actorType: 'internal',
        actorId: auth.user.id,
        actorLabel: auth.user.username,
        action: 'RELEASE_INVENTORY_SKU_FREEZE',
        targetType: 'inventory_sku_freeze',
        targetId: freezeId,
        details: {
          skuId: linkedFreeze.rows[0].sku_id,
          discrepancyId,
          reason: `Discrepancy ${status}`,
          via: 'discrepancy_resolution',
        },
      });
    }

    await writeAudit(client, {
      actorType: 'internal',
      actorId: auth.user.id,
      actorLabel: auth.user.username,
      action: 'RESOLVE_INVENTORY_DISCREPANCY',
      targetType: 'inventory_discrepancy',
      targetId: discrepancyId,
      details: {
        status,
        note,
        resolutionCorrectionId: status === 'RESOLVED' ? correctionId : null,
        releasedFreezeId: releaseFreeze && freeze ? freeze.id : null,
      },
    });
    return {
      discrepancy: await loadDiscrepancy(client, discrepancyId),
      freeze,
    };
  });
}

export interface ReleaseFreezeInput {
  reason?: unknown;
}

/**
 * Releases an ACTIVE SKU freeze with a mandatory reason (manager/admin
 * disposition basis). The freeze row is retained as RELEASED; the linked
 * discrepancy is not modified by this endpoint.
 */
export async function releaseFreeze(
  pool: DbPool,
  auth: AuthContext,
  freezeId: string,
  input: ReleaseFreezeInput
): Promise<{ freeze: FreezeDto; inventory: InventoryRowDto[] }> {
  assertPermission(
    auth,
    CATALOG_PERMISSIONS.inventoryDiscrepancyManage,
    'Releasing a SKU freeze requires inventory.discrepancy.manage.'
  );
  if (!UUID_PATTERN.test(freezeId)) {
    throw new HttpError(404, 'freeze_not_found', 'SKU freeze not found.');
  }
  const reason = requiredNote(input.reason, 'reason', 1000);
  return withTransaction(pool, async client => {
    const rows = await client.query<FreezeRow>(
      `${FREEZE_SELECT} WHERE f.id = $1 FOR UPDATE OF f`,
      [freezeId]
    );
    if (!rows.rows[0]) throw new HttpError(404, 'freeze_not_found', 'SKU freeze not found.');
    if (rows.rows[0].status !== 'ACTIVE') {
      throw new HttpError(409, 'freeze_not_active', 'Only an ACTIVE freeze can be released.');
    }
    await client.query(
      `UPDATE inventory_sku_freezes SET
         status = 'RELEASED', released_by_user_id = $2, released_by_label = $3,
         released_at = now(), release_reason = $4
       WHERE id = $1 AND status = 'ACTIVE'`,
      [freezeId, auth.user.id, auth.user.username, reason]
    );
    await writeAudit(client, {
      actorType: 'internal',
      actorId: auth.user.id,
      actorLabel: auth.user.username,
      action: 'RELEASE_INVENTORY_SKU_FREEZE',
      targetType: 'inventory_sku_freeze',
      targetId: freezeId,
      details: {
        skuId: rows.rows[0].sku_id,
        skuCode: rows.rows[0].sku_code,
        discrepancyId: rows.rows[0].discrepancy_id,
        reason,
        via: 'freeze_release_endpoint',
      },
    });
    return {
      freeze: await loadFreeze(client, freezeId),
      inventory: await listInventory(client as unknown as DbPool, { skuId: rows.rows[0].sku_id }),
    };
  });
}
