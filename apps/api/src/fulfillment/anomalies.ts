/**
 * P24/P29 dispatch anomalies, loss registration and freeze linkage (task-25 §3).
 *
 * Two operations, both anchored on an order and its actual dispatch/packing
 * facts:
 *   - `POST /api/admin/fulfillment/orders/:orderId/dispatch-anomalies`
 *     (short shipment / wrong item / damaged / lost in transit / other) —
 *     auto-creates a `DISPATCH_ERROR` inventory-correction request
 *     (`REVERSE_DISPATCH` for referenced dispatch lines; `ADJUST_ON_HAND` for
 *     stock write-offs), opens/reuses a `finance_anomalies` row
 *     (`source_type='FROZEN_DISPATCH'`), freezes the order (`order_risk_freezes`
 *     with `FINANCE_ANOMALY`; blocks further dispatch, R09-Q10/Q15) and freezes
 *     the affected SKUs (`inventory_sku_freezes`; blocks new cart/order demand);
 *     writes `order_fulfillment_events`, audit and mandatory outbox events.
 *   - `POST /api/admin/fulfillment/orders/:orderId/losses` — registers an
 *     estimated dispatch loss (quantity + amount + reason + evidence) through
 *     the same correction/anomaly/freeze chain, with an explicit accounting
 *     boundary: stock is written off ONLY by the approved + independently
 *     executed inventory correction (`ADJUST_ON_HAND`, which appends correction
 *     ledger + inventory movement rows); the estimated loss amount is recorded
 *     on the finance anomaly description, order fulfillment event, audit log
 *     and API response — this endpoint does NOT write a GL/P&L, refund or
 *     settlement ledger, and does not move customer money. Finance reviews the
 *     anomaly (and any refund/reversal) through its own workflow.
 *
 * The correction still requires the existing separation of duties:
 * `inventory.correction.approve` + step-up `INVENTORY_CORRECTION_APPROVE`
 * (`{decision:'APPROVE'}`, target `correction:<id>`) followed by
 * `inventory.correction.execute` + step-up `INVENTORY_CORRECTION_EXECUTE`
 * (`{}`). When the corrected request is executed, the fulfillment side effects
 * below run in the same transaction:
 *   - dispatch lines referenced by `REVERSE_DISPATCH` are marked
 *     `VOIDED_BY_CORRECTION` (the dispatch row/ledger facts are preserved and
 *     the correction ledger appends `CORRECTION_REVERSE`);
 *   - linked SKU freezes are released (or kept while another linked correction
 *     is still pending);
 *   - the order risk freeze is released only when no linked anomaly remains
 *     OPEN/INVESTIGATING and no other linked correction is pending;
 *   - our auto-created `FROZEN_DISPATCH` anomaly is resolved with a note and a
 *     `FINANCE_ANOMALY_RESOLVED` outbox event. Anomalies owned by finance
 *     (REVIEW / REVERSAL / REFUND / MANUAL) are never auto-resolved here.
 *
 * Order status/dimensions are NOT silently reverted by a reversal: the
 * shipment fact stays recorded (R09-Q15); remaining fulfilment/refund/after-
 * sales decisions continue through their own flows while the order is frozen.
 */
import { randomUUID } from 'node:crypto';
import type { Request } from 'express';
import type { PoolClient } from 'pg';
import type { AuthContext } from '../auth/types.js';
import type { DbPool } from '../db/pool.js';
import { withTransaction } from '../db/transaction.js';
import { HttpError } from '../http/errors.js';
import { ensureAnomalyAndFreeze, releaseFreeze } from '../finance/core.js';
import { verifyVoucherInput } from '../finance/vouchers.js';
import { formatUsd } from './documentRender.js';
import {
  auditFulfillment,
  canReadAllOrders,
  claimIdempotency,
  enqueueFulfillmentOutbox,
  finishIdempotency,
  iso,
  loadOrderScopeRow,
  lockOrderForFulfillment,
  metaOf,
  optionalInt,
  optionalText,
  optionalUuid,
  requireInt,
  requireIdempotencyKey,
  requireText,
  requireUuid,
  type OrderScopeRow,
  type ServiceMeta,
} from './shared.js';

export const DISPATCH_ANOMALY_TYPES = [
  'SHORT_SHIPMENT',
  'WRONG_ITEM',
  'DAMAGED',
  'LOST_IN_TRANSIT',
  'OTHER',
] as const;
export type DispatchAnomalyType = (typeof DISPATCH_ANOMALY_TYPES)[number];

const MAX_AMOUNT_CENTS = 9_000_000_000_000;
const CORRECTION_MARKER_RE = /\[correction:([0-9a-f-]{36})\]/gi;

const ANOMALY_ACCOUNTING_BOUNDARY =
  'Stock is written off only by the approved and independently executed inventory correction (ADJUST_ON_HAND; correction ledger + inventory movement appended). The estimated loss amount is recorded on the finance anomaly, order fulfillment event, audit log and response; this endpoint does not post a GL/P&L, refund or settlement entry. Finance reviews the anomaly and any customer refund/reversal through its own workflow.';

const ANOMALY_NOTIFY_RECIPIENTS = {
  currentSales: true,
  permissionKeys: ['orders.read_all', 'sales.read_all', 'finance.review'],
  admins: true,
};

const CORRECTION_APPROVER_RECIPIENTS = {
  permissionKeys: ['inventory.correction.approve'],
  admins: true,
};

interface SeverityOrder {
  rank: Record<'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL', number>;
}

const SEVERITY_RANK: SeverityOrder['rank'] = { LOW: 1, MEDIUM: 2, HIGH: 3, CRITICAL: 4 };

function higherSeverity(a: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL', b: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL'): 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL' {
  return SEVERITY_RANK[a] >= SEVERITY_RANK[b] ? a : b;
}

function severityFor(anomalyType: DispatchAnomalyType, estimatedLossCents: number): 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL' {
  let severity: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL' = 'LOW';
  if (anomalyType === 'SHORT_SHIPMENT' || anomalyType === 'DAMAGED') severity = 'MEDIUM';
  if (anomalyType === 'WRONG_ITEM' || anomalyType === 'LOST_IN_TRANSIT') severity = 'HIGH';
  if (estimatedLossCents >= 100_000) severity = higherSeverity(severity, 'MEDIUM');
  if (estimatedLossCents >= 500_000) severity = higherSeverity(severity, 'HIGH');
  if (estimatedLossCents >= 5_000_000) severity = higherSeverity(severity, 'CRITICAL');
  return severity;
}

function marker(correctionId: string): string {
  return `[correction:${correctionId}]`;
}

function extractMarkers(text: string | null | undefined): string[] {
  if (!text) return [];
  const ids = new Set<string>();
  for (const match of text.matchAll(CORRECTION_MARKER_RE)) ids.add(match[1].toLowerCase());
  return [...ids];
}

function mapAnomalyPgError(error: unknown): never {
  if (error instanceof HttpError) throw error;
  const message = error instanceof Error ? error.message : '';
  const codeMatch = /^([a-z][a-z0-9_]{3,60})/.exec(message);
  if (codeMatch) {
    throw new HttpError(409, codeMatch[1], 'The dispatch anomaly / inventory correction operation was rejected by the database guard.');
  }
  throw error;
}

function truncate(value: string, max: number): string {
  const trimmed = value.trim();
  return trimmed.length <= max ? trimmed : `${trimmed.slice(0, max - 1)}…`;
}

function oneOfAnomalyType(value: unknown): DispatchAnomalyType {
  if (typeof value !== 'string' || !(DISPATCH_ANOMALY_TYPES as readonly string[]).includes(value.trim())) {
    throw new HttpError(400, 'invalid_request', `anomalyType must be one of: ${DISPATCH_ANOMALY_TYPES.join(', ')}.`);
  }
  return value.trim() as DispatchAnomalyType;
}

interface ParsedLine {
  dispatchLineId: string | null;
  skuId: string | null;
  warehouseId: string | null;
  quantity: number | null;
  stockAction: 'REVERSE_DISPATCH' | 'ADJUST_ON_HAND' | null;
  note: string;
}

function parseLineInputs(raw: unknown): ParsedLine[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 100) {
    throw new HttpError(400, 'invalid_request', 'lines must contain between 1 and 100 entries.');
  }
  return raw.map((entry, index) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new HttpError(400, 'invalid_request', `lines[${index}] is invalid.`);
    }
    const line = entry as Record<string, unknown>;
    const stockActionRaw = line.stockAction;
    let stockAction: ParsedLine['stockAction'] = null;
    if (stockActionRaw !== undefined && stockActionRaw !== null && stockActionRaw !== '') {
      if (stockActionRaw !== 'REVERSE_DISPATCH' && stockActionRaw !== 'ADJUST_ON_HAND') {
        throw new HttpError(400, 'invalid_request', `lines[${index}].stockAction must be REVERSE_DISPATCH or ADJUST_ON_HAND.`);
      }
      stockAction = stockActionRaw;
    }
    return {
      dispatchLineId: optionalUuid(line.dispatchLineId, `lines[${index}].dispatchLineId`),
      skuId: optionalUuid(line.skuId, `lines[${index}].skuId`),
      warehouseId: optionalUuid(line.warehouseId, `lines[${index}].warehouseId`),
      quantity: line.quantity === undefined || line.quantity === null || line.quantity === ''
        ? null
        : requireInt(line.quantity, `lines[${index}].quantity`, 1, 1_000_000),
      stockAction,
      note: optionalText(line.note, `lines[${index}].note`, 500) ?? '',
    };
  });
}

interface ResolvedCorrectionLine {
  skuId: string;
  skuCode: string;
  warehouseId: string;
  warehouseCode: string;
  lineKind: 'REVERSE_DISPATCH' | 'ADJUST_ON_HAND';
  quantity: number;
  deltaOnHand: number;
  deltaReserved: number;
  referenceDispatchLineId: string | null;
  referenceReservationLineId: string | null;
  note: string;
}

async function resolveCorrectionLines(
  client: PoolClient,
  order: OrderScopeRow,
  parsedLines: ParsedLine[]
): Promise<ResolvedCorrectionLine[]> {
  const resolved: ResolvedCorrectionLine[] = [];
  for (let index = 0; index < parsedLines.length; index += 1) {
    const line = parsedLines[index];
    if (line.dispatchLineId) {
      const dispatchLine = await client.query<{
        id: string;
        dispatch_id: string;
        reservation_id: string;
        reservation_line_id: string;
        sku_id: string;
        sku_code: string;
        warehouse_id: string;
        warehouse_code: string;
        quantity: number;
        dispatch_status: string;
      }>(
        `SELECT dl.id, dl.dispatch_id, dl.reservation_id, dl.reservation_line_id,
                dl.sku_id, dl.sku_code, dl.warehouse_id, w.code AS warehouse_code,
                dl.quantity, d.status AS dispatch_status
           FROM shipment_dispatch_lines dl
           JOIN shipment_dispatches d ON d.id = dl.dispatch_id
           JOIN warehouses w ON w.id = dl.warehouse_id
          WHERE dl.id = $1 AND dl.order_id = $2
          FOR UPDATE OF d`,
        [line.dispatchLineId, order.id]
      );
      const dl = dispatchLine.rows[0];
      if (!dl) {
        throw new HttpError(400, 'invalid_request', `lines[${index}].dispatchLineId does not belong to this order.`);
      }
      if (line.skuId && line.skuId !== dl.sku_id) {
        throw new HttpError(400, 'invalid_request', `lines[${index}].skuId does not match the referenced dispatch line.`);
      }
      if (line.warehouseId && line.warehouseId !== dl.warehouse_id) {
        throw new HttpError(400, 'invalid_request', `lines[${index}].warehouseId does not match the referenced dispatch line.`);
      }
      if (dl.dispatch_status !== 'POSTED') {
        throw new HttpError(409, 'dispatch_not_reversible', 'The referenced dispatch is already voided by a correction.');
      }
      const reservation = await client.query<{ status: string }>(
        'SELECT status FROM order_reservations WHERE id = $1 FOR SHARE',
        [dl.reservation_id]
      );
      if (!reservation.rows[0] || !['ACTIVE', 'EXPIRED'].includes(reservation.rows[0].status)) {
        throw new HttpError(409, 'reservation_not_reversible', 'The reservation is not reversible (already released).');
      }
      const effective = await client.query<{ effective: number }>(
        `SELECT COALESCE(SUM(CASE WHEN action = 'DISPATCH' THEN quantity ELSE -quantity END), 0)::int AS effective
           FROM shipment_dispatch_ledger WHERE reservation_line_id = $1`,
        [dl.reservation_line_id]
      );
      if (Number(effective.rows[0]?.effective ?? 0) < dl.quantity) {
        throw new HttpError(409, 'dispatch_not_reversible', 'The referenced dispatch quantity has already been reversed.');
      }
      const quantity = line.quantity ?? dl.quantity;
      if (quantity !== dl.quantity) {
        throw new HttpError(400, 'invalid_request', 'REVERSE_DISPATCH must reverse the full dispatch line quantity.');
      }
      resolved.push({
        skuId: dl.sku_id,
        skuCode: dl.sku_code,
        warehouseId: dl.warehouse_id,
        warehouseCode: dl.warehouse_code,
        lineKind: 'REVERSE_DISPATCH',
        quantity,
        deltaOnHand: quantity,
        deltaReserved: quantity,
        referenceDispatchLineId: dl.id,
        referenceReservationLineId: dl.reservation_line_id,
        note: line.note || `Reversal of dispatch line ${dl.id}`,
      });
      continue;
    }
    if (!line.skuId || !line.warehouseId) {
      throw new HttpError(400, 'invalid_request', `lines[${index}] requires dispatchLineId, or skuId + warehouseId for a stock write-off.`);
    }
    if (line.stockAction === 'REVERSE_DISPATCH') {
      throw new HttpError(400, 'invalid_request', `lines[${index}] REVERSE_DISPATCH requires dispatchLineId.`);
    }
    const quantity = line.quantity;
    if (quantity === null) throw new HttpError(400, 'invalid_request', `lines[${index}].quantity is required.`);
    const info = await client.query<{ sku_code: string; warehouse_code: string }>(
      `SELECT s.sku_code, w.code AS warehouse_code
         FROM product_skus s JOIN warehouses w ON w.id = $2
        WHERE s.id = $1 AND w.active = true`,
      [line.skuId, line.warehouseId]
    );
    if (!info.rows[0]) {
      throw new HttpError(400, 'invalid_request', `lines[${index}] references an unknown SKU or inactive warehouse.`);
    }
    const balance = await client.query<{ on_hand: number; reserved: number; unsellable: number }>(
      'SELECT on_hand, reserved, unsellable FROM inventory_balances WHERE sku_id = $1 AND warehouse_id = $2',
      [line.skuId, line.warehouseId]
    );
    const stock = balance.rows[0];
    if (!stock) throw new HttpError(409, 'inventory_not_found', 'Stock balance not found for the SKU/warehouse.');
    if (stock.on_hand - quantity < stock.reserved + stock.unsellable) {
      throw new HttpError(
        409,
        'inventory_invariant_violation',
        'Writing off this quantity would leave on-hand below reserved + unsellable stock.'
      );
    }
    resolved.push({
      skuId: line.skuId,
      skuCode: info.rows[0].sku_code,
      warehouseId: line.warehouseId,
      warehouseCode: info.rows[0].warehouse_code,
      lineKind: 'ADJUST_ON_HAND',
      quantity,
      deltaOnHand: -quantity,
      deltaReserved: 0,
      referenceDispatchLineId: null,
      referenceReservationLineId: null,
      note: line.note || 'Stock write-off for dispatch anomaly',
    });
  }
  return resolved;
}

interface AnomalyCoreInput {
  anomalyType?: unknown;
  reason?: unknown;
  evidence?: unknown;
  estimatedLossCents?: unknown;
  lines?: unknown;
  idempotencyKey?: unknown;
}

interface AnomalyCoreResult {
  record: Record<string, unknown>;
  anomaly: Record<string, unknown>;
  correction: Record<string, unknown>;
  freezes: Record<string, unknown>;
  accountingBoundary?: string;
}

async function createAnomalyRecord(
  pool: DbPool,
  auth: AuthContext,
  orderId: string,
  input: AnomalyCoreInput,
  req: Request,
  mediaRoot: string,
  kind: 'ANOMALY' | 'LOSS'
): Promise<AnomalyCoreResult> {
  if (auth.user.type !== 'internal') throw new HttpError(403, 'forbidden', 'An internal session is required.');
  const anomalyType = oneOfAnomalyType(input.anomalyType);
  const reason = requireText(input.reason, 'reason', 1000);
  const parsedLines = parseLineInputs(input.lines);
  const estimatedLossCents =
    kind === 'LOSS'
      ? requireInt(input.estimatedLossCents, 'estimatedLossCents', 0, MAX_AMOUNT_CENTS)
      : optionalInt(input.estimatedLossCents, 'estimatedLossCents', 0, MAX_AMOUNT_CENTS) ?? 0;
  const idemKey = requireIdempotencyKey(input.idempotencyKey);
  const evidence =
    input.evidence === undefined || input.evidence === null
      ? null
      : await verifyVoucherInput(input.evidence, mediaRoot);
  const meta = metaOf(req);
  const scope = kind === 'LOSS' ? 'fulfillment.dispatch_loss' : 'fulfillment.dispatch_anomaly';

  return withTransaction(pool, async client => {
    const order = await lockOrderForFulfillment(client, auth, orderId, { write: true });
    if (order.soft_deleted_at || order.archived_at) {
      throw new HttpError(404, 'order_not_found', 'Order not found.');
    }
    const claim = await claimIdempotency(client, scope, auth, idemKey, {
      orderId,
      kind,
      anomalyType,
      reason,
      estimatedLossCents,
      lines: parsedLines,
      evidence: evidence ? { storageKey: evidence.storageKey, sha256: evidence.sha256 } : null,
    });
    if (claim.replayed) return claim.result as AnomalyCoreResult;

    const lines = await resolveCorrectionLines(client, order, parsedLines);
    const skuSummary = [...new Set(lines.map(line => line.skuCode))].join(', ').slice(0, 400);
    const correctionId = randomUUID();
    const markerText = marker(correctionId);
    const correctionReason = truncate(
      `Dispatch ${kind === 'LOSS' ? 'loss' : 'anomaly'} (${anomalyType}): ${reason}${
        kind === 'LOSS' ? ` Estimated loss ${formatUsd(estimatedLossCents)} (${estimatedLossCents} cents).` : ''
      }`,
      1000
    );
    await client.query(
      `INSERT INTO inventory_correction_requests
        (id, request_type, order_id, company_id, discrepancy_id, after_sales_case_id, reason,
         evidence_storage_key, evidence_sha256, status, requested_by_user_id, requested_by_label,
         requested_at, created_at, updated_at)
       VALUES ($1, 'DISPATCH_ERROR', $2, $3, NULL, NULL, $4, $5, $6, 'PENDING', $7, $8, now(), now(), now())`,
      [correctionId, orderId, order.company_id, correctionReason, evidence?.storageKey ?? null, evidence?.sha256 ?? null, auth.user.id, auth.user.username]
    );
    let lineNumber = 0;
    for (const line of lines) {
      lineNumber += 1;
      await client.query(
        `INSERT INTO inventory_correction_lines
          (id, request_id, line_number, sku_id, warehouse_id, line_kind, quantity,
           delta_on_hand, delta_reserved, reference_dispatch_line_id, reference_reservation_line_id,
           reference_after_sales_case_line_id, reference_discrepancy_id, note, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, NULL, NULL, $12, now())`,
        [
          randomUUID(),
          correctionId,
          lineNumber,
          line.skuId,
          line.warehouseId,
          line.lineKind,
          line.quantity,
          line.deltaOnHand,
          line.deltaReserved,
          line.referenceDispatchLineId,
          line.referenceReservationLineId,
          line.note,
        ]
      );
    }

    // --- Anomaly + order freeze (finance domain helpers; same transaction) ---
    const severity = severityFor(anomalyType, estimatedLossCents);
    const recordId = randomUUID();
    const title = truncate(`${kind === 'LOSS' ? 'Dispatch loss' : 'Dispatch anomaly'} (${anomalyType})`, 200);
    const lossText =
      estimatedLossCents > 0
        ? `Estimated loss ${formatUsd(estimatedLossCents)} (${estimatedLossCents} cents). `
        : '';
    const descriptionBase = truncate(
      `Order ${order.order_no}: ${reason}. Affected: ${skuSummary || 'n/a'}. ${lossText}Correction request ${correctionId}.`,
      2000 - markerText.length - 1
    );
    const description = `${descriptionBase} ${markerText}`;
    const freezeReason = truncate(
      `Dispatch ${kind === 'LOSS' ? 'loss' : 'anomaly'} (${anomalyType}) on order ${order.order_no}; remaining dispatch frozen ${markerText}`,
      1000
    );
    const ensured = await ensureAnomalyAndFreeze(client, {
      orderId,
      companyId: order.company_id,
      sourceType: 'FROZEN_DISPATCH',
      sourceId: correctionId,
      severity,
      title,
      description,
      actorId: auth.user.id,
      actorLabel: auth.user.username,
      freezeType: 'FINANCE_ANOMALY',
      freezeReason,
    });
    if (!ensured.anomalyCreated && ensured.anomalyId) {
      await client.query(
        `UPDATE finance_anomalies
            SET description = LEFT(description || ' ' || $2, 2000), updated_at = now()
          WHERE id = $1 AND position($2 in description) = 0`,
        [ensured.anomalyId, markerText]
      );
    }
    if (!ensured.freezeCreated && ensured.freezeId) {
      await client.query(
        `UPDATE order_risk_freezes
            SET reason = LEFT(reason || ' ' || $2, 1000)
          WHERE id = $1 AND position($2 in reason) = 0`,
        [ensured.freezeId, markerText]
      );
    }

    // --- SKU freezes (one ACTIVE per SKU; append marker if already frozen) ---
    const skuFreezeIds: string[] = [];
    const skuFreezeCreated: string[] = [];
    for (const skuId of [...new Set(lines.map(line => line.skuId))]) {
      const active = await client.query<{ id: string; reason: string }>(
        "SELECT id, reason FROM inventory_sku_freezes WHERE sku_id = $1 AND status = 'ACTIVE' FOR UPDATE",
        [skuId]
      );
      if (active.rows[0]) {
        skuFreezeIds.push(active.rows[0].id);
        if (!active.rows[0].reason.includes(markerText)) {
          await client.query(
            'UPDATE inventory_sku_freezes SET reason = LEFT(reason || $2, 1000) WHERE id = $1',
            [active.rows[0].id, ` ${markerText}`]
          );
        }
      } else {
        const skuFreezeId = randomUUID();
        await client.query(
          `INSERT INTO inventory_sku_freezes
            (id, sku_id, discrepancy_id, status, reason, created_by_user_id, created_by_label)
           VALUES ($1, $2, NULL, 'ACTIVE', $3, $4, $5)`,
          [
            skuFreezeId,
            skuId,
            truncate(`Dispatch ${kind === 'LOSS' ? 'loss' : 'anomaly'} (${anomalyType}) on order ${order.order_no}; SKU frozen ${markerText}`, 1000),
            auth.user.id,
            auth.user.username,
          ]
        );
        skuFreezeIds.push(skuFreezeId);
        skuFreezeCreated.push(skuFreezeId);
      }
    }

    const lineRecords = lines.map(line => ({
      skuId: line.skuId,
      skuCode: line.skuCode,
      warehouseId: line.warehouseId,
      warehouseCode: line.warehouseCode,
      lineKind: line.lineKind,
      quantity: line.quantity,
      deltaOnHand: line.deltaOnHand,
      deltaReserved: line.deltaReserved,
      referenceDispatchLineId: line.referenceDispatchLineId,
      referenceReservationLineId: line.referenceReservationLineId,
      note: line.note,
    }));
    const eventType = kind === 'LOSS' ? 'DISPATCH_LOSS_RECORDED' : 'DISPATCH_ANOMALY_REPORTED';
    await client.query(
      `INSERT INTO order_fulfillment_events
        (id, order_id, company_id, event_type, details, actor_type, actor_id, actor_label, created_at)
       VALUES ($1, $2, $3, $4, $5::jsonb, 'internal', $6, $7, now())`,
      [
        randomUUID(),
        orderId,
        order.company_id,
        eventType,
        JSON.stringify({
          recordId,
          kind,
          anomalyType,
          severity,
          reason,
          estimatedLossCents,
          anomalyId: ensured.anomalyId,
          anomalyCreated: ensured.anomalyCreated,
          correctionRequestId: correctionId,
          riskFreezeId: ensured.freezeId,
          freezeCreated: ensured.freezeCreated,
          skuFreezeIds,
          skuFreezeCreated,
          evidenceSha256: evidence?.sha256 ?? null,
          lines: lineRecords,
          orderNo: order.order_no,
          recordedBy: auth.user.username,
        }),
        auth.user.id,
        auth.user.username,
      ]
    );

    // Mandatory outbox: correction approvers (request) + anomaly watchers.
    await enqueueFulfillmentOutbox(client, 'INVENTORY_CORRECTION_REQUESTED', {
      aggregateType: 'inventory_correction_request',
      aggregateId: correctionId,
      orderId,
      companyId: order.company_id,
      dedupeSeed: `correction-requested:${correctionId}`,
      data: { skuSummary: skuSummary || 'inventory', reason: correctionReason },
      recipients: CORRECTION_APPROVER_RECIPIENTS,
    });
    if (ensured.anomalyCreated && ensured.anomalyId) {
      await enqueueFulfillmentOutbox(client, 'FINANCE_ANOMALY_OPENED', {
        aggregateType: 'finance_anomaly',
        aggregateId: ensured.anomalyId,
        orderId,
        companyId: order.company_id,
        dedupeSeed: `finance-anomaly-opened:${ensured.anomalyId}`,
        data: { orderId, orderNo: order.order_no },
        recipients: ANOMALY_NOTIFY_RECIPIENTS,
      });
    }

    await auditFulfillment(client, auth, meta, eventType, 'order', orderId, {
      reason,
      details: {
        recordId,
        kind,
        anomalyType,
        severity,
        estimatedLossCents,
        correctionRequestId: correctionId,
        anomalyId: ensured.anomalyId,
        anomalyCreated: ensured.anomalyCreated,
        riskFreezeId: ensured.freezeId,
        freezeCreated: ensured.freezeCreated,
        skuFreezeIds,
        skuFreezeCreated,
        evidenceSha256: evidence?.sha256 ?? null,
        lineKinds: lines.map(line => line.lineKind),
        accountingBoundary: kind === 'LOSS' ? ANOMALY_ACCOUNTING_BOUNDARY : undefined,
      },
      beforeData: { riskState: ensured.riskState.from },
      afterData: { riskState: ensured.riskState.to },
    });

    const anomalyStatus = await client.query<{ status: string }>(
      'SELECT status FROM finance_anomalies WHERE id = $1',
      [ensured.anomalyId]
    );
    const record = {
      recordId,
      kind,
      anomalyType,
      severity,
      reason,
      estimatedLossCents,
      lines: lineRecords,
      correctionRequestId: correctionId,
      anomalyId: ensured.anomalyId,
      evidenceSha256: evidence?.sha256 ?? null,
      recordedAt: new Date().toISOString(),
    };
    const result: AnomalyCoreResult = {
      record,
      anomaly: {
        id: ensured.anomalyId,
        orderId,
        orderNo: order.order_no,
        anomalyType,
        severity,
        status: anomalyStatus.rows[0]?.status ?? 'OPEN',
        sourceType: 'FROZEN_DISPATCH',
        estimatedLossCents,
        correctionRequestId: correctionId,
        riskFreezeId: ensured.freezeId,
        riskState: ensured.riskState.to,
        anomalyCreated: ensured.anomalyCreated,
        createdAt: new Date().toISOString(),
      },
      correction: {
        id: correctionId,
        requestType: 'DISPATCH_ERROR',
        status: 'PENDING',
        reason: correctionReason,
        lineCount: lines.length,
        lines: lineRecords,
        evidence: evidence ? { mimeType: evidence.mimeType, byteSize: evidence.byteSize, sha256: evidence.sha256 } : null,
      },
      freezes: {
        riskState: ensured.riskState,
        orderFreeze: { id: ensured.freezeId, type: 'FINANCE_ANOMALY', created: ensured.freezeCreated, status: 'ACTIVE' },
        skuFreezes: skuFreezeIds.map(id => ({ id, status: 'ACTIVE', created: skuFreezeCreated.includes(id) })),
      },
      ...(kind === 'LOSS' ? { accountingBoundary: ANOMALY_ACCOUNTING_BOUNDARY } : {}),
    };
    await finishIdempotency(client, scope, auth, idemKey, kind === 'LOSS' ? 'dispatch_loss' : 'dispatch_anomaly', recordId, result);
    return result;
  }).catch(error => mapAnomalyPgError(error));
}

/** Reports a dispatch anomaly and auto-creates the correction/freeze chain. */
export async function reportDispatchAnomaly(
  pool: DbPool,
  auth: AuthContext,
  orderId: string,
  input: AnomalyCoreInput,
  req: Request,
  mediaRoot: string
): Promise<AnomalyCoreResult> {
  requireUuid(orderId, 'orderId');
  return createAnomalyRecord(pool, auth, orderId, input, req, mediaRoot, 'ANOMALY');
}

/** Registers an estimated dispatch loss (amount + reason + evidence) through the same chain. */
export async function registerDispatchLoss(
  pool: DbPool,
  auth: AuthContext,
  orderId: string,
  input: AnomalyCoreInput,
  req: Request,
  mediaRoot: string
): Promise<AnomalyCoreResult> {
  requireUuid(orderId, 'orderId');
  return createAnomalyRecord(pool, auth, orderId, input, req, mediaRoot, 'LOSS');
}

// ===========================================================================
// Listing (dispatch anomaly / loss records from order fulfillment events)
// ===========================================================================

export async function listDispatchAnomalies(
  pool: DbPool,
  auth: AuthContext,
  orderId: string,
  kind: 'anomaly' | 'loss' | 'all' = 'all'
): Promise<{ anomalies: Array<Record<string, unknown>>; losses: Array<Record<string, unknown>> }> {
  requireUuid(orderId, 'orderId');
  await loadOrderScopeRow(pool, auth, orderId);
  const events = await pool.query<{
    id: string;
    event_type: string;
    details: Record<string, unknown>;
    actor_label: string;
    created_at: Date;
  }>(
    `SELECT id, event_type, details, actor_label, created_at
       FROM order_fulfillment_events
      WHERE order_id = $1 AND event_type IN ('DISPATCH_ANOMALY_REPORTED', 'DISPATCH_LOSS_RECORDED')
      ORDER BY created_at DESC, id DESC
      LIMIT 200`,
    [orderId]
  );
  const correctionIds = [...new Set(events.rows.map(row => String(row.details.correctionRequestId ?? '')).filter(Boolean))];
  const anomalyIds = [...new Set(events.rows.map(row => String(row.details.anomalyId ?? '')).filter(Boolean))];
  const corrections = new Map<string, { status: string; executed_at: Date | null; executed_by_label: string | null; decided_by_label: string | null; requested_at: Date | null }>();
  if (correctionIds.length > 0) {
    const rows = await pool.query<{
      id: string;
      status: string;
      executed_at: Date | null;
      executed_by_label: string | null;
      decided_by_label: string | null;
      requested_at: Date | null;
    }>(
      `SELECT id, status, executed_at, executed_by_label, decided_by_label, requested_at
         FROM inventory_correction_requests WHERE id = ANY($1::uuid[])`,
      [correctionIds]
    );
    for (const row of rows.rows) corrections.set(row.id, row);
  }
  const anomalies = new Map<string, { id: string; status: string; resolved_at: Date | null; resolution_note: string | null; source_type: string }>();
  if (anomalyIds.length > 0) {
    const rows = await pool.query<{ id: string; status: string; resolved_at: Date | null; resolution_note: string | null; source_type: string }>(
      'SELECT id, status, resolved_at, resolution_note, source_type FROM finance_anomalies WHERE id = ANY($1::uuid[])',
      [anomalyIds]
    );
    for (const row of rows.rows) anomalies.set(row.id, row);
  }
  const mapped = events.rows.map(row => {
    const details = row.details ?? {};
    const correctionId = String(details.correctionRequestId ?? '');
    const anomalyId = String(details.anomalyId ?? '');
    const correction = corrections.get(correctionId);
    const anomaly = anomalies.get(anomalyId);
    const isLoss = row.event_type === 'DISPATCH_LOSS_RECORDED';
    return {
      recordId: details.recordId ?? row.id,
      kind: isLoss ? 'LOSS' : 'ANOMALY',
      anomalyType: details.anomalyType ?? null,
      severity: details.severity ?? null,
      reason: details.reason ?? null,
      estimatedLossCents: details.estimatedLossCents ?? 0,
      lines: details.lines ?? [],
      correctionRequestId: correctionId || null,
      correction: correction
        ? {
            id: correctionId,
            status: correction.executed_at ? 'EXECUTED' : correction.status,
            requestedAt: iso(correction.requested_at),
            decidedByLabel: correction.decided_by_label,
            executedAt: iso(correction.executed_at),
            executedByLabel: correction.executed_by_label,
          }
        : null,
      anomaly: anomaly
        ? {
            id: anomalyId,
            status: anomaly.status,
            sourceType: anomaly.source_type,
            resolvedAt: iso(anomaly.resolved_at),
            resolutionNote: anomaly.resolution_note,
          }
        : null,
      evidenceSha256: details.evidenceSha256 ?? null,
      riskFreezeId: details.riskFreezeId ?? null,
      skuFreezeIds: details.skuFreezeIds ?? [],
      accountingBoundary: isLoss ? ANOMALY_ACCOUNTING_BOUNDARY : undefined,
      recordedAt: iso(row.created_at),
      recordedBy: row.actor_label,
      eventId: row.id,
    };
  });
  const losses = mapped.filter(item => item.kind === 'LOSS');
  const anomalyList = mapped.filter(item => item.kind === 'ANOMALY');
  if (kind === 'loss') return { anomalies: [], losses };
  if (kind === 'anomaly') return { anomalies: anomalyList, losses: [] };
  return { anomalies: anomalyList, losses };
}

// ===========================================================================
// Correction-execution side effects (called inside executeCorrection's txn)
// ===========================================================================

export interface AnomalySideEffects {
  resolvedAnomalyIds: string[];
  keptOpenAnomalyIds: string[];
  releasedFreezeIds: string[];
  keptFreezeIds: string[];
  releasedSkuFreezeIds: string[];
  keptSkuFreezeIds: string[];
}

async function pendingOtherCorrections(client: PoolClient, otherIds: string[]): Promise<string[]> {
  if (otherIds.length === 0) return [];
  const rows = await client.query<{ id: string }>(
    `SELECT id FROM inventory_correction_requests
      WHERE id = ANY($1::uuid[]) AND executed_at IS NULL AND status IN ('PENDING', 'APPROVED')`,
    [otherIds]
  );
  return rows.rows.map(row => row.id);
}

/**
 * Releases the freeze/anomaly chain created by `reportDispatchAnomaly` /
 * `registerDispatchLoss` when the linked inventory correction executes.
 *
 * Safety rules:
 *  - an order risk freeze is released only when no other linked correction is
 *    pending AND no linked anomaly remains OPEN/INVESTIGATING;
 *  - a SKU freeze is released only when no other correction marker remains and
 *    the order freeze is not being kept open;
 *  - only our own `FROZEN_DISPATCH` anomalies are auto-resolved; finance-owned
 *    anomalies (REVIEW/REVERSAL/REFUND/MANUAL) stay open for finance review.
 */
export async function applyCorrectionAnomalySideEffects(
  client: PoolClient,
  correctionId: string,
  auth: AuthContext
): Promise<AnomalySideEffects> {
  const effects: AnomalySideEffects = {
    resolvedAnomalyIds: [],
    keptOpenAnomalyIds: [],
    releasedFreezeIds: [],
    keptFreezeIds: [],
    releasedSkuFreezeIds: [],
    keptSkuFreezeIds: [],
  };
  const markerText = marker(correctionId);
  const likePattern = `%${markerText}%`;

  // --- 1. Anomalies referencing this correction ----------------------------
  const anomalyRows = await client.query<{
    id: string;
    order_id: string;
    company_id: string;
    source_type: string;
    status: string;
    description: string | null;
  }>(
    `SELECT id, order_id, company_id, source_type, status, description
       FROM finance_anomalies
      WHERE description LIKE $1 AND status IN ('OPEN', 'INVESTIGATING')
      FOR UPDATE`,
    [likePattern]
  );
  const orderIds = new Set<string>();
  for (const anomaly of anomalyRows.rows) {
    orderIds.add(anomaly.order_id);
    const otherIds = extractMarkers(anomaly.description).filter(id => id !== correctionId.toLowerCase());
    const pendingOthers = await pendingOtherCorrections(client, otherIds);
    if (anomaly.source_type !== 'FROZEN_DISPATCH') {
      // Finance-owned anomaly: never auto-resolve; keep the order frozen.
      effects.keptOpenAnomalyIds.push(anomaly.id);
      continue;
    }
    if (pendingOthers.length > 0) {
      effects.keptOpenAnomalyIds.push(anomaly.id);
      continue;
    }
    const orderRow = await client.query<{ order_no: string }>('SELECT order_no FROM orders WHERE id = $1', [anomaly.order_id]);
    const orderNo = orderRow.rows[0]?.order_no ?? anomaly.order_id;
    await client.query(
      `UPDATE finance_anomalies
          SET status = 'RESOLVED', resolved_by_user_id = $2, resolved_by_label = $3,
              resolved_at = now(),
              resolution_note = $4,
              updated_at = now()
        WHERE id = $1 AND status IN ('OPEN', 'INVESTIGATING')`,
      [
        anomaly.id,
        auth.user.id,
        auth.user.username,
        `Resolved by inventory correction ${correctionId}; stock/ledger correction executed and dispatch facts preserved (reversal marked VOIDED_BY_CORRECTION where applicable).`,
      ]
    );
    effects.resolvedAnomalyIds.push(anomaly.id);
    await enqueueFulfillmentOutbox(client, 'FINANCE_ANOMALY_RESOLVED', {
      aggregateType: 'finance_anomaly',
      aggregateId: anomaly.id,
      orderId: anomaly.order_id,
      companyId: anomaly.company_id,
      dedupeSeed: `finance-anomaly-resolved:${anomaly.id}`,
      data: { orderId: anomaly.order_id, orderNo },
      recipients: ANOMALY_NOTIFY_RECIPIENTS,
    });
    await client.query(
      `INSERT INTO order_fulfillment_events
        (id, order_id, company_id, event_type, details, actor_type, actor_id, actor_label, created_at)
       VALUES ($1, $2, $3, 'DISPATCH_ANOMALY_RESOLVED', $4::jsonb, 'internal', $5, $6, now())`,
      [
        randomUUID(),
        anomaly.order_id,
        anomaly.company_id,
        JSON.stringify({ anomalyId: anomaly.id, correctionRequestId: correctionId, orderNo }),
        auth.user.id,
        auth.user.username,
      ]
    );
  }

  // Open linked anomalies remaining after auto-resolution (any source type).
  const openLinked = await client.query<{ id: string; order_id: string }>(
    `SELECT id, order_id FROM finance_anomalies
      WHERE description LIKE $1 AND status IN ('OPEN', 'INVESTIGATING')`,
    [likePattern]
  );
  const openAnomalyOrderIds = new Set(openLinked.rows.map(row => row.order_id));
  for (const orderId of orderIds) {
    if (openAnomalyOrderIds.has(orderId)) continue;
  }

  // --- 2. Order risk freezes referencing this correction --------------------
  const freezeRows = await client.query<{ id: string; order_id: string; reason: string }>(
    `SELECT id, order_id, reason FROM order_risk_freezes
      WHERE status = 'ACTIVE' AND reason LIKE $1
      FOR UPDATE`,
    [likePattern]
  );
  let keptOrderFreeze = false;
  for (const freeze of freezeRows.rows) {
    const otherIds = extractMarkers(freeze.reason).filter(id => id !== correctionId.toLowerCase());
    const pendingOthers = await pendingOtherCorrections(client, otherIds);
    const linkedOpen = await client.query<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM finance_anomalies
        WHERE description LIKE $1 AND status IN ('OPEN', 'INVESTIGATING')`,
      [likePattern]
    );
    // Any open linked anomaly (for any order) keeps the freeze until review.
    const kept = pendingOthers.length > 0 || Number(linkedOpen.rows[0]?.n ?? 0) > 0 || openAnomalyOrderIds.has(freeze.order_id);
    if (kept) {
      keptOrderFreeze = true;
      effects.keptFreezeIds.push(freeze.id);
      const stripped = freeze.reason.replace(new RegExp(`\\s*\\[correction:${correctionId}\\]`, 'gi'), '').trim();
      await client.query('UPDATE order_risk_freezes SET reason = LEFT($2, 1000) WHERE id = $1', [freeze.id, stripped || freeze.reason]);
      continue;
    }
    await releaseFreeze(client, freeze.id, {
      actorId: auth.user.id,
      actorLabel: auth.user.username,
      note: `Released by inventory correction ${correctionId} (dispatch anomaly resolved).`,
    });
    effects.releasedFreezeIds.push(freeze.id);
    await client.query(
      `INSERT INTO order_fulfillment_events
        (id, order_id, company_id, event_type, details, actor_type, actor_id, actor_label, created_at)
       VALUES ($1, $2, $3, 'DISPATCH_ANOMALY_FREEZE_RELEASED', $4::jsonb, 'internal', $5, $6, now())`,
      [
        randomUUID(),
        freeze.order_id,
        (await client.query<{ company_id: string }>('SELECT company_id FROM orders WHERE id = $1', [freeze.order_id])).rows[0]?.company_id,
        JSON.stringify({ riskFreezeId: freeze.id, correctionRequestId: correctionId, freezeType: 'FINANCE_ANOMALY' }),
        auth.user.id,
        auth.user.username,
      ]
    );
  }

  // --- 3. SKU freezes referencing this correction ---------------------------
  const skuFreezeRows = await client.query<{ id: string; sku_id: string; reason: string }>(
    `SELECT id, sku_id, reason FROM inventory_sku_freezes
      WHERE status = 'ACTIVE' AND reason LIKE $1
      FOR UPDATE`,
    [likePattern]
  );
  for (const freeze of skuFreezeRows.rows) {
    const otherIds = extractMarkers(freeze.reason).filter(id => id !== correctionId.toLowerCase());
    const pendingOthers = await pendingOtherCorrections(client, otherIds);
    const kept = pendingOthers.length > 0 || keptOrderFreeze;
    if (kept) {
      effects.keptSkuFreezeIds.push(freeze.id);
      const stripped = freeze.reason.replace(new RegExp(`\\s*\\[correction:${correctionId}\\]`, 'gi'), '').trim();
      await client.query('UPDATE inventory_sku_freezes SET reason = LEFT($2, 1000) WHERE id = $1', [freeze.id, stripped || freeze.reason]);
      continue;
    }
    await client.query(
      `UPDATE inventory_sku_freezes
          SET status = 'RELEASED', released_by_user_id = $2, released_by_label = $3,
              released_at = now(), release_reason = $4
        WHERE id = $1 AND status = 'ACTIVE'`,
      [freeze.id, auth.user.id, auth.user.username, `Released by inventory correction ${correctionId} (dispatch anomaly resolved).`]
    );
    effects.releasedSkuFreezeIds.push(freeze.id);
  }
  return effects;
}

export { ANOMALY_ACCOUNTING_BOUNDARY, marker as correctionAnomalyMarker };
