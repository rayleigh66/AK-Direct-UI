/**
 * P22 · Offline purchase requests and manager approval.
 *
 * A salesperson requests for their currently assigned company; a manager/admin
 * verifies and approves (`offline_purchase.approve`). The requester may not
 * approve their own request (even an admin cannot self-approve; 409
 * `self_approval_forbidden`). Approval writes BOTH ledgers
 * (`purchase_ledger(OFFLINE_PURCHASE)` for tier effective purchase and
 * `sales_performance_ledger(OFFLINE_PURCHASE)` for the attributed salesperson),
 * recalculates the tier, audits and notifies in ONE transaction. Offline
 * purchases never create orders, receipts or settlements.
 */
import { randomUUID } from 'node:crypto';
import type { Request } from 'express';
import type { PoolClient } from 'pg';
import type { DbPool } from '../db/pool.js';
import { withTransaction } from '../db/transaction.js';
import { assertCurrentSession } from '../orders/access.js';
import {
  actorLabel,
  assertAnyCurrentPermission,
  assertCompanyScope,
  auditFinance,
  conflict,
  emitOutbox,
  forbidden,
  hasAllOrderScope,
  invalid,
  notFound,
  optionalDateRange,
  optionalText,
  parseLimitOffset,
  requireCentsInput,
  requireDateOnly,
  requireText,
  requireUuid,
  resolveCompanyScope,
  scopeSql,
  toIso,
  usd,
  type AuthConfig,
  type AuthContext,
} from './shared.js';
import { recalculateCompanyTier } from './core.js';
import {
  lockIdempotencyKey,
  markReplay,
  payloadDigest,
  replayV1Idempotent,
  resolveIdempotencyKey,
  storeV1Idempotent,
} from './idempotency.js';
import { readVoucherFile, verifyVoucherInput, type StoredVoucher } from './vouchers.js';

export interface OfflinePurchaseDto {
  id: string;
  companyId: string;
  customerCode: string;
  customerName: string;
  salesUserId: string;
  salesUserName: string | null;
  purchaseDate: string;
  amountCents: number;
  currency: 'USD';
  invoiceNo: string;
  description: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED';
  requestedByLabel: string;
  requestedAt: string;
  decidedByLabel: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
  voucher: { storageKey: string; mimeType: string; byteSize: number; sha256: string };
}

const OFFLINE_SELECT = `
  SELECT r.id, r.company_id, r.sales_user_id, r.purchase_date, r.amount_cents,
         r.invoice_no, r.description, r.status, r.requested_by_label,
         r.requested_at, r.decided_by_label, r.decided_at, r.decision_note,
         r.voucher_storage_key, r.voucher_mime_type, r.voucher_byte_size,
         r.voucher_sha256, c.customer_code, c.short_name AS customer_name,
         c.assigned_sales_user_id, u.name AS sales_user_name
    FROM offline_purchase_requests r
    JOIN customer_companies c ON c.id = r.company_id
    LEFT JOIN internal_users u ON u.id = r.sales_user_id`;

function mapOfflineRow(row: Record<string, unknown>): OfflinePurchaseDto {
  const purchaseDate =
    row.purchase_date instanceof Date
      ? row.purchase_date.toISOString().slice(0, 10)
      : String(row.purchase_date);
  return {
    id: String(row.id),
    companyId: String(row.company_id),
    customerCode: String(row.customer_code),
    customerName: String(row.customer_name),
    salesUserId: String(row.sales_user_id),
    salesUserName: row.sales_user_name ? String(row.sales_user_name) : null,
    purchaseDate: purchaseDate.slice(0, 10),
    amountCents: Number(row.amount_cents),
    currency: 'USD',
    invoiceNo: String(row.invoice_no),
    description: String(row.description ?? ''),
    status: String(row.status) as OfflinePurchaseDto['status'],
    requestedByLabel: String(row.requested_by_label),
    requestedAt: toIso(row.requested_at as Date | string) ?? '',
    decidedByLabel: row.decided_by_label ? String(row.decided_by_label) : null,
    decidedAt: toIso(row.decided_at as Date | string | null),
    decisionNote: row.decision_note ? String(row.decision_note) : null,
    voucher: {
      storageKey: String(row.voucher_storage_key),
      mimeType: String(row.voucher_mime_type),
      byteSize: Number(row.voucher_byte_size),
      sha256: String(row.voucher_sha256),
    },
  };
}

async function loadOfflineDto(client: Pick<PoolClient, 'query'>, id: string): Promise<OfflinePurchaseDto> {
  const result = await client.query<Record<string, unknown>>(`${OFFLINE_SELECT} WHERE r.id = $1`, [id]);
  const row = result.rows[0];
  if (!row) throw notFound('Offline purchase request not found.');
  return mapOfflineRow(row);
}

function rowScopeOk(row: Record<string, unknown>, auth: AuthContext): boolean {
  return hasAllOrderScope(auth) || String(row.assigned_sales_user_id ?? '') === auth.user.id;
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

export interface OfflineListQuery {
  companyId?: string;
  status?: string;
  from?: string;
  to?: string;
  limit?: string;
  offset?: string;
}

const OFFLINE_STATUSES = ['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED'];

export async function listOfflinePurchases(
  pool: DbPool,
  auth: AuthContext,
  query: OfflineListQuery
): Promise<{ offlinePurchases: OfflinePurchaseDto[]; total: number }> {
  const { limit, offset } = parseLimitOffset(query.limit, query.offset);
  const params: unknown[] = [];
  const where: string[] = [];
  if (query.companyId) {
    const companyId = requireUuid(query.companyId, 'companyId');
    await assertCompanyScope(pool, auth, companyId);
    params.push(companyId);
    where.push(`r.company_id = $${params.length}`);
  } else {
    const scope = await resolveCompanyScope(pool, auth);
    where.push(scopeSql(scope, 'r.company_id', params));
  }
  if (query.status) {
    if (!OFFLINE_STATUSES.includes(query.status)) {
      throw invalid(`status must be one of: ${OFFLINE_STATUSES.join(', ')}.`);
    }
    params.push(query.status);
    where.push(`r.status = $${params.length}`);
  }
  const range = optionalDateRange(query.from, query.to);
  if (range.from) {
    params.push(range.from);
    where.push(`r.purchase_date >= $${params.length}::date`);
  }
  if (range.toExclusive) {
    params.push(range.toExclusive);
    where.push(`r.purchase_date < $${params.length}::date`);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const total = await pool.query<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM offline_purchase_requests r ${whereSql}`,
    params
  );
  const rows = await pool.query<Record<string, unknown>>(
    `${OFFLINE_SELECT} ${whereSql} ORDER BY r.requested_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, limit, offset]
  );
  return {
    offlinePurchases: rows.rows.map(mapOfflineRow),
    total: Number(total.rows[0]?.count ?? '0'),
  };
}

export async function getOfflinePurchase(
  pool: DbPool,
  auth: AuthContext,
  idRaw: unknown
): Promise<OfflinePurchaseDto> {
  const id = requireUuid(idRaw, 'offlinePurchaseId');
  const result = await pool.query<Record<string, unknown>>(`${OFFLINE_SELECT} WHERE r.id = $1`, [id]);
  const row = result.rows[0];
  if (!row) throw notFound('Offline purchase request not found.');
  if (!rowScopeOk(row, auth)) throw notFound('Offline purchase request not found.');
  return mapOfflineRow(row);
}

// ---------------------------------------------------------------------------
// Request
// ---------------------------------------------------------------------------

export interface CreateOfflinePurchaseInput {
  companyId?: unknown;
  purchaseDate?: unknown;
  amountCents?: unknown;
  invoiceNo?: unknown;
  description?: unknown;
  voucher?: unknown;
  salesUserId?: unknown;
  idempotencyKey?: unknown;
}

async function resolveAttributedSales(
  client: PoolClient,
  auth: AuthContext,
  companyId: string,
  requestedSalesUserId: unknown
): Promise<{ salesUserId: string; companyAssigned: string | null }> {
  const company = await client.query<{ assigned_sales_user_id: string | null }>(
    'SELECT assigned_sales_user_id FROM customer_companies WHERE id = $1 FOR UPDATE',
    [companyId]
  );
  const companyRow = company.rows[0];
  if (!companyRow) throw notFound('Customer company not found.');
  const assigned = companyRow.assigned_sales_user_id;
  if (!hasAllOrderScope(auth)) {
    if (assigned !== auth.user.id) throw notFound('Customer company not found.');
    if (requestedSalesUserId !== undefined && requestedSalesUserId !== null && requestedSalesUserId !== '') {
      const requested = requireUuid(requestedSalesUserId, 'salesUserId');
      if (requested !== auth.user.id) {
        throw forbidden('A salesperson can only attribute an offline purchase to themselves.');
      }
    }
    return { salesUserId: auth.user.id, companyAssigned: assigned };
  }
  let salesUserId: string | null = null;
  if (requestedSalesUserId !== undefined && requestedSalesUserId !== null && requestedSalesUserId !== '') {
    salesUserId = requireUuid(requestedSalesUserId, 'salesUserId');
  } else {
    salesUserId = assigned;
  }
  if (!salesUserId && !hasAllOrderScope(auth)) {
    throw invalid('salesUserId is required when the company has no assigned salesperson.');
  }
  if (!salesUserId) {
    throw invalid('The company has no assigned salesperson; specify salesUserId.');
  }
  const user = await client.query<{ id: string; status: string }>(
    'SELECT id, status FROM internal_users WHERE id = $1',
    [salesUserId]
  );
  if (!user.rows[0] || user.rows[0].status !== 'active') {
    throw invalid('salesUserId must reference an active internal user.', 'invalid_sales_user');
  }
  return { salesUserId, companyAssigned: assigned };
}

export async function createOfflinePurchase(
  pool: DbPool,
  config: AuthConfig,
  req: Request,
  input: CreateOfflinePurchaseInput,
  mediaRoot: string
): Promise<{ offlinePurchase: OfflinePurchaseDto; idempotentReplay?: boolean }> {
  const auth = req.auth!;
  const key = resolveIdempotencyKey(input.idempotencyKey, req.get('Idempotency-Key'));
  const companyId = requireUuid(input.companyId, 'companyId');
  const purchaseDate = requireDateOnly(input.purchaseDate, 'purchaseDate');
  const today = new Date().toISOString().slice(0, 10);
  if (purchaseDate > today) {
    throw invalid('purchaseDate must not be in the future.', 'invalid_purchase_date');
  }
  const amountCents = requireCentsInput(input.amountCents, 'amountCents', { min: 1 });
  const invoiceNo = requireText(input.invoiceNo, 'invoiceNo', 1, 80);
  const description = optionalText(input.description, 'description', 1000) ?? '';
  const voucher: StoredVoucher = await verifyVoucherInput(input.voucher, mediaRoot);
  const requestedSalesUserId = input.salesUserId;
  const digest = payloadDigest({
    companyId,
    purchaseDate,
    amountCents,
    invoiceNo,
    description,
    voucher: { storageKey: voucher.storageKey, sha256: voucher.sha256 },
    salesUserId: requestedSalesUserId === undefined ? null : requestedSalesUserId,
  });

  return withTransaction(pool, async client => {
    await assertAnyCurrentPermission(client, auth, ['offline_purchase.request']);
    await assertCurrentSession(client, auth);
    const { salesUserId } = await resolveAttributedSales(client, auth, companyId, requestedSalesUserId);
    await lockIdempotencyKey(client, 'finance.offline.create', auth, key);
    const replay = await replayV1Idempotent<{ offlinePurchase: OfflinePurchaseDto }>(
      client,
      'finance.offline.create',
      auth,
      key,
      digest
    );
    if (replay) return markReplay(replay);

    const duplicateInvoice = await client.query(
      `SELECT 1 FROM offline_purchase_requests WHERE company_id = $1 AND invoice_no = $2`,
      [companyId, invoiceNo]
    );
    if ((duplicateInvoice.rowCount ?? 0) > 0) {
      throw conflict('duplicate_offline_purchase_invoice', 'This invoice number has already been submitted for the company.');
    }
    const duplicateVoucher = await client.query(
      `SELECT 1 FROM offline_purchase_requests WHERE voucher_sha256 = $1`,
      [voucher.sha256]
    );
    if ((duplicateVoucher.rowCount ?? 0) > 0) {
      throw conflict('duplicate_voucher', 'This voucher file has already been used for another offline purchase request.');
    }

    const requestId = randomUUID();
    const label = actorLabel(auth);
    await client.query(
      `INSERT INTO offline_purchase_requests
        (id, company_id, sales_user_id, purchase_date, amount_cents, currency,
         invoice_no, description, voucher_storage_key, voucher_mime_type,
         voucher_byte_size, voucher_sha256, status, requested_by_user_id,
         requested_by_label)
       VALUES ($1, $2, $3, $4::date, $5, 'USD', $6, $7, $8, $9, $10, $11, 'PENDING', $12, $13)`,
      [
        requestId,
        companyId,
        salesUserId,
        purchaseDate,
        amountCents,
        invoiceNo,
        description,
        voucher.storageKey,
        voucher.mimeType,
        voucher.byteSize,
        voucher.sha256,
        auth.user.id,
        label,
      ]
    );
    const company = await client.query<{ short_name: string }>(
      'SELECT short_name FROM customer_companies WHERE id = $1',
      [companyId]
    );
    await emitOutbox(client, {
      eventType: 'OFFLINE_PURCHASE_REQUESTED',
      aggregateType: 'offline_purchase_request',
      aggregateId: requestId,
      companyId,
      data: {
        customerName: company.rows[0]?.short_name ?? '',
        amountUsd: usd(amountCents),
      },
      dedupeSeed: `offline:${requestId}:requested`,
    });
    await auditFinance(client, req, {
      action: 'FINANCE_OFFLINE_PURCHASE_REQUESTED',
      targetType: 'offline_purchase_request',
      targetId: requestId,
      details: {
        companyId,
        salesUserId,
        purchaseDate,
        amountCents,
        invoiceNo,
        voucherSha256: voucher.sha256,
      },
      afterData: { offlinePurchaseId: requestId, status: 'PENDING', amountCents, salesUserId },
    });
    const offlinePurchase = await loadOfflineDto(client, requestId);
    const result = { offlinePurchase, idempotentReplay: false };
    await storeV1Idempotent(client, 'finance.offline.create', auth, key, digest, { type: 'offline_purchase_request', id: requestId }, result);
    return result;
  });
}

// ---------------------------------------------------------------------------
// Decision
// ---------------------------------------------------------------------------

export interface OfflineDecisionInput {
  decision?: unknown;
  note?: unknown;
  idempotencyKey?: unknown;
}

export async function decideOfflinePurchase(
  pool: DbPool,
  config: AuthConfig,
  req: Request,
  idRaw: unknown,
  input: OfflineDecisionInput
): Promise<{ offlinePurchase: OfflinePurchaseDto; tier?: { changed: boolean }; idempotentReplay?: boolean }> {
  const auth = req.auth!;
  const requestId = requireUuid(idRaw, 'offlinePurchaseId');
  const key = resolveIdempotencyKey(input.idempotencyKey, req.get('Idempotency-Key'));
  if (typeof input.decision !== 'string') throw invalid('decision is required.');
  const decisionRaw = input.decision.trim().toUpperCase();
  if (decisionRaw !== 'APPROVE' && decisionRaw !== 'REJECT') {
    throw invalid('decision must be APPROVE or REJECT.');
  }
  const decision = decisionRaw;
  const note = optionalText(input.note, 'note', 1000);
  if (decision === 'REJECT' && !note) {
    throw invalid('Rejecting an offline purchase requires a note.', 'decision_note_required');
  }
  const digest = payloadDigest({ offlinePurchaseId: requestId, decision, note });

  return withTransaction(pool, async client => {
    await assertAnyCurrentPermission(client, auth, ['offline_purchase.approve']);
    const pointer = await client.query<{ company_id: string }>(
      'SELECT company_id FROM offline_purchase_requests WHERE id = $1',
      [requestId]
    );
    if (!pointer.rows[0]) throw notFound('Offline purchase request not found.');
    const companyId = pointer.rows[0].company_id;
    // Lock company first (canonical lock order) and revalidate scope/session.
    await client.query('SELECT id FROM customer_companies WHERE id = $1 FOR UPDATE', [companyId]);
    if (!hasAllOrderScope(auth)) {
      const assigned = await client.query<{ assigned_sales_user_id: string | null }>(
        'SELECT assigned_sales_user_id FROM customer_companies WHERE id = $1',
        [companyId]
      );
      if (assigned.rows[0]?.assigned_sales_user_id !== auth.user.id) throw notFound('Offline purchase request not found.');
    }
    await assertCurrentSession(client, auth);
    await lockIdempotencyKey(client, 'finance.offline.decision', auth, key);
    const replay = await replayV1Idempotent<{ offlinePurchase: OfflinePurchaseDto }>(
      client,
      'finance.offline.decision',
      auth,
      key,
      digest
    );
    if (replay) return markReplay(replay);

    const requestResult = await client.query<Record<string, unknown>>(
      `SELECT * FROM offline_purchase_requests WHERE id = $1 AND company_id = $2 FOR UPDATE`,
      [requestId, companyId]
    );
    const row = requestResult.rows[0];
    if (!row) throw notFound('Offline purchase request not found.');
    if (String(row.status) !== 'PENDING') {
      throw conflict('offline_purchase_already_decided', 'This offline purchase request has already been decided.');
    }
    if (String(row.requested_by_user_id) === auth.user.id) {
      throw conflict('self_approval_forbidden', 'The requester cannot approve or reject their own offline purchase request.');
    }

    const label = actorLabel(auth);
    const nextStatus = decision === 'APPROVE' ? 'APPROVED' : 'REJECTED';
    let tierChanged = false;
    let effectiveAt: Date | null = null;
    if (decision === 'APPROVE') {
      const purchaseDate = row.purchase_date instanceof Date
        ? row.purchase_date.toISOString().slice(0, 10)
        : String(row.purchase_date).slice(0, 10);
      effectiveAt = new Date(`${purchaseDate}T00:00:00.000Z`);
      const salesUserId = String(row.sales_user_id);
      const amountCents = Number(row.amount_cents);
      const requestIdValue = String(row.id);
      const company = await client.query<{ short_name: string }>(
        'SELECT short_name FROM customer_companies WHERE id = $1',
        [companyId]
      );
      await client.query(
        `UPDATE offline_purchase_requests
            SET status = 'APPROVED', decided_by_user_id = $2, decided_by_label = $3,
                decided_at = now(), decision_note = $4, updated_at = now()
          WHERE id = $1`,
        [requestId, auth.user.id, label, note]
      );
      await client.query(
        `INSERT INTO purchase_ledger
          (id, company_id, offline_purchase_id, entry_kind, amount_cents, effective_at,
           source_type, source_id, sales_user_id, note, created_by_user_id)
         VALUES ($1, $2, $3, 'OFFLINE_PURCHASE', $4, $5, 'OFFLINE_PURCHASE', $6, $7, $8, $9)`,
        [
          randomUUID(),
          companyId,
          requestIdValue,
          amountCents,
          effectiveAt,
          requestIdValue,
          salesUserId,
          note || `Offline purchase ${String(row.invoice_no)}`,
          auth.user.id,
        ]
      );
      await client.query(
        `INSERT INTO sales_performance_ledger
          (id, sales_user_id, company_id, offline_purchase_id, entry_kind, amount_cents,
           effective_at, source_type, source_id, note, created_by_user_id)
         VALUES ($1, $2, $3, $4, 'OFFLINE_PURCHASE', $5, $6, 'OFFLINE_PURCHASE', $7, $8, $9)`,
        [
          randomUUID(),
          salesUserId,
          companyId,
          requestIdValue,
          amountCents,
          effectiveAt,
          requestIdValue,
          note || `Offline purchase ${String(row.invoice_no)}`,
          auth.user.id,
        ]
      );
      const tier = await recalculateCompanyTier(client, {
        companyId,
        changeReason: 'PURCHASE_PROMOTION',
        actorId: auth.user.id,
        actorLabel: label,
        note: `Offline purchase ${requestIdValue} (invoice ${String(row.invoice_no)})`,
      });
      tierChanged = tier.changed;
      await emitOutbox(client, {
        eventType: 'OFFLINE_PURCHASE_APPROVED',
        aggregateType: 'offline_purchase_request',
        aggregateId: requestId,
        companyId,
        recipients: { admins: true, currentSales: true, internalUserIds: [salesUserId] },
        data: {
          customerName: company.rows[0]?.short_name ?? '',
          amountUsd: usd(amountCents),
        },
        dedupeSeed: `offline:${requestId}:approved`,
      });
      await auditFinance(client, req, {
        action: 'FINANCE_OFFLINE_PURCHASE_APPROVED',
        targetType: 'offline_purchase_request',
        targetId: requestId,
        details: {
          companyId,
          salesUserId,
          amountCents,
          invoiceNo: String(row.invoice_no),
          effectiveAt: effectiveAt.toISOString(),
          tierChanged,
          decision,
          note: note ?? null,
        },
        reason: note,
        beforeData: { status: 'PENDING' },
        afterData: { status: 'APPROVED', tierChanged },
      });
    } else {
      await client.query(
        `UPDATE offline_purchase_requests
            SET status = 'REJECTED', decided_by_user_id = $2, decided_by_label = $3,
                decided_at = now(), decision_note = $4, updated_at = now()
          WHERE id = $1`,
        [requestId, auth.user.id, label, note]
      );
      const company = await client.query<{ short_name: string }>(
        'SELECT short_name FROM customer_companies WHERE id = $1',
        [companyId]
      );
      await emitOutbox(client, {
        eventType: 'OFFLINE_PURCHASE_REJECTED',
        aggregateType: 'offline_purchase_request',
        aggregateId: requestId,
        companyId,
        recipients: {
          admins: true,
          currentSales: true,
          internalUserIds: [String(row.sales_user_id)],
        },
        data: {
          customerName: company.rows[0]?.short_name ?? '',
          amountUsd: usd(Number(row.amount_cents)),
        },
        dedupeSeed: `offline:${requestId}:rejected`,
      });
      await auditFinance(client, req, {
        action: 'FINANCE_OFFLINE_PURCHASE_REJECTED',
        targetType: 'offline_purchase_request',
        targetId: requestId,
        details: {
          companyId,
          amountCents: Number(row.amount_cents),
          invoiceNo: String(row.invoice_no),
          decision,
          note: note ?? null,
        },
        reason: note,
        beforeData: { status: 'PENDING' },
        afterData: { status: 'REJECTED' },
      });
    }

    const offlinePurchase = await loadOfflineDto(client, requestId);
    const result = {
      offlinePurchase,
      ...(decision === 'APPROVE' ? { tier: { changed: tierChanged } } : {}),
      idempotentReplay: false,
    };
    await storeV1Idempotent(client, 'finance.offline.decision', auth, key, digest, { type: 'offline_purchase_request', id: requestId }, result);
    return result;
  });
}

// ---------------------------------------------------------------------------
// Voucher download
// ---------------------------------------------------------------------------

export async function downloadOfflineVoucher(
  pool: DbPool,
  req: Request,
  idRaw: unknown,
  mediaRoot: string
): Promise<{ buffer: Buffer; mimeType: string; fileName: string }> {
  const auth = req.auth!;
  const requestId = requireUuid(idRaw, 'offlinePurchaseId');
  return withTransaction(pool, async client => {
    const result = await client.query<Record<string, unknown>>(
      `SELECT r.id, r.company_id, r.voucher_storage_key, c.assigned_sales_user_id
         FROM offline_purchase_requests r
         JOIN customer_companies c ON c.id = r.company_id
        WHERE r.id = $1`,
      [requestId]
    );
    const row = result.rows[0];
    if (!row) throw notFound('Offline purchase request not found.');
    await assertAnyCurrentPermission(client, auth, ['finance.read', 'offline_purchase.approve']);
    if (!hasAllOrderScope(auth) && String(row.assigned_sales_user_id ?? '') !== auth.user.id) {
      throw notFound('Offline purchase request not found.');
    }
    const file = await readVoucherFile(mediaRoot, String(row.voucher_storage_key));
    await auditFinance(client, req, {
      action: 'FINANCE_VOUCHER_DOWNLOADED',
      targetType: 'offline_purchase_request',
      targetId: requestId,
      details: { voucherKind: 'OFFLINE_PURCHASE', companyId: String(row.company_id) },
    });
    return file;
  });
}
