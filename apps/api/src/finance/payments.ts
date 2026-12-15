/**
 * P18/P19 · bank accounts (masked), payment receipts + allocations and bank-fee
 * approvals.
 *
 * Every write is one transaction: company -> order -> child rows -> audit ->
 * outbox, with in-transaction session/permission/scope revalidation,
 * idempotency (advisory lock + replay + stored result) and natural unique keys
 * (bank reference per account, fee bank reference per order).
 */
import { randomUUID } from 'node:crypto';
import type { Request } from 'express';
import type { PoolClient } from 'pg';
import type { DbPool } from '../db/pool.js';
import { withTransaction } from '../db/transaction.js';
import { HttpError } from '../http/errors.js';
import type { AuthContext } from '../auth/types.js';
import {
  actorLabel,
  auditFinance,
  assertAnyCurrentPermission,
  assertCompanyScope,
  conflict,
  consumeFinanceStepUp,
  emitOutbox,
  forbidden,
  hasAllOrderScope,
  insertFinanceEvent,
  invalid,
  isAdminAuth,
  loadFinanceOrderForRead,
  lockFinanceOrder,
  notFound,
  optionalDateRange,
  optionalText,
  parseIsoTimestamp,
  parseLimitOffset,
  requireCentsInput,
  requireText,
  requireUuid,
  resolveCompanyScope,
  scopeSql,
  toIso,
  usd,
  type AuthConfig,
  type FinanceCompanyRow,
  type FinanceOrderRow,
  type LockedFinanceOrder,
} from './shared.js';
import {
  computeFinanceMath,
  refreshOrderFinancialState,
  type FinancialState,
} from './core.js';
import {
  lockIdempotencyKey,
  markReplay,
  payloadDigest,
  replayV1Idempotent,
  resolveIdempotencyKey,
  storeV1Idempotent,
} from './idempotency.js';
import {
  attachmentDisposition,
  readVoucherFile,
  verifyVoucherInput,
  type StoredVoucher,
} from './vouchers.js';

type Queryable = Pick<DbPool, 'query'> | Pick<PoolClient, 'query'>;

// ---------------------------------------------------------------------------
// DTOs
// ---------------------------------------------------------------------------

export interface BankAccountDto {
  id: string;
  code: string;
  displayName: string;
  bankName: string;
  accountLast4: string;
  accountMasked: string;
  currency: 'USD';
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface OrderSummaryDto {
  id: string;
  orderNo: string;
  companyId: string;
  customerCode: string;
  customerName: string;
  status: string;
  orderTotalCents: number;
  financialState: string;
  riskState: string;
}

export interface ReceiptAllocationDto {
  id: string;
  goodsAmountCents: number;
  overpaymentCents: number;
  appliedSettlementId: string | null;
  reversedAt: string | null;
  allocatedByLabel: string;
  allocatedAt: string;
}

export interface ReceiptDto {
  id: string;
  orderId: string;
  orderNo: string;
  companyId: string;
  customerCode: string;
  customerName: string;
  bankAccountId: string;
  bankAccount: {
    id: string;
    code: string;
    displayName: string;
    bankName: string;
    accountLast4: string;
    accountMasked: string;
  };
  bankReference: string;
  payerName: string;
  amountCents: number;
  currency: 'USD';
  receivedAt: string;
  status: 'ACTIVE' | 'REVERSED';
  reversedAt: string | null;
  note: string;
  voucher: {
    storageKey: string;
    mimeType: string;
    byteSize: number;
    sha256: string;
  };
  allocation: ReceiptAllocationDto | null;
  recordedByLabel: string;
  recordedAt: string;
}

export interface FeeApprovalDto {
  id: string;
  orderId: string;
  orderNo: string;
  companyId: string;
  customerCode: string;
  customerName: string;
  amountCents: number;
  reason: string;
  bankReference: string | null;
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED';
  requestedByLabel: string;
  requestedAt: string;
  decidedByLabel: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
  appliedSettlementId: string | null;
  appliedAt: string | null;
  evidence: { storageKey: string; mimeType: string; byteSize: number; sha256: string } | null;
}

// ---------------------------------------------------------------------------
// Row mappers
// ---------------------------------------------------------------------------

function mapBankAccount(row: Record<string, unknown>): BankAccountDto {
  const last4 = String(row.account_last4 ?? '');
  return {
    id: String(row.id),
    code: String(row.code),
    displayName: String(row.display_name),
    bankName: String(row.bank_name),
    accountLast4: last4,
    accountMasked: `•••• ${last4}`,
    currency: 'USD',
    active: row.active === true,
    createdAt: toIso(row.created_at as Date | string) ?? '',
    updatedAt: toIso(row.updated_at as Date | string) ?? '',
  };
}

export function orderSummaryDto(
  order: FinanceOrderRow,
  company: FinanceCompanyRow
): OrderSummaryDto {
  return {
    id: order.id,
    orderNo: order.order_no,
    companyId: order.company_id,
    customerCode: company.customer_code,
    customerName: company.short_name,
    status: order.status,
    orderTotalCents: order.final_total_cents ?? 0,
    financialState: order.financial_state,
    riskState: order.risk_state,
  };
}

const RECEIPT_SELECT = `
  SELECT r.id, r.order_id, r.company_id, r.bank_account_id, r.bank_reference,
         r.payer_name, r.amount_cents, r.received_at, r.voucher_storage_key,
         r.voucher_mime_type, r.voucher_byte_size, r.voucher_sha256, r.note,
         r.status, r.reversed_at, r.recorded_by_label, r.recorded_at,
         o.order_no, c.customer_code, c.short_name AS customer_name,
         b.code AS bank_code, b.display_name AS bank_display_name,
         b.bank_name AS bank_name, b.account_last4 AS bank_last4,
         a.id AS allocation_id, a.goods_amount_cents, a.overpayment_cents,
         a.applied_settlement_id, a.allocated_by_label, a.allocated_at,
         a.reversed_at AS allocation_reversed_at
    FROM receipts r
    JOIN orders o ON o.id = r.order_id
    JOIN customer_companies c ON c.id = r.company_id
    JOIN finance_bank_accounts b ON b.id = r.bank_account_id
    LEFT JOIN receipt_allocations a ON a.receipt_id = r.id`;

function mapReceiptRow(row: Record<string, unknown>): ReceiptDto {
  const last4 = String(row.bank_last4 ?? '');
  return {
    id: String(row.id),
    orderId: String(row.order_id),
    orderNo: String(row.order_no),
    companyId: String(row.company_id),
    customerCode: String(row.customer_code),
    customerName: String(row.customer_name),
    bankAccountId: String(row.bank_account_id),
    bankAccount: {
      id: String(row.bank_account_id),
      code: String(row.bank_code),
      displayName: String(row.bank_display_name),
      bankName: String(row.bank_name),
      accountLast4: last4,
      accountMasked: `•••• ${last4}`,
    },
    bankReference: String(row.bank_reference),
    payerName: String(row.payer_name),
    amountCents: Number(row.amount_cents),
    currency: 'USD',
    receivedAt: toIso(row.received_at as Date | string) ?? '',
    status: row.status === 'REVERSED' ? 'REVERSED' : 'ACTIVE',
    reversedAt: toIso(row.reversed_at as Date | string | null),
    note: String(row.note ?? ''),
    voucher: {
      storageKey: String(row.voucher_storage_key),
      mimeType: String(row.voucher_mime_type),
      byteSize: Number(row.voucher_byte_size),
      sha256: String(row.voucher_sha256),
    },
    allocation: row.allocation_id
      ? {
          id: String(row.allocation_id),
          goodsAmountCents: Number(row.goods_amount_cents ?? 0),
          overpaymentCents: Number(row.overpayment_cents ?? 0),
          appliedSettlementId: row.applied_settlement_id
            ? String(row.applied_settlement_id)
            : null,
          reversedAt: toIso(row.allocation_reversed_at as Date | string | null),
          allocatedByLabel: String(row.allocated_by_label ?? ''),
          allocatedAt: toIso(row.allocated_at as Date | string) ?? '',
        }
      : null,
    recordedByLabel: String(row.recorded_by_label),
    recordedAt: toIso(row.recorded_at as Date | string) ?? '',
  };
}

const FEE_SELECT = `
  SELECT f.id, f.order_id, f.company_id, f.amount_cents, f.reason, f.bank_reference,
         f.evidence_storage_key, f.evidence_sha256, f.status,
         f.requested_by_label, f.requested_at, f.decided_by_label, f.decided_at,
         f.decision_note, f.applied_settlement_id, f.applied_at,
         o.order_no, c.customer_code, c.short_name AS customer_name
    FROM fee_approvals f
    JOIN orders o ON o.id = f.order_id
    JOIN customer_companies c ON c.id = f.company_id`;

function mapFeeRow(row: Record<string, unknown>): FeeApprovalDto {
  const evidenceKey = row.evidence_storage_key ? String(row.evidence_storage_key) : null;
  return {
    id: String(row.id),
    orderId: String(row.order_id),
    orderNo: String(row.order_no),
    companyId: String(row.company_id),
    customerCode: String(row.customer_code),
    customerName: String(row.customer_name),
    amountCents: Number(row.amount_cents),
    reason: String(row.reason),
    bankReference: row.bank_reference === null || row.bank_reference === undefined
      ? null
      : String(row.bank_reference),
    status: String(row.status) as FeeApprovalDto['status'],
    requestedByLabel: String(row.requested_by_label),
    requestedAt: toIso(row.requested_at as Date | string) ?? '',
    decidedByLabel: row.decided_by_label ? String(row.decided_by_label) : null,
    decidedAt: toIso(row.decided_at as Date | string | null),
    decisionNote: row.decision_note ? String(row.decision_note) : null,
    appliedSettlementId: row.applied_settlement_id
      ? String(row.applied_settlement_id)
      : null,
    appliedAt: toIso(row.applied_at as Date | string | null),
    evidence: evidenceKey
      ? {
          storageKey: evidenceKey,
          mimeType: 'application/octet-stream',
          byteSize: 0,
          sha256: String(row.evidence_sha256 ?? ''),
        }
      : null,
  };
}

export async function loadReceiptDto(client: Queryable, receiptId: string): Promise<ReceiptDto> {
  const result = await client.query<Record<string, unknown>>(
    `${RECEIPT_SELECT} WHERE r.id = $1`,
    [receiptId]
  );
  const row = result.rows[0];
  if (!row) throw notFound('Receipt not found.');
  return mapReceiptRow(row);
}

export async function loadFeeDto(client: Queryable, feeId: string): Promise<FeeApprovalDto> {
  const result = await client.query<Record<string, unknown>>(
    `${FEE_SELECT} WHERE f.id = $1`,
    [feeId]
  );
  const row = result.rows[0];
  if (!row) throw notFound('Fee approval not found.');
  return mapFeeRow(row);
}

/** Scope check for single finance rows that carry a company_id. */
export async function assertRowScope(
  client: Pick<PoolClient, 'query'>,
  auth: AuthContext,
  companyId: string
): Promise<void> {
  if (hasAllOrderScope(auth)) return;
  const result = await client.query<{ id: string }>(
    `SELECT id FROM customer_companies WHERE id = $1 AND assigned_sales_user_id = $2`,
    [companyId, auth.user.id]
  );
  if (result.rowCount !== 1) throw notFound();
}

// ---------------------------------------------------------------------------
// P18 · Bank accounts (masked only)
// ---------------------------------------------------------------------------

export async function listBankAccounts(pool: DbPool): Promise<BankAccountDto[]> {
  const result = await pool.query<Record<string, unknown>>(
    `SELECT id, code, display_name, bank_name, account_last4, active, created_at, updated_at
       FROM finance_bank_accounts ORDER BY active DESC, code ASC`
  );
  return result.rows.map(mapBankAccount);
}

export async function getBankAccount(pool: DbPool, idRaw: unknown): Promise<BankAccountDto> {
  const id = requireUuid(idRaw, 'bankAccountId');
  const result = await pool.query<Record<string, unknown>>(
    `SELECT id, code, display_name, bank_name, account_last4, active, created_at, updated_at
       FROM finance_bank_accounts WHERE id = $1`,
    [id]
  );
  const row = result.rows[0];
  if (!row) throw notFound('Bank account not found.');
  return mapBankAccount(row);
}

function parseAccountLast4(value: unknown): string {
  if (typeof value !== 'string' || !/^[0-9]{4}$/.test(value.trim())) {
    throw invalid('accountLast4 must be exactly four digits.');
  }
  return value.trim();
}

export async function createBankAccount(
  pool: DbPool,
  config: AuthConfig,
  req: Request,
  input: {
    code: unknown;
    displayName: unknown;
    bankName: unknown;
    accountLast4: unknown;
    active?: unknown;
    idempotencyKey?: unknown;
  }
): Promise<{ bankAccount: BankAccountDto; idempotentReplay?: boolean }> {
  const auth = req.auth!;
  const key = resolveIdempotencyKey(input.idempotencyKey, req.get('Idempotency-Key'));
  const code = requireText(input.code, 'code', 2, 32).toUpperCase();
  if (!/^[A-Z0-9][A-Z0-9_-]{1,31}$/.test(code)) {
    throw invalid('code must match ^[A-Z0-9][A-Z0-9_-]{1,31}$.');
  }
  const displayName = requireText(input.displayName, 'displayName', 1, 120);
  const bankName = requireText(input.bankName, 'bankName', 1, 120);
  const accountLast4 = parseAccountLast4(input.accountLast4);
  if (input.active !== undefined && typeof input.active !== 'boolean') {
    throw invalid('active must be a boolean.');
  }
  const active = input.active === undefined ? true : (input.active as boolean);
  const digest = payloadDigest({ code, displayName, bankName, accountLast4, active });

  return withTransaction(pool, async client => {
    await assertAnyCurrentPermission(client, auth, ['finance.bank_accounts.manage']);
    await lockIdempotencyKey(client, 'finance.bank_account.save', auth, key);
    const replay = await replayV1Idempotent<{ bankAccount: BankAccountDto }>(
      client,
      'finance.bank_account.save',
      auth,
      key,
      digest
    );
    if (replay) return markReplay(replay);
    const duplicate = await client.query('SELECT 1 FROM finance_bank_accounts WHERE code = $1', [code]);
    if (duplicate.rowCount && duplicate.rowCount > 0) {
      throw conflict('duplicate_bank_account_code', 'A bank account with this code already exists.');
    }
    const id = randomUUID();
    await client.query(
      `INSERT INTO finance_bank_accounts
        (id, code, display_name, bank_name, account_last4, currency, active,
         created_by_user_id, updated_by_user_id)
       VALUES ($1, $2, $3, $4, $5, 'USD', $6, $7, $7)`,
      [id, code, displayName, bankName, accountLast4, active, auth.user.id]
    );
    const bankAccount = await getBankAccount(client as unknown as DbPool, id);
    await auditFinance(client, req, {
      action: 'FINANCE_BANK_ACCOUNT_CREATED',
      targetType: 'finance_bank_account',
      targetId: id,
      details: { code, bankName, accountLast4 },
      afterData: { code, displayName, bankName, accountLast4, active },
    });
    const result = { bankAccount, idempotentReplay: false };
    await storeV1Idempotent(client, 'finance.bank_account.save', auth, key, digest, { type: 'finance_bank_account', id }, result);
    return result;
  });
}

export async function updateBankAccount(
  pool: DbPool,
  config: AuthConfig,
  req: Request,
  idRaw: unknown,
  input: {
    displayName?: unknown;
    bankName?: unknown;
    accountLast4?: unknown;
    active?: unknown;
    idempotencyKey?: unknown;
  }
): Promise<{ bankAccount: BankAccountDto; idempotentReplay?: boolean }> {
  const auth = req.auth!;
  const id = requireUuid(idRaw, 'bankAccountId');
  const key = resolveIdempotencyKey(input.idempotencyKey, req.get('Idempotency-Key'));
  const displayName = input.displayName === undefined ? undefined : requireText(input.displayName, 'displayName', 1, 120);
  const bankName = input.bankName === undefined ? undefined : requireText(input.bankName, 'bankName', 1, 120);
  const accountLast4 = input.accountLast4 === undefined ? undefined : parseAccountLast4(input.accountLast4);
  if (input.active !== undefined && typeof input.active !== 'boolean') {
    throw invalid('active must be a boolean.');
  }
  const active = input.active as boolean | undefined;
  if (displayName === undefined && bankName === undefined && accountLast4 === undefined && active === undefined) {
    throw invalid('At least one editable field is required.');
  }
  const digest = payloadDigest({ id, displayName: displayName ?? null, bankName: bankName ?? null, accountLast4: accountLast4 ?? null, active: active ?? null });

  return withTransaction(pool, async client => {
    await assertAnyCurrentPermission(client, auth, ['finance.bank_accounts.manage']);
    await lockIdempotencyKey(client, 'finance.bank_account.save', auth, key);
    const replay = await replayV1Idempotent<{ bankAccount: BankAccountDto }>(client, 'finance.bank_account.save', auth, key, digest);
    if (replay) return markReplay(replay);
    const existing = await client.query<Record<string, unknown>>(
      `SELECT id, code, display_name, bank_name, account_last4, active, created_at, updated_at
         FROM finance_bank_accounts WHERE id = $1 FOR UPDATE`,
      [id]
    );
    const before = existing.rows[0];
    if (!before) throw notFound('Bank account not found.');
    await client.query(
      `UPDATE finance_bank_accounts
          SET display_name = $2, bank_name = $3, account_last4 = $4, active = $5,
              updated_by_user_id = $6, updated_at = now()
        WHERE id = $1`,
      [
        id,
        displayName ?? String(before.display_name),
        bankName ?? String(before.bank_name),
        accountLast4 ?? String(before.account_last4),
        active ?? (before.active === true),
        auth.user.id,
      ]
    );
    const bankAccount = await getBankAccount(client as unknown as DbPool, id);
    await auditFinance(client, req, {
      action: 'FINANCE_BANK_ACCOUNT_UPDATED',
      targetType: 'finance_bank_account',
      targetId: id,
      details: { code: bankAccount.code },
      beforeData: {
        displayName: String(before.display_name),
        bankName: String(before.bank_name),
        accountLast4: String(before.account_last4),
        active: before.active === true,
      },
      afterData: {
        displayName: bankAccount.displayName,
        bankName: bankAccount.bankName,
        accountLast4: bankAccount.accountLast4,
        active: bankAccount.active,
      },
    });
    const result = { bankAccount, idempotentReplay: false };
    await storeV1Idempotent(client, 'finance.bank_account.save', auth, key, digest, { type: 'finance_bank_account', id }, result);
    return result;
  });
}

// ---------------------------------------------------------------------------
// P18 · Receipts
// ---------------------------------------------------------------------------

export interface ReceiptListQuery {
  orderId?: string;
  companyId?: string;
  status?: string;
  from?: string;
  to?: string;
  limit?: string;
  offset?: string;
}

export async function listReceipts(
  pool: DbPool,
  auth: AuthContext,
  query: ReceiptListQuery
): Promise<{ receipts: ReceiptDto[]; total: number }> {
  const { limit, offset } = parseLimitOffset(query.limit, query.offset);
  const params: unknown[] = [];
  const where: string[] = [];
  if (query.orderId) {
    const locked = await loadFinanceOrderForRead(pool, auth, query.orderId);
    params.push(locked.order.id);
    where.push(`r.order_id = $${params.length}`);
  }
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
    if (query.status !== 'ACTIVE' && query.status !== 'REVERSED') {
      throw invalid('status must be ACTIVE or REVERSED.');
    }
    params.push(query.status);
    where.push(`r.status = $${params.length}`);
  }
  const range = optionalDateRange(query.from, query.to);
  if (range.from) {
    params.push(range.from);
    where.push(`r.received_at >= $${params.length}`);
  }
  if (range.toExclusive) {
    params.push(range.toExclusive);
    where.push(`r.received_at < $${params.length}`);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const totalResult = await pool.query<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM receipts r ${whereSql}`,
    params
  );
  const rows = await pool.query<Record<string, unknown>>(
    `${RECEIPT_SELECT} ${whereSql} ORDER BY r.received_at DESC, r.recorded_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, limit, offset]
  );
  return { receipts: rows.rows.map(mapReceiptRow), total: Number(totalResult.rows[0]?.count ?? '0') };
}

export async function getReceipt(
  pool: DbPool,
  auth: AuthContext,
  idRaw: unknown
): Promise<ReceiptDto> {
  const id = requireUuid(idRaw, 'receiptId');
  const result = await pool.query<Record<string, unknown>>(`${RECEIPT_SELECT} WHERE r.id = $1`, [id]);
  const row = result.rows[0];
  if (!row) throw notFound('Receipt not found.');
  await assertRowScope(pool, auth, String(row.company_id));
  return mapReceiptRow(row);
}

interface LockedBankAccount {
  id: string;
  code: string;
  active: boolean;
  currency: string;
}

async function lockBankAccount(client: PoolClient, id: string): Promise<LockedBankAccount> {
  const result = await client.query<{ id: string; code: string; active: boolean; currency: string }>(
    `SELECT id, code, active, currency FROM finance_bank_accounts WHERE id = $1 FOR SHARE`,
    [id]
  );
  const row = result.rows[0];
  if (!row) throw invalid('bankAccountId does not reference an existing bank account.', 'invalid_bank_account');
  if (row.active !== true) {
    throw conflict('bank_account_inactive', 'The selected bank account is inactive.');
  }
  return row;
}

export interface CreateReceiptInput {
  orderId?: unknown;
  bankAccountId?: unknown;
  bankReference?: unknown;
  payerName?: unknown;
  amountCents?: unknown;
  receivedAt?: unknown;
  voucher?: unknown;
  note?: unknown;
  allocation?: unknown;
  currency?: unknown;
  idempotencyKey?: unknown;
}

export interface CreateReceiptResult {
  receipt: ReceiptDto;
  allocation: ReceiptAllocationDto;
  order: OrderSummaryDto;
  financialState: string;
  idempotentReplay?: boolean;
}

function parseReceiptAmounts(
  allocationRaw: unknown,
  amountCents: number,
  remainingCents: number
): { goodsAmountCents: number; overpaymentCents: number } {
  if (allocationRaw === undefined || allocationRaw === null) {
    const goods = Math.min(amountCents, Math.max(0, remainingCents));
    return { goodsAmountCents: goods, overpaymentCents: amountCents - goods };
  }
  if (typeof allocationRaw !== 'object' || Array.isArray(allocationRaw)) {
    throw invalid('allocation must be an object with goodsAmountCents and overpaymentCents.');
  }
  const source = allocationRaw as Record<string, unknown>;
  const goods = requireCentsInput(source.goodsAmountCents, 'allocation.goodsAmountCents', { min: 0 });
  const overpay = requireCentsInput(source.overpaymentCents, 'allocation.overpaymentCents', { min: 0 });
  if (goods + overpay !== amountCents) {
    throw invalid('allocation.goodsAmountCents + allocation.overpaymentCents must equal amountCents.', 'invalid_allocation');
  }
  if (goods > Math.max(0, remainingCents)) {
    throw conflict(
      'allocation_exceeds_outstanding',
      'The goods allocation exceeds the current outstanding amount for this order.',
      { goodsAmountCents: goods, outstandingCents: Math.max(0, remainingCents) }
    );
  }
  return { goodsAmountCents: goods, overpaymentCents: overpay };
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === '23505'
  );
}

export async function createReceipt(
  pool: DbPool,
  config: AuthConfig,
  req: Request,
  input: CreateReceiptInput,
  mediaRoot: string
): Promise<CreateReceiptResult> {
  const auth = req.auth!;
  const key = resolveIdempotencyKey(input.idempotencyKey, req.get('Idempotency-Key'));
  if (
    input.currency !== undefined &&
    input.currency !== null &&
    input.currency !== '' &&
    String(input.currency).trim().toUpperCase() !== 'USD'
  ) {
    throw invalid('Only USD receipts are supported.', 'currency_not_supported');
  }
  const orderId = requireUuid(input.orderId, 'orderId');
  const bankAccountId = requireUuid(input.bankAccountId, 'bankAccountId');
  const bankReference = requireText(input.bankReference, 'bankReference', 1, 128);
  const payerName = requireText(input.payerName, 'payerName', 1, 200);
  const amountCents = requireCentsInput(input.amountCents, 'amountCents', { min: 1 });
  const receivedAt = parseIsoTimestamp(input.receivedAt, 'receivedAt');
  const note = optionalText(input.note, 'note', 1000) ?? '';
  const voucher: StoredVoucher = await verifyVoucherInput(input.voucher, mediaRoot);
  const rawAllocation =
    input.allocation === undefined || input.allocation === null
      ? null
      : input.allocation;
  if (rawAllocation !== null) {
    if (typeof rawAllocation !== 'object' || Array.isArray(rawAllocation)) {
      throw invalid('allocation must be an object with goodsAmountCents and overpaymentCents.');
    }
    const source = rawAllocation as Record<string, unknown>;
    const goods = requireCentsInput(source.goodsAmountCents, 'allocation.goodsAmountCents', { min: 0 });
    const overpay = requireCentsInput(source.overpaymentCents, 'allocation.overpaymentCents', { min: 0 });
    if (goods + overpay !== amountCents) {
      throw invalid('allocation.goodsAmountCents + allocation.overpaymentCents must equal amountCents.', 'invalid_allocation');
    }
  }
  const digest = payloadDigest({
    orderId,
    bankAccountId,
    bankReference,
    payerName,
    amountCents,
    receivedAt: receivedAt.toISOString(),
    note,
    voucher: { storageKey: voucher.storageKey, sha256: voucher.sha256 },
    allocation: rawAllocation
      ? {
          goodsAmountCents: Number((rawAllocation as Record<string, unknown>).goodsAmountCents),
          overpaymentCents: Number((rawAllocation as Record<string, unknown>).overpaymentCents),
        }
      : null,
  });

  return withTransaction(pool, async client => {
    const { order, company } = await lockFinanceOrder(client, auth, orderId, 'finance.receipt.write');
    await lockIdempotencyKey(client, 'finance.receipt.create', auth, key);
    const replay = await replayV1Idempotent<CreateReceiptResult>(client, 'finance.receipt.create', auth, key, digest);
    if (replay) return markReplay(replay);

    if (!order.confirmed_at || !order.final_total_cents || order.final_total_cents <= 0) {
      throw conflict('order_not_payable', 'Only confirmed orders with a final total can receive payments.');
    }
    if (order.status === 'CANCELLED') {
      throw conflict('order_not_payable', 'Cancelled orders cannot receive new payments.');
    }
    await lockBankAccount(client, bankAccountId);
    const math = await computeFinanceMath(client, order.id);
    if (math.activeSettlement) {
      throw conflict(
        'order_already_settled',
        'This order already has an ACTIVE settlement; record a refund or review instead of a new receipt.'
      );
    }
    const remaining = math.orderTotalCents - math.effectiveGoodsCashCents - math.approvedUnappliedFeesCents;
    const allocation = parseReceiptAmounts(rawAllocation, amountCents, remaining);

    const duplicate = await client.query(
      `SELECT 1 FROM receipts WHERE bank_account_id = $1 AND bank_reference = $2`,
      [bankAccountId, bankReference]
    );
    if (duplicate.rowCount && duplicate.rowCount > 0) {
      throw conflict('duplicate_bank_reference', 'This bank reference has already been recorded for the selected account.');
    }

    const receiptId = randomUUID();
    const allocationId = randomUUID();
    const label = actorLabel(auth);
    try {
      await client.query(
        `INSERT INTO receipts
          (id, order_id, company_id, bank_account_id, bank_reference, payer_name,
           amount_cents, currency, received_at, voucher_storage_key, voucher_mime_type,
           voucher_byte_size, voucher_sha256, note, status, recorded_by_user_id, recorded_by_label)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'USD', $8, $9, $10, $11, $12, $13, 'ACTIVE', $14, $15)`,
        [
          receiptId,
          order.id,
          company.id,
          bankAccountId,
          bankReference,
          payerName,
          amountCents,
          receivedAt,
          voucher.storageKey,
          voucher.mimeType,
          voucher.byteSize,
          voucher.sha256,
          note,
          auth.user.id,
          label,
        ]
      );
      await client.query(
        `INSERT INTO receipt_allocations
          (id, receipt_id, order_id, company_id, receipt_amount_cents, goods_amount_cents,
           overpayment_cents, allocated_by_user_id, allocated_by_label)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          allocationId,
          receiptId,
          order.id,
          company.id,
          amountCents,
          allocation.goodsAmountCents,
          allocation.overpaymentCents,
          auth.user.id,
          label,
        ]
      );
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw conflict('duplicate_bank_reference', 'This bank reference has already been recorded for the selected account.');
      }
      throw error;
    }

    const refreshed = await refreshOrderFinancialState(client, order.id);
    const eventBase = {
      orderId: order.id,
      companyId: company.id,
      actorId: auth.user.id,
      actorLabel: label,
      sourceType: 'RECEIPT',
      sourceId: receiptId,
    };
    await insertFinanceEvent(client, {
      ...eventBase,
      eventType: 'RECEIPT_RECORDED',
      fromFinancialState: refreshed.from,
      toFinancialState: refreshed.to,
      amountCents,
      details: {
        receiptId,
        bankReferenceLast4: bankReference.slice(-4),
        payerName,
        receivedAt: receivedAt.toISOString(),
      },
    });
    await insertFinanceEvent(client, {
      ...eventBase,
      eventType: 'ALLOCATION_RECORDED',
      fromFinancialState: refreshed.to,
      toFinancialState: refreshed.to,
      amountCents,
      details: {
        allocationId,
        receiptId,
        goodsAmountCents: allocation.goodsAmountCents,
        overpaymentCents: allocation.overpaymentCents,
      },
    });
    if (allocation.overpaymentCents > 0) {
      await insertFinanceEvent(client, {
        ...eventBase,
        eventType: 'OVERPAYMENT_DETECTED',
        fromFinancialState: refreshed.to,
        toFinancialState: refreshed.to,
        amountCents: allocation.overpaymentCents,
        details: { receiptId, allocationId, source: 'receipt' },
      });
    }

    const orderNo = order.order_no;
    await emitOutbox(client, {
      eventType: 'PAYMENT_RECORDED',
      aggregateType: 'receipt',
      aggregateId: receiptId,
      orderId: order.id,
      companyId: company.id,
      data: {
        orderId: order.id,
        orderNo,
        customerName: company.short_name,
        amountUsd: usd(amountCents),
      },
      dedupeSeed: `receipt:${receiptId}`,
    });
    if (allocation.overpaymentCents > 0) {
      await emitOutbox(client, {
        eventType: 'OVERPAYMENT_RECORDED',
        aggregateType: 'receipt',
        aggregateId: receiptId,
        orderId: order.id,
        companyId: company.id,
        data: {
          orderId: order.id,
          orderNo,
          customerName: company.short_name,
          amountUsd: usd(allocation.overpaymentCents),
        },
        dedupeSeed: `overpayment:${receiptId}`,
      });
    }

    await auditFinance(client, req, {
      action: 'FINANCE_RECEIPT_RECORDED',
      targetType: 'receipt',
      targetId: receiptId,
      details: {
        orderId: order.id,
        orderNo,
        amountCents,
        goodsAmountCents: allocation.goodsAmountCents,
        overpaymentCents: allocation.overpaymentCents,
        bankAccountId,
        bankReferenceLast4: bankReference.slice(-4),
        voucherSha256: voucher.sha256,
        financialState: refreshed.to,
      },
      afterData: {
        receiptId,
        orderId: order.id,
        amountCents,
        goodsAmountCents: allocation.goodsAmountCents,
        overpaymentCents: allocation.overpaymentCents,
        financialState: refreshed.to,
      },
    });

    const receipt = await loadReceiptDto(client, receiptId);
    const updatedOrder = await client.query<Record<string, unknown>>(
      'SELECT financial_state, risk_state, status FROM orders WHERE id = $1',
      [order.id]
    );
    const result: CreateReceiptResult = {
      receipt,
      allocation: receipt.allocation!,
      order: orderSummaryDto(
        {
          ...order,
          financial_state: String(updatedOrder.rows[0]?.financial_state ?? refreshed.to),
          risk_state: String(updatedOrder.rows[0]?.risk_state ?? order.risk_state),
          status: String(updatedOrder.rows[0]?.status ?? order.status),
        },
        company
      ),
      financialState: refreshed.to,
      idempotentReplay: false,
    };
    await storeV1Idempotent(client, 'finance.receipt.create', auth, key, digest, { type: 'receipt', id: receiptId }, result);
    return result;
  });
}

// ---------------------------------------------------------------------------
// P19 · Fee approvals
// ---------------------------------------------------------------------------

export interface FeeApprovalListQuery {
  orderId?: string;
  companyId?: string;
  status?: string;
  limit?: string;
  offset?: string;
}

const FEE_STATUSES = ['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED'];

export async function listFeeApprovals(
  pool: DbPool,
  auth: AuthContext,
  query: FeeApprovalListQuery
): Promise<{ feeApprovals: FeeApprovalDto[]; total: number }> {
  const { limit, offset } = parseLimitOffset(query.limit, query.offset);
  const params: unknown[] = [];
  const where: string[] = [];
  if (query.orderId) {
    const locked = await loadFinanceOrderForRead(pool, auth, query.orderId);
    params.push(locked.order.id);
    where.push(`f.order_id = $${params.length}`);
  }
  if (query.companyId) {
    const companyId = requireUuid(query.companyId, 'companyId');
    await assertCompanyScope(pool, auth, companyId);
    params.push(companyId);
    where.push(`f.company_id = $${params.length}`);
  } else {
    const scope = await resolveCompanyScope(pool, auth);
    where.push(scopeSql(scope, 'f.company_id', params));
  }
  if (query.status) {
    if (!FEE_STATUSES.includes(query.status)) throw invalid(`status must be one of: ${FEE_STATUSES.join(', ')}.`);
    params.push(query.status);
    where.push(`f.status = $${params.length}`);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const total = await pool.query<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM fee_approvals f ${whereSql}`,
    params
  );
  const rows = await pool.query<Record<string, unknown>>(
    `${FEE_SELECT} ${whereSql} ORDER BY f.requested_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, limit, offset]
  );
  return { feeApprovals: rows.rows.map(mapFeeRow), total: Number(total.rows[0]?.count ?? '0') };
}

export async function getFeeApproval(
  pool: DbPool,
  auth: AuthContext,
  idRaw: unknown
): Promise<FeeApprovalDto> {
  const id = requireUuid(idRaw, 'feeApprovalId');
  const result = await pool.query<Record<string, unknown>>(`${FEE_SELECT} WHERE f.id = $1`, [id]);
  const row = result.rows[0];
  if (!row) throw notFound('Fee approval not found.');
  await assertRowScope(pool, auth, String(row.company_id));
  return mapFeeRow(row);
}

export interface CreateFeeApprovalInput {
  orderId?: unknown;
  amountCents?: unknown;
  reason?: unknown;
  bankReference?: unknown;
  evidence?: unknown;
  idempotencyKey?: unknown;
}

export async function createFeeApproval(
  pool: DbPool,
  config: AuthConfig,
  req: Request,
  input: CreateFeeApprovalInput,
  mediaRoot: string
): Promise<{ feeApproval: FeeApprovalDto; idempotentReplay?: boolean }> {
  const auth = req.auth!;
  const key = resolveIdempotencyKey(input.idempotencyKey, req.get('Idempotency-Key'));
  const orderId = requireUuid(input.orderId, 'orderId');
  const amountCents = requireCentsInput(input.amountCents, 'amountCents', { min: 1 });
  const reason = requireText(input.reason, 'reason', 1, 1000);
  const bankReference = optionalText(input.bankReference, 'bankReference', 128);
  const evidence =
    input.evidence === undefined || input.evidence === null
      ? null
      : await verifyVoucherInput(input.evidence, mediaRoot);
  const digest = payloadDigest({
    orderId,
    amountCents,
    reason,
    bankReference,
    evidence: evidence ? { storageKey: evidence.storageKey, sha256: evidence.sha256 } : null,
  });

  return withTransaction(pool, async client => {
    const { order, company } = await lockFinanceOrder(client, auth, orderId, [
      'finance.fee.approve',
      'finance.receipt.write',
      'finance.reconcile',
    ]);
    await lockIdempotencyKey(client, 'finance.fee.create', auth, key);
    const replay = await replayV1Idempotent<{ feeApproval: FeeApprovalDto }>(client, 'finance.fee.create', auth, key, digest);
    if (replay) return markReplay(replay);

    if (!order.confirmed_at || !order.final_total_cents || order.final_total_cents <= 0) {
      throw conflict('order_not_payable', 'Only confirmed orders with a final total can request a fee approval.');
    }
    if (order.status === 'CANCELLED') {
      throw conflict('order_not_payable', 'Cancelled orders cannot request a fee approval.');
    }
    const math = await computeFinanceMath(client, order.id);
    if (math.activeSettlement) {
      throw conflict('order_already_settled', 'This order already has an ACTIVE settlement.');
    }
    if (bankReference) {
      const duplicate = await client.query(
        `SELECT 1 FROM fee_approvals
          WHERE order_id = $1 AND bank_reference = $2 AND status IN ('PENDING', 'APPROVED')`,
        [order.id, bankReference]
      );
      if (duplicate.rowCount && duplicate.rowCount > 0) {
        throw conflict('duplicate_fee_reference', 'A fee approval with this bank reference already exists for the order.');
      }
    }
    const outstanding = math.orderTotalCents - math.effectiveGoodsCashCents - math.approvedUnappliedFeesCents;
    if (amountCents > outstanding) {
      throw conflict(
        'fee_exceeds_outstanding',
        'The requested fee exceeds the order outstanding amount.',
        { outstandingCents: Math.max(0, outstanding) }
      );
    }

    const feeId = randomUUID();
    const label = actorLabel(auth);
    await client.query(
      `INSERT INTO fee_approvals
        (id, order_id, company_id, amount_cents, reason, bank_reference,
         evidence_storage_key, evidence_sha256, status, requested_by_user_id,
         requested_by_label)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'PENDING', $9, $10)`,
      [
        feeId,
        order.id,
        company.id,
        amountCents,
        reason,
        bankReference,
        evidence?.storageKey ?? null,
        evidence?.sha256 ?? null,
        auth.user.id,
        label,
      ]
    );
    await insertFinanceEvent(client, {
      orderId: order.id,
      companyId: company.id,
      eventType: 'FEE_REQUESTED',
      fromFinancialState: order.financial_state,
      toFinancialState: order.financial_state,
      amountCents,
      details: { feeApprovalId: feeId, reason, bankReference: bankReference ? `***${bankReference.slice(-4)}` : null },
      actorId: auth.user.id,
      actorLabel: label,
      sourceType: 'FEE_APPROVAL',
      sourceId: feeId,
    });
    await emitOutbox(client, {
      eventType: 'FEE_APPROVAL_REQUESTED',
      aggregateType: 'fee_approval',
      aggregateId: feeId,
      orderId: order.id,
      companyId: company.id,
      data: { orderId: order.id, orderNo: order.order_no, customerName: company.short_name, amountUsd: usd(amountCents) },
      dedupeSeed: `fee:${feeId}:requested`,
    });
    await auditFinance(client, req, {
      action: 'FINANCE_FEE_REQUESTED',
      targetType: 'fee_approval',
      targetId: feeId,
      details: { orderId: order.id, orderNo: order.order_no, amountCents, hasEvidence: Boolean(evidence) },
      afterData: { feeApprovalId: feeId, orderId: order.id, amountCents, status: 'PENDING' },
    });
    const feeApproval = await loadFeeDto(client, feeId);
    const result = { feeApproval, idempotentReplay: false };
    await storeV1Idempotent(client, 'finance.fee.create', auth, key, digest, { type: 'fee_approval', id: feeId }, result);
    return result;
  });
}

export interface FeeDecisionInput {
  decision?: unknown;
  note?: unknown;
  idempotencyKey?: unknown;
}

export async function decideFeeApproval(
  pool: DbPool,
  config: AuthConfig,
  req: Request,
  idRaw: unknown,
  input: FeeDecisionInput
): Promise<{ feeApproval: FeeApprovalDto; order: OrderSummaryDto; financialState: string; idempotentReplay?: boolean }> {
  const auth = req.auth!;
  const feeId = requireUuid(idRaw, 'feeApprovalId');
  const key = resolveIdempotencyKey(input.idempotencyKey, req.get('Idempotency-Key'));
  const decision = (() => {
    if (typeof input.decision !== 'string') throw invalid('decision is required.');
    const upper = input.decision.trim().toUpperCase();
    if (upper === 'APPROVE') return 'APPROVE';
    if (upper === 'REJECT') return 'REJECT';
    if (upper === 'CANCEL') return 'CANCEL';
    throw invalid('decision must be one of: APPROVE, REJECT, CANCEL.');
  })();
  const note = optionalText(input.note, 'note', 1000);
  if (decision === 'REJECT' && !note) {
    throw invalid('Rejecting a fee approval requires a note.', 'decision_note_required');
  }
  const digest = payloadDigest({ feeApprovalId: feeId, decision, note });

  return withTransaction(pool, async client => {
    const pointer = await client.query<{ order_id: string; company_id: string }>(
      'SELECT order_id, company_id FROM fee_approvals WHERE id = $1',
      [feeId]
    );
    const pointerRow = pointer.rows[0];
    if (!pointerRow) throw notFound('Fee approval not found.');
    const { order, company } = await lockFinanceOrder(client, auth, pointerRow.order_id, 'finance.fee.approve');
    await lockIdempotencyKey(client, 'finance.fee.decision', auth, key);
    const replay = await replayV1Idempotent<{ feeApproval: FeeApprovalDto; order: OrderSummaryDto; financialState: string }>(
      client,
      'finance.fee.decision',
      auth,
      key,
      digest
    );
    if (replay) return markReplay(replay);

    const feeResult = await client.query<Record<string, unknown>>(
      `SELECT * FROM fee_approvals WHERE id = $1 AND order_id = $2 FOR UPDATE`,
      [feeId, order.id]
    );
    const fee = feeResult.rows[0];
    if (!fee) throw notFound('Fee approval not found.');
    const status = String(fee.status);
    const label = actorLabel(auth);
    const nextStatus = decision === 'APPROVE' ? 'APPROVED' : decision === 'REJECT' ? 'REJECTED' : 'CANCELLED';
    const eventType = decision === 'APPROVE' ? 'FEE_APPROVED' : decision === 'REJECT' ? 'FEE_REJECTED' : 'FEE_CANCELLED';

    if (decision === 'CANCEL') {
      if (status !== 'APPROVED') {
        throw conflict('fee_not_cancellable', 'Only an APPROVED fee that has not been applied can be cancelled.');
      }
      if (fee.applied_settlement_id) {
        throw conflict('fee_already_applied', 'This fee was already applied to a settlement; reverse the settlement instead.');
      }
    } else if (status !== 'PENDING') {
      throw conflict('fee_not_pending', 'This fee approval has already been decided.');
    }

    if (decision === 'APPROVE') {
      const math = await computeFinanceMath(client, order.id);
      if (math.activeSettlement) {
        throw conflict('order_already_settled', 'This order already has an ACTIVE settlement.');
      }
      const amountCents = Number(fee.amount_cents);
      const outstanding = math.orderTotalCents - math.effectiveGoodsCashCents - math.approvedUnappliedFeesCents;
      if (amountCents > outstanding) {
        throw conflict(
          'fee_exceeds_outstanding',
          'The fee exceeds the current outstanding amount and cannot be approved.',
          { outstandingCents: Math.max(0, outstanding) }
        );
      }
    }

    await client.query(
      `UPDATE fee_approvals
          SET status = $2, decided_by_user_id = $3, decided_by_label = $4,
              decided_at = now(), decision_note = $5, updated_at = now()
        WHERE id = $1`,
      [feeId, nextStatus, auth.user.id, label, note]
    );
    const refreshed = await refreshOrderFinancialState(client, order.id);
    await insertFinanceEvent(client, {
      orderId: order.id,
      companyId: company.id,
      eventType,
      fromFinancialState: refreshed.from,
      toFinancialState: refreshed.to,
      amountCents: Number(fee.amount_cents),
      details: { feeApprovalId: feeId, decision, note: note ?? null },
      actorId: auth.user.id,
      actorLabel: label,
      sourceType: 'FEE_APPROVAL',
      sourceId: feeId,
    });
    const outboxEvent = decision === 'APPROVE' ? 'FEE_APPROVED' : decision === 'REJECT' ? 'FEE_REJECTED' : 'FEE_CANCELLED';
    await emitOutbox(client, {
      eventType: outboxEvent,
      aggregateType: 'fee_approval',
      aggregateId: feeId,
      orderId: order.id,
      companyId: company.id,
      data: { orderId: order.id, orderNo: order.order_no, customerName: company.short_name, amountUsd: usd(Number(fee.amount_cents)) },
      dedupeSeed: `fee:${feeId}:${decision.toLowerCase()}`,
    });
    await auditFinance(client, req, {
      action: `FINANCE_FEE_${decision === 'APPROVE' ? 'APPROVED' : decision === 'REJECT' ? 'REJECTED' : 'CANCELLED'}`,
      targetType: 'fee_approval',
      targetId: feeId,
      details: { orderId: order.id, orderNo: order.order_no, amountCents: Number(fee.amount_cents), decision, note: note ?? null, financialState: refreshed.to },
      reason: note,
      beforeData: { status, appliedSettlementId: fee.applied_settlement_id ?? null },
      afterData: { status: nextStatus, financialState: refreshed.to },
    });
    const feeApproval = await loadFeeDto(client, feeId);
    const updatedOrder = await client.query<Record<string, unknown>>(
      'SELECT financial_state, risk_state, status FROM orders WHERE id = $1',
      [order.id]
    );
    const result = {
      feeApproval,
      order: orderSummaryDto(
        {
          ...order,
          financial_state: String(updatedOrder.rows[0]?.financial_state ?? refreshed.to),
          risk_state: String(updatedOrder.rows[0]?.risk_state ?? order.risk_state),
          status: String(updatedOrder.rows[0]?.status ?? order.status),
        },
        company
      ),
      financialState: refreshed.to,
      idempotentReplay: false,
    };
    await storeV1Idempotent(client, 'finance.fee.decision', auth, key, digest, { type: 'fee_approval', id: feeId }, result);
    return result;
  });
}

// ---------------------------------------------------------------------------
// Private voucher downloads (authenticated + audited)
// ---------------------------------------------------------------------------

export async function downloadReceiptVoucher(
  pool: DbPool,
  req: Request,
  idRaw: unknown,
  mediaRoot: string
): Promise<{ buffer: Buffer; mimeType: string; fileName: string }> {
  const auth = req.auth!;
  const id = requireUuid(idRaw, 'receiptId');
  return withTransaction(pool, async client => {
    const result = await client.query<Record<string, unknown>>(
      `SELECT r.id, r.company_id, r.order_id, r.voucher_storage_key, r.voucher_mime_type, o.order_no
         FROM receipts r JOIN orders o ON o.id = r.order_id WHERE r.id = $1`,
      [id]
    );
    const row = result.rows[0];
    if (!row) throw notFound('Receipt not found.');
    await assertAnyCurrentPermission(client, auth, ['finance.read']);
    await assertRowScope(client, auth, String(row.company_id));
    const file = await readVoucherFile(mediaRoot, String(row.voucher_storage_key));
    await auditFinance(client, req, {
      action: 'FINANCE_VOUCHER_DOWNLOADED',
      targetType: 'receipt',
      targetId: id,
      details: { orderId: String(row.order_id), orderNo: String(row.order_no), voucherKind: 'RECEIPT' },
    });
    return file;
  });
}

export async function downloadFeeEvidence(
  pool: DbPool,
  req: Request,
  idRaw: unknown,
  mediaRoot: string
): Promise<{ buffer: Buffer; mimeType: string; fileName: string }> {
  const auth = req.auth!;
  const id = requireUuid(idRaw, 'feeApprovalId');
  return withTransaction(pool, async client => {
    const result = await client.query<Record<string, unknown>>(
      `SELECT f.id, f.company_id, f.order_id, f.evidence_storage_key, o.order_no
         FROM fee_approvals f JOIN orders o ON o.id = f.order_id WHERE f.id = $1`,
      [id]
    );
    const row = result.rows[0];
    if (!row) throw notFound('Fee approval not found.');
    await assertAnyCurrentPermission(client, auth, ['finance.read', 'finance.fee.approve']);
    await assertRowScope(client, auth, String(row.company_id));
    if (!row.evidence_storage_key) {
      throw new HttpError(404, 'not_found', 'No evidence file is attached to this fee approval.');
    }
    const file = await readVoucherFile(mediaRoot, String(row.evidence_storage_key));
    await auditFinance(client, req, {
      action: 'FINANCE_VOUCHER_DOWNLOADED',
      targetType: 'fee_approval',
      targetId: id,
      details: { orderId: String(row.order_id), orderNo: String(row.order_no), voucherKind: 'FEE_EVIDENCE' },
    });
    return file;
  });
}

export { attachmentDisposition, forbidden, isAdminAuth };
