import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Request } from 'express';
import type { PoolClient } from 'pg';
import type { AuthConfig, AuthContext } from '../auth/types.js';
import type { DbPool } from '../db/pool.js';
import { withTransaction } from '../db/transaction.js';
import { HttpError } from '../http/errors.js';
import { attachmentDisposition, readVoucherFile, storeVoucher, verifyVoucherInput } from '../finance/vouchers.js';
import {
  documentFileName,
  renderCustomsPrintPdf,
  renderDocumentHtml as renderDocumentHtmlExport,
  renderDocumentPdf,
  type DocumentRenderMeta,
} from './documentRender.js';
import { validateTemplateBody } from './templateVars.js';
import { applyCorrectionAnomalySideEffects } from './anomalies.js';
import {
  UUID_RE,
  auditFulfillment,
  canReadAllOrders,
  claimIdempotency,
  consumeCorrectionStepUp,
  dateOnly,
  enqueueFulfillmentOutbox,
  finishIdempotency,
  isAdmin,
  iso,
  loadCustomerOrder,
  loadOrderScopeRow,
  lockOrderForFulfillment,
  metaOf,
  optionalDate,
  optionalInt,
  optionalNumber,
  optionalText,
  optionalTimestamp,
  optionalUuid,
  payloadDigest,
  requireIdempotencyKey,
  requireInt,
  requireText,
  requireUuid,
  stepUpHeader,
  STEP_UP_ACTIONS,
  type OrderScopeRow,
  type ServiceMeta,
} from './shared.js';

const SHIPPING_METHODS = ['Express', 'Air', 'Sea', 'Customer Pickup', 'Other'] as const;
const DOC_TYPES = ['PI', 'CI', 'PL'] as const;
const DELIVERY_EVIDENCE_TYPES = ['SIGNED_POD', 'COURIER_PROOF', 'OTHER'] as const;
const ISSUE_TYPES = ['EXCHANGE', 'RETURN', 'SHORT_SHIPMENT_RESHIP', 'WRONG_ITEM', 'DAMAGED', 'OTHER'] as const;
const CASE_STATUSES = ['OPEN', 'IN_REVIEW', 'LIABILITY_CONFIRMED', 'IN_PROGRESS', 'COMPLETED', 'REJECTED', 'CANCELLED'] as const;
const LIABILITY_OWNERS = ['COMPANY', 'CARRIER', 'WAREHOUSE', 'INTERNAL', 'CUSTOMER', 'OTHER'] as const;
const CORRECTION_TYPES = ['DISPATCH_ERROR', 'STOCK_COUNT_RESOLUTION', 'RELEASE_REMAINING_RESERVATION', 'AFTER_SALES_RETURN', 'AFTER_SALES_REPLACEMENT', 'OTHER'] as const;
const CORRECTION_LINE_KINDS = ['ADJUST_ON_HAND', 'REVERSE_DISPATCH', 'RELEASE_RESERVED', 'AFTER_SALES_RETURN_IN', 'AFTER_SALES_REPLACEMENT_OUT'] as const;

/**
 * P28 after-sales notification audience: the currently assigned salesperson
 * (resolved at delivery time), managers holding the liability-confirm
 * permission, and the highest administrators. Customer-facing email/in-app
 * channels are intentionally not targeted by these internal events.
 */
const AFTER_SALES_NOTIFY_RECIPIENTS: { currentSales: boolean; permissionKeys: string[]; admins: boolean } = {
  currentSales: true,
  permissionKeys: ['after_sales.liability.confirm'],
  admins: true,
};

function notificationSummary(value: string, max = 600): string {
  const cleaned = value.replace(/\s+/g, ' ').trim();
  if (!cleaned) return '—';
  return cleaned.length > max ? `${cleaned.slice(0, max - 1)}…` : cleaned;
}

function oneOf<T extends readonly string[]>(value: unknown, allowed: T, field: string): T[number] {
  if (typeof value !== 'string' || !allowed.includes(value)) {
    throw new HttpError(400, 'invalid_request', `${field} must be one of: ${allowed.join(', ')}.`);
  }
  return value as T[number];
}

function mapPgError(error: unknown): never {
  if (error instanceof HttpError) throw error;
  // A PG permission error means the runtime role is missing a grant or the SQL
  // touches an unauthorised column. It is a server configuration fault, never a
  // business validation failure: log it (without payloads) and surface a
  // generic 500 so it cannot be mistaken for an expected 409.
  if ((error as { code?: unknown } | null)?.code === '42501') {
    console.error('Fulfillment database permission error: check runtime role grants.');
    throw new HttpError(500, 'internal_error', 'The operation failed. Please retry or contact an administrator.');
  }
  const message = error instanceof Error ? error.message : '';
  const codeMatch = /^([a-z][a-z0-9_]{3,60})/.exec(message);
  if (codeMatch) {
    throw new HttpError(409, codeMatch[1], 'The fulfilment/inventory operation was rejected by the database guard.');
  }
  throw error;
}

// ===========================================================================
// P24 — dispatch queue, order detail and actual warehouse dispatch
// ===========================================================================

interface FulfillmentDocState {
  requiredDocuments: Array<{ docType: string; required: boolean; satisfied: boolean }>;
  missingDocuments: string[];
}

async function requiredDocumentsState(
  queryable: Pick<DbPool, 'query'>,
  order: { id: string; shipping_method: string }
): Promise<FulfillmentDocState> {
  const [rules, docs] = await Promise.all([
    queryable.query<{ doc_type: string; required: boolean }>(
      `SELECT doc_type, required FROM document_required_rules
        WHERE shipping_method = $1 AND active = true ORDER BY doc_type`,
      [order.shipping_method]
    ),
    queryable.query<{ doc_type: string }>(
      `SELECT DISTINCT doc_type FROM order_documents
        WHERE order_id = $1 AND status IN ('ISSUED', 'SUPERSEDED') AND published_to_customer = true`,
      [order.id]
    ),
  ]);
  const satisfiedSet = new Set(docs.rows.map(row => row.doc_type));
  const requiredDocuments = rules.rows.map(row => ({
    docType: row.doc_type,
    required: row.required,
    satisfied: satisfiedSet.has(row.doc_type),
  }));
  return {
    requiredDocuments,
    missingDocuments: requiredDocuments.filter(row => row.required && !row.satisfied).map(row => row.docType),
  };
}

async function effectiveDispatchByLine(
  queryable: Pick<DbPool, 'query'>,
  orderId: string
): Promise<Map<string, number>> {
  const result = await queryable.query<{ reservation_line_id: string; qty: string }>(
    `SELECT reservation_line_id,
            COALESCE(SUM(CASE WHEN action = 'DISPATCH' THEN quantity ELSE -quantity END), 0)::text AS qty
       FROM shipment_dispatch_ledger WHERE order_id = $1
      GROUP BY reservation_line_id`,
    [orderId]
  );
  return new Map(result.rows.map(row => [row.reservation_line_id, Number(row.qty)]));
}

export interface DispatchQueueRow {
  orderId: string;
  orderNo: string;
  companyId: string;
  companyName: string;
  customerName: string;
  status: string;
  financialState: string;
  riskState: string;
  inventoryState: string;
  fulfillmentState: string;
  promisedShipDate: string | null;
  expectedShipDate: string;
  totalQuantity: number;
  dispatchedQuantity: number;
  warehouseCount: number;
  dispatchedWarehouseCount: number;
  hasActiveFreeze: boolean;
  missingDocuments: string[];
  blockers: string[];
}

export async function getDispatchQueue(
  pool: DbPool,
  auth: AuthContext,
  options: {
    search?: string;
    overdue?: boolean;
    fulfillmentState?: string;
    financialState?: string;
    warehouseId?: string;
  } = {}
): Promise<DispatchQueueRow[]> {
  if (auth.user.type !== 'internal') throw new HttpError(403, 'forbidden', 'An internal session is required.');
  const params: unknown[] = [];
  const conditions = ["o.status = 'CONFIRMED'", 'o.soft_deleted_at IS NULL', 'o.archived_at IS NULL'];
  if (!canReadAllOrders(auth)) {
    params.push(auth.user.id);
    conditions.push(`c.assigned_sales_user_id = $${params.length}`);
  }
  if (options.search && options.search.trim()) {
    params.push(`%${options.search.trim().replace(/[%_]/g, '')}%`);
    const p = `$${params.length}`;
    conditions.push(`(o.order_no ILIKE ${p} OR c.short_name ILIKE ${p} OR c.customer_code ILIKE ${p} OR cu.username ILIKE ${p})`);
  }
  if (options.overdue) {
    conditions.push(`(COALESCE(o.promised_ship_date, o.expected_ship_date) < current_date)`);
  }
  if (options.fulfillmentState) {
    params.push(options.fulfillmentState.trim());
    conditions.push(`o.fulfillment_state = $${params.length}`);
  }
  if (options.financialState) {
    params.push(options.financialState.trim());
    conditions.push(`o.financial_state = $${params.length}`);
  }
  if (options.warehouseId && UUID_RE.test(options.warehouseId.trim())) {
    params.push(options.warehouseId.trim());
    conditions.push(`EXISTS (
      SELECT 1 FROM order_reservation_lines rl2
        JOIN order_reservations r2 ON r2.id = rl2.reservation_id
       WHERE rl2.order_id = o.id AND rl2.warehouse_id = $${params.length}
    )`);
  }
  const rows = await pool.query<OrderScopeRow>(
    `SELECT o.id, o.order_no, o.company_id, c.customer_code AS company_code,
            c.short_name AS company_name, c.assigned_sales_user_id,
            o.submitted_by_user_id, cu.username AS submitted_by_username,
            o.status, o.financial_state, o.risk_state, o.inventory_state, o.fulfillment_state,
            to_char(o.expected_ship_date, 'YYYY-MM-DD') AS expected_ship_date,
            to_char(o.promised_ship_date, 'YYYY-MM-DD') AS promised_ship_date,
            o.shipping_method, o.reference_total_cents::text, o.final_total_cents::text,
            o.shipped_at, o.delivered_at, o.completed_at, o.cancelled_at, o.submitted_at,
            o.confirmed_at, o.financial_state_updated_at, o.soft_deleted_at, o.archived_at
       FROM orders o
       JOIN customer_companies c ON c.id = o.company_id
       JOIN customer_users cu ON cu.id = o.submitted_by_user_id
      WHERE ${conditions.join(' AND ')}
      ORDER BY COALESCE(o.promised_ship_date, o.expected_ship_date) ASC, o.submitted_at ASC
      LIMIT 200`,
    params
  );
  const result: DispatchQueueRow[] = [];
  for (const row of rows.rows) {
    const [totals, ledger, warehouses, freeze, docs] = await Promise.all([
      pool.query<{ total: string }>(
        'SELECT COALESCE(SUM(quantity), 0)::text AS total FROM order_items WHERE order_id = $1',
        [row.id]
      ),
      pool.query<{ dispatched: string; dispatched_warehouses: string }>(
        `SELECT COALESCE(SUM(CASE WHEN action = 'DISPATCH' THEN quantity ELSE -quantity END), 0)::text AS dispatched,
                COUNT(DISTINCT CASE WHEN action = 'DISPATCH' THEN warehouse_id END)::text AS dispatched_warehouses
           FROM shipment_dispatch_ledger WHERE order_id = $1`,
        [row.id]
      ),
      pool.query<{ n: number }>(
        `SELECT COUNT(DISTINCT rl.warehouse_id)::int AS n
           FROM order_reservation_lines rl JOIN order_reservations r ON r.id = rl.reservation_id
          WHERE rl.order_id = $1`,
        [row.id]
      ),
      pool.query<{ n: number }>(
        "SELECT COUNT(*)::int AS n FROM order_risk_freezes WHERE order_id = $1 AND status = 'ACTIVE'",
        [row.id]
      ),
      requiredDocumentsState(pool, row),
    ]);
    const blockers: string[] = [];
    if (row.financial_state !== 'SETTLED') blockers.push('order_not_settled');
    if (row.risk_state !== 'NORMAL' || Number(freeze.rows[0]?.n ?? 0) > 0) blockers.push('order_risk_frozen');
    if (!['FULFILLMENT_LOCKED', 'PARTIALLY_DISPATCHED'].includes(row.inventory_state)) blockers.push('order_not_dispatchable');
    if (!['READY', 'PACKING', 'PARTIALLY_DISPATCHED'].includes(row.fulfillment_state)) blockers.push('order_not_ready_for_dispatch');
    if (docs.missingDocuments.length > 0) blockers.push('missing_required_documents');
    result.push({
      orderId: row.id,
      orderNo: row.order_no,
      companyId: row.company_id,
      companyName: row.company_name,
      customerName: row.submitted_by_username,
      status: row.status,
      financialState: row.financial_state,
      riskState: row.risk_state,
      inventoryState: row.inventory_state,
      fulfillmentState: row.fulfillment_state,
      promisedShipDate: row.promised_ship_date,
      expectedShipDate: row.expected_ship_date,
      totalQuantity: Number(totals.rows[0]?.total ?? 0),
      dispatchedQuantity: Number(ledger.rows[0]?.dispatched ?? 0),
      warehouseCount: Number(warehouses.rows[0]?.n ?? 0),
      dispatchedWarehouseCount: Number(ledger.rows[0]?.dispatched_warehouses ?? 0),
      hasActiveFreeze: Number(freeze.rows[0]?.n ?? 0) > 0,
      missingDocuments: docs.missingDocuments,
      blockers,
    });
  }
  return result;
}

async function packingState(
  queryable: Pick<DbPool, 'query'>,
  orderId: string
): Promise<{ packing: { cartons: PackingCartonDto[]; locked: boolean } }> {
  const cartons = await queryable.query<CartonRow>(
    `SELECT * FROM packing_cartons WHERE order_id = $1 ORDER BY sort_order ASC, carton_no ASC`,
    [orderId]
  );
  const items = await queryable.query<{
    id: string;
    carton_id: string;
    sku_id: string;
    sku_code: string;
    quantity: number;
  }>(
    `SELECT i.id, i.carton_id, i.sku_id, s.sku_code, i.quantity
       FROM packing_carton_items i JOIN product_skus s ON s.id = i.sku_id
      WHERE i.order_id = $1 ORDER BY i.created_at ASC`,
    [orderId]
  );
  const byCarton = new Map<string, PackingItemDto[]>();
  for (const item of items.rows) {
    const list = byCarton.get(item.carton_id) ?? [];
    list.push({
      id: item.id,
      skuId: item.sku_id,
      skuCode: item.sku_code,
      quantity: item.quantity,
    });
    byCarton.set(item.carton_id, list);
  }
  const ledger = await queryable.query<{ dispatched: string }>(
    `SELECT COALESCE(SUM(CASE WHEN action = 'DISPATCH' THEN quantity ELSE -quantity END), 0)::text AS dispatched
       FROM shipment_dispatch_ledger WHERE order_id = $1`,
    [orderId]
  );
  const packed = cartons.rows.some(row => row.status === 'PACKED');
  const locked = Number(ledger.rows[0]?.dispatched ?? 0) > 0 || packed;
  return {
    packing: {
      cartons: cartons.rows.map(row => cartonDto(row, byCarton.get(row.id) ?? [])),
      locked,
    },
  };
}

interface CartonRow {
  id: string;
  order_id: string;
  carton_no: string;
  carton_type: 'FULL' | 'TAIL' | 'MIXED';
  sort_order: number;
  length_cm: string | null;
  width_cm: string | null;
  height_cm: string | null;
  cbm: string | null;
  gross_weight_kg: string | null;
  net_weight_kg: string | null;
  measured_weight_kg: string | null;
  shipping_marks: string;
  status: 'DRAFT' | 'PACKED' | 'CANCELLED';
}

export interface PackingItemDto {
  id?: string;
  skuId: string;
  skuCode?: string;
  quantity: number;
}

export interface PackingCartonDto {
  id: string;
  cartonNo: string;
  cartonType: string;
  status: string;
  lengthCm: number | null;
  widthCm: number | null;
  heightCm: number | null;
  grossWeightKg: number | null;
  netWeightKg: number | null;
  measuredWeightKg: number | null;
  cbm: number | null;
  shippingMarks: string;
  items: PackingItemDto[];
}

function num(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function cartonDto(row: CartonRow, items: PackingItemDto[]): PackingCartonDto {
  return {
    id: row.id,
    cartonNo: row.carton_no,
    cartonType: row.carton_type,
    status: row.status,
    lengthCm: num(row.length_cm),
    widthCm: num(row.width_cm),
    heightCm: num(row.height_cm),
    grossWeightKg: num(row.gross_weight_kg),
    netWeightKg: num(row.net_weight_kg),
    measuredWeightKg: num(row.measured_weight_kg),
    cbm: num(row.cbm),
    shippingMarks: row.shipping_marks,
    items,
  };
}

export async function getOrderFulfillmentDetail(
  pool: DbPool,
  auth: AuthContext,
  orderId: string
): Promise<Record<string, unknown>> {
  const order = await loadOrderScopeRow(pool, auth, orderId);
  const [reservation, reservationLines, dispatches, packing, docs, logistics, evidence, events, freeze] =
    await Promise.all([
      pool.query(
        `SELECT id, status, reservation_version, confirmed_at, expires_at, hard_deadline_at,
                fulfillment_locked_at, released_at
           FROM order_reservations WHERE order_id = $1`,
        [orderId]
      ),
      pool.query<{
        id: string;
        sku_id: string;
        sku_code: string;
        product_code: string;
        color_name: string;
        warehouse_id: string;
        warehouse_code: string;
        warehouse_name: string;
        quantity: number;
        unit_price_cents: number;
      }>(
        `SELECT rl.id, rl.sku_id, rl.sku_code, rl.product_code, s.color_name,
                rl.warehouse_id, rl.warehouse_code, w.name AS warehouse_name,
                rl.quantity, rl.unit_price_cents
           FROM order_reservation_lines rl
           JOIN product_skus s ON s.id = rl.sku_id
           JOIN warehouses w ON w.id = rl.warehouse_id
          WHERE rl.order_id = $1 ORDER BY rl.line_number, rl.warehouse_code`,
        [orderId]
      ),
      pool.query<{
        id: string;
        warehouse_id: string;
        warehouse_code: string;
        status: string;
        posted_by_label: string;
        posted_at: Date;
        note: string;
      }>(
        `SELECT id, warehouse_id, warehouse_code, status, posted_by_label, posted_at, note
           FROM shipment_dispatches WHERE order_id = $1 ORDER BY posted_at ASC, id`,
        [orderId]
      ),
      packingState(pool, orderId),
      listOrderDocuments(pool, orderId),
      getLogistics(pool, orderId),
      pool.query<{ id: string; evidence_type: string; confirmed_by_type: string; actor_label: string; captured_at: Date | null; created_at: Date; note: string }>(
        `SELECT id, evidence_type, confirmed_by_type, actor_label, captured_at, created_at, note
           FROM delivery_evidence WHERE order_id = $1 ORDER BY created_at DESC`,
        [orderId]
      ),
      pool.query<{ id: string; event_type: string; warehouse_id: string | null; warehouse_name: string | null; actor_label: string; created_at: Date; details: Record<string, unknown> }>(
        `SELECT e.id, e.event_type, e.warehouse_id, w.name AS warehouse_name, e.actor_label, e.created_at, e.details
           FROM order_fulfillment_events e LEFT JOIN warehouses w ON w.id = e.warehouse_id
          WHERE e.order_id = $1 ORDER BY e.created_at ASC, e.id`,
        [orderId]
      ),
      pool.query<{ n: number }>("SELECT COUNT(*)::int AS n FROM order_risk_freezes WHERE order_id = $1 AND status = 'ACTIVE'", [orderId]),
    ]);
  const effective = await effectiveDispatchByLine(pool, orderId);
  const dispatchLines = dispatches.rows.length
    ? await pool.query<{ id: string; dispatch_id: string; reservation_line_id: string; sku_code: string; quantity: number }>(
        `SELECT id, dispatch_id, reservation_line_id, sku_code, quantity
           FROM shipment_dispatch_lines WHERE order_id = $1 ORDER BY created_at ASC, id`,
        [orderId]
      )
    : { rows: [] };
  const linesByDispatch = new Map<string, Array<{ id: string; reservationLineId: string; skuCode: string; quantity: number }>>();
  for (const line of dispatchLines.rows) {
    const list = linesByDispatch.get(line.dispatch_id) ?? [];
    list.push({ id: line.id, reservationLineId: line.reservation_line_id, skuCode: line.sku_code, quantity: line.quantity });
    linesByDispatch.set(line.dispatch_id, list);
  }
  const reservationLineDtos = reservationLines.rows.map(line => {
    const dispatched = effective.get(line.id) ?? 0;
    return {
      reservationLineId: line.id,
      id: line.id,
      skuId: line.sku_id,
      skuCode: line.sku_code,
      productCode: line.product_code,
      colorName: line.color_name,
      warehouseId: line.warehouse_id,
      warehouseCode: line.warehouse_code,
      warehouseName: line.warehouse_name,
      reservedQuantity: line.quantity,
      dispatchedQuantity: dispatched,
      remainingQuantity: Math.max(0, line.quantity - dispatched),
      unitPriceCents: line.unit_price_cents,
    };
  });
  const docState = await requiredDocumentsState(pool, order);
  const blockers: string[] = [];
  if (order.status !== 'CONFIRMED') blockers.push('order_not_confirmed');
  if (order.financial_state !== 'SETTLED') blockers.push('order_not_settled');
  if (order.risk_state !== 'NORMAL' || Number(freeze.rows[0]?.n ?? 0) > 0) blockers.push('order_risk_frozen');
  if (!['FULFILLMENT_LOCKED', 'PARTIALLY_DISPATCHED'].includes(order.inventory_state)) blockers.push('order_not_dispatchable');
  if (!['READY', 'PACKING', 'PARTIALLY_DISPATCHED'].includes(order.fulfillment_state)) blockers.push('order_not_ready_for_dispatch');
  if (docState.missingDocuments.length > 0) blockers.push('missing_required_documents');
  const res = reservation.rows[0];
  return {
    order: {
      id: order.id,
      orderNo: order.order_no,
      companyId: order.company_id,
      companyName: order.company_name,
      customerName: order.submitted_by_username,
      status: order.status,
      financialState: order.financial_state,
      riskState: order.risk_state,
      inventoryState: order.inventory_state,
      fulfillmentState: order.fulfillment_state,
      shippingMethod: order.shipping_method,
      promisedShipDate: order.promised_ship_date,
      expectedShipDate: order.expected_ship_date,
      shippedAt: iso(order.shipped_at),
      deliveredAt: iso(order.delivered_at),
      completedAt: iso(order.completed_at),
      finalTotalCents: order.final_total_cents === null ? null : Number(order.final_total_cents),
    },
    reservation: res
      ? {
          id: res.id,
          status: res.status,
          version: Number(res.reservation_version),
          confirmedAt: iso(res.confirmed_at),
          expiresAt: iso(res.expires_at),
          hardDeadlineAt: iso(res.hard_deadline_at),
          fulfillmentLockedAt: iso(res.fulfillment_locked_at),
          releasedAt: iso(res.released_at),
        }
      : null,
    reservationLines: reservationLineDtos,
    lines: reservationLineDtos,
    dispatches: dispatches.rows.map(dispatch => ({
      id: dispatch.id,
      warehouseId: dispatch.warehouse_id,
      warehouseCode: dispatch.warehouse_code,
      status: dispatch.status,
      postedByLabel: dispatch.posted_by_label,
      postedAt: iso(dispatch.posted_at),
      note: dispatch.note,
      lines: linesByDispatch.get(dispatch.id) ?? [],
    })),
    packing: packing.packing,
    documents: docs,
    logistics: logistics.logistics,
    logisticsHistory: logistics.history,
    deliveryEvidence: evidence.rows.map(row => ({
      id: row.id,
      evidenceType: row.evidence_type,
      confirmedByType: row.confirmed_by_type,
      actorLabel: row.actor_label,
      note: row.note,
      capturedAt: iso(row.captured_at),
      createdAt: iso(row.created_at),
    })),
    requiredDocuments: docState.requiredDocuments,
    missingDocuments: docState.missingDocuments,
    events: events.rows.map(row => ({
      id: row.id,
      eventType: row.event_type,
      warehouseName: row.warehouse_name,
      actorLabel: row.actor_label,
      createdAt: iso(row.created_at),
      details: row.details,
    })),
    blockers,
  };
}

export interface PostDispatchInput {
  warehouseId?: unknown;
  lines?: unknown;
  note?: unknown;
  idempotencyKey?: unknown;
}

async function mustHaveRequiredDocumentsForDispatch(
  client: PoolClient,
  order: OrderScopeRow
): Promise<void> {
  const state = await requiredDocumentsState(client, order);
  if (state.missingDocuments.length > 0) {
    throw new HttpError(
      409,
      'missing_required_documents',
      'Required documents must be issued and published to the customer before dispatch.',
      undefined,
      { missingDocuments: state.missingDocuments }
    );
  }
}

/**
 * Registers one actual warehouse dispatch (P24): validates order/finance/risk/
 * reservation state, required documents, per-line remaining reservation and
 * inventory versions, then calls `aoking_dispatch_inventory` per line inside a
 * single transaction and updates order dimensions/status/history/events/audit.
 */
export async function postDispatch(
  pool: DbPool,
  auth: AuthContext,
  config: AuthConfig,
  orderId: string,
  input: PostDispatchInput,
  req: Request
): Promise<{ dispatch: Record<string, unknown> }> {
  const warehouseId = requireUuid(input.warehouseId, 'warehouseId');
  if (!Array.isArray(input.lines) || input.lines.length === 0) {
    throw new HttpError(400, 'invalid_request', 'At least one dispatch line is required.');
  }
  if (input.lines.length > 100) throw new HttpError(400, 'invalid_request', 'Too many dispatch lines.');
  const note = optionalText(input.note, 'note', 1000) ?? '';
  const idemKey = requireIdempotencyKey(input.idempotencyKey);
  const requestedLines = input.lines.map((raw, index) => {
    if (!raw || typeof raw !== 'object') throw new HttpError(400, 'invalid_request', `lines[${index}] is invalid.`);
    const line = raw as Record<string, unknown>;
    return {
      reservationLineId: requireUuid(line.reservationLineId, `lines[${index}].reservationLineId`),
      quantity: requireInt(line.quantity, `lines[${index}].quantity`, 1, 1_000_000),
    };
  });
  const seen = new Set<string>();
  for (const line of requestedLines) {
    if (seen.has(line.reservationLineId)) {
      throw new HttpError(400, 'invalid_request', 'Each reservation line may appear only once per dispatch.');
    }
    seen.add(line.reservationLineId);
  }
  const meta = metaOf(req);
  const digestPayload = { orderId, warehouseId, lines: requestedLines, note };

  return withTransaction(pool, async client => {
    const order = await lockOrderForFulfillment(client, auth, orderId, { write: true });
    const claim = await claimIdempotency(client, 'fulfillment.dispatch', auth, idemKey, digestPayload);
    if (claim.replayed) return claim.result as { dispatch: Record<string, unknown> };

    // Lock order row (already locked by lockOrderForFulfillment), then reservation.
    if (order.status !== 'CONFIRMED') {
      throw new HttpError(409, 'order_not_dispatchable', 'Only a confirmed order can be dispatched.');
    }
    if (order.financial_state !== 'SETTLED') {
      throw new HttpError(409, 'order_not_settled', 'The order must be fully settled before dispatch.');
    }
    const freeze = await client.query<{ n: number }>(
      "SELECT COUNT(*)::int AS n FROM order_risk_freezes WHERE order_id = $1 AND status = 'ACTIVE'",
      [orderId]
    );
    if (order.risk_state !== 'NORMAL' || Number(freeze.rows[0]?.n ?? 0) > 0) {
      throw new HttpError(409, 'order_risk_frozen', 'The order is under an active risk freeze.');
    }
    if (!['FULFILLMENT_LOCKED', 'PARTIALLY_DISPATCHED'].includes(order.inventory_state)) {
      throw new HttpError(409, 'order_not_dispatchable', 'The order is not in a dispatchable inventory state.');
    }
    if (!['READY', 'PACKING', 'PARTIALLY_DISPATCHED'].includes(order.fulfillment_state)) {
      throw new HttpError(409, 'order_not_ready_for_dispatch', 'The order is not ready for dispatch.');
    }
    const reservation = await client.query<{
      id: string;
      status: string;
      fulfillment_locked_at: Date | null;
    }>(
      'SELECT id, status, fulfillment_locked_at FROM order_reservations WHERE order_id = $1 FOR UPDATE',
      [orderId]
    );
    const res = reservation.rows[0];
    if (!res) throw new HttpError(409, 'reservation_not_found', 'No reservation exists for this order.');
    if (!['ACTIVE', 'EXPIRED'].includes(res.status)) {
      throw new HttpError(409, 'reservation_not_active', 'The reservation is not active.');
    }
    if (!res.fulfillment_locked_at) {
      throw new HttpError(
        409,
        'reservation_not_fulfillment_locked',
        'The reservation is not locked for fulfilment; settle the order first.'
      );
    }
    await mustHaveRequiredDocumentsForDispatch(client, order);

    const warehouse = await client.query<{ id: string; code: string; active: boolean }>(
      'SELECT id, code, active FROM warehouses WHERE id = $1',
      [warehouseId]
    );
    if (!warehouse.rows[0] || !warehouse.rows[0].active) {
      throw new HttpError(400, 'invalid_warehouse', 'Warehouse is invalid or inactive.');
    }
    const rl = await client.query<{
      id: string;
      sku_id: string;
      product_code: string;
      sku_code: string;
      warehouse_id: string;
      quantity: number;
      unit_price_cents: number;
    }>(
      `SELECT id, sku_id, product_code, sku_code, warehouse_id, quantity, unit_price_cents
         FROM order_reservation_lines
        WHERE order_id = $1 AND reservation_id = $2
        FOR UPDATE`,
      [orderId, res.id]
    );
    const lineById = new Map(rl.rows.map(row => [row.id, row]));
    const effective = await effectiveDispatchByLine(client, orderId);
    const prepared: Array<{
      reservationLineId: string;
      skuId: string;
      skuCode: string;
      productCode: string;
      quantity: number;
      unitPriceCents: number;
    }> = [];
    for (const line of requestedLines) {
      const source = lineById.get(line.reservationLineId);
      if (!source) {
        throw new HttpError(409, 'reservation_line_mismatch', 'A dispatch line does not belong to this order reservation.');
      }
      if (source.warehouse_id !== warehouseId) {
        throw new HttpError(409, 'reservation_line_mismatch', 'The dispatch warehouse does not match the reservation line warehouse.');
      }
      const already = effective.get(source.id) ?? 0;
      if (already + line.quantity > source.quantity) {
        throw new HttpError(
          409,
          'dispatch_exceeds_reservation',
          'The dispatch quantity exceeds the remaining reserved quantity.',
          undefined,
          { reservationLineId: source.id, reserved: source.quantity, dispatched: already }
        );
      }
      prepared.push({
        reservationLineId: source.id,
        skuId: source.sku_id,
        skuCode: source.sku_code,
        productCode: source.product_code,
        quantity: line.quantity,
        unitPriceCents: source.unit_price_cents,
      });
    }
    // Deterministic inventory lock order: (sku_id, warehouse_id).
    prepared.sort((a, b) => (a.skuId === b.skuId ? 0 : a.skuId < b.skuId ? -1 : 1));

    const dispatchId = randomUUID();
    const insertDispatch = await client.query(
      `INSERT INTO shipment_dispatches
        (id, order_id, company_id, reservation_id, warehouse_id, warehouse_code,
         status, posted_by_user_id, posted_by_label, posted_at, note, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, 'POSTED', $7, $8, now(), $9, now())
       RETURNING id, posted_at`,
      [dispatchId, orderId, order.company_id, res.id, warehouse.rows[0].id, warehouse.rows[0].code, auth.user.id, auth.user.username, note]
    );
    const dispatchLines: Array<{ id: string; skuCode: string; quantity: number; reservationLineId: string }> = [];
    for (const line of prepared) {
      const lineId = randomUUID();
      await client.query(
        `INSERT INTO shipment_dispatch_lines
          (id, dispatch_id, order_id, reservation_id, reservation_line_id, sku_id,
           product_code, sku_code, warehouse_id, quantity, unit_price_cents, line_total_cents, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::bigint, now())`,
        [
          lineId,
          dispatchId,
          orderId,
          res.id,
          line.reservationLineId,
          line.skuId,
          line.productCode,
          line.skuCode,
          warehouseId,
          line.quantity,
          line.unitPriceCents,
          line.unitPriceCents * line.quantity,
        ]
      );
      dispatchLines.push({ id: lineId, skuCode: line.skuCode, quantity: line.quantity, reservationLineId: line.reservationLineId });
    }
    // Call the DB guard per line (sorted); any failure rolls back the whole dispatch.
    for (const line of dispatchLines) {
      try {
        const inv = await client.query<{ version: string; reserved: number }>(
          'SELECT version::text, reserved FROM inventory_balances WHERE sku_id = $1 AND warehouse_id = $2',
          [prepared.find(item => item.reservationLineId === line.reservationLineId)!.skuId, warehouseId]
        );
        if (!inv.rows[0]) throw new HttpError(409, 'inventory_not_found', 'Inventory balance not found for the SKU/warehouse.');
        await client.query(
          'SELECT * FROM aoking_dispatch_inventory($1, $2, $3::bigint, $4, $5)',
          [dispatchId, line.id, inv.rows[0].version, inv.rows[0].reserved, auth.user.id]
        );
      } catch (error) {
        mapPgError(error);
      }
    }

    // Recompute cumulative effective dispatch and advance order dimensions.
    const totals = await client.query<{ all_done: boolean }>(
      // F6: reservation lines with no dispatch ledger rows yield NULL from the
      // LEFT JOIN; bool_and() ignores NULLs, so a partial (single-warehouse)
      // dispatch incorrectly looked "all done" and marked the order SHIPPED
      // while other warehouses were still pending. COALESCE to 0 keeps every
      // reserved line in the comparison.
      `SELECT bool_and(COALESCE(effective, 0) >= rl.quantity) AS all_done
         FROM order_reservation_lines rl
         LEFT JOIN (
           SELECT reservation_line_id,
                  COALESCE(SUM(CASE WHEN action = 'DISPATCH' THEN quantity ELSE -quantity END), 0)::bigint AS effective
             FROM shipment_dispatch_ledger WHERE order_id = $1 GROUP BY reservation_line_id
         ) eff ON eff.reservation_line_id = rl.id
        WHERE rl.order_id = $1`,
      [orderId]
    );
    const allDone = totals.rows[0]?.all_done === true;
    const previousInventoryState = order.inventory_state;
    const previousFulfillmentState = order.fulfillment_state;
    if (allDone) {
      await client.query(
        `UPDATE orders
            SET inventory_state = 'EXHAUSTED', fulfillment_state = 'DISPATCHED',
                status = 'SHIPPED', shipped_at = COALESCE(shipped_at, now()), updated_at = now()
          WHERE id = $1`,
        [orderId]
      );
      await client.query(
        `INSERT INTO order_status_history
          (id, order_id, event_type, from_status, to_status, actor_type, actor_id, actor_label, reason, details)
         VALUES ($1, $2, 'SHIPPED', 'CONFIRMED', 'SHIPPED', 'internal', $3, $4, '', $5::jsonb)`,
        [randomUUID(), orderId, auth.user.id, auth.user.username, JSON.stringify({ dispatchId })]
      );
    } else {
      await client.query(
        `UPDATE orders
            SET inventory_state = 'PARTIALLY_DISPATCHED', fulfillment_state = 'PARTIALLY_DISPATCHED',
                updated_at = now()
          WHERE id = $1`,
        [orderId]
      );
    }
    await client.query(
      `INSERT INTO order_fulfillment_events
        (id, order_id, company_id, event_type, from_inventory_state, to_inventory_state,
         from_fulfillment_state, to_fulfillment_state, dispatch_id, warehouse_id, details,
         actor_type, actor_id, actor_label, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, 'internal', $12, $13, now())`,
      [
        randomUUID(),
        orderId,
        order.company_id,
        allDone ? 'ALL_WAREHOUSES_DISPATCHED' : 'WAREHOUSE_DISPATCHED',
        previousInventoryState,
        allDone ? 'EXHAUSTED' : 'PARTIALLY_DISPATCHED',
        previousFulfillmentState,
        allDone ? 'DISPATCHED' : 'PARTIALLY_DISPATCHED',
        dispatchId,
        warehouseId,
        JSON.stringify({ orderNo: order.order_no, warehouseCode: warehouse.rows[0].code, lines: dispatchLines.map(l => ({ skuCode: l.skuCode, quantity: l.quantity })) }),
        auth.user.id,
        auth.user.username,
      ]
    );
    const postedAt = insertDispatch.rows[0].posted_at as Date;
    await auditFulfillment(client, auth, meta, allDone ? 'ORDER_SHIPPED' : 'WAREHOUSE_DISPATCHED', 'order', orderId, {
      details: { dispatchId, warehouseId, warehouseCode: warehouse.rows[0].code, lines: dispatchLines, allWarehousesDispatched: allDone, orderNo: order.order_no },
      beforeData: { inventoryState: previousInventoryState, fulfillmentState: previousFulfillmentState },
      afterData: { inventoryState: allDone ? 'EXHAUSTED' : 'PARTIALLY_DISPATCHED', fulfillmentState: allDone ? 'DISPATCHED' : 'PARTIALLY_DISPATCHED', status: allDone ? 'SHIPPED' : order.status },
    });
    if (allDone) {
      await enqueueFulfillmentOutbox(client, 'ORDER_SHIPPED', {
        aggregateType: 'order',
        aggregateId: orderId,
        orderId,
        companyId: order.company_id,
        dedupeSeed: `order-shipped:${orderId}:${dispatchId}`,
        data: { orderNo: order.order_no },
        recipients: { currentSales: true, admins: true },
      });
    }
    const result = {
      dispatch: {
        id: dispatchId,
        warehouseId,
        warehouseCode: warehouse.rows[0].code,
        status: 'POSTED',
        postedByLabel: auth.user.username,
        postedAt: iso(postedAt),
        note,
        lines: dispatchLines.map(line => ({ id: line.id, reservationLineId: line.reservationLineId, skuCode: line.skuCode, quantity: line.quantity })),
      },
    };
    await finishIdempotency(client, 'fulfillment.dispatch', auth, idemKey, 'shipment_dispatch', dispatchId, result);
    return result;
  }).catch(error => mapPgError(error));
}

// ===========================================================================
// P25 — packing
// ===========================================================================

export async function getPacking(pool: DbPool, auth: AuthContext, orderId: string) {
  await loadOrderScopeRow(pool, auth, orderId);
  return packingState(pool, orderId);
}

export interface SavePackingInput {
  cartons?: unknown;
  idempotencyKey?: unknown;
  expectedUpdatedAt?: unknown;
}

export async function savePacking(
  pool: DbPool,
  auth: AuthContext,
  orderId: string,
  input: SavePackingInput,
  req: Request
): Promise<{ packing: { cartons: PackingCartonDto[]; locked: boolean } }> {
  if (!Array.isArray(input.cartons) || input.cartons.length > 200) {
    throw new HttpError(400, 'invalid_request', 'cartons must be an array (at most 200).');
  }
  const meta = metaOf(req);
  const parsed = input.cartons.map((raw, index) => {
    if (!raw || typeof raw !== 'object') throw new HttpError(400, 'invalid_request', `cartons[${index}] is invalid.`);
    const carton = raw as Record<string, unknown>;
    const cartonNo = requireText(carton.cartonNo, `cartons[${index}].cartonNo`, 64);
    const cartonType = oneOf(carton.cartonType ?? 'FULL', ['FULL', 'TAIL', 'MIXED'] as const, `cartons[${index}].cartonType`);
    const status = oneOf(carton.status ?? 'DRAFT', ['DRAFT', 'PACKED', 'CANCELLED'] as const, `cartons[${index}].status`);
    const lengthCm = optionalNumber(carton.lengthCm, `cartons[${index}].lengthCm`, 0.01, 1000);
    const widthCm = optionalNumber(carton.widthCm, `cartons[${index}].widthCm`, 0.01, 1000);
    const heightCm = optionalNumber(carton.heightCm, `cartons[${index}].heightCm`, 0.01, 1000);
    const grossWeightKg = optionalNumber(carton.grossWeightKg, `cartons[${index}].grossWeightKg`, 0.001, 100000);
    const netWeightKg = optionalNumber(carton.netWeightKg, `cartons[${index}].netWeightKg`, 0.001, 100000);
    const measuredWeightKg = optionalNumber(carton.measuredWeightKg, `cartons[${index}].measuredWeightKg`, 0.001, 100000);
    if (status === 'PACKED' && (lengthCm === null || widthCm === null || heightCm === null || grossWeightKg === null || netWeightKg === null)) {
      throw new HttpError(400, 'invalid_request', `cartons[${index}] PACKED requires dimensions, gross and net weight.`);
    }
    if (grossWeightKg !== null && netWeightKg !== null && grossWeightKg < netWeightKg) {
      throw new HttpError(400, 'invalid_request', `cartons[${index}] gross weight cannot be less than net weight.`);
    }
    const rawItems = Array.isArray(carton.items) ? carton.items : [];
    if (rawItems.length === 0) throw new HttpError(400, 'invalid_request', `cartons[${index}] requires at least one SKU item.`);
    const items = rawItems.map((rawItem, itemIndex) => {
      if (!rawItem || typeof rawItem !== 'object') throw new HttpError(400, 'invalid_request', `cartons[${index}].items[${itemIndex}] is invalid.`);
      const item = rawItem as Record<string, unknown>;
      return {
        skuId: requireUuid(item.skuId, `cartons[${index}].items[${itemIndex}].skuId`),
        quantity: requireInt(item.quantity, `cartons[${index}].items[${itemIndex}].quantity`, 1, 1_000_000),
      };
    });
    const skuIds = new Set(items.map(item => item.skuId));
    if (skuIds.size !== items.length) {
      throw new HttpError(400, 'invalid_request', `cartons[${index}] contains the same SKU more than once.`);
    }
    return {
      cartonNo,
      cartonType,
      status,
      sortOrder: index,
      lengthCm,
      widthCm,
      heightCm,
      grossWeightKg,
      netWeightKg,
      measuredWeightKg,
      shippingMarks: optionalText(carton.shippingMarks, `cartons[${index}].shippingMarks`, 500) ?? '',
      items,
    };
  });
  const seenCartonNos = new Set<string>();
  for (const carton of parsed) {
    if (seenCartonNos.has(carton.cartonNo)) throw new HttpError(400, 'invalid_request', `Duplicate cartonNo: ${carton.cartonNo}`);
    seenCartonNos.add(carton.cartonNo);
  }

  return withTransaction(pool, async client => {
    const order = await lockOrderForFulfillment(client, auth, orderId, { write: true });
    const ledger = await client.query<{ dispatched: string }>(
      `SELECT COALESCE(SUM(CASE WHEN action = 'DISPATCH' THEN quantity ELSE -quantity END), 0)::text AS dispatched
         FROM shipment_dispatch_ledger WHERE order_id = $1`,
      [orderId]
    );
    const existingPacked = await client.query(
      "SELECT 1 FROM packing_cartons WHERE order_id = $1 AND status = 'PACKED' LIMIT 1",
      [orderId]
    );
    if (Number(ledger.rows[0]?.dispatched ?? 0) > 0 || existingPacked.rowCount) {
      // A PACKED carton is a frozen packing fact; re-open requires a new
      // review instead of silently rewriting packed facts.
      if (existingPacked.rowCount && Number(ledger.rows[0]?.dispatched ?? 0) === 0) {
        // Allow saving back only DRAFT cartons: reject PACKED rewrites.
        const incomingPacked = parsed.some(carton => carton.status === 'PACKED');
        if (incomingPacked) {
          throw new HttpError(409, 'packing_locked', 'Packed cartons are locked; dispatched orders cannot be repacked.');
        }
      }
      if (Number(ledger.rows[0]?.dispatched ?? 0) > 0) {
        throw new HttpError(409, 'packing_locked', 'Packing is locked because goods have already been dispatched.');
      }
    }
    if (existingPacked.rowCount) {
      throw new HttpError(409, 'packing_locked', 'Packed cartons are locked; dispatch or corrections must be used instead.');
    }
    const orderItems = await client.query<{ sku_id: string; quantity: number }>(
      'SELECT sku_id, quantity FROM order_items WHERE order_id = $1',
      [orderId]
    );
    const orderedBySku = new Map(orderItems.rows.map(row => [row.sku_id, row.quantity]));
    const packedBySku = new Map<string, number>();
    for (const carton of parsed) {
      if (carton.status === 'CANCELLED') continue;
      for (const item of carton.items) {
        if (!orderedBySku.has(item.skuId)) {
          throw new HttpError(400, 'invalid_request', 'Packing contains a SKU that is not part of this order.');
        }
        packedBySku.set(item.skuId, (packedBySku.get(item.skuId) ?? 0) + item.quantity);
      }
    }
    for (const [skuId, quantity] of packedBySku) {
      if (quantity > (orderedBySku.get(skuId) ?? 0)) {
        throw new HttpError(400, 'invalid_request', 'Packed quantity exceeds the ordered quantity for a SKU.');
      }
    }
    await client.query('DELETE FROM packing_carton_items WHERE order_id = $1', [orderId]);
    await client.query('DELETE FROM packing_cartons WHERE order_id = $1', [orderId]);
    for (const carton of parsed) {
      const cartonId = randomUUID();
      await client.query(
        `INSERT INTO packing_cartons
          (id, order_id, carton_no, carton_type, sort_order, length_cm, width_cm, height_cm,
           gross_weight_kg, net_weight_kg, measured_weight_kg, shipping_marks, status,
           created_by_user_id, updated_by_user_id, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $14, now(), now())`,
        [
          cartonId,
          orderId,
          carton.cartonNo,
          carton.cartonType,
          carton.sortOrder,
          carton.lengthCm,
          carton.widthCm,
          carton.heightCm,
          carton.grossWeightKg,
          carton.netWeightKg,
          carton.measuredWeightKg,
          carton.shippingMarks,
          carton.status,
          auth.user.id,
        ]
      );
      for (const item of carton.items) {
        await client.query(
          `INSERT INTO packing_carton_items (id, carton_id, order_id, sku_id, quantity, created_at)
           VALUES ($1, $2, $3, $4, $5, now())`,
          [randomUUID(), cartonId, orderId, item.skuId, item.quantity]
        );
      }
    }
    if (order.fulfillment_state === 'READY') {
      await client.query("UPDATE orders SET fulfillment_state = 'PACKING', updated_at = now() WHERE id = $1", [orderId]);
    }
    await client.query(
      `INSERT INTO order_fulfillment_events
        (id, order_id, company_id, event_type, details, actor_type, actor_id, actor_label, created_at)
       VALUES ($1, $2, $3, 'PACKING_UPDATED', $4::jsonb, 'internal', $5, $6, now())`,
      [randomUUID(), orderId, order.company_id, JSON.stringify({ cartonCount: parsed.length }), auth.user.id, auth.user.username]
    );
    await auditFulfillment(client, auth, meta, 'PACKING_UPDATED', 'order', orderId, {
      details: { cartonCount: parsed.length, skus: packedBySku.size },
    });
    return packingState(client, orderId);
  }).catch(error => mapPgError(error));
}

// ===========================================================================
// P26 — document templates, rules, defaults, order documents
// ===========================================================================

type DocumentStorageFormat = 'pdf' | 'html';
export type DocumentDownloadFormat = 'native' | 'pdf' | 'html';

const DOCUMENT_KEY_RE = /^private\/fulfillment\/documents\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(pdf|html)$/;

async function writeStoredDocumentFile(
  mediaRoot: string,
  documentId: string,
  format: DocumentStorageFormat,
  content: Buffer
): Promise<{ storageKey: string; mimeType: string; byteSize: number; checksum: string }> {
  const storageKey = `private/fulfillment/documents/${documentId}.${format}`;
  const target = path.join(mediaRoot, 'private', 'fulfillment', 'documents', `${documentId}.${format}`);
  await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
  const temp = `${target}.${randomUUID().slice(0, 8)}.tmp`;
  await writeFile(temp, content, { mode: 0o600 });
  await rename(temp, target);
  return {
    storageKey,
    mimeType: format === 'pdf' ? 'application/pdf' : 'text/html',
    byteSize: content.length,
    checksum: createHash('sha256').update(content).digest('hex'),
  };
}

export interface DocumentDto {
  id: string;
  orderId: string;
  docType: string;
  version: number;
  status: string;
  documentNo: string;
  snapshotDigest: string;
  issuedByLabel: string | null;
  issuedAt: string | null;
  publishedToCustomer: boolean;
  publishedAt: string | null;
  supersedesDocumentId: string | null;
  createdAt: string;
  note: string | null;
  /** Native stored format (PDF for V1 documents, HTML for legacy rows). */
  mimeType: string | null;
  byteSize: number | null;
  fileName: string | null;
}

interface DocumentRow {
  id: string;
  order_id: string;
  doc_type: string;
  version: number;
  status: string;
  document_no: string;
  snapshot: Record<string, unknown>;
  snapshot_digest: string;
  issued_by_label: string | null;
  issued_at: Date | null;
  published_to_customer: boolean;
  published_at: Date | null;
  supersedes_document_id: string | null;
  created_at: Date;
  template_version_id: string | null;
  storage_key: string | null;
  storage_mime_type: string | null;
  storage_byte_size: number | null;
}

function documentFormatFromKey(storageKey: string | null | undefined): DocumentStorageFormat {
  return storageKey && storageKey.endsWith('.html') ? 'html' : 'pdf';
}

function documentDto(row: DocumentRow): DocumentDto {
  const format = row.storage_key || row.storage_mime_type ? documentFormatFromKey(row.storage_key) : null;
  const mimeType =
    row.storage_mime_type ??
    (format === 'pdf' ? 'application/pdf' : format === 'html' ? 'text/html' : null);
  return {
    id: row.id,
    orderId: row.order_id,
    docType: row.doc_type,
    version: row.version,
    status: row.status,
    documentNo: row.document_no,
    snapshotDigest: row.snapshot_digest,
    issuedByLabel: row.issued_by_label,
    issuedAt: iso(row.issued_at),
    publishedToCustomer: row.published_to_customer,
    publishedAt: iso(row.published_at),
    supersedesDocumentId: row.supersedes_document_id,
    createdAt: iso(row.created_at) ?? '',
    note: typeof row.snapshot?.note === 'string' ? (row.snapshot.note as string) : null,
    mimeType,
    byteSize: row.storage_byte_size ?? null,
    fileName: format ? `${row.document_no}.${format}` : null,
  };
}

const DOCUMENT_COLUMNS =
  'id, order_id, doc_type, version, status, document_no, snapshot, snapshot_digest, issued_by_label, issued_at, published_to_customer, published_at, supersedes_document_id, created_at, template_version_id, storage_key, storage_mime_type, storage_byte_size';

function renderMetaFromRow(row: DocumentRow): DocumentRenderMeta {
  return {
    documentNo: row.document_no,
    version: row.version,
    docType: row.doc_type,
    status: row.status,
    issuedByLabel: row.issued_by_label,
    issuedAt: iso(row.issued_at),
    publishedToCustomer: row.published_to_customer,
    publishedAt: iso(row.published_at),
    supersedesDocumentId: row.supersedes_document_id,
    snapshotDigest: row.snapshot_digest,
  };
}

/**
 * Renders the native stored format for a document row and writes it to the
 * private store. Legacy `*.html` rows stay HTML; V1 rows are PDF. The layout
 * is derived from the immutable snapshot + row metadata, so issue/publish/
 * supersede can refresh the status header without mutating the snapshot.
 */
async function renderAndWriteDocumentFile(
  mediaRoot: string,
  documentId: string,
  snapshot: Record<string, unknown>,
  row: DocumentRow,
  preferredFormat?: DocumentStorageFormat
): Promise<{ storageKey: string; mimeType: string; byteSize: number; checksum: string }> {
  const format = preferredFormat ?? documentFormatFromKey(row.storage_key);
  const meta = renderMetaFromRow(row);
  if (format === 'html') {
    return writeStoredDocumentFile(mediaRoot, documentId, 'html', Buffer.from(renderDocumentHtmlExport(snapshot, meta), 'utf8'));
  }
  return writeStoredDocumentFile(mediaRoot, documentId, 'pdf', renderDocumentPdf(snapshot, meta));
}

/**
 * Resolves the download for a document in the requested format. Native format
 * is served from the stored file (PDF for V1, HTML for legacy rows); the other
 * format is rendered on demand from the same immutable snapshot. Nothing is
 * ever served from a public/static URL, and draft/cancelled rows never reach
 * this helper (callers enforce status/scope first).
 */
async function buildDocumentDownload(
  mediaRoot: string,
  row: DocumentRow,
  format: DocumentDownloadFormat
): Promise<{ buffer: Buffer; mimeType: string; fileName: string; format: DocumentStorageFormat }> {
  const native = documentFormatFromKey(row.storage_key);
  const wanted = format === 'native' ? native : format;
  if (wanted === native && row.storage_key && DOCUMENT_KEY_RE.test(row.storage_key)) {
    const target = path.join(mediaRoot, 'private', 'fulfillment', 'documents', `${row.storage_key.slice(row.storage_key.lastIndexOf('/') + 1)}`);
    try {
      const buffer = await readFile(target);
      return {
        buffer,
        mimeType: native === 'pdf' ? 'application/pdf' : 'text/html',
        fileName: documentFileName({ documentNo: row.document_no, docType: row.doc_type }, native),
        format: native,
      };
    } catch {
      // Missing stored file: fall through to an on-demand render from snapshot.
    }
  }
  const meta = renderMetaFromRow(row);
  if (wanted === 'html') {
    return {
      buffer: Buffer.from(renderDocumentHtmlExport(row.snapshot, meta), 'utf8'),
      mimeType: 'text/html',
      fileName: documentFileName({ documentNo: row.document_no, docType: row.doc_type }, 'html'),
      format: 'html',
    };
  }
  return {
    buffer: renderDocumentPdf(row.snapshot, meta),
    mimeType: 'application/pdf',
    fileName: documentFileName({ documentNo: row.document_no, docType: row.doc_type }, 'pdf'),
    format: 'pdf',
  };
}

export function parseDocumentDownloadFormat(value: unknown): DocumentDownloadFormat {
  if (value === undefined || value === null || value === '') return 'native';
  const normalized = String(value).trim().toLowerCase();
  if (normalized === 'native') return 'native';
  if (normalized === 'pdf') return 'pdf';
  if (normalized === 'html') return 'html';
  throw new HttpError(400, 'invalid_format', 'format must be pdf or html.');
}

export async function listOrderDocuments(pool: DbPool, orderId: string): Promise<DocumentDto[]> {
  const result = await pool.query<DocumentRow>(
    `SELECT ${DOCUMENT_COLUMNS} FROM order_documents WHERE order_id = $1 ORDER BY doc_type, version DESC`,
    [orderId]
  );
  return result.rows.map(documentDto);
}

/**
 * Global document index for the admin document queue (GET
 * /api/admin/fulfillment/documents). Scoped like every other internal read:
 * read-all roles see all, salespeople only their currently assigned customers.
 */
export async function listDocumentsIndex(
  pool: DbPool,
  auth: AuthContext,
  filters: { search?: string; docType?: string; status?: string; orderId?: string } = {}
): Promise<{ documents: Array<DocumentDto & { orderNo: string; companyName: string; mimeType: string | null; byteSize: number | null }> }> {
  if (auth.user.type !== 'internal') throw new HttpError(403, 'forbidden', 'An internal session is required.');
  const params: unknown[] = [];
  const conditions: string[] = [];
  if (!canReadAllOrders(auth)) {
    params.push(auth.user.id);
    conditions.push(`c.assigned_sales_user_id = $${params.length}`);
  }
  if (filters.orderId) {
    params.push(requireUuid(filters.orderId, 'orderId'));
    conditions.push(`d.order_id = $${params.length}`);
  }
  if (filters.docType) {
    params.push(oneOf(filters.docType, DOC_TYPES, 'docType'));
    conditions.push(`d.doc_type = $${params.length}`);
  }
  if (filters.status) {
    params.push(oneOf(filters.status, ['DRAFT', 'ISSUED', 'SUPERSEDED', 'CANCELLED'] as const, 'status'));
    conditions.push(`d.status = $${params.length}`);
  }
  if (filters.search && filters.search.trim()) {
    params.push(`%${filters.search.trim().replace(/[%_]/g, '')}%`);
    const p = `$${params.length}`;
    conditions.push(`(d.document_no ILIKE ${p} OR o.order_no ILIKE ${p} OR c.short_name ILIKE ${p} OR c.customer_code ILIKE ${p})`);
  }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const rows = await pool.query<DocumentRow & { order_no: string; company_name: string; storage_mime_type: string | null; storage_byte_size: number | null }>(
    `SELECT d.id, d.order_id, d.doc_type, d.version, d.status, d.document_no, d.snapshot,
            d.snapshot_digest, d.issued_by_label, d.issued_at, d.published_to_customer,
            d.published_at, d.supersedes_document_id, d.created_at, d.template_version_id,
            d.storage_mime_type, d.storage_byte_size, o.order_no, c.short_name AS company_name
       FROM order_documents d
       JOIN orders o ON o.id = d.order_id
       JOIN customer_companies c ON c.id = d.company_id
       ${where}
      ORDER BY d.created_at DESC, d.id DESC
      LIMIT 200`,
    params
  );
  return {
    documents: rows.rows.map(row => ({
      ...documentDto(row),
      orderNo: row.order_no,
      companyName: row.company_name,
      mimeType: row.storage_mime_type,
      byteSize: row.storage_byte_size,
    })),
  };
}

export async function listDocumentTemplates(pool: DbPool) {
  const [templates, versions] = await Promise.all([
    pool.query<{ id: string; doc_type: string; name: string; description: string; active: boolean }>(
      'SELECT id, doc_type, name, description, active FROM document_templates ORDER BY doc_type, name'
    ),
    pool.query<{
      id: string;
      template_id: string;
      version: number;
      status: string;
      body_format: string;
      change_note: string;
      published_by_label: string | null;
      published_at: Date | null;
      created_at: Date;
    }>(
      `SELECT id, template_id, version, status, body_format, change_note, published_by_label,
              published_at, created_at
         FROM document_template_versions ORDER BY template_id, version DESC`
    ),
  ]);
  const byTemplate = new Map<string, unknown[]>();
  for (const row of versions.rows) {
    const list = byTemplate.get(row.template_id) ?? [];
    list.push({
      id: row.id,
      templateId: row.template_id,
      version: row.version,
      status: row.status,
      bodyFormat: row.body_format,
      changeNote: row.change_note,
      publishedByLabel: row.published_by_label,
      publishedAt: iso(row.published_at),
      createdAt: iso(row.created_at),
    });
    byTemplate.set(row.template_id, list);
  }
  return {
    templates: templates.rows.map(row => ({
      id: row.id,
      docType: row.doc_type,
      name: row.name,
      description: row.description,
      active: row.active,
      versions: byTemplate.get(row.id) ?? [],
    })),
  };
}

export async function createDocumentTemplate(
  pool: DbPool,
  auth: AuthContext,
  input: { docType?: unknown; name?: unknown; description?: unknown },
  req: Request
) {
  const docType = oneOf(input.docType, DOC_TYPES, 'docType');
  const name = requireText(input.name, 'name', 120);
  const description = optionalText(input.description, 'description', 1000) ?? '';
  const meta = metaOf(req);
  const id = randomUUID();
  await withTransaction(pool, async client => {
    await client.query(
      `INSERT INTO document_templates (id, doc_type, name, description, active, created_by_user_id, updated_by_user_id)
       VALUES ($1, $2, $3, $4, true, $5, $5)`,
      [id, docType, name, description, auth.user.id]
    );
    await auditFulfillment(client, auth, meta, 'DOCUMENT_TEMPLATE_CREATED', 'document_template', id, { details: { docType, name } });
  });
  const list = await listDocumentTemplates(pool);
  return { template: list.templates.find(t => t.id === id) };
}

export async function createDocumentTemplateVersion(
  pool: DbPool,
  auth: AuthContext,
  templateId: string,
  input: { bodyFormat?: unknown; bodyTemplate?: unknown; changeNote?: unknown },
  req: Request
) {
  requireUuid(templateId, 'templateId');
  const bodyFormat = oneOf(input.bodyFormat ?? 'HTML', ['HTML', 'TEXT'] as const, 'bodyFormat');
  const bodyTemplate = requireText(input.bodyTemplate, 'bodyTemplate', 200000);
  // Controlled variable syntax only: unknown variables, expressions, property
  // paths, nested blocks and active HTML content are rejected before version
  // creation (P26 template-injection / stored-XSS guard).
  const bodyCheck = validateTemplateBody(bodyTemplate);
  if (!bodyCheck.valid) {
    throw new HttpError(400, 'invalid_template_body', bodyCheck.message);
  }
  const changeNote = optionalText(input.changeNote, 'changeNote', 1000) ?? '';
  const meta = metaOf(req);
  return withTransaction(pool, async client => {
    const template = await client.query<{ id: string; doc_type: string }>(
      'SELECT id, doc_type FROM document_templates WHERE id = $1 FOR UPDATE',
      [templateId]
    );
    if (!template.rows[0]) throw new HttpError(404, 'template_not_found', 'Document template not found.');
    const max = await client.query<{ v: number }>(
      'SELECT COALESCE(MAX(version), 0)::int AS v FROM document_template_versions WHERE template_id = $1',
      [templateId]
    );
    const version = Number(max.rows[0]?.v ?? 0) + 1;
    const id = randomUUID();
    const checksum = createHash('sha256').update(bodyTemplate, 'utf8').digest('hex');
    await client.query(
      `INSERT INTO document_template_versions
        (id, template_id, version, status, body_format, body_template, checksum, change_note, created_by_user_id)
       VALUES ($1, $2, $3, 'DRAFT', $4, $5, $6, $7, $8)`,
      [id, templateId, version, bodyFormat, bodyTemplate, checksum, changeNote, auth.user.id]
    );
    await auditFulfillment(client, auth, meta, 'DOCUMENT_TEMPLATE_VERSION_CREATED', 'document_template', templateId, {
      details: { versionId: id, version, bodyFormat },
    });
    return {
      version: {
        id,
        templateId,
        version,
        status: 'DRAFT',
        bodyFormat,
        changeNote,
        publishedByLabel: null,
        publishedAt: null,
        createdAt: new Date().toISOString(),
      },
    };
  });
}

export async function publishDocumentTemplateVersion(
  pool: DbPool,
  auth: AuthContext,
  versionId: string,
  req: Request
) {
  requireUuid(versionId, 'versionId');
  const meta = metaOf(req);
  return withTransaction(pool, async client => {
    const row = await client.query<{
      id: string;
      template_id: string;
      version: number;
      status: string;
      body_format: string;
      change_note: string;
      created_at: Date;
    }>(
      `SELECT id, template_id, version, status, body_format, change_note, created_at
         FROM document_template_versions WHERE id = $1 FOR UPDATE`,
      [versionId]
    );
    const version = row.rows[0];
    if (!version) throw new HttpError(404, 'template_version_not_found', 'Template version not found.');
    if (version.status !== 'DRAFT') {
      throw new HttpError(409, 'template_version_not_draft', 'Only a draft template version can be published.');
    }
    // Retire the previously published version (published versions remain immutable).
    await client.query(
      `UPDATE document_template_versions SET status = 'RETIRED', updated_at = now()
        WHERE template_id = $1 AND status = 'PUBLISHED'`,
      [version.template_id]
    );
    const now = new Date();
    await client.query(
      `UPDATE document_template_versions
          SET status = 'PUBLISHED', published_by_user_id = $2, published_by_label = $3,
              published_at = $4, updated_at = now()
        WHERE id = $1`,
      [versionId, auth.user.id, auth.user.username, now]
    );
    await auditFulfillment(client, auth, meta, 'DOCUMENT_TEMPLATE_VERSION_PUBLISHED', 'document_template', version.template_id, {
      details: { versionId, version: version.version },
    });
    return {
      version: {
        id: version.id,
        templateId: version.template_id,
        version: version.version,
        status: 'PUBLISHED',
        bodyFormat: version.body_format,
        changeNote: version.change_note,
        publishedByLabel: auth.user.username,
        publishedAt: now.toISOString(),
        createdAt: iso(version.created_at),
      },
    };
  });
}

export async function createDocumentTemplateVersionForTemplate(
  pool: DbPool,
  auth: AuthContext,
  templateId: string,
  input: { bodyFormat?: unknown; bodyTemplate?: unknown; changeNote?: unknown },
  req: Request
) {
  return createDocumentTemplateVersion(pool, auth, templateId, input, req);
}

export async function getDocumentRules(pool: DbPool) {
  const rows = await pool.query<{ shipping_method: string; doc_type: string; required: boolean; active: boolean }>(
    'SELECT shipping_method, doc_type, required, active FROM document_required_rules'
  );
  const map = new Map(rows.rows.map(row => [`${row.shipping_method}|${row.doc_type}`, row]));
  const rules = [];
  for (const shippingMethod of SHIPPING_METHODS) {
    for (const docType of DOC_TYPES) {
      const row = map.get(`${shippingMethod}|${docType}`);
      rules.push({
        shippingMethod,
        docType,
        required: row?.required ?? false,
        active: row?.active ?? false,
      });
    }
  }
  return { rules };
}

export async function putDocumentRules(
  pool: DbPool,
  auth: AuthContext,
  input: { rules?: unknown },
  req: Request
) {
  if (!Array.isArray(input.rules)) throw new HttpError(400, 'invalid_request', 'rules must be an array.');
  const meta = metaOf(req);
  const parsed = input.rules.map((raw, index) => {
    if (!raw || typeof raw !== 'object') throw new HttpError(400, 'invalid_request', `rules[${index}] is invalid.`);
    const rule = raw as Record<string, unknown>;
    if (typeof rule.required !== 'boolean' || typeof rule.active !== 'boolean') {
      throw new HttpError(400, 'invalid_request', `rules[${index}] requires boolean required/active.`);
    }
    return {
      shippingMethod: oneOf(rule.shippingMethod, SHIPPING_METHODS, `rules[${index}].shippingMethod`),
      docType: oneOf(rule.docType, DOC_TYPES, `rules[${index}].docType`),
      required: rule.required,
      active: rule.active,
    };
  });
  await withTransaction(pool, async client => {
    await client.query('DELETE FROM document_required_rules');
    for (const rule of parsed) {
      await client.query(
        `INSERT INTO document_required_rules
          (id, shipping_method, doc_type, required, active, updated_by_user_id, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, now(), now())`,
        [randomUUID(), rule.shippingMethod, rule.docType, rule.required, rule.active, auth.user.id]
      );
    }
    await auditFulfillment(client, auth, meta, 'DOCUMENT_RULES_UPDATED', 'document_required_rules', 'matrix', {
      details: { ruleCount: parsed.length },
    });
  });
  return getDocumentRules(pool);
}

export async function getBusinessDefaults(pool: DbPool) {
  const rows = await pool.query<{ key: string; value: unknown; description: string }>(
    'SELECT key, value, description FROM business_defaults ORDER BY key'
  );
  const values: Record<string, { value: unknown; description: string }> = {};
  for (const row of rows.rows) values[row.key] = { value: row.value, description: row.description };
  return { values };
}

export async function putBusinessDefaults(
  pool: DbPool,
  auth: AuthContext,
  input: { values?: unknown },
  req: Request
) {
  if (!input.values || typeof input.values !== 'object' || Array.isArray(input.values)) {
    throw new HttpError(400, 'invalid_request', 'values must be an object keyed by default name.');
  }
  const source = input.values as Record<string, unknown>;
  const entries = Object.entries(source);
  if (entries.length > 100) throw new HttpError(400, 'invalid_request', 'Too many business defaults.');
  const meta = metaOf(req);
  const parsed = entries.map(([key, raw]) => {
    if (!/^[a-z][a-z0-9_.]{1,63}$/.test(key)) {
      throw new HttpError(400, 'invalid_request', `Invalid business default key: ${key}`);
    }
    let value: unknown = raw;
    let description = '';
    if (raw && typeof raw === 'object' && !Array.isArray(raw) && 'value' in (raw as Record<string, unknown>)) {
      value = (raw as Record<string, unknown>).value;
      description = typeof (raw as Record<string, unknown>).description === 'string' ? ((raw as Record<string, unknown>).description as string).slice(0, 500) : '';
    }
    return { key, value, description };
  });
  await withTransaction(pool, async client => {
    await client.query('DELETE FROM business_defaults');
    for (const entry of parsed) {
      await client.query(
        `INSERT INTO business_defaults (key, value, description, updated_by_user_id, updated_at, created_at)
         VALUES ($1, $2::jsonb, $3, $4, now(), now())`,
        [entry.key, JSON.stringify(entry.value ?? null), entry.description, auth.user.id]
      );
    }
    await auditFulfillment(client, auth, meta, 'BUSINESS_DEFAULTS_UPDATED', 'business_defaults', 'all', {
      details: { keys: parsed.map(entry => entry.key) },
    });
  });
  return getBusinessDefaults(pool);
}

interface CustomsFactRow {
  sku_id: string;
  hs_code: string;
  customs_name_en: string;
  customs_name_zh: string;
  customs_material: string;
  customs_origin_country: string | null;
  customs_unit: string;
  customs_usage: string;
  declaration_elements: Record<string, unknown>;
}

async function buildDocumentSnapshot(
  client: PoolClient,
  order: OrderScopeRow,
  docType: string,
  version: number,
  documentNo: string,
  templateVersionId: string | null,
  template: { versionId: string; bodyFormat: string; bodyTemplate: string } | null = null
): Promise<Record<string, unknown>> {
  const orderInfo = await client.query<{ destination_country_alpha3: string; shipping_method: string }>(
    'SELECT destination_country_alpha3, shipping_method FROM orders WHERE id = $1',
    [order.id]
  );
  const destinationCountry = orderInfo.rows[0]?.destination_country_alpha3 ?? '';
  const shippingMethod = orderInfo.rows[0]?.shipping_method ?? order.shipping_method;

  const finalLines = await client.query<{
    line_number: number;
    sku_id: string;
    sku_code: string;
    product_code: string;
    product_title: string;
    product_title_en: string;
    color_name: string;
    color_name_en: string;
    quantity: number;
    unit_price_cents: number;
    line_total_cents: string;
  }>(
    `SELECT line_number, sku_id, sku_code, product_code, product_title, product_title_en,
            color_name, color_name_en, quantity, unit_price_cents, line_total_cents::text
       FROM order_final_lines WHERE order_id = $1 ORDER BY line_number`,
    [order.id]
  );
  interface RawSnapshotLine {
    lineNumber: number;
    skuId: string;
    skuCode: string;
    productCode: string;
    productTitle: string;
    colorName: string;
    colorNameEn: string;
    quantity: number;
    unitPriceCents: number;
    lineTotalCents: number;
  }
  let rawLines: RawSnapshotLine[] = finalLines.rows.map(row => ({
    lineNumber: row.line_number,
    skuId: row.sku_id,
    skuCode: row.sku_code,
    productCode: row.product_code,
    productTitle: row.product_title_en || row.product_title,
    colorName: row.color_name,
    colorNameEn: row.color_name_en || row.color_name,
    quantity: row.quantity,
    unitPriceCents: row.unit_price_cents,
    lineTotalCents: Number(row.line_total_cents),
  }));
  let totalCents: number;
  if (rawLines.length > 0) {
    totalCents = rawLines.reduce((sum, line) => sum + line.lineTotalCents, 0);
    if (docType === 'CI') {
      const finalTotal = order.final_total_cents === null ? null : Number(order.final_total_cents);
      if (finalTotal === null || finalTotal !== totalCents) {
        throw new HttpError(409, 'ci_amount_mismatch', 'CI goods amount must equal the approved order final total.');
      }
    }
  } else if (docType === 'CI') {
    throw new HttpError(409, 'ci_amount_mismatch', 'CI requires an approved final order snapshot.');
  } else {
    const items = await client.query<{
      line_number: number;
      sku_id: string;
      sku_code: string;
      product_code: string;
      product_title_en: string;
      color_name: string;
      color_name_en: string;
      quantity: number;
      reference_unit_price_cents: number;
      line_reference_cents: string;
    }>(
      `SELECT line_number, sku_id, sku_code, product_code, product_title_en, color_name,
              color_name_en, quantity, reference_unit_price_cents, line_reference_cents::text
         FROM order_items WHERE order_id = $1 ORDER BY line_number`,
      [order.id]
    );
    rawLines = items.rows.map(row => ({
      lineNumber: row.line_number,
      skuId: row.sku_id,
      skuCode: row.sku_code,
      productCode: row.product_code,
      productTitle: row.product_title_en,
      colorName: row.color_name,
      colorNameEn: row.color_name_en || row.color_name,
      quantity: row.quantity,
      unitPriceCents: row.reference_unit_price_cents,
      lineTotalCents: Number(row.line_reference_cents),
    }));
    totalCents = rawLines.reduce((sum, line) => sum + line.lineTotalCents, 0);
  }

  // Resolve customs facts per SKU: SKU override → product default → empty.
  // Snapshotting the resolved values keeps issued documents reproducible even
  // if packaging/customs defaults change later.
  const skuIds = [...new Set(rawLines.map(line => line.skuId))];
  const customsBySku = new Map<string, Record<string, unknown>>();
  if (skuIds.length > 0) {
    const customsRows = await client.query<CustomsFactRow>(
      `SELECT s.id AS sku_id,
              COALESCE(NULLIF(o.hs_code, ''), d.hs_code, '') AS hs_code,
              COALESCE(NULLIF(o.customs_name_en, ''), d.customs_name_en, '') AS customs_name_en,
              COALESCE(NULLIF(o.customs_name_zh, ''), d.customs_name_zh, '') AS customs_name_zh,
              COALESCE(NULLIF(o.customs_material, ''), d.customs_material, '') AS customs_material,
              COALESCE(NULLIF(o.customs_origin_country, ''), d.customs_origin_country, '') AS customs_origin_country,
              COALESCE(NULLIF(o.customs_unit, ''), d.customs_unit, '') AS customs_unit,
              COALESCE(NULLIF(o.customs_usage, ''), d.customs_usage, '') AS customs_usage,
              COALESCE(o.declaration_elements, d.declaration_elements, '{}'::jsonb) AS declaration_elements
         FROM product_skus s
         JOIN products p ON p.id = s.product_id
         LEFT JOIN product_packaging_defaults d ON d.product_id = p.id
         LEFT JOIN sku_packaging_overrides o ON o.sku_id = s.id
        WHERE s.id = ANY($1::uuid[])`,
      [skuIds]
    );
    for (const row of customsRows.rows) {
      customsBySku.set(row.sku_id, {
        hsCode: row.hs_code,
        nameEn: row.customs_name_en,
        nameZh: row.customs_name_zh,
        material: row.customs_material,
        originCountry: row.customs_origin_country ?? '',
        unit: row.customs_unit,
        usage: row.customs_usage,
        declarationElements: row.declaration_elements ?? {},
      });
    }
  }
  const lines = rawLines.map(line => ({
    lineNumber: line.lineNumber,
    skuId: line.skuId,
    skuCode: line.skuCode,
    productCode: line.productCode,
    productTitle: line.productTitle,
    colorName: line.colorName,
    colorNameEn: line.colorNameEn,
    quantity: line.quantity,
    unitPriceCents: line.unitPriceCents,
    lineTotalCents: line.lineTotalCents,
    customs: customsBySku.get(line.skuId) ?? {
      hsCode: '',
      nameEn: '',
      nameZh: '',
      material: '',
      originCountry: '',
      unit: '',
      usage: '',
      declarationElements: {},
    },
  }));
  const packing = await packingState(client, order.id);
  const defaults = await getBusinessDefaults(client as unknown as DbPool);
  const logistics = await getLogistics(client as unknown as DbPool, order.id);
  return {
    docType,
    version,
    documentNo,
    orderId: order.id,
    orderNo: order.order_no,
    orderStatus: order.status,
    company: {
      id: order.company_id,
      code: order.company_code,
      name: order.company_name,
      country: destinationCountry,
      customerUsername: order.submitted_by_username,
    },
    destinationCountry,
    shippingMethod,
    currency: 'USD',
    lines,
    totalCents,
    totalQuantity: lines.reduce((sum, line) => sum + line.quantity, 0),
    packing: { cartons: packing.packing.cartons },
    logistics: logistics.logistics,
    businessDefaults: defaults.values,
    customs: { destinationCountry, shippingMethod, originCountry: '' },
    templateVersionId,
    template: template
      ? { versionId: template.versionId, bodyFormat: template.bodyFormat, bodyTemplate: template.bodyTemplate }
      : null,
    generatedAt: new Date().toISOString(),
  };
}

export async function generateDocument(
  pool: DbPool,
  auth: AuthContext,
  orderId: string,
  input: { docType?: unknown; templateVersionId?: unknown; idempotencyKey?: unknown },
  req: Request,
  mediaRoot: string
): Promise<{ document: DocumentDto }> {
  const docType = oneOf(input.docType, DOC_TYPES, 'docType');
  const templateVersionId = optionalUuid(input.templateVersionId, 'templateVersionId');
  const idemKey = requireIdempotencyKey(input.idempotencyKey);
  const meta = metaOf(req);
  return withTransaction(pool, async client => {
    const order = await lockOrderForFulfillment(client, auth, orderId, { write: true });
    const claim = await claimIdempotency(client, 'fulfillment.document.generate', auth, idemKey, { orderId, docType, templateVersionId });
    if (claim.replayed) return claim.result as { document: DocumentDto };
    if (order.soft_deleted_at || order.archived_at) {
      throw new HttpError(409, 'order_not_documentable', 'Deleted or archived orders cannot generate documents.');
    }
    let template: { versionId: string; bodyFormat: string; bodyTemplate: string } | null = null;
    if (templateVersionId) {
      const tv = await client.query<{ id: string; status: string; body_format: string; body_template: string; template_id: string }>(
        `SELECT v.id, v.status, v.body_format, v.body_template, v.template_id
           FROM document_template_versions v JOIN document_templates t ON t.id = v.template_id
          WHERE v.id = $1 AND t.doc_type = $2`,
        [templateVersionId, docType]
      );
      if (!tv.rows[0] || tv.rows[0].status !== 'PUBLISHED') {
        throw new HttpError(400, 'invalid_template_version', 'A published template version of the matching docType is required.');
      }
      const templateCheck = validateTemplateBody(tv.rows[0].body_template);
      if (!templateCheck.valid) {
        throw new HttpError(400, 'invalid_template_body', templateCheck.message);
      }
      template = {
        versionId: tv.rows[0].id,
        bodyFormat: tv.rows[0].body_format,
        bodyTemplate: tv.rows[0].body_template,
      };
    }
    const max = await client.query<{ v: number }>(
      'SELECT COALESCE(MAX(version), 0)::int AS v FROM order_documents WHERE order_id = $1 AND doc_type = $2',
      [orderId, docType]
    );
    const version = Number(max.rows[0]?.v ?? 0) + 1;
    const documentId = randomUUID();
    const documentNo = `${order.order_no}-${docType}-v${version}`;
    let snapshot: Record<string, unknown>;
    try {
      snapshot = await buildDocumentSnapshot(client, order, docType, version, documentNo, templateVersionId, template);
    } catch (error) {
      mapPgError(error);
    }
    const digest = createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
    // V1 documents are stored as a real PDF binary; the HTML export of the
    // same snapshot remains available on demand (`?format=html`).
    const pdf = renderDocumentPdf(snapshot, {
      documentNo,
      version,
      docType,
      status: 'DRAFT',
      issuedByLabel: null,
      issuedAt: null,
      publishedToCustomer: false,
      publishedAt: null,
      supersedesDocumentId: null,
      snapshotDigest: digest,
    });
    const file = await writeStoredDocumentFile(mediaRoot, documentId, 'pdf', pdf);
    await client.query(
      `INSERT INTO order_documents
        (id, order_id, company_id, doc_type, version, status, document_no, template_version_id,
         snapshot, snapshot_digest, storage_key, storage_mime_type, storage_byte_size, checksum,
         created_by_user_id, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, 'DRAFT', $6, $7, $8::jsonb, $9, $10, $11, $12, $13, $14, now(), now())`,
      [
        documentId,
        orderId,
        order.company_id,
        docType,
        version,
        documentNo,
        templateVersionId,
        JSON.stringify(snapshot),
        digest,
        file.storageKey,
        file.mimeType,
        file.byteSize,
        file.checksum,
        auth.user.id,
      ]
    );
    await client.query(
      `INSERT INTO order_fulfillment_events
        (id, order_id, company_id, event_type, details, actor_type, actor_id, actor_label, created_at)
       VALUES ($1, $2, $3, 'DOCUMENT_GENERATED', $4::jsonb, 'internal', $5, $6, now())`,
      [randomUUID(), orderId, order.company_id, JSON.stringify({ documentId, docType, version, format: 'pdf' }), auth.user.id, auth.user.username]
    );
    await auditFulfillment(client, auth, meta, 'DOCUMENT_GENERATED', 'order_document', documentId, {
      details: { orderId, docType, version, documentNo, format: 'pdf', templateVersionId },
    });
    const row = await client.query<DocumentRow>(`SELECT ${DOCUMENT_COLUMNS} FROM order_documents WHERE id = $1`, [documentId]);
    const result = { document: documentDto(row.rows[0]) };
    await finishIdempotency(client, 'fulfillment.document.generate', auth, idemKey, 'order_document', documentId, result);
    return result;
  }).catch(error => mapPgError(error));
}

const PATCHABLE_SNAPSHOT_KEYS = new Set(['note', 'terms', 'consignee', 'buyerReference']);

function parseDraftConsignee(value: unknown, existing: unknown): Record<string, string> {
  if (value === null) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new HttpError(400, 'invalid_request', 'consignee must be an object.');
  }
  const raw = value as Record<string, unknown>;
  const allowed = new Set(['name', 'address', 'contact', 'phone', 'email']);
  const merged: Record<string, string> = {};
  const current = existing && typeof existing === 'object' && !Array.isArray(existing) ? (existing as Record<string, unknown>) : {};
  for (const key of allowed) {
    if (typeof current[key] === 'string') merged[key] = current[key] as string;
  }
  const limits: Record<string, number> = { name: 160, address: 500, contact: 120, phone: 60, email: 160 };
  for (const [key, rawValue] of Object.entries(raw)) {
    if (!allowed.has(key)) {
      throw new HttpError(400, 'document_field_not_editable', `consignee.${key} cannot be edited on a document draft.`);
    }
    if (rawValue === null || rawValue === '') {
      delete merged[key];
      continue;
    }
    if (typeof rawValue !== 'string') {
      throw new HttpError(400, 'invalid_request', `consignee.${key} must be text.`);
    }
    const text = rawValue.trim();
    if (text.length > limits[key]) throw new HttpError(400, 'invalid_request', `consignee.${key} is too long.`);
    if (text) merged[key] = text;
    else delete merged[key];
  }
  return merged;
}

/**
 * Draft metadata edit. Only business-presentation fields may change
 * (`note`, `terms`, `consignee`, `buyerReference`); the approved order lines,
 * prices, totals, customs snapshot and template body are immutable so CI
 * amounts and template-injection guarantees cannot be bypassed via PATCH.
 */
export async function patchDocument(
  pool: DbPool,
  auth: AuthContext,
  documentId: string,
  input: { snapshot?: unknown; note?: unknown; idempotencyKey?: unknown } & Record<string, unknown>,
  req: Request,
  mediaRoot: string
): Promise<{ document: DocumentDto }> {
  requireUuid(documentId);
  const meta = metaOf(req);
  return withTransaction(pool, async client => {
    const found = await client.query<DocumentRow>(`SELECT ${DOCUMENT_COLUMNS} FROM order_documents WHERE id = $1 FOR UPDATE`, [documentId]);
    const doc = found.rows[0];
    if (!doc) throw new HttpError(404, 'document_not_found', 'Document not found.');
    await lockOrderForFulfillment(client, auth, doc.order_id, { write: true });
    if (doc.status !== 'DRAFT') {
      throw new HttpError(409, 'document_not_editable', 'Only draft documents can be edited; supersede an issued document instead.');
    }
    const allowedTop = new Set(['snapshot', 'note', 'terms', 'consignee', 'buyerReference', 'idempotencyKey']);
    for (const key of Object.keys(input ?? {})) {
      if (!allowedTop.has(key)) {
        throw new HttpError(400, 'document_field_not_editable', `Field "${key}" cannot be edited on a document draft.`);
      }
    }
    const updates: Record<string, unknown> = {};
    const applyField = (key: string, value: unknown): void => {
      if (key === 'note') {
        updates.note = value === null ? '' : optionalText(value, 'note', 1000) ?? '';
      } else if (key === 'terms') {
        if (value === null) updates.terms = '';
        else updates.terms = optionalText(value, 'terms', 2000) ?? '';
      } else if (key === 'buyerReference') {
        if (value === null) updates.buyerReference = '';
        else updates.buyerReference = optionalText(value, 'buyerReference', 120) ?? '';
      } else if (key === 'consignee') {
        updates.consignee = parseDraftConsignee(value, (doc.snapshot as Record<string, unknown>).consignee);
      } else {
        throw new HttpError(400, 'document_field_not_editable', `Field "${key}" cannot be edited on a document draft.`);
      }
    };
    if (input.note !== undefined) applyField('note', input.note);
    if (input.terms !== undefined) applyField('terms', input.terms);
    if (input.buyerReference !== undefined) applyField('buyerReference', input.buyerReference);
    if (input.consignee !== undefined) applyField('consignee', input.consignee);
    if (input.snapshot !== undefined) {
      if (!input.snapshot || typeof input.snapshot !== 'object' || Array.isArray(input.snapshot)) {
        throw new HttpError(400, 'invalid_request', 'snapshot must be an object.');
      }
      for (const [key, value] of Object.entries(input.snapshot as Record<string, unknown>)) {
        if (!PATCHABLE_SNAPSHOT_KEYS.has(key)) {
          throw new HttpError(
            400,
            'document_field_not_editable',
            `snapshot.${key} is immutable; only note, terms, consignee and buyerReference can be edited.`
          );
        }
        applyField(key, value);
      }
    }
    if (Object.keys(updates).length === 0) {
      throw new HttpError(400, 'invalid_request', 'Provide snapshot, note, terms, consignee or buyerReference to update the draft.');
    }
    const snapshot: Record<string, unknown> = { ...doc.snapshot, ...updates };
    const digest = createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
    await client.query(
      'UPDATE order_documents SET snapshot = $2::jsonb, snapshot_digest = $3, updated_at = now() WHERE id = $1',
      [documentId, JSON.stringify(snapshot), digest]
    );
    const updated = await client.query<DocumentRow>(`SELECT ${DOCUMENT_COLUMNS} FROM order_documents WHERE id = $1`, [documentId]);
    const row = { ...updated.rows[0], snapshot_digest: digest };
    const file = await renderAndWriteDocumentFile(mediaRoot, documentId, snapshot, row);
    await client.query(
      `UPDATE order_documents
          SET storage_key = $2, storage_mime_type = $3, storage_byte_size = $4, checksum = $5, updated_at = now()
        WHERE id = $1`,
      [documentId, file.storageKey, file.mimeType, file.byteSize, file.checksum]
    );
    await auditFulfillment(client, auth, meta, 'DOCUMENT_UPDATED', 'order_document', documentId, {
      details: { orderId: doc.order_id, fields: Object.keys(updates).sort() },
    });
    const finalRow = await client.query<DocumentRow>(`SELECT ${DOCUMENT_COLUMNS} FROM order_documents WHERE id = $1`, [documentId]);
    return { document: documentDto(finalRow.rows[0]) };
  });
}

async function loadDocumentForInternal(
  client: PoolClient,
  auth: AuthContext,
  documentId: string,
  lock = false
): Promise<DocumentRow & { company_id: string }> {
  const result = await client.query<DocumentRow & { company_id: string }>(
    `SELECT ${DOCUMENT_COLUMNS}, company_id FROM order_documents WHERE id = $1${lock ? ' FOR UPDATE' : ''}`,
    [documentId]
  );
  const doc = result.rows[0];
  if (!doc) throw new HttpError(404, 'document_not_found', 'Document not found.');
  await loadOrderScopeRow(client as unknown as DbPool, auth, doc.order_id);
  return doc;
}

async function refreshStoredDocument(
  client: PoolClient,
  mediaRoot: string,
  documentId: string,
  row: DocumentRow
): Promise<void> {
  const file = await renderAndWriteDocumentFile(mediaRoot, documentId, row.snapshot, row);
  await client.query(
    `UPDATE order_documents
        SET storage_key = $2, storage_mime_type = $3, storage_byte_size = $4, checksum = $5, updated_at = now()
      WHERE id = $1`,
    [documentId, file.storageKey, file.mimeType, file.byteSize, file.checksum]
  );
}

export async function issueDocument(
  pool: DbPool,
  auth: AuthContext,
  documentId: string,
  input: { idempotencyKey?: unknown },
  req: Request,
  mediaRoot: string
): Promise<{ document: DocumentDto }> {
  requireUuid(documentId);
  const idemKey = requireIdempotencyKey(input.idempotencyKey);
  const meta = metaOf(req);
  return withTransaction(pool, async client => {
    const claim = await claimIdempotency(client, 'fulfillment.document.issue', auth, idemKey, { documentId });
    if (claim.replayed) return claim.result as { document: DocumentDto };
    const doc = await loadDocumentForInternal(client, auth, documentId, true);
    if (doc.status !== 'DRAFT') {
      throw new HttpError(409, 'document_not_editable', 'Only a draft document can be issued.');
    }
    const now = new Date();
    await client.query(
      `UPDATE order_documents
          SET status = 'ISSUED', issued_by_user_id = $2, issued_by_label = $3, issued_at = $4, updated_at = now()
        WHERE id = $1 AND status = 'DRAFT'`,
      [documentId, auth.user.id, auth.user.username, now]
    );
    // Refresh the stored PDF/HTML so the printed artefact carries the ISSUED
    // status, issuer and issue time while the snapshot stays immutable.
    const updated = await client.query<DocumentRow>(`SELECT ${DOCUMENT_COLUMNS} FROM order_documents WHERE id = $1`, [documentId]);
    await refreshStoredDocument(client, mediaRoot, documentId, updated.rows[0]);
    await client.query(
      `INSERT INTO order_fulfillment_events
        (id, order_id, company_id, event_type, details, actor_type, actor_id, actor_label, created_at)
       VALUES ($1, $2, $3, 'DOCUMENT_ISSUED', $4::jsonb, 'internal', $5, $6, now())`,
      [randomUUID(), doc.order_id, doc.company_id, JSON.stringify({ documentId, docType: doc.doc_type, version: doc.version, format: documentFormatFromKey(doc.storage_key) }), auth.user.id, auth.user.username]
    );
    await auditFulfillment(client, auth, meta, 'DOCUMENT_ISSUED', 'order_document', documentId, {
      details: { orderId: doc.order_id, docType: doc.doc_type, version: doc.version, documentNo: doc.document_no, format: documentFormatFromKey(doc.storage_key) },
    });
    const row = await client.query<DocumentRow>(`SELECT ${DOCUMENT_COLUMNS} FROM order_documents WHERE id = $1`, [documentId]);
    const result = { document: documentDto(row.rows[0]) };
    await finishIdempotency(client, 'fulfillment.document.issue', auth, idemKey, 'order_document', documentId, result);
    return result;
  });
}

export async function publishDocument(
  pool: DbPool,
  auth: AuthContext,
  documentId: string,
  input: { idempotencyKey?: unknown },
  req: Request,
  mediaRoot: string
): Promise<{ document: DocumentDto }> {
  requireUuid(documentId);
  const idemKey = requireIdempotencyKey(input.idempotencyKey);
  const meta = metaOf(req);
  return withTransaction(pool, async client => {
    const claim = await claimIdempotency(client, 'fulfillment.document.publish', auth, idemKey, { documentId });
    if (claim.replayed) return claim.result as { document: DocumentDto };
    const doc = await loadDocumentForInternal(client, auth, documentId, true);
    if (doc.status !== 'ISSUED') {
      throw new HttpError(409, 'document_not_issued', 'Only an issued document can be published to the customer.');
    }
    if (doc.published_to_customer) {
      const existing = await client.query<DocumentRow>(`SELECT ${DOCUMENT_COLUMNS} FROM order_documents WHERE id = $1`, [documentId]);
      return { document: documentDto(existing.rows[0]) };
    }
    const now = new Date();
    await client.query(
      `UPDATE order_documents
          SET published_to_customer = true, published_at = $2, published_by_user_id = $3, updated_at = now()
        WHERE id = $1`,
      [documentId, now, auth.user.id]
    );
    const updated = await client.query<DocumentRow>(`SELECT ${DOCUMENT_COLUMNS} FROM order_documents WHERE id = $1`, [documentId]);
    await refreshStoredDocument(client, mediaRoot, documentId, updated.rows[0]);
    await client.query(
      `INSERT INTO order_fulfillment_events
        (id, order_id, company_id, event_type, details, actor_type, actor_id, actor_label, created_at)
       VALUES ($1, $2, $3, 'DOCUMENT_PUBLISHED', $4::jsonb, 'internal', $5, $6, now())`,
      [randomUUID(), doc.order_id, doc.company_id, JSON.stringify({ documentId, docType: doc.doc_type, version: doc.version }), auth.user.id, auth.user.username]
    );
    await auditFulfillment(client, auth, meta, 'DOCUMENT_PUBLISHED', 'order_document', documentId, {
      details: { orderId: doc.order_id, docType: doc.doc_type, version: doc.version },
    });
    const row = await client.query<DocumentRow>(`SELECT ${DOCUMENT_COLUMNS} FROM order_documents WHERE id = $1`, [documentId]);
    const result = { document: documentDto(row.rows[0]) };
    await finishIdempotency(client, 'fulfillment.document.publish', auth, idemKey, 'order_document', documentId, result);
    return result;
  });
}

export async function supersedeDocument(
  pool: DbPool,
  auth: AuthContext,
  documentId: string,
  input: { idempotencyKey?: unknown; note?: unknown },
  req: Request,
  mediaRoot: string
): Promise<{ document: DocumentDto }> {
  requireUuid(documentId);
  const idemKey = requireIdempotencyKey(input.idempotencyKey);
  const note = optionalText(input.note, 'note', 1000);
  const meta = metaOf(req);
  return withTransaction(pool, async client => {
    const claim = await claimIdempotency(client, 'fulfillment.document.supersede', auth, idemKey, { documentId, note });
    if (claim.replayed) return claim.result as { document: DocumentDto };
    const doc = await loadDocumentForInternal(client, auth, documentId, true);
    if (!['ISSUED', 'SUPERSEDED'].includes(doc.status)) {
      throw new HttpError(409, 'document_not_issued', 'Only an issued document can be superseded.');
    }
    if (doc.status === 'ISSUED') {
      await client.query("UPDATE order_documents SET status = 'SUPERSEDED', updated_at = now() WHERE id = $1", [documentId]);
      // Refresh the old version's stored artefact so downloading it shows the
      // SUPERSEDED status; legacy HTML rows are left untouched (on-demand
      // re-render still reflects the current status).
      if (documentFormatFromKey(doc.storage_key) === 'pdf') {
        const oldRow = await client.query<DocumentRow>(`SELECT ${DOCUMENT_COLUMNS} FROM order_documents WHERE id = $1`, [documentId]);
        await refreshStoredDocument(client, mediaRoot, documentId, oldRow.rows[0]);
      }
    }
    const max = await client.query<{ v: number }>(
      'SELECT COALESCE(MAX(version), 0)::int AS v FROM order_documents WHERE order_id = $1 AND doc_type = $2',
      [doc.order_id, doc.doc_type]
    );
    const version = Number(max.rows[0]?.v ?? 0) + 1;
    const newId = randomUUID();
    const documentNo = `${(doc.snapshot.orderNo as string) ?? ''}-${doc.doc_type}-v${version}`;
    const snapshot = {
      ...doc.snapshot,
      version,
      documentNo,
      supersedesDocumentId: documentId,
      generatedAt: new Date().toISOString(),
      ...(note ? { note } : {}),
    };
    const digest = createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
    // A superseding version is always a V1 PDF document, even when the old
    // version was a legacy HTML row.
    const pdf = renderDocumentPdf(snapshot, {
      documentNo,
      version,
      docType: doc.doc_type,
      status: 'DRAFT',
      issuedByLabel: null,
      issuedAt: null,
      publishedToCustomer: false,
      publishedAt: null,
      supersedesDocumentId: documentId,
      snapshotDigest: digest,
    });
    const file = await writeStoredDocumentFile(mediaRoot, newId, 'pdf', pdf);
    const company = await client.query<{ company_id: string }>('SELECT company_id FROM orders WHERE id = $1', [doc.order_id]);
    await client.query(
      `INSERT INTO order_documents
        (id, order_id, company_id, doc_type, version, status, document_no, template_version_id,
         snapshot, snapshot_digest, storage_key, storage_mime_type, storage_byte_size, checksum,
         supersedes_document_id, created_by_user_id, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, 'DRAFT', $6, $7, $8::jsonb, $9, $10, $11, $12, $13, $14, $15, now(), now())`,
      [
        newId,
        doc.order_id,
        company.rows[0]?.company_id,
        doc.doc_type,
        version,
        documentNo,
        doc.template_version_id,
        JSON.stringify(snapshot),
        digest,
        file.storageKey,
        file.mimeType,
        file.byteSize,
        file.checksum,
        documentId,
        auth.user.id,
      ]
    );
    await client.query(
      `INSERT INTO order_fulfillment_events
        (id, order_id, company_id, event_type, details, actor_type, actor_id, actor_label, created_at)
       VALUES ($1, $2, $3, 'DOCUMENT_SUPERSEDED', $4::jsonb, 'internal', $5, $6, now())`,
      [randomUUID(), doc.order_id, company.rows[0]?.company_id, JSON.stringify({ previousDocumentId: documentId, documentId: newId, version }), auth.user.id, auth.user.username]
    );
    await auditFulfillment(client, auth, meta, 'DOCUMENT_SUPERSEDED', 'order_document', newId, {
      details: { orderId: doc.order_id, previousDocumentId: documentId, docType: doc.doc_type, version },
    });
    const row = await client.query<DocumentRow>(`SELECT ${DOCUMENT_COLUMNS} FROM order_documents WHERE id = $1`, [newId]);
    const result = { document: documentDto(row.rows[0]) };
    await finishIdempotency(client, 'fulfillment.document.supersede', auth, idemKey, 'order_document', newId, result);
    return result;
  });
}

export async function downloadDocumentForInternal(
  pool: DbPool,
  auth: AuthContext,
  documentId: string,
  mediaRoot: string,
  meta: ServiceMeta,
  format: DocumentDownloadFormat = 'native'
): Promise<{ buffer: Buffer; mimeType: string; fileName: string }> {
  requireUuid(documentId);
  const result = await pool.query<DocumentRow & { company_id: string }>(
    `SELECT ${DOCUMENT_COLUMNS}, company_id FROM order_documents WHERE id = $1`,
    [documentId]
  );
  const doc = result.rows[0];
  if (!doc) throw new HttpError(404, 'document_not_found', 'Document not found.');
  await loadOrderScopeRow(pool, auth, doc.order_id);
  if (doc.status === 'DRAFT' || doc.status === 'CANCELLED') {
    throw new HttpError(409, 'document_not_issued', 'Draft documents cannot be downloaded as issued files.');
  }
  const file = await buildDocumentDownload(mediaRoot, doc, format);
  await auditFulfillment(pool, auth, meta, 'DOCUMENT_DOWNLOADED', 'order_document', documentId, {
    details: { orderId: doc.order_id, docType: doc.doc_type, version: doc.version, format: file.format },
  });
  return { buffer: file.buffer, mimeType: file.mimeType, fileName: file.fileName };
}

export async function listCustomerDocuments(pool: DbPool, auth: AuthContext, orderId: string) {
  const order = await loadCustomerOrder(pool, auth, orderId);
  if (order.status === 'CANCELLED' && order.archived_at) throw new HttpError(404, 'order_not_found', 'Order not found.');
  const rows = await pool.query<{
    id: string;
    doc_type: string;
    version: number;
    document_no: string;
    issued_at: Date | null;
    published_at: Date | null;
    snapshot_digest: string;
    status: string;
    storage_key: string | null;
    storage_mime_type: string | null;
    storage_byte_size: number | null;
  }>(
    `SELECT id, doc_type, version, document_no, issued_at, published_at, snapshot_digest, status,
            storage_key, storage_mime_type, storage_byte_size
       FROM order_documents
      WHERE order_id = $1 AND company_id = $2 AND published_to_customer = true
        AND status IN ('ISSUED', 'SUPERSEDED')
      ORDER BY doc_type, version DESC`,
    [orderId, auth.user.companyId]
  );
  return {
    documents: rows.rows.map(row => {
      const format = documentFormatFromKey(row.storage_key);
      return {
        id: row.id,
        docType: row.doc_type,
        version: row.version,
        documentNo: row.document_no,
        status: row.status,
        issuedAt: iso(row.issued_at),
        publishedAt: iso(row.published_at),
        snapshotDigest: row.snapshot_digest,
        mimeType: row.storage_mime_type ?? (format === 'pdf' ? 'application/pdf' : 'text/html'),
        byteSize: row.storage_byte_size,
        fileName: `${row.document_no}.${format}`,
      };
    }),
  };
}

export async function downloadCustomerDocument(
  pool: DbPool,
  auth: AuthContext,
  documentId: string,
  mediaRoot: string,
  meta: ServiceMeta,
  format: DocumentDownloadFormat = 'native'
): Promise<{ buffer: Buffer; mimeType: string; fileName: string }> {
  requireUuid(documentId);
  if (auth.user.type !== 'customer' || !auth.user.companyId) {
    throw new HttpError(403, 'forbidden', 'A customer session is required.');
  }
  const result = await pool.query<DocumentRow & { company_id: string }>(
    `SELECT ${DOCUMENT_COLUMNS}, company_id FROM order_documents WHERE id = $1`,
    [documentId]
  );
  const doc = result.rows[0];
  if (
    !doc ||
    doc.company_id !== auth.user.companyId ||
    !doc.published_to_customer ||
    !['ISSUED', 'SUPERSEDED'].includes(doc.status)
  ) {
    // Never reveal whether a draft/unpublished document exists for another company.
    throw new HttpError(404, 'document_not_found', 'Document not found.');
  }
  const file = await buildDocumentDownload(mediaRoot, doc, format);
  await auditFulfillment(pool, auth, meta, 'CUSTOMER_DOCUMENT_DOWNLOADED', 'order_document', documentId, {
    details: { orderId: doc.order_id, docType: doc.doc_type, version: doc.version, format: file.format },
  });
  return { buffer: file.buffer, mimeType: file.mimeType, fileName: file.fileName };
}

/**
 * Print-only customs declaration sheet for an order (P26): regenerated from
 * the current order/final lines, resolved customs facts and packing facts — no
 * `order_documents` version is created or mutated. Audited download.
 */
export async function downloadCustomsPrint(
  pool: DbPool,
  auth: AuthContext,
  orderId: string,
  meta: ServiceMeta
): Promise<{ buffer: Buffer; mimeType: string; fileName: string }> {
  requireUuid(orderId, 'orderId');
  const snapshot = await withTransaction(pool, async client => {
    const order = await lockOrderForFulfillment(client, auth, orderId);
    if (order.soft_deleted_at || order.archived_at) {
      throw new HttpError(404, 'order_not_found', 'Order not found.');
    }
    return buildDocumentSnapshot(client, order, 'CUSTOMS', 1, `${order.order_no}-CUSTOMS`, null, null);
  });
  const digest = createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
  const buffer = renderCustomsPrintPdf(snapshot, { snapshotDigest: digest, renderDate: new Date() });
  await auditFulfillment(pool, auth, meta, 'CUSTOMS_PRINT_DOWNLOADED', 'order', orderId, {
    details: { orderNo: snapshot.orderNo as string, snapshotDigest: digest },
  });
  return { buffer, mimeType: 'application/pdf', fileName: `${String(snapshot.orderNo ?? orderId)}-CUSTOMS.pdf` };
}

// ===========================================================================
// P27 — logistics, delivery confirmation and customer timeline
// ===========================================================================

export interface LogisticsDto {
  transportMode: string;
  carrier: string;
  forwarder: string;
  trackingNo: string;
  trackingUrl: string | null;
  etaDate: string | null;
  status: string;
  version: number;
  promisedShipDate: string | null;
  updatedByLabel: string | null;
  updatedAt: string | null;
}

interface LogisticsRow {
  order_id: string;
  transport_mode: string;
  carrier: string;
  forwarder: string;
  tracking_no: string;
  tracking_url: string | null;
  eta_date: string | null;
  status: string;
  version: string;
  updated_by_label: string | null;
  updated_at: Date;
}

function logisticsDto(row: LogisticsRow, promisedShipDate: string | null): LogisticsDto {
  return {
    transportMode: row.transport_mode,
    carrier: row.carrier,
    forwarder: row.forwarder,
    trackingNo: row.tracking_no,
    trackingUrl: row.tracking_url,
    etaDate: dateOnly(row.eta_date),
    status: row.status,
    version: Number(row.version),
    promisedShipDate,
    updatedByLabel: row.updated_by_label,
    updatedAt: iso(row.updated_at),
  };
}

export async function getLogistics(
  pool: DbPool,
  orderId: string
): Promise<{ logistics: LogisticsDto | null; history: Array<Record<string, unknown>> }> {
  const [current, history, order] = await Promise.all([
    pool.query<LogisticsRow & { promised_ship_date: string | null }>(
      `SELECT l.*, to_char(o.promised_ship_date, 'YYYY-MM-DD') AS promised_ship_date
         FROM order_logistics l JOIN orders o ON o.id = l.order_id WHERE l.order_id = $1`,
      [orderId]
    ),
    pool.query<{
      version: number;
      changed_fields: string[];
      before_data: Record<string, unknown>;
      after_data: Record<string, unknown>;
      actor_label: string;
      created_at: Date;
    }>(
      `SELECT version, changed_fields, before_data, after_data, actor_label, created_at
         FROM order_logistics_history WHERE order_id = $1 ORDER BY version DESC`,
      [orderId]
    ),
    pool.query<{ promised_ship_date: string | null }>(
      "SELECT to_char(promised_ship_date, 'YYYY-MM-DD') AS promised_ship_date FROM orders WHERE id = $1",
      [orderId]
    ),
  ]);
  const row = current.rows[0];
  return {
    logistics: row ? logisticsDto(row, row.promised_ship_date) : null,
    history: history.rows.map(item => ({
      version: item.version,
      changedFields: item.changed_fields,
      beforeData: item.before_data,
      afterData: item.after_data,
      actorLabel: item.actor_label,
      createdAt: iso(item.created_at),
    })),
  };
}

export async function getOrderLogisticsForAuth(pool: DbPool, auth: AuthContext, orderId: string) {
  await loadOrderScopeRow(pool, auth, orderId);
  return getLogistics(pool, orderId);
}

export async function getCustomerLogistics(pool: DbPool, auth: AuthContext, orderId: string) {
  const order = await loadCustomerOrder(pool, auth, orderId);
  const data = await getLogistics(pool, orderId);
  return {
    logistics: data.logistics
      ? {
          transportMode: data.logistics.transportMode,
          carrier: data.logistics.carrier,
          forwarder: data.logistics.forwarder,
          trackingNo: data.logistics.trackingNo,
          trackingUrl: data.logistics.trackingUrl,
          etaDate: data.logistics.etaDate,
          status: data.logistics.status,
          promisedShipDate: data.logistics.promisedShipDate,
        }
      : null,
    history: data.history,
    orderNo: order.order_no,
  };
}

export interface PatchLogisticsInput {
  transportMode?: unknown;
  carrier?: unknown;
  forwarder?: unknown;
  trackingNo?: unknown;
  trackingUrl?: unknown;
  etaDate?: unknown;
  status?: unknown;
  promisedShipDate?: unknown;
  note?: unknown;
  idempotencyKey?: unknown;
}

export async function patchLogistics(
  pool: DbPool,
  auth: AuthContext,
  orderId: string,
  input: PatchLogisticsInput,
  req: Request
): Promise<{ logistics: LogisticsDto | null; history: Array<Record<string, unknown>> }> {
  const transportMode = oneOf(input.transportMode, SHIPPING_METHODS, 'transportMode');
  const carrier = optionalText(input.carrier, 'carrier', 120) ?? '';
  const forwarder = optionalText(input.forwarder, 'forwarder', 120) ?? '';
  const trackingNo = optionalText(input.trackingNo, 'trackingNo', 120) ?? '';
  const trackingUrlRaw = optionalText(input.trackingUrl, 'trackingUrl', 500);
  if (trackingUrlRaw && !/^https?:\/\//.test(trackingUrlRaw)) {
    throw new HttpError(400, 'invalid_request', 'trackingUrl must start with http:// or https://.');
  }
  const etaDate = optionalDate(input.etaDate, 'etaDate');
  const status = oneOf(input.status ?? 'PENDING', ['PENDING', 'IN_TRANSIT', 'DELIVERED', 'EXCEPTION'] as const, 'status');
  const promisedShipDate = optionalDate(input.promisedShipDate, 'promisedShipDate');
  const note = optionalText(input.note, 'note', 1000) ?? '';
  const idemKey = requireIdempotencyKey(input.idempotencyKey, false);
  const meta = metaOf(req);

  return withTransaction(pool, async client => {
    const order = await lockOrderForFulfillment(client, auth, orderId, { write: true });
    const claim = await claimIdempotency(client, 'fulfillment.logistics.update', auth, idemKey, {
      orderId,
      transportMode,
      carrier,
      forwarder,
      trackingNo,
      trackingUrlRaw,
      etaDate,
      status,
      promisedShipDate,
      note,
    });
    if (claim.replayed) return claim.result as { logistics: LogisticsDto | null; history: Array<Record<string, unknown>> };
    const current = await client.query<LogisticsRow>(
      'SELECT * FROM order_logistics WHERE order_id = $1 FOR UPDATE',
      [orderId]
    );
    const before = current.rows[0];
    const beforeData: Record<string, unknown> = before
      ? {
          transportMode: before.transport_mode,
          carrier: before.carrier,
          forwarder: before.forwarder,
          trackingNo: before.tracking_no,
          trackingUrl: before.tracking_url,
          etaDate: dateOnly(before.eta_date),
          status: before.status,
          promisedShipDate: order.promised_ship_date,
        }
      : {};
    const afterData: Record<string, unknown> = {
      transportMode,
      carrier,
      forwarder,
      trackingNo,
      trackingUrl: trackingUrlRaw,
      etaDate,
      status,
      promisedShipDate: promisedShipDate ?? order.promised_ship_date,
    };
    const changedFields = Object.keys(afterData).filter(key => stableCompare(beforeData[key], afterData[key]));
    const version = before ? Number(before.version) + 1 : 1;
    if (before) {
      await client.query(
        `UPDATE order_logistics
            SET transport_mode = $2, carrier = $3, forwarder = $4, tracking_no = $5,
                tracking_url = $6, eta_date = $7, status = $8, version = $9,
                updated_by_user_id = $10, updated_by_label = $11, updated_at = now()
          WHERE order_id = $1`,
        [orderId, transportMode, carrier, forwarder, trackingNo, trackingUrlRaw, etaDate, status, version, auth.user.id, auth.user.username]
      );
    } else {
      await client.query(
        `INSERT INTO order_logistics
          (order_id, transport_mode, carrier, forwarder, tracking_no, tracking_url, eta_date,
           status, version, updated_by_user_id, updated_by_label, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 1, $9, $10, now(), now())`,
        [orderId, transportMode, carrier, forwarder, trackingNo, trackingUrlRaw, etaDate, status, auth.user.id, auth.user.username]
      );
    }
    await client.query(
      `INSERT INTO order_logistics_history
        (id, order_id, version, changed_fields, before_data, after_data, actor_type, actor_id, actor_label, created_at)
       VALUES ($1, $2, $3, $4::text[], $5::jsonb, $6::jsonb, 'internal', $7, $8, now())`,
      [randomUUID(), orderId, version, changedFields, JSON.stringify(beforeData), JSON.stringify(afterData), auth.user.id, auth.user.username]
    );
    if (promisedShipDate !== null) {
      await client.query(
        'UPDATE orders SET promised_ship_date = $2, updated_at = now() WHERE id = $1',
        [orderId, promisedShipDate]
      );
    }
    await client.query(
      `INSERT INTO order_fulfillment_events
        (id, order_id, company_id, event_type, details, actor_type, actor_id, actor_label, created_at)
       VALUES ($1, $2, $3, 'LOGISTICS_UPDATED', $4::jsonb, 'internal', $5, $6, now())`,
      [randomUUID(), orderId, order.company_id, JSON.stringify({ version, changedFields, note }), auth.user.id, auth.user.username]
    );
    await auditFulfillment(client, auth, meta, 'LOGISTICS_UPDATED', 'order', orderId, {
      reason: note || null,
      details: { version, changedFields },
      beforeData,
      afterData,
    });
    const data = await getLogistics(client as unknown as DbPool, orderId);
    await finishIdempotency(client, 'fulfillment.logistics.update', auth, idemKey, 'order_logistics', orderId, data);
    return data;
  }).catch(error => mapPgError(error));
}

function stableCompare(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) !== JSON.stringify(b ?? null);
}

async function completeOrderDelivery(
  client: PoolClient,
  auth: AuthContext,
  meta: ServiceMeta,
  order: OrderScopeRow,
  evidence: {
    evidenceType: string;
    confirmedByType: 'customer' | 'internal';
    customerUserId?: string | null;
    internalUserId?: string | null;
    note: string;
    fileStorageKey?: string | null;
    fileMimeType?: string | null;
    fileByteSize?: number | null;
    fileSha256?: string | null;
    capturedAt?: Date | null;
  },
  dedupeSeed: string
): Promise<{ id: string; createdAt: Date }> {
  if (order.status !== 'SHIPPED') {
    throw new HttpError(409, 'order_not_shipped', 'The order must be fully shipped before delivery can be confirmed.');
  }
  const evidenceId = randomUUID();
  await client.query(
    `INSERT INTO delivery_evidence
      (id, order_id, company_id, evidence_type, confirmed_by_type, customer_user_id,
       internal_user_id, actor_label, note, file_storage_key, file_mime_type, file_byte_size,
       file_sha256, captured_at, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, now())`,
    [
      evidenceId,
      order.id,
      order.company_id,
      evidence.evidenceType,
      evidence.confirmedByType,
      evidence.customerUserId ?? null,
      evidence.internalUserId ?? null,
      auth.user.username,
      evidence.note,
      evidence.fileStorageKey ?? null,
      evidence.fileMimeType ?? null,
      evidence.fileByteSize ?? null,
      evidence.fileSha256 ?? null,
      evidence.capturedAt ?? null,
    ]
  );
  await client.query(
    `UPDATE orders
        SET status = 'COMPLETED', delivered_at = COALESCE(delivered_at, now()),
            completed_at = COALESCE(completed_at, now()), fulfillment_state = 'COMPLETED',
            updated_at = now()
      WHERE id = $1`,
    [order.id]
  );
  await client.query(
    `UPDATE order_logistics SET status = 'DELIVERED', updated_at = now(), version = version + 1
      WHERE order_id = $1 AND status <> 'DELIVERED'`,
    [order.id]
  );
  await client.query(
    `INSERT INTO order_status_history
      (id, order_id, event_type, from_status, to_status, actor_type, actor_id, actor_label, reason, details)
     VALUES ($1, $2, 'COMPLETED', 'SHIPPED', 'COMPLETED', $3, $4, $5, $6, $7::jsonb)`,
    [
      randomUUID(),
      order.id,
      evidence.confirmedByType,
      auth.user.id,
      auth.user.username,
      evidence.note,
      JSON.stringify({ evidenceId, evidenceType: evidence.evidenceType }),
    ]
  );
  await client.query(
    `INSERT INTO order_fulfillment_events
      (id, order_id, company_id, event_type, from_fulfillment_state, to_fulfillment_state,
       details, actor_type, actor_id, actor_label, created_at)
     VALUES ($1, $2, $3, 'DELIVERY_CONFIRMED', 'DISPATCHED', 'COMPLETED', $4::jsonb, $5, $6, $7, now())`,
    [randomUUID(), order.id, order.company_id, JSON.stringify({ evidenceId, evidenceType: evidence.evidenceType }), evidence.confirmedByType, auth.user.id, auth.user.username]
  );
  await auditFulfillment(client, auth, meta, 'ORDER_DELIVERED', 'order', order.id, {
    details: { evidenceId, evidenceType: evidence.evidenceType, confirmedByType: evidence.confirmedByType, orderNo: order.order_no },
    beforeData: { status: order.status, fulfillmentState: order.fulfillment_state },
    afterData: { status: 'COMPLETED', fulfillmentState: 'COMPLETED' },
  });
  await enqueueFulfillmentOutbox(client, 'ORDER_SIGNED', {
    aggregateType: 'order',
    aggregateId: order.id,
    orderId: order.id,
    companyId: order.company_id,
    dedupeSeed,
    data: { orderNo: order.order_no },
    recipients: { currentSales: true, admins: true },
  });
  return { id: evidenceId, createdAt: new Date() };
}

export interface DeliveryConfirmationInput {
  evidenceType?: unknown;
  voucher?: unknown;
  capturedAt?: unknown;
  note?: unknown;
  idempotencyKey?: unknown;
}

export async function confirmDeliveryInternal(
  pool: DbPool,
  auth: AuthContext,
  orderId: string,
  input: DeliveryConfirmationInput,
  req: Request,
  mediaRoot: string
): Promise<{ order: Record<string, unknown>; confirmation: Record<string, unknown> }> {
  const evidenceType = oneOf(input.evidenceType ?? 'SIGNED_POD', DELIVERY_EVIDENCE_TYPES, 'evidenceType');
  const capturedAt = optionalTimestamp(input.capturedAt, 'capturedAt');
  const note = optionalText(input.note, 'note', 1000) ?? '';
  const idemKey = requireIdempotencyKey(input.idempotencyKey);
  if (!input.voucher) {
    throw new HttpError(400, 'evidence_required', 'Real signed delivery evidence (voucher file) is required.');
  }
  const voucher = await verifyVoucherInput(input.voucher, mediaRoot);
  const meta = metaOf(req);
  return withTransaction(pool, async client => {
    const order = await lockOrderForFulfillment(client, auth, orderId, { write: true });
    const claim = await claimIdempotency(client, 'fulfillment.delivery.confirm', auth, idemKey, {
      orderId,
      evidenceType,
      voucher: { storageKey: voucher.storageKey, sha256: voucher.sha256 },
      capturedAt: capturedAt?.toISOString() ?? null,
      note,
    });
    if (claim.replayed) return claim.result as { order: Record<string, unknown>; confirmation: Record<string, unknown> };
    // Idempotent completion: if the order is already COMPLETED, return the
    // existing evidence rather than inserting a second completion fact.
    if (order.status === 'COMPLETED') {
      const existing = await client.query<{ id: string; evidence_type: string; created_at: Date }>(
        'SELECT id, evidence_type, created_at FROM delivery_evidence WHERE order_id = $1 ORDER BY created_at DESC LIMIT 1',
        [orderId]
      );
      const result = {
        order: { id: orderId, orderNo: order.order_no, status: 'COMPLETED', completedAt: iso(order.completed_at) },
        confirmation: {
          id: existing.rows[0]?.id ?? null,
          evidenceType: existing.rows[0]?.evidence_type ?? evidenceType,
          confirmedAt: iso(existing.rows[0]?.created_at),
        },
      };
      await finishIdempotency(client, 'fulfillment.delivery.confirm', auth, idemKey, 'order', orderId, result);
      return result;
    }
    const evidence = await completeOrderDelivery(
      client,
      auth,
      meta,
      order,
      {
        evidenceType,
        confirmedByType: 'internal',
        internalUserId: auth.user.id,
        note,
        fileStorageKey: voucher.storageKey,
        fileMimeType: voucher.mimeType,
        fileByteSize: voucher.byteSize,
        fileSha256: voucher.sha256,
        capturedAt,
      },
      `order-signed:${orderId}:${idemKey}`
    );
    const result = {
      order: {
        id: orderId,
        orderNo: order.order_no,
        status: 'COMPLETED',
        completedAt: new Date().toISOString(),
        fulfillmentState: 'COMPLETED',
      },
      confirmation: {
        id: evidence.id,
        evidenceType,
        confirmedByType: 'internal',
        fileSha256: voucher.sha256,
        capturedAt: capturedAt?.toISOString() ?? null,
        createdAt: evidence.createdAt.toISOString(),
      },
    };
    await finishIdempotency(client, 'fulfillment.delivery.confirm', auth, idemKey, 'order', orderId, result);
    return result;
  }).catch(error => mapPgError(error));
}

export async function confirmReceiptCustomer(
  pool: DbPool,
  auth: AuthContext,
  orderId: string,
  input: { idempotencyKey?: unknown },
  req: Request
): Promise<{ order: Record<string, unknown>; confirmation: Record<string, unknown> }> {
  const idemKey = requireIdempotencyKey(input.idempotencyKey);
  const meta = metaOf(req);
  return withTransaction(pool, async client => {
    const order = await lockOrderForFulfillmentCustomer(client, auth, orderId);
    const claim = await claimIdempotency(client, 'customer.delivery.confirm', auth, idemKey, { orderId });
    if (claim.replayed) return claim.result as { order: Record<string, unknown>; confirmation: Record<string, unknown> };
    if (order.status === 'COMPLETED') {
      const existing = await client.query<{ id: string; evidence_type: string; created_at: Date }>(
        'SELECT id, evidence_type, created_at FROM delivery_evidence WHERE order_id = $1 ORDER BY created_at DESC LIMIT 1',
        [orderId]
      );
      const result = {
        order: { id: orderId, orderNo: order.order_no, status: 'COMPLETED', completedAt: iso(order.completed_at) },
        confirmation: { id: existing.rows[0]?.id ?? null, evidenceType: existing.rows[0]?.evidence_type ?? 'CUSTOMER_CONFIRMATION', confirmedAt: iso(existing.rows[0]?.created_at) },
      };
      await finishIdempotency(client, 'customer.delivery.confirm', auth, idemKey, 'order', orderId, result);
      return result;
    }
    const evidence = await completeOrderDelivery(
      client,
      auth,
      meta,
      order,
      {
        evidenceType: 'CUSTOMER_CONFIRMATION',
        confirmedByType: 'customer',
        customerUserId: auth.user.id,
        note: 'Customer confirmed receipt.',
      },
      `customer-signed:${orderId}:${idemKey}`
    );
    const result = {
      order: {
        id: orderId,
        orderNo: order.order_no,
        status: 'COMPLETED',
        completedAt: new Date().toISOString(),
        fulfillmentState: 'COMPLETED',
      },
      confirmation: {
        id: evidence.id,
        evidenceType: 'CUSTOMER_CONFIRMATION',
        confirmedByType: 'customer',
        createdAt: evidence.createdAt.toISOString(),
      },
    };
    await finishIdempotency(client, 'customer.delivery.confirm', auth, idemKey, 'order', orderId, result);
    return result;
  }).catch(error => mapPgError(error));
}

async function lockOrderForFulfillmentCustomer(
  client: PoolClient,
  auth: AuthContext,
  orderId: string
): Promise<OrderScopeRow> {
  if (auth.user.type !== 'customer' || !auth.user.companyId) {
    throw new HttpError(403, 'forbidden', 'A customer session is required.');
  }
  const pointer = await client.query<{ company_id: string }>('SELECT company_id FROM orders WHERE id = $1', [orderId]);
  if (!pointer.rows[0] || pointer.rows[0].company_id !== auth.user.companyId) {
    throw new HttpError(404, 'order_not_found', 'Order not found.');
  }
  await client.query('SELECT id FROM customer_companies WHERE id = $1 FOR SHARE', [auth.user.companyId]);
  const result = await client.query<OrderScopeRow>(
    `${`
      SELECT o.id, o.order_no, o.company_id, c.customer_code AS company_code,
             c.short_name AS company_name, c.assigned_sales_user_id,
             o.submitted_by_user_id, cu.username AS submitted_by_username,
             o.status, o.financial_state, o.risk_state, o.inventory_state, o.fulfillment_state,
             to_char(o.expected_ship_date, 'YYYY-MM-DD') AS expected_ship_date,
             to_char(o.promised_ship_date, 'YYYY-MM-DD') AS promised_ship_date,
             o.shipping_method, o.reference_total_cents::text, o.final_total_cents::text,
             o.shipped_at, o.delivered_at, o.completed_at, o.cancelled_at, o.submitted_at,
             o.confirmed_at, o.financial_state_updated_at, o.soft_deleted_at, o.archived_at
        FROM orders o
        JOIN customer_companies c ON c.id = o.company_id
        JOIN customer_users cu ON cu.id = o.submitted_by_user_id
    `} WHERE o.id = $1 AND o.company_id = $2 FOR UPDATE OF o`,
    [orderId, auth.user.companyId]
  );
  const row = result.rows[0];
  if (!row) throw new HttpError(404, 'order_not_found', 'Order not found.');
  return row;
}

export async function getCustomerTimeline(pool: DbPool, auth: AuthContext, orderId: string) {
  const order = await loadCustomerOrder(pool, auth, orderId);
  const [finance, dispatch, packing] = await Promise.all([
    pool.query<{ created_at: Date }>(
      'SELECT created_at FROM order_finance_events WHERE order_id = $1 ORDER BY created_at ASC LIMIT 1',
      [orderId]
    ),
    pool.query<{ first_at: Date | null }>(
      'SELECT MIN(posted_at) AS first_at FROM shipment_dispatches WHERE order_id = $1',
      [orderId]
    ),
    pool.query<{ first_at: Date | null }>(
      'SELECT MIN(created_at) AS first_at FROM packing_cartons WHERE order_id = $1',
      [orderId]
    ),
  ]);
  const events: Array<{ node: string; eventType: string; occurredAt: string; description?: string }> = [];
  const push = (node: string, occurredAt: Date | string | null | undefined) => {
    const at = iso(occurredAt);
    if (at) events.push({ node, eventType: node, occurredAt: at });
  };
  push('SUBMITTED', order.submitted_at);
  push('CONFIRMED', order.confirmed_at);
  const paidAt =
    order.financial_state !== 'UNPAID'
      ? finance.rows[0]?.created_at ?? order.financial_state_updated_at ?? null
      : null;
  push('PAID', paidAt);
  const preparingAt = packing.rows[0]?.first_at ?? dispatch.rows[0]?.first_at ?? null;
  push('PREPARING', preparingAt);
  push('SHIPPED', order.shipped_at);
  push('DELIVERED', order.delivered_at);
  push('COMPLETED', order.completed_at);
  push('CANCELLED', order.cancelled_at);
  events.sort((a, b) => a.occurredAt.localeCompare(b.occurredAt));
  const last = events[events.length - 1]?.node ?? 'SUBMITTED';
  return { events, currentStage: last };
}

// ===========================================================================
// P28 — after-sales cases, liability, status and statistics
// ===========================================================================

interface CaseRow {
  id: string;
  company_id: string;
  order_id: string;
  order_no: string;
  company_name: string;
  sales_user_id: string;
  sales_user_name: string | null;
  order_sales_user_id: string | null;
  reported_by_type: 'customer' | 'internal';
  reported_by_label: string;
  status: string;
  summary: string;
  liability_status: string;
  liability_owner_type: string | null;
  liability_owner_note: string | null;
  liability_note: string | null;
  liability_confirmed_by_label: string | null;
  liability_confirmed_at: Date | null;
  opened_at: Date;
  closed_at: Date | null;
  order_company_id: string;
  assigned_sales_user_id: string | null;
}

const CASE_SELECT = `
  SELECT c.*, o.order_no, o.company_id AS order_company_id, co.short_name AS company_name,
         co.assigned_sales_user_id, su.name AS sales_user_name
    FROM after_sales_cases c
    JOIN orders o ON o.id = c.order_id
    JOIN customer_companies co ON co.id = c.company_id
    LEFT JOIN internal_users su ON su.id = c.sales_user_id
`;

async function caseDto(queryable: Pick<DbPool, 'query'>, caseId: string) {
  const caseResult = await queryable.query<CaseRow>(`${CASE_SELECT} WHERE c.id = $1`, [caseId]);
  const row = caseResult.rows[0];
  if (!row) throw new HttpError(404, 'after_sales_case_not_found', 'After-sales case not found.');
  const [lines, events] = await Promise.all([
    queryable.query<{
      id: string;
      sku_id: string;
      sku_code: string;
      product_code: string;
      issue_type: string;
      issue_quantity: number;
      returned_quantity: number;
      replacement_quantity: number;
      completed_quantity: number;
      unit_price_cents: number | null;
      description: string;
    }>(
      `SELECT id, sku_id, sku_code, product_code, issue_type, issue_quantity,
              returned_quantity, replacement_quantity, completed_quantity, unit_price_cents, description
         FROM after_sales_case_lines WHERE case_id = $1 ORDER BY created_at ASC, id`,
      [caseId]
    ),
    queryable.query<{
      id: string;
      event_type: string;
      quantity: number | null;
      actor_label: string;
      details: Record<string, unknown>;
      created_at: Date;
    }>(
      `SELECT id, event_type, quantity, actor_label, details, created_at
         FROM after_sales_case_events WHERE case_id = $1 ORDER BY created_at ASC, id`,
      [caseId]
    ),
  ]);
  return {
    id: row.id,
    orderId: row.order_id,
    orderNo: row.order_no,
    companyId: row.company_id,
    companyName: row.company_name,
    salesUserId: row.sales_user_id,
    salesUserName: row.sales_user_name ?? row.sales_user_id,
    reportedByType: row.reported_by_type,
    reportedByLabel: row.reported_by_label,
    status: row.status,
    summary: row.summary,
    liabilityStatus: row.liability_status,
    liabilityOwnerType: row.liability_owner_type,
    liabilityOwnerNote: row.liability_owner_note,
    liabilityNote: row.liability_note,
    liabilityConfirmedByLabel: row.liability_confirmed_by_label,
    liabilityConfirmedAt: iso(row.liability_confirmed_at),
    openedAt: iso(row.opened_at),
    closedAt: iso(row.closed_at),
    lines: lines.rows.map(line => ({
      id: line.id,
      skuId: line.sku_id,
      skuCode: line.sku_code,
      productCode: line.product_code,
      issueType: line.issue_type,
      issueQuantity: line.issue_quantity,
      returnedQuantity: line.returned_quantity,
      replacementQuantity: line.replacement_quantity,
      completedQuantity: line.completed_quantity,
      unitPriceCents: line.unit_price_cents,
      description: line.description,
    })),
    events: events.rows.map(event => ({
      id: event.id,
      eventType: event.event_type,
      quantity: event.quantity,
      actorLabel: event.actor_label,
      details: event.details,
      createdAt: iso(event.created_at),
    })),
  };
}

function caseScopeCondition(auth: AuthContext, alias = 'co'): { sql: string; params: unknown[] } {
  if (canReadAllOrders(auth)) return { sql: 'TRUE', params: [] };
  return { sql: `${alias}.assigned_sales_user_id = $1`, params: [auth.user.id] };
}

async function assertCaseVisible(
  queryable: Pick<DbPool, 'query'>,
  auth: AuthContext,
  caseId: string
): Promise<CaseRow> {
  const result = await queryable.query<CaseRow>(`${CASE_SELECT} WHERE c.id = $1`, [caseId]);
  const row = result.rows[0];
  if (!row) throw new HttpError(404, 'after_sales_case_not_found', 'After-sales case not found.');
  if (!canReadAllOrders(auth) && row.assigned_sales_user_id !== auth.user.id) {
    throw new HttpError(404, 'after_sales_case_not_found', 'After-sales case not found.');
  }
  return row;
}

export interface RegisterAfterSalesInput {
  orderId?: unknown;
  summary?: unknown;
  lines?: unknown;
  idempotencyKey?: unknown;
}

async function registerAfterSalesCore(
  pool: DbPool,
  auth: AuthContext,
  input: RegisterAfterSalesInput,
  req: Request,
  options: { customer?: boolean }
): Promise<{ case: Awaited<ReturnType<typeof caseDto>> }> {
  const orderId = requireUuid(input.orderId, 'orderId');
  const summary = requireText(input.summary, 'summary', 1000);
  if (!Array.isArray(input.lines) || input.lines.length === 0 || input.lines.length > 100) {
    throw new HttpError(400, 'invalid_request', 'At least one after-sales line is required (max 100).');
  }
  const parsedLines = input.lines.map((raw, index) => {
    if (!raw || typeof raw !== 'object') throw new HttpError(400, 'invalid_request', `lines[${index}] is invalid.`);
    const line = raw as Record<string, unknown>;
    return {
      orderItemId: optionalUuid(line.orderItemId, `lines[${index}].orderItemId`),
      skuId: optionalUuid(line.skuId, `lines[${index}].skuId`),
      skuCode: optionalText(line.skuCode, `lines[${index}].skuCode`, 64),
      issueType: oneOf(line.issueType, ISSUE_TYPES, `lines[${index}].issueType`),
      issueQuantity: requireInt(line.issueQuantity, `lines[${index}].issueQuantity`, 1, 1_000_000),
      description: optionalText(line.description, `lines[${index}].description`, 1000) ?? '',
    };
  });
  const idemKey = requireIdempotencyKey(input.idempotencyKey, options.customer === true ? false : false);
  const meta = metaOf(req);
  const scope = options.customer ? 'customer.after_sales.register' : 'internal.after_sales.register';

  return withTransaction(pool, async client => {
    const order = options.customer
      ? await lockOrderForFulfillmentCustomer(client, auth, orderId)
      : await lockOrderForFulfillment(client, auth, orderId, { write: true });
    const claim = await claimIdempotency(client, scope, auth, idemKey, { orderId, summary, lines: parsedLines });
    if (claim.replayed) return claim.result as { case: Awaited<ReturnType<typeof caseDto>> };

    const company = await client.query<{ assigned_sales_user_id: string | null; short_name: string }>(
      'SELECT assigned_sales_user_id, short_name FROM customer_companies WHERE id = $1',
      [order.company_id]
    );
    const salesUserId = company.rows[0]?.assigned_sales_user_id ?? order.assigned_sales_user_id;
    if (!salesUserId) {
      throw new HttpError(409, 'order_unassigned', 'The order has no assigned salesperson; cannot register after-sales.');
    }
    const items = await client.query<{
      id: string;
      sku_id: string;
      sku_code: string;
      product_code: string;
      quantity: number;
      unit_price_cents: number | null;
      reference_unit_price_cents: number;
    }>(
      `SELECT oi.id, oi.sku_id, oi.sku_code, oi.product_code, oi.quantity,
              fl.unit_price_cents, oi.reference_unit_price_cents
         FROM order_items oi
         LEFT JOIN order_final_lines fl ON fl.order_id = oi.order_id AND fl.sku_id = oi.sku_id
        WHERE oi.order_id = $1`,
      [orderId]
    );
    const resolvedLines = parsedLines.map((line, index) => {
      const item = line.orderItemId
        ? items.rows.find(row => row.id === line.orderItemId)
        : line.skuId
          ? items.rows.find(row => row.sku_id === line.skuId)
          : line.skuCode
            ? items.rows.find(row => row.sku_code.toLowerCase() === line.skuCode!.toLowerCase())
            : undefined;
      if (!item) {
        throw new HttpError(400, 'invalid_request', `lines[${index}] does not match an order item (use skuId, skuCode or orderItemId).`);
      }
      if (line.issueQuantity > item.quantity) {
        throw new HttpError(400, 'invalid_request', `lines[${index}].issueQuantity exceeds the ordered quantity.`);
      }
      return {
        orderItemId: item.id,
        skuId: item.sku_id,
        skuCode: item.sku_code,
        productCode: item.product_code,
        issueType: line.issueType,
        issueQuantity: line.issueQuantity,
        description: line.description,
        unitPriceCents: item.unit_price_cents ?? item.reference_unit_price_cents,
      };
    });

    const caseId = randomUUID();
    if (options.customer) {
      await client.query(
        `INSERT INTO after_sales_cases
          (id, company_id, order_id, sales_user_id, order_sales_user_id, reported_by_type,
           reported_by_user_id, reported_by_label, status, summary)
         VALUES ($1, $2, $3, $4, $5, 'customer', $6, $7, 'OPEN', $8)`,
        [caseId, order.company_id, orderId, salesUserId, order.assigned_sales_user_id, auth.user.id, auth.user.username, summary]
      );
    } else {
      await client.query(
        `INSERT INTO after_sales_cases
          (id, company_id, order_id, sales_user_id, order_sales_user_id, reported_by_type,
           reported_by_user_id, reported_by_label, status, summary)
         VALUES ($1, $2, $3, $4, $5, 'internal', $6, $7, 'OPEN', $8)`,
        [caseId, order.company_id, orderId, salesUserId, order.assigned_sales_user_id, auth.user.id, auth.user.username, summary]
      );
    }
    for (const line of resolvedLines) {
      await client.query(
        `INSERT INTO after_sales_case_lines
          (id, case_id, order_id, order_item_id, sku_id, product_code, sku_code,
           issue_type, issue_quantity, unit_price_cents, description)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [randomUUID(), caseId, orderId, line.orderItemId, line.skuId, line.productCode, line.skuCode, line.issueType, line.issueQuantity, line.unitPriceCents, line.description]
      );
    }
    await client.query(
      `INSERT INTO after_sales_case_events
        (id, case_id, event_type, details, actor_type, actor_id, actor_label, created_at)
       VALUES ($1, $2, 'REGISTERED', $3::jsonb, $4, $5, $6, now())`,
      [randomUUID(), caseId, JSON.stringify({ lineCount: resolvedLines.length, reportedByType: options.customer ? 'customer' : 'internal' }), options.customer ? 'customer' : 'internal', auth.user.id, auth.user.username]
    );
    await auditFulfillment(client, auth, meta, 'AFTER_SALES_REGISTERED', 'after_sales_case', caseId, {
      details: { orderId, orderNo: order.order_no, lineCount: resolvedLines.length, reportedByType: options.customer ? 'customer' : 'internal' },
    });
    // P28: outbox notification to the current salesperson, managers and admin.
    // Dedupe seed is per case so an idempotent retry cannot enqueue twice.
    await enqueueFulfillmentOutbox(client, 'AFTER_SALES_REGISTERED', {
      aggregateType: 'after_sales_case',
      aggregateId: caseId,
      orderId,
      companyId: order.company_id,
      dedupeSeed: `after-sales:registered:${caseId}`,
      data: {
        orderId,
        orderNo: order.order_no,
        reportedByLabel: auth.user.username,
        summary: notificationSummary(summary),
      },
      recipients: AFTER_SALES_NOTIFY_RECIPIENTS,
    });
    const dto = await caseDto(client as unknown as DbPool, caseId);
    const result = { case: dto };
    await finishIdempotency(client, scope, auth, idemKey, 'after_sales_case', caseId, result);
    return result;
  }).catch(error => mapPgError(error));
}

export async function registerAfterSales(
  pool: DbPool,
  auth: AuthContext,
  input: RegisterAfterSalesInput,
  req: Request
): Promise<{ case: Awaited<ReturnType<typeof caseDto>> }> {
  return registerAfterSalesCore(pool, auth, input, req, {});
}

export async function registerCustomerAfterSales(
  pool: DbPool,
  auth: AuthContext,
  input: RegisterAfterSalesInput,
  req: Request
): Promise<{ case: Awaited<ReturnType<typeof caseDto>> }> {
  return registerAfterSalesCore(pool, auth, input, req, { customer: true });
}

export async function listAfterSales(
  pool: DbPool,
  auth: AuthContext,
  filters: { orderId?: string; status?: string; issueType?: string } = {}
): Promise<{ cases: Array<Awaited<ReturnType<typeof caseDto>>> }> {
  if (auth.user.type !== 'internal') throw new HttpError(403, 'forbidden', 'An internal session is required.');
  const conditions: string[] = [];
  const params: unknown[] = [];
  if (filters.orderId) {
    params.push(requireUuid(filters.orderId, 'orderId'));
    conditions.push(`c.order_id = $${params.length}`);
  }
  if (filters.status) {
    params.push(oneOf(filters.status, CASE_STATUSES, 'status'));
    conditions.push(`c.status = $${params.length}`);
  }
  if (filters.issueType) {
    params.push(oneOf(filters.issueType, ISSUE_TYPES, 'issueType'));
    conditions.push(`EXISTS (SELECT 1 FROM after_sales_case_lines l WHERE l.case_id = c.id AND l.issue_type = $${params.length})`);
  }
  if (!canReadAllOrders(auth)) {
    params.push(auth.user.id);
    conditions.push(`co.assigned_sales_user_id = $${params.length}`);
  }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const rows = await pool.query<{ id: string }>(
    `${CASE_SELECT} ${where} ORDER BY c.opened_at DESC, c.id LIMIT 200`,
    params
  );
  const cases = [];
  for (const row of rows.rows) cases.push(await caseDto(pool, row.id));
  return { cases };
}

export async function getAfterSales(
  pool: DbPool,
  auth: AuthContext,
  caseId: string
): Promise<{ case: Awaited<ReturnType<typeof caseDto>> }> {
  requireUuid(caseId, 'id');
  await assertCaseVisible(pool, auth, caseId);
  return { case: await caseDto(pool, caseId) };
}

export interface LiabilityInput {
  liabilityStatus?: unknown;
  ownerType?: unknown;
  ownerNote?: unknown;
  note?: unknown;
  idempotencyKey?: unknown;
}

export async function confirmLiability(
  pool: DbPool,
  auth: AuthContext,
  caseId: string,
  input: LiabilityInput,
  req: Request
): Promise<{ case: Awaited<ReturnType<typeof caseDto>> }> {
  const caseUuid = requireUuid(caseId, 'id');
  const liabilityStatus = oneOf(input.liabilityStatus, ['CONFIRMED', 'NOT_APPLICABLE'] as const, 'liabilityStatus');
  const ownerType = input.ownerType === undefined || input.ownerType === null || input.ownerType === ''
    ? null
    : oneOf(input.ownerType, LIABILITY_OWNERS, 'ownerType');
  if (liabilityStatus === 'CONFIRMED' && !ownerType) {
    throw new HttpError(400, 'invalid_request', 'ownerType is required when liability is confirmed.');
  }
  if (liabilityStatus === 'NOT_APPLICABLE') {
    // ownerType must be null for NOT_APPLICABLE.
    if (ownerType) throw new HttpError(400, 'invalid_request', 'ownerType must not be set when liability is NOT_APPLICABLE.');
  }
  const ownerNote = optionalText(input.ownerNote, 'ownerNote', 1000);
  const note = optionalText(input.note, 'note', 1000) ?? '';
  const idemKey = requireIdempotencyKey(input.idempotencyKey, false);
  const meta = metaOf(req);
  return withTransaction(pool, async client => {
    const current = await assertCaseVisible(client as unknown as DbPool, auth, caseUuid);
    await client.query('SELECT id FROM orders WHERE id = $1 FOR UPDATE', [current.order_id]);
    const claim = await claimIdempotency(client, 'after_sales.liability', auth, idemKey, {
      caseId: caseUuid,
      liabilityStatus,
      ownerType,
      ownerNote,
      note,
    });
    if (claim.replayed) return claim.result as { case: Awaited<ReturnType<typeof caseDto>> };
    const locked = await client.query<{ status: string; liability_status: string }>(
      'SELECT status, liability_status FROM after_sales_cases WHERE id = $1 FOR UPDATE',
      [caseUuid]
    );
    if (!locked.rows[0]) throw new HttpError(404, 'after_sales_case_not_found', 'After-sales case not found.');
    if (['COMPLETED', 'REJECTED', 'CANCELLED'].includes(locked.rows[0].status)) {
      throw new HttpError(409, 'after_sales_case_closed', 'The after-sales case is already closed.');
    }
    const nextStatus = ['OPEN', 'IN_REVIEW'].includes(locked.rows[0].status) ? 'LIABILITY_CONFIRMED' : locked.rows[0].status;
    await client.query(
      `UPDATE after_sales_cases
          SET liability_status = $2, liability_owner_type = $3, liability_owner_note = $4,
              liability_note = $5, liability_confirmed_by_user_id = $6,
              liability_confirmed_by_label = $7, liability_confirmed_at = now(),
              status = $8, updated_at = now()
        WHERE id = $1`,
      [caseUuid, liabilityStatus, ownerType, ownerNote, note || null, auth.user.id, auth.user.username, nextStatus]
    );
    await client.query(
      `INSERT INTO after_sales_case_events
        (id, case_id, event_type, details, actor_type, actor_id, actor_label, created_at)
       VALUES ($1, $2, 'LIABILITY_CONFIRMED', $3::jsonb, 'internal', $4, $5, now())`,
      [randomUUID(), caseUuid, JSON.stringify({ liabilityStatus, ownerType, ownerNote, note }), auth.user.id, auth.user.username]
    );
    await auditFulfillment(client, auth, meta, 'AFTER_SALES_LIABILITY_CONFIRMED', 'after_sales_case', caseUuid, {
      reason: note || null,
      details: { liabilityStatus, ownerType, ownerNote },
      beforeData: { liabilityStatus: locked.rows[0].liability_status },
      afterData: { liabilityStatus, ownerType },
    });
    const liabilityLabel = liabilityStatus === 'CONFIRMED' ? ownerType ?? 'OTHER' : 'NOT_APPLICABLE';
    await enqueueFulfillmentOutbox(client, 'AFTER_SALES_LIABILITY_CONFIRMED', {
      aggregateType: 'after_sales_case',
      aggregateId: caseUuid,
      orderId: current.order_id,
      companyId: current.company_id,
      // Re-confirming the same liability state dedupes; a different owner or
      // NOT_APPLICABLE produces a new occurrence.
      dedupeSeed: `after-sales:liability:${caseUuid}:${liabilityLabel}`,
      data: {
        orderId: current.order_id,
        orderNo: current.order_no,
        liabilityOwnerType: liabilityLabel,
      },
      recipients: AFTER_SALES_NOTIFY_RECIPIENTS,
    });
    const dto = await caseDto(client as unknown as DbPool, caseUuid);
    const result = { case: dto };
    await finishIdempotency(client, 'after_sales.liability', auth, idemKey, 'after_sales_case', caseUuid, result);
    return result;
  }).catch(error => mapPgError(error));
}

export interface CaseStatusInput {
  status?: unknown;
  note?: unknown;
  idempotencyKey?: unknown;
}

export async function updateAfterSalesStatus(
  pool: DbPool,
  auth: AuthContext,
  caseId: string,
  input: CaseStatusInput,
  req: Request
): Promise<{ case: Awaited<ReturnType<typeof caseDto>> }> {
  const caseUuid = requireUuid(caseId, 'id');
  const targetStatus = oneOf(input.status, CASE_STATUSES, 'status');
  const note = optionalText(input.note, 'note', 1000) ?? '';
  if (['REJECTED', 'CANCELLED'].includes(targetStatus) && !note) {
    throw new HttpError(400, 'invalid_request', 'A note is required when rejecting or cancelling a case.');
  }
  const idemKey = requireIdempotencyKey(input.idempotencyKey, false);
  const meta = metaOf(req);
  return withTransaction(pool, async client => {
    const current = await assertCaseVisible(client as unknown as DbPool, auth, caseUuid);
    await client.query('SELECT id FROM orders WHERE id = $1 FOR UPDATE', [current.order_id]);
    const claim = await claimIdempotency(client, 'after_sales.status', auth, idemKey, { caseId: caseUuid, status: targetStatus, note });
    if (claim.replayed) return claim.result as { case: Awaited<ReturnType<typeof caseDto>> };
    const locked = await client.query<{ status: string; liability_status: string }>(
      'SELECT status, liability_status FROM after_sales_cases WHERE id = $1 FOR UPDATE',
      [caseUuid]
    );
    if (!locked.rows[0]) throw new HttpError(404, 'after_sales_case_not_found', 'After-sales case not found.');
    const currentStatus = locked.rows[0].status;
    if (['COMPLETED', 'REJECTED', 'CANCELLED'].includes(currentStatus)) {
      throw new HttpError(409, 'after_sales_case_closed', 'The after-sales case is already closed.');
    }
    if (targetStatus === 'LIABILITY_CONFIRMED' && locked.rows[0].liability_status !== 'CONFIRMED') {
      throw new HttpError(409, 'liability_not_confirmed', 'Liability must be confirmed before this status.');
    }
    const terminal = ['COMPLETED', 'REJECTED', 'CANCELLED'].includes(targetStatus);
    if (terminal) {
      await client.query(
        `UPDATE after_sales_cases
            SET status = $2, closed_at = COALESCE(closed_at, now()), updated_at = now()
          WHERE id = $1`,
        [caseUuid, targetStatus]
      );
      if (targetStatus === 'COMPLETED') {
        // Final handled quantity per line is counted once for statistics.
        await client.query(
          `UPDATE after_sales_case_lines
              SET completed_quantity = GREATEST(returned_quantity, replacement_quantity),
                  updated_at = now()
            WHERE case_id = $1`,
          [caseUuid]
        );
        // Cases linked to corrections can only be completed once every line is
        // actually handled or explicitly closed with zero quantity.
        const pending = await client.query<{ n: number }>(
          `SELECT COUNT(*)::int AS n FROM after_sales_case_lines
            WHERE case_id = $1 AND completed_quantity = 0 AND COALESCE(returned_quantity, 0) = 0 AND COALESCE(replacement_quantity, 0) = 0`,
          [caseUuid]
        );
        if (Number(pending.rows[0]?.n ?? 0) > 0 && note.length === 0) {
          throw new HttpError(
            409,
            'after_sales_lines_pending',
            'One or more lines have no handled quantity; execute the linked inventory correction or add a closure note.'
          );
        }
      }
    } else {
      await client.query(
        'UPDATE after_sales_cases SET status = $2, updated_at = now() WHERE id = $1',
        [caseUuid, targetStatus]
      );
    }
    await client.query(
      `INSERT INTO after_sales_case_events
        (id, case_id, event_type, details, actor_type, actor_id, actor_label, created_at)
       VALUES ($1, $2, $3, $4::jsonb, 'internal', $5, $6, now())`,
      [
        randomUUID(),
        caseUuid,
        targetStatus === 'COMPLETED' ? 'COMPLETED' : targetStatus === 'REJECTED' ? 'REJECTED' : targetStatus === 'CANCELLED' ? 'CANCELLED' : 'NOTE_ADDED',
        JSON.stringify({ from: currentStatus, to: targetStatus, note }),
        auth.user.id,
        auth.user.username,
      ]
    );
    await auditFulfillment(client, auth, meta, 'AFTER_SALES_STATUS_UPDATED', 'after_sales_case', caseUuid, {
      reason: note || null,
      details: { from: currentStatus, to: targetStatus },
      beforeData: { status: currentStatus },
      afterData: { status: targetStatus },
    });
    if (targetStatus === 'COMPLETED') {
      await enqueueFulfillmentOutbox(client, 'AFTER_SALES_COMPLETED', {
        aggregateType: 'after_sales_case',
        aggregateId: caseUuid,
        orderId: current.order_id,
        companyId: current.company_id,
        dedupeSeed: `after-sales:completed:${caseUuid}`,
        data: {
          orderId: current.order_id,
          orderNo: current.order_no,
          summary: notificationSummary(current.summary),
        },
        recipients: AFTER_SALES_NOTIFY_RECIPIENTS,
      });
    } else {
      await enqueueFulfillmentOutbox(client, 'AFTER_SALES_STATUS_CHANGED', {
        aggregateType: 'after_sales_case',
        aggregateId: caseUuid,
        orderId: current.order_id,
        companyId: current.company_id,
        dedupeSeed: `after-sales:status:${caseUuid}:${currentStatus}->${targetStatus}`,
        data: {
          orderId: current.order_id,
          orderNo: current.order_no,
          fromStatus: currentStatus,
          toStatus: targetStatus,
        },
        recipients: AFTER_SALES_NOTIFY_RECIPIENTS,
      });
    }
    const dto = await caseDto(client as unknown as DbPool, caseUuid);
    const result = { case: dto };
    await finishIdempotency(client, 'after_sales.status', auth, idemKey, 'after_sales_case', caseUuid, result);
    return result;
  }).catch(error => mapPgError(error));
}

export async function afterSalesStats(
  pool: DbPool,
  auth: AuthContext,
  filters: { from?: string; to?: string } = {}
): Promise<Record<string, unknown>> {
  if (auth.user.type !== 'internal') throw new HttpError(403, 'forbidden', 'An internal session is required.');
  const from = optionalDate(filters.from, 'from');
  const to = optionalDate(filters.to, 'to');
  const params: unknown[] = [];
  const conditions: string[] = [];
  if (from) {
    params.push(from);
    conditions.push(`c.opened_at >= $${params.length}::date`);
  }
  if (to) {
    params.push(to);
    conditions.push(`c.opened_at < ($${params.length}::date + interval '1 day')`);
  }
  if (!canReadAllOrders(auth)) {
    params.push(auth.user.id);
    conditions.push(`co.assigned_sales_user_id = $${params.length}`);
  }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const base = `
    FROM after_sales_cases c
    JOIN customer_companies co ON co.id = c.company_id
    JOIN after_sales_case_lines l ON l.case_id = c.id ${where}`;
  const [totals, bySku, byType, bySales, byLiability] = await Promise.all([
    pool.query<{ case_count: number; issue_quantity: string; returned_quantity: string; replacement_quantity: string; completed_quantity: string }>(
      `SELECT COUNT(DISTINCT c.id)::int AS case_count,
              COALESCE(SUM(l.issue_quantity), 0)::text AS issue_quantity,
              COALESCE(SUM(l.returned_quantity), 0)::text AS returned_quantity,
              COALESCE(SUM(l.replacement_quantity), 0)::text AS replacement_quantity,
              COALESCE(SUM(l.completed_quantity), 0)::text AS completed_quantity ${base}`,
      params
    ),
    pool.query<{ sku_id: string; sku_code: string; product_code: string; case_count: number; issue_quantity: string; returned_quantity: string; replacement_quantity: string; completed_quantity: string }>(
      `SELECT l.sku_id, l.sku_code, l.product_code, COUNT(DISTINCT c.id)::int AS case_count,
              COALESCE(SUM(l.issue_quantity), 0)::text AS issue_quantity,
              COALESCE(SUM(l.returned_quantity), 0)::text AS returned_quantity,
              COALESCE(SUM(l.replacement_quantity), 0)::text AS replacement_quantity,
              COALESCE(SUM(l.completed_quantity), 0)::text AS completed_quantity
         ${base} GROUP BY l.sku_id, l.sku_code, l.product_code ORDER BY l.sku_code LIMIT 500`,
      params
    ),
    pool.query<{ issue_type: string; case_count: number; issue_quantity: string; returned_quantity: string; replacement_quantity: string; completed_quantity: string }>(
      `SELECT l.issue_type, COUNT(DISTINCT c.id)::int AS case_count,
              COALESCE(SUM(l.issue_quantity), 0)::text AS issue_quantity,
              COALESCE(SUM(l.returned_quantity), 0)::text AS returned_quantity,
              COALESCE(SUM(l.replacement_quantity), 0)::text AS replacement_quantity,
              COALESCE(SUM(l.completed_quantity), 0)::text AS completed_quantity
         ${base} GROUP BY l.issue_type ORDER BY l.issue_type`,
      params
    ),
    pool.query<{ sales_user_id: string; sales_user_name: string | null; case_count: number; completed_quantity: string }>(
      `SELECT c.sales_user_id, su.name AS sales_user_name, COUNT(DISTINCT c.id)::int AS case_count,
              COALESCE(SUM(l.completed_quantity), 0)::text AS completed_quantity
         ${base.replace('JOIN after_sales_case_lines l', 'LEFT JOIN after_sales_case_lines l')}
         LEFT JOIN internal_users su ON su.id = c.sales_user_id
        GROUP BY c.sales_user_id, su.name ORDER BY completed_quantity DESC LIMIT 100`,
      params
    ),
    pool.query<{ liability_status: string; liability_owner_type: string | null; case_count: number; completed_quantity: string }>(
      `SELECT c.liability_status, c.liability_owner_type, COUNT(DISTINCT c.id)::int AS case_count,
              COALESCE(SUM(l.completed_quantity), 0)::text AS completed_quantity ${base}
        GROUP BY c.liability_status, c.liability_owner_type ORDER BY c.liability_status, c.liability_owner_type`,
      params
    ),
  ]);
  const total = totals.rows[0];
  return {
    totals: {
      caseCount: Number(total?.case_count ?? 0),
      issueQuantity: Number(total?.issue_quantity ?? 0),
      returnedQuantity: Number(total?.returned_quantity ?? 0),
      replacementQuantity: Number(total?.replacement_quantity ?? 0),
      completedQuantity: Number(total?.completed_quantity ?? 0),
    },
    bySku: bySku.rows.map(row => ({
      skuId: row.sku_id,
      skuCode: row.sku_code,
      productCode: row.product_code,
      caseCount: Number(row.case_count),
      issueQuantity: Number(row.issue_quantity),
      returnedQuantity: Number(row.returned_quantity),
      replacementQuantity: Number(row.replacement_quantity),
      completedQuantity: Number(row.completed_quantity),
    })),
    byType: byType.rows.map(row => ({
      issueType: row.issue_type,
      caseCount: Number(row.case_count),
      issueQuantity: Number(row.issue_quantity),
      returnedQuantity: Number(row.returned_quantity),
      replacementQuantity: Number(row.replacement_quantity),
      completedQuantity: Number(row.completed_quantity),
    })),
    bySales: bySales.rows.map(row => ({
      salesUserId: row.sales_user_id,
      salesUserName: row.sales_user_name ?? row.sales_user_id,
      caseCount: Number(row.case_count),
      completedQuantity: Number(row.completed_quantity),
    })),
    byLiability: byLiability.rows.map(row => ({
      liabilityStatus: row.liability_status,
      liabilityOwnerType: row.liability_owner_type,
      caseCount: Number(row.case_count),
      completedQuantity: Number(row.completed_quantity),
    })),
  };
}

export async function listCustomerAfterSales(
  pool: DbPool,
  auth: AuthContext,
  orderId?: string
): Promise<{ cases: Array<Record<string, unknown>> }> {
  if (auth.user.type !== 'customer' || !auth.user.companyId) {
    throw new HttpError(403, 'forbidden', 'A customer session is required.');
  }
  const params: unknown[] = [auth.user.companyId];
  let where = 'WHERE c.company_id = $1';
  if (orderId) {
    params.push(requireUuid(orderId, 'orderId'));
    where += ` AND c.order_id = $${params.length}`;
  }
  const rows = await pool.query<{
    id: string;
    order_id: string;
    order_no: string;
    status: string;
    opened_at: Date;
    closed_at: Date | null;
    summary: string;
  }>(
    `SELECT c.id, c.order_id, o.order_no, c.status, c.opened_at, c.closed_at, c.summary
       FROM after_sales_cases c JOIN orders o ON o.id = c.order_id
       ${where} ORDER BY c.opened_at DESC LIMIT 100`,
    params
  );
  const cases = [];
  for (const row of rows.rows) {
    const lines = await pool.query<{ issue_type: string; issue_quantity: number; completed_quantity: number }>(
      `SELECT issue_type, issue_quantity, completed_quantity
         FROM after_sales_case_lines WHERE case_id = $1 ORDER BY created_at ASC, id`,
      [row.id]
    );
    cases.push({
      id: row.id,
      orderId: row.order_id,
      orderNo: row.order_no,
      status: row.status,
      openedAt: iso(row.opened_at),
      closedAt: iso(row.closed_at),
      summary: row.summary,
      lines: lines.rows.map(line => ({
        issueType: line.issue_type,
        issueQuantity: line.issue_quantity,
        completedQuantity: line.completed_quantity,
      })),
    });
  }
  return { cases };
}

// ===========================================================================
// P29 — inventory correction requests (approval + execution via 013 function)
// ===========================================================================

interface CorrectionRow {
  id: string;
  request_type: string;
  order_id: string | null;
  order_no: string | null;
  company_id: string | null;
  discrepancy_id: string | null;
  after_sales_case_id: string | null;
  reason: string;
  evidence_storage_key: string | null;
  evidence_sha256: string | null;
  status: string;
  requested_by_user_id: string;
  requested_by_label: string;
  requested_at: Date;
  decided_by_user_id: string | null;
  decided_by_label: string | null;
  decided_at: Date | null;
  decision_note: string | null;
  executed_at: Date | null;
  executed_by_user_id: string | null;
  executed_by_label: string | null;
  assigned_sales_user_id: string | null;
}

const CORRECTION_SELECT = `
  SELECT r.*, o.order_no, c.assigned_sales_user_id
    FROM inventory_correction_requests r
    LEFT JOIN orders o ON o.id = r.order_id
    LEFT JOIN customer_companies c ON c.id = COALESCE(r.company_id, o.company_id)
`;

function evidenceMime(storageKey: string | null): string | null {
  if (!storageKey) return null;
  const ext = storageKey.slice(storageKey.lastIndexOf('.') + 1).toLowerCase();
  if (ext === 'pdf') return 'application/pdf';
  if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
  if (ext === 'png') return 'image/png';
  if (ext === 'webp') return 'image/webp';
  return null;
}

async function correctionDto(queryable: Pick<DbPool, 'query'>, requestId: string) {
  const result = await queryable.query<CorrectionRow>(`${CORRECTION_SELECT} WHERE r.id = $1`, [requestId]);
  const row = result.rows[0];
  if (!row) throw new HttpError(404, 'correction_not_found', 'Correction request not found.');
  const lines = await queryable.query<{
    id: string;
    line_number: number;
    sku_id: string;
    sku_code: string;
    warehouse_id: string;
    warehouse_code: string;
    line_kind: string;
    quantity: number;
    delta_on_hand: number;
    delta_reserved: number;
    reference_dispatch_line_id: string | null;
    reference_reservation_line_id: string | null;
    reference_after_sales_case_line_id: string | null;
    reference_discrepancy_id: string | null;
    note: string;
  }>(
    `SELECT l.id, l.line_number, l.sku_id, s.sku_code, l.warehouse_id, w.code AS warehouse_code,
            l.line_kind, l.quantity, l.delta_on_hand, l.delta_reserved,
            l.reference_dispatch_line_id, l.reference_reservation_line_id,
            l.reference_after_sales_case_line_id, l.reference_discrepancy_id, l.note
       FROM inventory_correction_lines l
       JOIN product_skus s ON s.id = l.sku_id
       JOIN warehouses w ON w.id = l.warehouse_id
      WHERE l.request_id = $1 ORDER BY l.line_number`,
    [requestId]
  );
  return {
    id: row.id,
    requestType: row.request_type,
    orderId: row.order_id,
    orderNo: row.order_no,
    afterSalesCaseId: row.after_sales_case_id,
    discrepancyId: row.discrepancy_id,
    reason: row.reason,
    evidence: row.evidence_storage_key
      ? { mimeType: evidenceMime(row.evidence_storage_key), byteSize: null, sha256: row.evidence_sha256 }
      : null,
    status: row.status,
    requestedByUserId: row.requested_by_user_id,
    requestedByLabel: row.requested_by_label,
    requestedAt: iso(row.requested_at),
    decidedByUserId: row.decided_by_user_id,
    decidedByLabel: row.decided_by_label,
    decidedAt: iso(row.decided_at),
    decisionNote: row.decision_note,
    executedAt: iso(row.executed_at),
    executedByUserId: row.executed_by_user_id,
    executedByLabel: row.executed_by_label,
    lines: lines.rows.map(line => ({
      id: line.id,
      lineNumber: line.line_number,
      skuId: line.sku_id,
      skuCode: line.sku_code,
      warehouseId: line.warehouse_id,
      warehouseCode: line.warehouse_code,
      lineKind: line.line_kind,
      quantity: line.quantity,
      deltaOnHand: line.delta_on_hand,
      deltaReserved: line.delta_reserved,
      referenceDispatchLineId: line.reference_dispatch_line_id,
      referenceReservationLineId: line.reference_reservation_line_id,
      referenceAfterSalesCaseLineId: line.reference_after_sales_case_line_id,
      referenceDiscrepancyId: line.reference_discrepancy_id,
      note: line.note,
    })),
  };
}

export async function listCorrections(
  pool: DbPool,
  auth: AuthContext,
  filters: { orderId?: string; status?: string; requestType?: string; afterSalesCaseId?: string } = {}
): Promise<{ corrections: Array<Awaited<ReturnType<typeof correctionDto>>>; requests: Array<Awaited<ReturnType<typeof correctionDto>>> }> {
  if (auth.user.type !== 'internal') throw new HttpError(403, 'forbidden', 'An internal session is required.');
  const conditions: string[] = [];
  const params: unknown[] = [];
  if (filters.orderId) {
    params.push(requireUuid(filters.orderId, 'orderId'));
    conditions.push(`r.order_id = $${params.length}`);
  }
  if (filters.status) {
    params.push(oneOf(filters.status, ['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED'] as const, 'status'));
    conditions.push(`r.status = $${params.length}`);
  }
  if (filters.requestType) {
    params.push(oneOf(filters.requestType, CORRECTION_TYPES, 'requestType'));
    conditions.push(`r.request_type = $${params.length}`);
  }
  if (filters.afterSalesCaseId) {
    params.push(requireUuid(filters.afterSalesCaseId, 'afterSalesCaseId'));
    conditions.push(`r.after_sales_case_id = $${params.length}`);
  }
  if (!canReadAllOrders(auth)) {
    params.push(auth.user.id);
    conditions.push(`(r.requested_by_user_id = $${params.length} OR c.assigned_sales_user_id = $${params.length})`);
  }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const rows = await pool.query<{ id: string }>(
    `${CORRECTION_SELECT} ${where} ORDER BY r.requested_at DESC LIMIT 200`,
    params
  );
  const list = [];
  for (const row of rows.rows) list.push(await correctionDto(pool, row.id));
  return { corrections: list, requests: list };
}

export interface CreateCorrectionInput {
  requestType?: unknown;
  orderId?: unknown;
  afterSalesCaseId?: unknown;
  discrepancyId?: unknown;
  reason?: unknown;
  evidence?: unknown;
  lines?: unknown;
  idempotencyKey?: unknown;
}

export async function createCorrection(
  pool: DbPool,
  auth: AuthContext,
  input: CreateCorrectionInput,
  req: Request,
  mediaRoot: string
): Promise<{ correction: Awaited<ReturnType<typeof correctionDto>>; request: Awaited<ReturnType<typeof correctionDto>> }> {
  const requestType = oneOf(input.requestType, CORRECTION_TYPES, 'requestType');
  const orderId = optionalUuid(input.orderId, 'orderId');
  const afterSalesCaseId = optionalUuid(input.afterSalesCaseId, 'afterSalesCaseId');
  const discrepancyId = optionalUuid(input.discrepancyId, 'discrepancyId');
  const reason = requireText(input.reason, 'reason', 1000);
  if (!Array.isArray(input.lines) || input.lines.length === 0 || input.lines.length > 100) {
    throw new HttpError(400, 'invalid_request', 'At least one correction line is required (max 100).');
  }
  let evidence: { storageKey: string; sha256: string } | null = null;
  if (input.evidence !== undefined && input.evidence !== null) {
    const verified = await verifyVoucherInput(input.evidence, mediaRoot);
    evidence = { storageKey: verified.storageKey, sha256: verified.sha256 };
  }
  const parsedLines = input.lines.map((raw, index) => {
    if (!raw || typeof raw !== 'object') throw new HttpError(400, 'invalid_request', `lines[${index}] is invalid.`);
    const line = raw as Record<string, unknown>;
    const lineKind = oneOf(line.lineKind, CORRECTION_LINE_KINDS, `lines[${index}].lineKind`);
    const quantity = requireInt(line.quantity, `lines[${index}].quantity`, 1, 1_000_000);
    let deltaOnHand: number;
    let deltaReserved: number;
    if (lineKind === 'ADJUST_ON_HAND') {
      const provided = optionalInt(line.deltaOnHand, `lines[${index}].deltaOnHand`, -1_000_000, 1_000_000);
      if (provided === null || provided === 0 || Math.abs(provided) !== quantity) {
        throw new HttpError(400, 'invalid_request', `lines[${index}].deltaOnHand must be ±quantity for ADJUST_ON_HAND.`);
      }
      deltaOnHand = provided;
      deltaReserved = 0;
    } else if (lineKind === 'REVERSE_DISPATCH') {
      deltaOnHand = quantity;
      deltaReserved = quantity;
    } else if (lineKind === 'RELEASE_RESERVED') {
      deltaOnHand = 0;
      deltaReserved = -quantity;
    } else if (lineKind === 'AFTER_SALES_RETURN_IN') {
      deltaOnHand = quantity;
      deltaReserved = 0;
    } else {
      deltaOnHand = -quantity;
      deltaReserved = 0;
    }
    const referenceDispatchLineId = optionalUuid(line.referenceDispatchLineId, `lines[${index}].referenceDispatchLineId`);
    const referenceReservationLineId = optionalUuid(line.referenceReservationLineId, `lines[${index}].referenceReservationLineId`);
    const referenceAfterSalesCaseLineId = optionalUuid(line.referenceAfterSalesCaseLineId, `lines[${index}].referenceAfterSalesCaseLineId`);
    const referenceDiscrepancyId = optionalUuid(line.referenceDiscrepancyId, `lines[${index}].referenceDiscrepancyId`);
    if (lineKind === 'REVERSE_DISPATCH' && !referenceDispatchLineId) {
      throw new HttpError(400, 'invalid_request', `lines[${index}] REVERSE_DISPATCH requires referenceDispatchLineId.`);
    }
    if (lineKind === 'RELEASE_RESERVED' && !referenceReservationLineId) {
      throw new HttpError(400, 'invalid_request', `lines[${index}] RELEASE_RESERVED requires referenceReservationLineId.`);
    }
    if (['AFTER_SALES_RETURN_IN', 'AFTER_SALES_REPLACEMENT_OUT'].includes(lineKind) && !referenceAfterSalesCaseLineId) {
      throw new HttpError(400, 'invalid_request', `lines[${index}] requires referenceAfterSalesCaseLineId.`);
    }
    return {
      skuId: requireUuid(line.skuId, `lines[${index}].skuId`),
      warehouseId: requireUuid(line.warehouseId, `lines[${index}].warehouseId`),
      lineKind,
      quantity,
      deltaOnHand,
      deltaReserved,
      referenceDispatchLineId,
      referenceReservationLineId,
      referenceAfterSalesCaseLineId,
      referenceDiscrepancyId,
      note: optionalText(line.note, `lines[${index}].note`, 1000) ?? '',
    };
  });
  const idemKey = requireIdempotencyKey(input.idempotencyKey);
  const meta = metaOf(req);

  return withTransaction(pool, async client => {
    if (orderId) {
      const order = await loadOrderScopeRow(client as unknown as DbPool, auth, orderId);
      void order;
    }
    const claim = await claimIdempotency(client, 'inventory.correction.create', auth, idemKey, {
      requestType,
      orderId,
      afterSalesCaseId,
      discrepancyId,
      reason,
      evidence: evidence ? { storageKey: evidence.storageKey, sha256: evidence.sha256 } : null,
      lines: parsedLines,
    });
    if (claim.replayed) return claim.result as { correction: Awaited<ReturnType<typeof correctionDto>>; request: Awaited<ReturnType<typeof correctionDto>> };
    const requestId = randomUUID();
    let companyId: string | null = null;
    if (orderId) {
      const company = await client.query<{ company_id: string }>('SELECT company_id FROM orders WHERE id = $1', [orderId]);
      companyId = company.rows[0]?.company_id ?? null;
    }
    try {
      await client.query(
        `INSERT INTO inventory_correction_requests
          (id, request_type, order_id, company_id, discrepancy_id, after_sales_case_id, reason,
           evidence_storage_key, evidence_sha256, status, requested_by_user_id, requested_by_label,
           requested_at, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'PENDING', $10, $11, now(), now(), now())`,
        [requestId, requestType, orderId, companyId, discrepancyId, afterSalesCaseId, reason, evidence?.storageKey ?? null, evidence?.sha256 ?? null, auth.user.id, auth.user.username]
      );
      let lineNumber = 0;
      for (const line of parsedLines) {
        lineNumber += 1;
        await client.query(
          `INSERT INTO inventory_correction_lines
            (id, request_id, line_number, sku_id, warehouse_id, line_kind, quantity,
             delta_on_hand, delta_reserved, reference_dispatch_line_id, reference_reservation_line_id,
             reference_after_sales_case_line_id, reference_discrepancy_id, note, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, now())`,
          [
            randomUUID(),
            requestId,
            lineNumber,
            line.skuId,
            line.warehouseId,
            line.lineKind,
            line.quantity,
            line.deltaOnHand,
            line.deltaReserved,
            line.referenceDispatchLineId,
            line.referenceReservationLineId,
            line.referenceAfterSalesCaseLineId,
            line.referenceDiscrepancyId,
            line.note,
          ]
        );
      }
    } catch (error) {
      const pgError = error as { code?: string; message?: string };
      if (pgError.code === '23503') {
        throw new HttpError(409, 'correction_reference_mismatch', 'A correction line references a missing SKU, warehouse, order or after-sales row.');
      }
      throw error;
    }
    const skuSummary = parsedLines.map(line => line.lineKind).join(', ').slice(0, 200);
    await auditFulfillment(client, auth, meta, 'INVENTORY_CORRECTION_REQUESTED', 'inventory_correction_request', requestId, {
      reason,
      details: { requestType, orderId, afterSalesCaseId, discrepancyId, lineCount: parsedLines.length, hasEvidence: Boolean(evidence) },
    });
    await enqueueFulfillmentOutbox(client, 'INVENTORY_CORRECTION_REQUESTED', {
      aggregateType: 'inventory_correction_request',
      aggregateId: requestId,
      orderId,
      companyId,
      dedupeSeed: `correction-requested:${requestId}`,
      data: { skuSummary, reason },
      recipients: { permissionKeys: ['inventory.correction.approve'], admins: true },
    });
    const dto = await correctionDto(client as unknown as DbPool, requestId);
    const result = { correction: dto, request: dto };
    await finishIdempotency(client, 'inventory.correction.create', auth, idemKey, 'inventory_correction_request', requestId, result);
    return result;
  }).catch(error => mapPgError(error));
}

export interface CorrectionDecisionInput {
  decision?: unknown;
  note?: unknown;
  idempotencyKey?: unknown;
}

export async function decideCorrection(
  pool: DbPool,
  auth: AuthContext,
  config: AuthConfig,
  requestId: string,
  input: CorrectionDecisionInput,
  req: Request
): Promise<{ correction: Awaited<ReturnType<typeof correctionDto>> }> {
  const id = requireUuid(requestId, 'id');
  const rawDecision = typeof input.decision === 'string' ? input.decision.trim().toUpperCase() : '';
  if (rawDecision !== 'APPROVE' && rawDecision !== 'REJECT') {
    throw new HttpError(400, 'invalid_request', 'decision must be APPROVE or REJECT.');
  }
  const decision = rawDecision as 'APPROVE' | 'REJECT';
  const note = optionalText(input.note, 'note', 1000) ?? '';
  if (decision === 'REJECT' && !note) {
    throw new HttpError(400, 'invalid_request', 'A decision note is required when rejecting.');
  }
  const idemKey = requireIdempotencyKey(input.idempotencyKey, false);
  const meta = metaOf(req);
  const token = stepUpHeader(req);

  return withTransaction(pool, async client => {
    const claim = await claimIdempotency(client, 'inventory.correction.decision', auth, idemKey, { requestId: id, decision, note });
    if (claim.replayed) return claim.result as { correction: Awaited<ReturnType<typeof correctionDto>> };
    let challengeId: string | null = null;
    if (decision === 'APPROVE') {
      challengeId = await consumeCorrectionStepUp(
        client,
        auth,
        config,
        STEP_UP_ACTIONS.INVENTORY_CORRECTION_APPROVE,
        id,
        { decision: 'APPROVE' },
        token
      );
    }
    const locked = await client.query<{
      id: string;
      status: string;
      executed_at: Date | null;
      requested_by_user_id: string;
      request_type: string;
      order_id: string | null;
    }>(
      `SELECT id, status, executed_at, requested_by_user_id, request_type, order_id
         FROM inventory_correction_requests WHERE id = $1 FOR UPDATE`,
      [id]
    );
    const row = locked.rows[0];
    if (!row) throw new HttpError(404, 'correction_not_found', 'Correction request not found.');
    // P29 recovery path: an APPROVED request that cannot execute (e.g. a
    // concurrent correction consumed the remaining stock) may be withdrawn via
    // REJECT with a note; executed requests are immutable. Approval still only
    // applies to PENDING requests.
    const withdrawApproved = decision === 'REJECT' && row.status === 'APPROVED';
    if (row.status !== 'PENDING' && !withdrawApproved) {
      throw new HttpError(409, 'correction_not_pending', 'Only a pending correction request can be decided.');
    }
    if (withdrawApproved && row.executed_at) {
      throw new HttpError(409, 'correction_already_executed', 'An executed correction request cannot be rejected.');
    }
    if (decision === 'APPROVE' && row.requested_by_user_id === auth.user.id && !isAdmin(auth)) {
      throw new HttpError(409, 'self_approval_forbidden', 'The requester cannot approve their own correction request unless they are the highest administrator.');
    }
    await client.query(
      `UPDATE inventory_correction_requests
          SET status = $2, decided_by_user_id = $3, decided_by_label = $4,
              decided_at = now(), decision_note = $5, updated_at = now()
        WHERE id = $1`,
      [id, decision === 'APPROVE' ? 'APPROVED' : 'REJECTED', auth.user.id, auth.user.username, note || null]
    );
    const lines = await client.query<{ sku_code: string; line_kind: string }>(
      `SELECT s.sku_code, l.line_kind FROM inventory_correction_lines l
         JOIN product_skus s ON s.id = l.sku_id WHERE l.request_id = $1 ORDER BY l.line_number`,
      [id]
    );
    const skuSummary = [...new Set(lines.rows.map(line => line.sku_code))].slice(0, 10).join(', ') || 'inventory';
    await auditFulfillment(client, auth, meta, decision === 'APPROVE' ? 'INVENTORY_CORRECTION_APPROVED' : 'INVENTORY_CORRECTION_REJECTED', 'inventory_correction_request', id, {
      reason: note || null,
      stepUpChallengeId: challengeId,
      privileged: decision === 'APPROVE' && row.requested_by_user_id === auth.user.id,
      details: { decision, requestType: row.request_type, orderId: row.order_id },
      beforeData: { status: row.status },
      afterData: { status: decision === 'APPROVE' ? 'APPROVED' : 'REJECTED' },
    });
    await enqueueFulfillmentOutbox(client, decision === 'APPROVE' ? 'INVENTORY_CORRECTION_APPROVED' : 'INVENTORY_CORRECTION_REJECTED', {
      aggregateType: 'inventory_correction_request',
      aggregateId: id,
      orderId: row.order_id,
      dedupeSeed: `correction-${decision.toLowerCase()}:${id}`,
      data: { skuSummary, reason: note || 'decision recorded' },
    });
    const result = { correction: await correctionDto(client as unknown as DbPool, id) };
    await finishIdempotency(client, 'inventory.correction.decision', auth, idemKey, 'inventory_correction_request', id, result);
    return result;
  }).catch(error => mapPgError(error));
}

export async function executeCorrection(
  pool: DbPool,
  auth: AuthContext,
  config: AuthConfig,
  requestId: string,
  input: { idempotencyKey?: unknown; note?: unknown },
  req: Request
): Promise<{ correction: Awaited<ReturnType<typeof correctionDto>> }> {
  const id = requireUuid(requestId, 'id');
  const idemKey = requireIdempotencyKey(input.idempotencyKey, false);
  const note = optionalText(input.note, 'note', 1000) ?? '';
  const meta = metaOf(req);
  const token = stepUpHeader(req);

  return withTransaction(pool, async client => {
    const claim = await claimIdempotency(client, 'inventory.correction.execute', auth, idemKey, { requestId: id, note });
    if (claim.replayed) return claim.result as { correction: Awaited<ReturnType<typeof correctionDto>> };
    const challengeId = await consumeCorrectionStepUp(
      client,
      auth,
      config,
      STEP_UP_ACTIONS.INVENTORY_CORRECTION_EXECUTE,
      id,
      {},
      token
    );
    const request = await client.query<{
      id: string;
      status: string;
      executed_at: Date | null;
      order_id: string | null;
      company_id: string | null;
      after_sales_case_id: string | null;
      discrepancy_id: string | null;
      request_type: string;
    }>(
      `SELECT id, status, executed_at, order_id, company_id, after_sales_case_id,
              discrepancy_id, request_type
         FROM inventory_correction_requests WHERE id = $1 FOR UPDATE`,
      [id]
    );
    const row = request.rows[0];
    if (!row) throw new HttpError(404, 'correction_not_found', 'Correction request not found.');
    if (row.status !== 'APPROVED') {
      throw new HttpError(409, 'correction_not_approved', 'Only an approved correction request can be executed.');
    }
    if (row.executed_at) {
      throw new HttpError(409, 'correction_already_executed', 'The correction request has already been executed.');
    }
    if (row.order_id) {
      await client.query('SELECT id FROM customer_companies WHERE id = (SELECT company_id FROM orders WHERE id = $1) FOR UPDATE', [row.order_id]);
      await client.query('SELECT id FROM orders WHERE id = $1 FOR UPDATE', [row.order_id]);
    }
    try {
      await client.query('SELECT * FROM aoking_apply_inventory_correction($1, $2)', [id, auth.user.id]);
    } catch (error) {
      mapPgError(error);
    }
    // Post-execution side effects: after-sales lines/events and dispatch voids.
    const lines = await client.query<{
      id: string;
      line_kind: string;
      quantity: number;
      reference_dispatch_line_id: string | null;
      reference_after_sales_case_line_id: string | null;
    }>(
      `SELECT id, line_kind, quantity, reference_dispatch_line_id, reference_after_sales_case_line_id
         FROM inventory_correction_lines WHERE request_id = $1 ORDER BY line_number`,
      [id]
    );
    for (const line of lines.rows) {
      if (line.reference_dispatch_line_id) {
        await client.query(
          `UPDATE shipment_dispatches d
              SET status = 'VOIDED_BY_CORRECTION'
             FROM shipment_dispatch_lines dl
            WHERE dl.id = $1 AND d.id = dl.dispatch_id AND d.status = 'POSTED'`,
          [line.reference_dispatch_line_id]
        );
      }
      if (line.reference_after_sales_case_line_id) {
        const caseLine = await client.query<{ case_id: string; issue_quantity: number }>(
          `SELECT l.case_id, l.issue_quantity FROM after_sales_case_lines l WHERE l.id = $1`,
          [line.reference_after_sales_case_line_id]
        );
        const caseId = caseLine.rows[0]?.case_id;
        if (caseId) {
          const eventType =
            line.line_kind === 'AFTER_SALES_RETURN_IN'
              ? 'RETURN_RECEIVED'
              : line.line_kind === 'AFTER_SALES_REPLACEMENT_OUT'
                ? 'REPLACEMENT_DISPATCHED'
                : 'NOTE_ADDED';
          await client.query(
            `INSERT INTO after_sales_case_events
              (id, case_id, case_line_id, event_type, quantity, details, actor_type, actor_id, actor_label, created_at)
             VALUES ($1, $2, $3, $4, $5, $6::jsonb, 'system', $7, $8, now())`,
            [randomUUID(), caseId, line.reference_after_sales_case_line_id, eventType, line.quantity, JSON.stringify({ correctionRequestId: id, lineKind: line.line_kind }), auth.user.id, auth.user.username]
          );
          await client.query(
            `UPDATE after_sales_cases
                SET status = CASE WHEN status IN ('OPEN', 'IN_REVIEW', 'LIABILITY_CONFIRMED') THEN 'IN_PROGRESS' ELSE status END,
                    updated_at = now()
              WHERE id = $1`,
            [caseId]
          );
        }
      }
    }
    if (row.after_sales_case_id) {
      await client.query(
        `UPDATE after_sales_case_lines l
            SET completed_quantity = GREATEST(l.returned_quantity, l.replacement_quantity), updated_at = now()
           FROM after_sales_case_lines src
          WHERE src.id = l.id AND src.case_id = $1`,
        [row.after_sales_case_id]
      );
    }
    if (row.discrepancy_id) {
      try {
        await client.query(
          `UPDATE inventory_discrepancies
              SET status = 'RESOLVED', resolution_correction_id = $2, resolved_at = COALESCE(resolved_at, now()), updated_at = now()
            WHERE id = $1 AND status = 'OPEN'`,
          [row.discrepancy_id, id]
        );
        await client.query(
          `UPDATE inventory_sku_freezes
              SET status = 'RELEASED', released_at = COALESCE(released_at, now()), release_reason = COALESCE(release_reason, $2)
            WHERE discrepancy_id = $1 AND status = 'ACTIVE'`,
          [row.discrepancy_id, `released by correction ${id}`]
        );
      } catch {
        // Discrepancy linkage is best-effort; the correction/ledger facts are authoritative.
      }
    }
    // Dispatch-anomaly/loss chain: release linked SKU/order freezes and
    // auto-resolve our own FROZEN_DISPATCH anomaly when no other linked
    // correction or anomaly remains open (finance-owned anomalies stay open).
    let anomalyEffects: Awaited<ReturnType<typeof applyCorrectionAnomalySideEffects>> = {
      resolvedAnomalyIds: [],
      keptOpenAnomalyIds: [],
      releasedFreezeIds: [],
      keptFreezeIds: [],
      releasedSkuFreezeIds: [],
      keptSkuFreezeIds: [],
    };
    try {
      anomalyEffects = await applyCorrectionAnomalySideEffects(client, id, auth);
    } catch (error) {
      mapPgError(error);
    }
    if (row.order_id) {
      await client.query(
        `INSERT INTO order_fulfillment_events
          (id, order_id, company_id, event_type, details, actor_type, actor_id, actor_label, created_at)
         VALUES ($1, $2, $3, 'CORRECTION_EXECUTED', $4::jsonb, 'internal', $5, $6, now())`,
        [
          randomUUID(),
          row.order_id,
          row.company_id,
          JSON.stringify({ correctionRequestId: id, requestType: row.request_type, note, anomalyEffects }),
          auth.user.id,
          auth.user.username,
        ]
      );
    }
    await auditFulfillment(client, auth, meta, 'INVENTORY_CORRECTION_EXECUTED', 'inventory_correction_request', id, {
      reason: note || null,
      stepUpChallengeId: challengeId,
      details: {
        requestType: row.request_type,
        orderId: row.order_id,
        afterSalesCaseId: row.after_sales_case_id,
        lineCount: lines.rows.length,
        anomalyEffects,
      },
    });
    await enqueueFulfillmentOutbox(client, 'INVENTORY_CORRECTION_EXECUTED', {
      aggregateType: 'inventory_correction_request',
      aggregateId: id,
      orderId: row.order_id,
      companyId: row.company_id,
      dedupeSeed: `correction-executed:${id}`,
      data: { skuSummary: 'inventory correction', reason: note || 'executed' },
    });
    const result = { correction: await correctionDto(client as unknown as DbPool, id) };
    await finishIdempotency(client, 'inventory.correction.execute', auth, idemKey, 'inventory_correction_request', id, result);
    return result;
  }).catch(error => mapPgError(error));
}

export async function downloadCorrectionEvidence(
  pool: DbPool,
  auth: AuthContext,
  requestId: string,
  mediaRoot: string,
  meta: ServiceMeta
): Promise<{ buffer: Buffer; mimeType: string; fileName: string }> {
  const id = requireUuid(requestId, 'id');
  const result = await pool.query<{
    evidence_storage_key: string | null;
    order_id: string | null;
    company_id: string | null;
    requested_by_user_id: string;
  }>(
    `SELECT r.evidence_storage_key, r.order_id, COALESCE(r.company_id, o.company_id) AS company_id, r.requested_by_user_id
       FROM inventory_correction_requests r LEFT JOIN orders o ON o.id = r.order_id WHERE r.id = $1`,
    [id]
  );
  const row = result.rows[0];
  if (!row) throw new HttpError(404, 'correction_not_found', 'Correction request not found.');
  if (!canReadAllOrders(auth) && row.requested_by_user_id !== auth.user.id) {
    throw new HttpError(404, 'correction_not_found', 'Correction request not found.');
  }
  if (!row.evidence_storage_key) {
    throw new HttpError(404, 'evidence_not_found', 'No evidence file is attached to this correction request.');
  }
  const file = await readVoucherFile(mediaRoot, row.evidence_storage_key);
  await auditFulfillment(pool, auth, meta, 'CORRECTION_EVIDENCE_DOWNLOADED', 'inventory_correction_request', id, {
    details: { orderId: row.order_id },
  });
  return file;
}

// ===========================================================================
// Attachments upload (raw body; reuse the private finance voucher store)
// ===========================================================================

export async function storeFulfillmentAttachment(
  buffer: Buffer,
  contentType: string | undefined,
  mediaRoot: string,
  purpose: unknown
): Promise<{ attachment: { storageKey: string; mimeType: string; byteSize: number; sha256: string }; file: unknown; voucher: unknown }> {
  if (purpose !== undefined && purpose !== 'delivery_evidence' && purpose !== 'correction_evidence') {
    throw new HttpError(400, 'invalid_request', 'purpose must be delivery_evidence or correction_evidence.');
  }
  const stored = await storeVoucher(buffer, contentType, mediaRoot);
  return { attachment: stored, file: stored, voucher: stored };
}

export { attachmentDisposition };
export { payloadDigest };
