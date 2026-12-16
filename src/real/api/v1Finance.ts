/**
 * AOKING Direct V1.0 · P18–P29 finance / fulfilment / after-sales API client.
 *
 * Contract source: docs/v1/V1_ARCHITECTURE.md §4.7/§4.8 plus migrations
 * 012/013. Kept separate from `src/real/api.ts` so the V1 finance/ops domain
 * can evolve without touching the legacy 4B client.
 *
 * Conventions:
 * - Writes send `idempotencyKey` in the JSON body (the documented request
 *   shape) and `X-Step-Up-Token` through `apiJson(..., { stepUpToken })`.
 * - Admin routers are the primary read surface; the listed `/api/sales/finance`
 *   and `/api/sales/orders/:id/*` aliases are used for sales-scope writes.
 * - Responses are normalised here so both `{receipt}`-style envelopes and
 *   slightly different camelCase spellings from the backend projections can be
 *   consumed without touching the views.
 * - Private attachments are uploaded through the same raw-body CSRF upload
 *   helper as product images and downloaded through authenticated endpoints;
 *   storage keys are never rendered or turned into public URLs.
 */
import { apiJson, apiUpload, AuthApiError } from '../../auth/api';
import type {
  AfterSalesCaseDto,
  AfterSalesLineDto,
  AfterSalesStatsDto,
  AfterSalesStatsRowDto,
  AttachmentRefDto,
  BankAccountDto,
  BusinessDefaultsDto,
  CartonDto,
  CorrectionLineDto,
  CorrectionLineKind,
  CorrectionRequestDto,
  CustomerAfterSalesCaseDto,
  CustomerDocumentDto,
  CustomerLogisticsDto,
  CustomerOrderFinanceDto,
  CustomerPaymentRecordDto,
  CustomerTimelineDto,
  DeliveryEvidenceDto,
  DispatchAnomalyListDto,
  DispatchAnomalyRecordDto,
  DispatchAnomalyRegistrationResultDto,
  DispatchAnomalyReportInput,
  DispatchDto,
  DocType,
  DocumentDownloadFormat,
  DocumentRequiredRuleDto,
  DocumentTemplateDto,
  DocumentTemplateVersionDto,
  DraftDocumentPatchInput,
  FeeApprovalDto,
  FinanceAnomalyDto,
  FinanceApiErrorInfo,
  FinanceExportDto,
  FinanceExportFormat,
  FinanceExportReportType,
  FinanceOrderLedgerDto,
  FinanceReviewDto,
  FinancialState,
  FulfillmentOverdueScanInput,
  FulfillmentQueueRowDto,
  AfterSalesOverdueCaseDto,
  AfterSalesOverdueScanInput,
  AfterSalesOverdueScanResultDto,
  ShipmentOverdueOrderDto,
  ShipmentOverdueScanResultDto,
  InventoryPickerRowDto,
  LogisticsDto,
  LogisticsHistoryEntryDto,
  OfflinePurchaseDto,
  OrderDocumentDto,
  OrderFinanceEventDto,
  OrderFulfillmentDetailDto,
  PackingCartonInput,
  PackingDto,
  PerformanceLedgerEntryDto,
  PurchaseLedgerEntryDto,
  ReceiptDto,
  ReconciliationRowDto,
  ReconciliationTotalsDto,
  RefundRequestDto,
  ReversalDto,
  RiskFreezeDto,
  SettlementDto,
  V1FinanceScope,
} from '../typesV1Finance';

/* -------------------------------------------------------------------------- */
/* Error helpers                                                              */
/* -------------------------------------------------------------------------- */

export function describeFinanceApiError(err: unknown): FinanceApiErrorInfo {
  if (err instanceof AuthApiError) {
    const envelope = err.details as { error?: { details?: unknown } } | undefined;
    const raw = envelope?.error?.details ?? (err.details as Record<string, unknown> | undefined);
    return {
      status: err.status,
      code: err.code,
      message: err.message,
      details: raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {},
    };
  }
  if (err instanceof Error) {
    return { status: 0, code: 'request_failed', message: err.message, details: {} };
  }
  return { status: 0, code: 'request_failed', message: 'The request failed.', details: {} };
}

export function isFinanceForbiddenError(err: unknown): boolean {
  return err instanceof AuthApiError && err.status === 403;
}

export function financeErrorInfo(err: unknown): FinanceApiErrorInfo {
  return describeFinanceApiError(err);
}

/* -------------------------------------------------------------------------- */
/* Normalisation helpers                                                      */
/* -------------------------------------------------------------------------- */

type Rec = Record<string, unknown>;

function rec(value: unknown): Rec {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Rec) : {};
}

function arr(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function pickString(source: Rec, keys: string[], fallback = ''): string {
  for (const key of keys) {
    const value = source[key];
    if (typeof value === 'string' && value.length > 0) return value;
    if (typeof value === 'number') return String(value);
  }
  return fallback;
}

function pickOptString(source: Rec, keys: string[]): string | undefined {
  for (const key of keys) {
    const value = source[key];
    if (typeof value === 'string' && value.length > 0) return value;
  }
  return undefined;
}

function pickNullableString(source: Rec, keys: string[]): string | null {
  for (const key of keys) {
    const value = source[key];
    if (value === null || value === undefined) continue;
    if (typeof value === 'string') return value;
  }
  return null;
}

function pickNumber(source: Rec, keys: string[], fallback = 0): number {
  for (const key of keys) {
    const value = source[key];
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) {
      return Number(value);
    }
  }
  return fallback;
}

function pickOptNumber(source: Rec, keys: string[]): number | undefined {
  for (const key of keys) {
    const value = source[key];
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) {
      return Number(value);
    }
  }
  return undefined;
}

function pickBool(source: Rec, keys: string[], fallback = false): boolean {
  for (const key of keys) {
    const value = source[key];
    if (typeof value === 'boolean') return value;
  }
  return fallback;
}

function pickOptBool(source: Rec, keys: string[]): boolean | undefined {
  for (const key of keys) {
    if (typeof source[key] === 'boolean') return source[key] as boolean;
  }
  return undefined;
}

/** Find the first array under any of the candidate envelope keys. */
function listFrom<T = unknown>(body: unknown, keys: string[]): T[] {
  if (Array.isArray(body)) return body as T[];
  const source = rec(body);
  for (const key of keys) {
    if (Array.isArray(source[key])) return source[key] as T[];
  }
  const nested = rec(source.data);
  for (const key of keys) {
    if (Array.isArray(nested[key])) return nested[key] as T[];
  }
  return [];
}

/** Unwrap a single entity from `{ receipt }`, `{ item }`, `{ data: {...} }` or the body itself. */
function oneFrom<T = unknown>(body: unknown, keys: string[]): T {
  const source = rec(body);
  for (const key of keys) {
    if (source[key] && typeof source[key] === 'object' && !Array.isArray(source[key])) {
      return source[key] as T;
    }
  }
  const nested = rec(source.data);
  for (const key of keys) {
    if (nested[key] && typeof nested[key] === 'object' && !Array.isArray(nested[key])) {
      return nested[key] as T;
    }
  }
  return body as T;
}

function normalizeAttachment(raw: unknown): AttachmentRefDto | null {
  if (!raw || typeof raw !== 'object') return null;
  const source = rec(raw);
  const nested = rec(source.voucher ?? source.file ?? source.evidence ?? source.attachment);
  const merged = Object.keys(nested).length ? { ...source, ...nested } : source;
  const storageKey = pickOptString(merged, ['storageKey', 'fileStorageKey', 'storage_key', 'key']);
  const mimeType = pickOptString(merged, ['mimeType', 'contentType', 'fileMimeType', 'mime_type']);
  const byteSize = pickOptNumber(merged, ['byteSize', 'size', 'fileByteSize', 'byte_size']);
  const sha256 = pickOptString(merged, ['sha256', 'fileSha256', 'voucherSha256']);
  const fileName = pickOptString(merged, ['fileName', 'originalFilename', 'name']);
  if (!storageKey && !mimeType && !byteSize && !sha256 && !fileName) return null;
  return { storageKey, mimeType, byteSize, sha256, fileName };
}

/* -------------------------------------------------------------------------- */
/* Finance · normalisers                                                      */
/* -------------------------------------------------------------------------- */

export function normalizeBankAccount(raw: unknown): BankAccountDto {
  const source = rec(raw);
  return {
    id: pickString(source, ['id', 'bankAccountId']),
    code: pickString(source, ['code', 'accountCode']),
    displayName: pickString(source, ['displayName', 'name']),
    bankName: pickString(source, ['bankName']),
    accountMasked: pickOptString(source, ['accountMasked', 'masked']),
    accountLast4: pickString(source, ['accountLast4', 'last4']),
    currency: pickString(source, ['currency'], 'USD'),
    active: pickBool(source, ['active', 'isActive'], true),
    createdAt: pickOptString(source, ['createdAt']),
    updatedAt: pickOptString(source, ['updatedAt']),
  };
}

function normalizeReceipt(raw: unknown): ReceiptDto {
  const source = rec(raw);
  const allocationRaw = source.allocation ?? arr(source.allocations)[0];
  const allocation = allocationRaw ? normalizeAllocation(allocationRaw) : null;
  const bankRaw = rec(source.bankAccount ?? source.bank);
  return {
    id: pickString(source, ['id', 'receiptId']),
    orderId: pickString(source, ['orderId']),
    orderNo: pickOptString(source, ['orderNo', 'order_no']),
    companyId: pickOptString(source, ['companyId']),
    companyName: pickOptString(source, ['companyName', 'customerName']),
    bankAccountId: pickString(source, ['bankAccountId', 'bankAccount_id']),
    bankAccount: Object.keys(bankRaw).length
      ? {
          id: pickString(bankRaw, ['id']),
          code: pickString(bankRaw, ['code']),
          displayName: pickString(bankRaw, ['displayName', 'name']),
          bankName: pickString(bankRaw, ['bankName']),
          accountMasked: pickOptString(bankRaw, ['accountMasked', 'masked']),
          accountLast4: pickString(bankRaw, ['accountLast4', 'last4']),
          active: pickBool(bankRaw, ['active'], true),
        }
      : undefined,
    bankReference: pickString(source, ['bankReference', 'reference', 'bank_reference']),
    payerName: pickString(source, ['payerName', 'payer_name']),
    amountCents: pickNumber(source, ['amountCents', 'amount_cents', 'receiptAmountCents']),
    currency: pickString(source, ['currency'], 'USD'),
    receivedAt: pickString(source, ['receivedAt', 'received_at', 'recordedAt']),
    voucher: normalizeAttachment(source.voucher ?? source) ?? undefined,
    note: pickString(source, ['note']),
    status: (pickString(source, ['status'], 'ACTIVE') as ReceiptDto['status']) || 'ACTIVE',
    reversedAt: pickNullableString(source, ['reversedAt']),
    recordedByLabel: pickOptString(source, ['recordedByLabel', 'recordedByName', 'recordedBy']),
    recordedAt: pickOptString(source, ['recordedAt']),
    allocation,
    allocations: arr(source.allocations).map(normalizeAllocation),
  };
}

function normalizeAllocation(raw: unknown): NonNullable<ReceiptDto['allocation']> {
  const source = rec(raw);
  return {
    id: pickOptString(source, ['id']),
    receiptId: pickOptString(source, ['receiptId']),
    orderId: pickOptString(source, ['orderId']),
    receiptAmountCents: pickOptNumber(source, ['receiptAmountCents']),
    goodsAmountCents: pickNumber(source, ['goodsAmountCents', 'goods_amount_cents', 'appliedGoodsCents']),
    overpaymentCents: pickNumber(source, ['overpaymentCents', 'overpayment_cents']),
    appliedSettlementId: pickNullableString(source, ['appliedSettlementId']),
    allocatedByLabel: pickOptString(source, ['allocatedByLabel']),
    allocatedAt: pickOptString(source, ['allocatedAt']),
    reversedAt: pickNullableString(source, ['reversedAt']),
    reversalId: pickNullableString(source, ['reversalId']),
  };
}

function normalizeFeeApproval(raw: unknown): FeeApprovalDto {
  const source = rec(raw);
  return {
    id: pickString(source, ['id', 'feeApprovalId']),
    orderId: pickString(source, ['orderId']),
    orderNo: pickOptString(source, ['orderNo']),
    companyId: pickOptString(source, ['companyId']),
    companyName: pickOptString(source, ['companyName', 'customerName']),
    amountCents: pickNumber(source, ['amountCents']),
    reason: pickString(source, ['reason']),
    bankReference: pickNullableString(source, ['bankReference']),
    evidence: normalizeAttachment(source.evidence ?? source),
    status: (pickString(source, ['status'], 'PENDING') as FeeApprovalDto['status']) || 'PENDING',
    requestedByLabel: pickOptString(source, ['requestedByLabel', 'requestedBy']),
    requestedAt: pickString(source, ['requestedAt']),
    decidedByLabel: pickNullableString(source, ['decidedByLabel', 'decidedBy']),
    decidedAt: pickNullableString(source, ['decidedAt']),
    decisionNote: pickNullableString(source, ['decisionNote']),
    appliedSettlementId: pickNullableString(source, ['appliedSettlementId']),
    appliedAt: pickNullableString(source, ['appliedAt']),
  };
}

function normalizeSettlement(raw: unknown): SettlementDto {
  const source = rec(raw);
  return {
    id: pickString(source, ['id', 'settlementId']),
    orderId: pickString(source, ['orderId']),
    orderNo: pickOptString(source, ['orderNo']),
    companyId: pickOptString(source, ['companyId']),
    companyName: pickOptString(source, ['companyName', 'customerName']),
    settlementSeq: pickNumber(source, ['settlementSeq', 'seq'], 1),
    orderTotalCents: pickNumber(source, ['orderTotalCents', 'order_total_cents']),
    goodsCashCents: pickNumber(source, ['goodsCashCents', 'goods_cash_cents']),
    approvedFeeCents: pickNumber(source, ['approvedFeeCents', 'approved_fee_cents']),
    totalCoveredCents: pickNumber(source, ['totalCoveredCents', 'total_covered_cents']),
    overpaymentPendingCents: pickNumber(source, ['overpaymentPendingCents', 'overpayment_pending_cents']),
    currency: pickOptString(source, ['currency']),
    status: (pickString(source, ['status'], 'ACTIVE') as SettlementDto['status']) || 'ACTIVE',
    settledByLabel: pickOptString(source, ['settledByLabel', 'settledBy']),
    settledAt: pickString(source, ['settledAt', 'createdAt']),
    reversedAt: pickNullableString(source, ['reversedAt']),
    reversalId: pickNullableString(source, ['reversalId']),
  };
}

export function normalizeReconciliationRow(raw: unknown): ReconciliationRowDto {
  const source = rec(raw);
  const orderRaw = rec(source.order);
  const merged = { ...orderRaw, ...source };
  const orderTotalCents = pickNumber(merged, ['orderTotalCents', 'finalTotalCents', 'receivableCents', 'order_total_cents']);
  const effectiveGoodsCashCents = pickNumber(merged, ['effectiveGoodsCashCents', 'effectiveGoodsCents', 'paidGoodsCents', 'goodsCashCents']);
  const approvedUnappliedFeeCents = pickNumber(merged, [
    'approvedUnappliedFeesCents',
    'approvedUnappliedFeeCents',
    'approvedFeeCents',
    'unappliedApprovedFeeCents',
  ]);
  const pendingOverpaymentCents = pickNumber(merged, ['pendingOverpaymentCents', 'overpaymentPendingCents', 'overpaymentCents']);
  const refundedGoodsCents = pickNumber(merged, ['refundedGoodsCents', 'refundedCents', 'executedRefundCents']);
  const refundedOverpaymentCents = pickNumber(merged, ['refundedOverpaymentCents']);
  const coverageCents = pickNumber(
    merged,
    ['coverageCents', 'coveredCents'],
    effectiveGoodsCashCents + approvedUnappliedFeeCents
  );
  return {
    orderId: pickString(merged, ['orderId', 'id']),
    orderNo: pickString(merged, ['orderNo', 'order_no']),
    companyId: pickOptString(merged, ['companyId']),
    companyName: pickOptString(merged, ['companyName', 'customerName']),
    customerName: pickOptString(merged, ['customerName', 'companyName']),
    salesUserName: pickOptString(merged, ['salesUserName', 'salesName', 'ownerName']),
    orderStatus: pickOptString(merged, ['orderStatus']),
    orderTotalCents,
    effectiveGoodsCashCents,
    approvedUnappliedFeeCents,
    appliedFeeCents: pickOptNumber(merged, ['appliedFeeCents']),
    coverageCents,
    outstandingCents: pickNumber(merged, ['outstandingCents', 'unsettledCents', 'balanceCents', 'openCents'], Math.max(0, orderTotalCents - coverageCents)),
    pendingOverpaymentCents,
    refundedCents: refundedGoodsCents + refundedOverpaymentCents,
    refundedGoodsCents,
    refundedOverpaymentCents,
    reversedCents: pickOptNumber(merged, ['reversedCents']),
    receiptsCount: pickOptNumber(merged, ['receiptsCount']),
    lastReceiptAt: pickNullableString(merged, ['lastReceiptAt']),
    settledAt: pickNullableString(merged, ['settledAt']),
    financialState: (pickString(merged, ['financialState', 'financial_state'], 'UNPAID') as FinancialState) || 'UNPAID',
    riskState: (pickString(merged, ['riskState', 'risk_state'], 'NORMAL') as ReconciliationRowDto['riskState']) || 'NORMAL',
    settlementStatus: pickNullableString(merged, ['settlementStatus']) as ReconciliationRowDto['settlementStatus'],
    activeSettlementId: pickNullableString(merged, ['activeSettlementId', 'settlementId']),
    settlementSeq: pickOptNumber(merged, ['settlementSeq']),
    hasActiveFreeze: pickOptBool(merged, ['hasActiveFreeze', 'frozen']),
    dispatchStatus: pickNullableString(merged, ['dispatchStatus', 'fulfillmentState']),
    promisedShipDate: pickNullableString(merged, ['promisedShipDate']),
    lastActionAt: pickNullableString(merged, ['lastActionAt', 'lastActivityAt']),
    updatedAt: pickNullableString(merged, ['updatedAt', 'financialStateUpdatedAt']),
  };
}

function normalizeRefundExecution(raw: unknown): RefundRequestDto['execution'] {
  if (!raw || typeof raw !== 'object') return null;
  const source = rec(raw);
  return {
    id: pickString(source, ['id', 'executionId']),
    refundRequestId: pickOptString(source, ['refundRequestId']),
    orderId: pickOptString(source, ['orderId']),
    refundKind: pickOptString(source, ['refundKind']) as RefundRequestDto['refundKind'],
    amountCents: pickNumber(source, ['amountCents']),
    bankAccountId: pickOptString(source, ['bankAccountId']),
    bankAccount: source.bankAccount ? normalizeBankAccount(source.bankAccount) : undefined,
    bankReference: pickOptString(source, ['bankReference']),
    paidAt: pickString(source, ['paidAt', 'recordedAt']),
    voucher: normalizeAttachment(source.voucher ?? source) ?? undefined,
    note: pickString(source, ['note']),
    recordedByLabel: pickOptString(source, ['recordedByLabel', 'recordedBy']),
    recordedAt: pickOptString(source, ['recordedAt']),
  };
}

export function normalizeRefundRequest(raw: unknown): RefundRequestDto {
  const source = rec(raw);
  return {
    id: pickString(source, ['id', 'refundRequestId']),
    orderId: pickString(source, ['orderId']),
    orderNo: pickOptString(source, ['orderNo']),
    companyId: pickOptString(source, ['companyId']),
    companyName: pickOptString(source, ['companyName', 'customerName']),
    refundKind: (pickString(source, ['refundKind', 'kind'], 'OVERPAYMENT') as RefundRequestDto['refundKind']) || 'OVERPAYMENT',
    amountCents: pickNumber(source, ['amountCents']),
    currency: pickOptString(source, ['currency']),
    reason: pickString(source, ['reason']),
    status: (pickString(source, ['status'], 'PENDING') as RefundRequestDto['status']) || 'PENDING',
    requestedByLabel: pickOptString(source, ['requestedByLabel', 'requestedBy']),
    requestedAt: pickString(source, ['requestedAt']),
    decidedByLabel: pickNullableString(source, ['decidedByLabel', 'decidedBy']),
    decidedAt: pickNullableString(source, ['decidedAt']),
    decisionNote: pickNullableString(source, ['decisionNote']),
    executedAt: pickNullableString(source, ['executedAt']),
    execution: source.execution ? normalizeRefundExecution(source.execution) : null,
    maxRefundableCents: pickOptNumber(source, ['maxRefundableCents', 'refundableCents']),
    effectiveGoodsCashCents: pickOptNumber(source, ['effectiveGoodsCashCents']),
    pendingOverpaymentCents: pickOptNumber(source, ['pendingOverpaymentCents']),
  };
}

export function normalizeReversal(raw: unknown): ReversalDto {
  const source = rec(raw);
  return {
    id: pickString(source, ['id', 'reversalId']),
    orderId: pickString(source, ['orderId']),
    orderNo: pickOptString(source, ['orderNo']),
    companyId: pickOptString(source, ['companyId']),
    companyName: pickOptString(source, ['companyName', 'customerName']),
    targetType: (pickString(source, ['targetType'], 'SETTLEMENT') as ReversalDto['targetType']) || 'SETTLEMENT',
    targetId: pickString(source, ['targetId']),
    targetLabel: pickOptString(source, ['targetLabel']),
    targetAmountCents: pickOptNumber(source, ['targetAmountCents']),
    reason: pickString(source, ['reason']),
    status: (pickString(source, ['status'], 'PENDING') as ReversalDto['status']) || 'PENDING',
    requestedByLabel: pickOptString(source, ['requestedByLabel', 'requestedBy']),
    requestedAt: pickString(source, ['requestedAt']),
    decidedByLabel: pickNullableString(source, ['decidedByLabel', 'decidedBy']),
    decidedAt: pickNullableString(source, ['decidedAt']),
    decisionNote: pickNullableString(source, ['decisionNote']),
    executedByLabel: pickNullableString(source, ['executedByLabel']),
    executedAt: pickNullableString(source, ['executedAt']),
    executionNote: pickNullableString(source, ['executionNote']),
  };
}

export function normalizeReview(raw: unknown): FinanceReviewDto {
  const source = rec(raw);
  return {
    id: pickString(source, ['id', 'reviewId']),
    orderId: pickString(source, ['orderId']),
    orderNo: pickOptString(source, ['orderNo']),
    companyId: pickOptString(source, ['companyId']),
    companyName: pickOptString(source, ['companyName', 'customerName']),
    settlementId: pickNullableString(source, ['settlementId']),
    reviewType: (pickString(source, ['reviewType'], 'POST_SETTLEMENT_SPOT_CHECK') as FinanceReviewDto['reviewType']) || 'POST_SETTLEMENT_SPOT_CHECK',
    status: (pickString(source, ['status'], 'OPEN') as FinanceReviewDto['status']) || 'OPEN',
    findings: pickString(source, ['findings']),
    checkedByLabel: pickOptString(source, ['checkedByLabel', 'checkedBy']),
    checkedAt: pickString(source, ['checkedAt', 'createdAt']),
    closedAt: pickNullableString(source, ['closedAt']),
    closedByLabel: pickNullableString(source, ['closedByLabel']),
    closeNote: pickNullableString(source, ['closeNote']),
    anomalyId: pickNullableString(source, ['anomalyId']),
  };
}

export function normalizeAnomaly(raw: unknown): FinanceAnomalyDto {
  const source = rec(raw);
  return {
    id: pickString(source, ['id', 'anomalyId']),
    orderId: pickString(source, ['orderId']),
    orderNo: pickOptString(source, ['orderNo']),
    companyId: pickOptString(source, ['companyId']),
    companyName: pickOptString(source, ['companyName', 'customerName']),
    sourceType: (pickString(source, ['sourceType'], 'MANUAL') as FinanceAnomalyDto['sourceType']) || 'MANUAL',
    sourceId: pickNullableString(source, ['sourceId']),
    severity: (pickString(source, ['severity'], 'MEDIUM') as FinanceAnomalyDto['severity']) || 'MEDIUM',
    status: (pickString(source, ['status'], 'OPEN') as FinanceAnomalyDto['status']) || 'OPEN',
    title: pickString(source, ['title']),
    description: pickString(source, ['description']),
    detectedByLabel: pickOptString(source, ['detectedByLabel', 'detectedBy']),
    detectedAt: pickString(source, ['detectedAt', 'createdAt']),
    resolvedByLabel: pickNullableString(source, ['resolvedByLabel']),
    resolvedAt: pickNullableString(source, ['resolvedAt']),
    resolutionNote: pickNullableString(source, ['resolutionNote']),
    freezeId: pickNullableString(source, ['freezeId']),
    dispatchedQuantity: pickOptNumber(source, ['dispatchedQuantity']),
    remainingQuantity: pickOptNumber(source, ['remainingQuantity']),
  };
}

export function normalizeRiskFreeze(raw: unknown): RiskFreezeDto {
  const source = rec(raw);
  return {
    id: pickString(source, ['id', 'freezeId']),
    orderId: pickString(source, ['orderId']),
    orderNo: pickOptString(source, ['orderNo']),
    companyId: pickOptString(source, ['companyId']),
    companyName: pickOptString(source, ['companyName', 'customerName']),
    freezeType: (pickString(source, ['freezeType'], 'OTHER') as RiskFreezeDto['freezeType']) || 'OTHER',
    status: (pickString(source, ['status'], 'ACTIVE') as RiskFreezeDto['status']) || 'ACTIVE',
    reason: pickString(source, ['reason']),
    anomalyId: pickNullableString(source, ['anomalyId']),
    createdByLabel: pickOptString(source, ['createdByLabel', 'createdBy']),
    createdAt: pickString(source, ['createdAt']),
    releasedByLabel: pickNullableString(source, ['releasedByLabel']),
    releasedAt: pickNullableString(source, ['releasedAt']),
    releaseNote: pickNullableString(source, ['releaseNote']),
  };
}

export function normalizeOfflinePurchase(raw: unknown): OfflinePurchaseDto {
  const source = rec(raw);
  const company = rec(source.company);
  return {
    id: pickString(source, ['id', 'offlinePurchaseId']),
    companyId: pickString(source, ['companyId']),
    companyName: pickOptString(source, ['companyName', 'customerName']) ?? pickOptString(company, ['name', 'nameEn']),
    salesUserId: pickOptString(source, ['salesUserId']),
    salesUserName: pickOptString(source, ['salesUserName', 'salesName']),
    purchaseDate: pickString(source, ['purchaseDate']),
    amountCents: pickNumber(source, ['amountCents']),
    currency: pickOptString(source, ['currency']),
    invoiceNo: pickString(source, ['invoiceNo']),
    description: pickString(source, ['description']),
    voucher: normalizeAttachment(source.voucher ?? source) ?? undefined,
    status: (pickString(source, ['status'], 'PENDING') as OfflinePurchaseDto['status']) || 'PENDING',
    requestedByLabel: pickOptString(source, ['requestedByLabel', 'requestedBy']),
    requestedAt: pickString(source, ['requestedAt']),
    decidedByLabel: pickNullableString(source, ['decidedByLabel', 'decidedBy']),
    decidedAt: pickNullableString(source, ['decidedAt']),
    decisionNote: pickNullableString(source, ['decisionNote']),
  };
}

function normalizePurchaseEntry(raw: unknown): PurchaseLedgerEntryDto {
  const source = rec(raw);
  return {
    id: pickString(source, ['id', 'entryId']),
    companyId: pickOptString(source, ['companyId']),
    orderId: pickNullableString(source, ['orderId']),
    orderNo: pickOptString(source, ['orderNo']),
    offlinePurchaseId: pickNullableString(source, ['offlinePurchaseId']),
    entryKind: (pickString(source, ['entryKind', 'kind', 'entry_kind'], 'ORDER_PURCHASE') as PurchaseLedgerEntryDto['entryKind']) || 'ORDER_PURCHASE',
    amountCents: pickNumber(source, ['amountCents', 'amount_cents']),
    effectiveAt: pickString(source, ['effectiveAt', 'effective_at', 'createdAt']),
    sourceType: pickOptString(source, ['sourceType']),
    sourceId: pickOptString(source, ['sourceId']),
    originalEntryId: pickNullableString(source, ['originalEntryId']),
    salesUserId: pickNullableString(source, ['salesUserId']),
    salesUserName: pickOptString(source, ['salesUserName', 'salesName']),
    note: pickString(source, ['note']),
    createdAt: pickOptString(source, ['createdAt']),
  };
}

function normalizePerformanceEntry(raw: unknown): PerformanceLedgerEntryDto {
  const source = rec(raw);
  return {
    id: pickString(source, ['id', 'entryId']),
    salesUserId: pickOptString(source, ['salesUserId']),
    salesUserName: pickOptString(source, ['salesUserName', 'salesName']),
    companyId: pickOptString(source, ['companyId']),
    orderId: pickNullableString(source, ['orderId']),
    orderNo: pickOptString(source, ['orderNo']),
    offlinePurchaseId: pickNullableString(source, ['offlinePurchaseId']),
    entryKind: (pickString(source, ['entryKind', 'kind', 'entry_kind'], 'ORDER_NET_RECEIPT') as PerformanceLedgerEntryDto['entryKind']) || 'ORDER_NET_RECEIPT',
    amountCents: pickNumber(source, ['amountCents', 'amount_cents']),
    effectiveAt: pickString(source, ['effectiveAt', 'effective_at', 'createdAt']),
    sourceType: pickOptString(source, ['sourceType']),
    sourceId: pickOptString(source, ['sourceId']),
    originalEntryId: pickNullableString(source, ['originalEntryId']),
    note: pickString(source, ['note']),
    createdAt: pickOptString(source, ['createdAt']),
  };
}

function normalizeOrderFinanceEvent(raw: unknown): OrderFinanceEventDto {
  const source = rec(raw);
  return {
    id: pickString(source, ['id', 'eventId']),
    orderId: pickOptString(source, ['orderId']),
    eventType: pickString(source, ['eventType', 'event_type', 'type'], 'EVENT'),
    fromFinancialState: pickNullableString(source, ['fromFinancialState', 'fromState']),
    toFinancialState: pickNullableString(source, ['toFinancialState', 'toState']),
    amountCents: pickOptNumber(source, ['amountCents']),
    details: rec(source.details),
    actorType: pickOptString(source, ['actorType']),
    actorLabel: pickOptString(source, ['actorLabel', 'actor']),
    createdAt: pickString(source, ['createdAt', 'created_at']),
  };
}

function normalizeExport(raw: unknown): FinanceExportDto {
  const source = rec(raw);
  return {
    id: pickString(source, ['id', 'exportId']),
    reportType: pickString(source, ['reportType', 'report_type'], 'FINANCE_DETAIL'),
    format: pickString(source, ['format'], 'CSV'),
    scope: pickOptString(source, ['scope']),
    status: pickString(source, ['status'], 'pending'),
    params: rec(source.params),
    rowCount: pickOptNumber(source, ['rowCount', 'row_count']),
    fileName: pickOptString(source, ['fileName', 'file_name']),
    byteSize: pickOptNumber(source, ['byteSize', 'byte_size', 'fileByteSize']),
    fileSha256: pickOptString(source, ['fileSha256']),
    errorMessage: pickNullableString(source, ['errorMessage', 'error_message']),
    createdAt: pickOptString(source, ['createdAt']),
    completedAt: pickNullableString(source, ['completedAt']),
    expiresAt: pickNullableString(source, ['expiresAt']),
    downloadPath: pickOptString(source, ['downloadPath']),
    downloadUrl: pickOptString(source, ['downloadUrl']),
  };
}

export { normalizeExport as normalizeFinanceExport };

/* -------------------------------------------------------------------------- */
/* Fulfilment · normalisers                                                   */
/* -------------------------------------------------------------------------- */

function normalizeReservationLine(raw: unknown): OrderFulfillmentDetailDto['reservationLines'][number] {
  const source = rec(raw);
  const sku = rec(source.sku);
  const product = rec(source.product ?? source.productInfo);
  const warehouse = rec(source.warehouse);
  const reserved = pickNumber(source, ['reservedQuantity', 'quantity', 'reserved', 'reserved_quantity']);
  const dispatched = pickNumber(source, ['dispatchedQuantity', 'dispatched', 'effectiveDispatchedQuantity']);
  return {
    id: pickString(source, ['reservationLineId', 'id']),
    reservationLineId: pickString(source, ['reservationLineId', 'id']),
    orderItemId: pickOptString(source, ['orderItemId']),
    skuId: pickString(source, ['skuId']),
    skuCode: pickString(source, ['skuCode'], pickString(sku, ['skuCode', 'code'])),
    productCode: pickOptString(source, ['productCode']) ?? pickOptString(product, ['productCode', 'code']),
    productTitle: pickOptString(source, ['productTitle', 'productName']) ?? pickOptString(product, ['title', 'titleEn', 'name']),
    colorName: pickOptString(source, ['colorName']) ?? pickOptString(sku, ['colorName', 'colorNameEn']),
    warehouseId: pickString(source, ['warehouseId']),
    warehouseCode: pickOptString(source, ['warehouseCode']) ?? pickOptString(warehouse, ['code']),
    warehouseName: pickOptString(source, ['warehouseName']) ?? pickOptString(warehouse, ['name', 'nameEn']),
    reservedQuantity: reserved,
    dispatchedQuantity: dispatched,
    remainingQuantity: pickNumber(source, ['remainingQuantity', 'remaining'], Math.max(0, reserved - dispatched)),
    unitPriceCents: pickOptNumber(source, ['unitPriceCents', 'effectiveUnitPriceCents']),
  };
}

function normalizeDispatch(raw: unknown): DispatchDto {
  const source = rec(raw);
  const warehouse = rec(source.warehouse);
  return {
    id: pickString(source, ['id', 'dispatchId']),
    orderId: pickOptString(source, ['orderId']),
    orderNo: pickOptString(source, ['orderNo']),
    reservationId: pickOptString(source, ['reservationId']),
    warehouseId: pickString(source, ['warehouseId']),
    warehouseCode: pickOptString(source, ['warehouseCode']) ?? pickOptString(warehouse, ['code']),
    warehouseName: pickOptString(source, ['warehouseName']) ?? pickOptString(warehouse, ['name', 'nameEn']),
    status: pickString(source, ['status'], 'POSTED'),
    postedByLabel: pickOptString(source, ['postedByLabel', 'postedBy']),
    postedAt: pickString(source, ['postedAt', 'createdAt']),
    note: pickString(source, ['note']),
    lines: arr(source.lines).map(line => {
      const item = rec(line);
      return {
        id: pickOptString(item, ['id', 'dispatchLineId']),
        reservationLineId: pickString(item, ['reservationLineId']),
        skuId: pickOptString(item, ['skuId']),
        skuCode: pickOptString(item, ['skuCode']),
        productCode: pickOptString(item, ['productCode']),
        colorName: pickOptString(item, ['colorName']),
        warehouseId: pickOptString(item, ['warehouseId']),
        warehouseCode: pickOptString(item, ['warehouseCode']),
        quantity: pickNumber(item, ['quantity']),
        unitPriceCents: pickOptNumber(item, ['unitPriceCents']),
        lineTotalCents: pickOptNumber(item, ['lineTotalCents', 'lineTotal']),
      };
    }),
  };
}

function normalizeCarton(raw: unknown): CartonDto {
  const source = rec(raw);
  const cbmRaw = pickOptNumber(source, ['cbm', 'cartonCbm']);
  const lengthCm = pickOptNumber(source, ['lengthCm', 'length']);
  const widthCm = pickOptNumber(source, ['widthCm', 'width']);
  const heightCm = pickOptNumber(source, ['heightCm', 'height']);
  const computedCbm =
    lengthCm && widthCm && heightCm ? Math.round((lengthCm * widthCm * heightCm) / 1e6 * 1e6) / 1e6 : null;
  return {
    id: pickOptString(source, ['id', 'cartonId']),
    cartonNo: pickString(source, ['cartonNo']),
    cartonType: (pickString(source, ['cartonType'], 'FULL') as CartonDto['cartonType']) || 'FULL',
    status: (pickString(source, ['status'], 'DRAFT') as CartonDto['status']) || 'DRAFT',
    lengthCm: lengthCm ?? null,
    widthCm: widthCm ?? null,
    heightCm: heightCm ?? null,
    grossWeightKg: pickOptNumber(source, ['grossWeightKg']) ?? null,
    netWeightKg: pickOptNumber(source, ['netWeightKg']) ?? null,
    measuredWeightKg: pickOptNumber(source, ['measuredWeightKg']) ?? null,
    cbm: cbmRaw ?? computedCbm,
    shippingMarks: pickString(source, ['shippingMarks']),
    items: arr(source.items).map(itemRaw => {
      const item = rec(itemRaw);
      const sku = rec(item.sku);
      return {
        id: pickOptString(item, ['id', 'cartonItemId']),
        skuId: pickString(item, ['skuId']),
        skuCode: pickOptString(item, ['skuCode']) ?? pickOptString(sku, ['skuCode', 'code']),
        productCode: pickOptString(item, ['productCode']) ?? pickOptString(sku, ['productCode']),
        colorName: pickOptString(item, ['colorName']) ?? pickOptString(sku, ['colorName', 'colorNameEn']),
        quantity: pickNumber(item, ['quantity']),
        measuredWeightKg: pickOptNumber(item, ['measuredWeightKg']) ?? null,
        description: pickString(item, ['description']),
      };
    }),
  };
}

export function normalizePacking(raw: unknown): PackingDto {
  const source = rec(raw);
  const packing = source.packing && typeof source.packing === 'object' ? rec(source.packing) : source;
  const cartons = arr(packing.cartons).map(normalizeCarton);
  return {
    orderId: pickOptString(packing, ['orderId']),
    cartons,
    locked: pickBool(packing, ['locked', 'packingLocked'], false),
    updatedAt: pickNullableString(packing, ['updatedAt']),
    totalCbm: pickOptNumber(packing, ['totalCbm']),
    totalGrossWeightKg: pickOptNumber(packing, ['totalGrossWeightKg']),
    totalNetWeightKg: pickOptNumber(packing, ['totalNetWeightKg']),
    totalQuantity: pickOptNumber(packing, ['totalQuantity']),
  };
}

export function normalizeOrderDocument(raw: unknown): OrderDocumentDto {
  const source = rec(raw);
  return {
    id: pickString(source, ['id', 'documentId']),
    orderId: pickOptString(source, ['orderId']),
    orderNo: pickOptString(source, ['orderNo']),
    docType: (pickString(source, ['docType'], 'PI') as DocType) || 'PI',
    version: pickNumber(source, ['version'], 1),
    status: (pickString(source, ['status'], 'DRAFT') as OrderDocumentDto['status']) || 'DRAFT',
    documentNo: pickString(source, ['documentNo', 'document_no']),
    snapshot: rec(source.snapshot),
    snapshotDigest: pickOptString(source, ['snapshotDigest', 'digest']),
    templateVersionId: pickNullableString(source, ['templateVersionId']),
    issuedByLabel: pickNullableString(source, ['issuedByLabel', 'issuedBy']),
    issuedAt: pickNullableString(source, ['issuedAt']),
    publishedToCustomer: pickBool(source, ['publishedToCustomer', 'published'], false),
    publishedAt: pickNullableString(source, ['publishedAt']),
    publishedByLabel: pickNullableString(source, ['publishedByLabel']),
    supersedesDocumentId: pickNullableString(source, ['supersedesDocumentId']),
    createdAt: pickOptString(source, ['createdAt']),
    updatedAt: pickOptString(source, ['updatedAt']),
    fileName: pickOptString(source, ['fileName']),
    mimeType: pickOptString(source, ['mimeType', 'storageMimeType']),
    byteSize: pickOptNumber(source, ['byteSize', 'storageByteSize']),
    note: pickNullableString(source, ['note']),
  };
}

function normalizeTemplateVersion(raw: unknown): DocumentTemplateVersionDto {
  const source = rec(raw);
  return {
    id: pickString(source, ['id', 'versionId']),
    templateId: pickOptString(source, ['templateId']),
    version: pickNumber(source, ['version'], 1),
    status: pickString(source, ['status'], 'DRAFT'),
    bodyFormat: pickOptString(source, ['bodyFormat']),
    bodyTemplate: pickOptString(source, ['bodyTemplate']),
    checksum: pickOptString(source, ['checksum']),
    changeNote: pickOptString(source, ['changeNote']),
    publishedByLabel: pickNullableString(source, ['publishedByLabel']),
    publishedAt: pickNullableString(source, ['publishedAt']),
    createdAt: pickOptString(source, ['createdAt']),
  };
}

function normalizeTemplate(raw: unknown): DocumentTemplateDto {
  const source = rec(raw);
  return {
    id: pickString(source, ['id', 'templateId']),
    docType: (pickString(source, ['docType'], 'PI') as DocType) || 'PI',
    name: pickString(source, ['name']),
    description: pickString(source, ['description']),
    active: pickBool(source, ['active'], true),
    versions: arr(source.versions).map(normalizeTemplateVersion),
    createdAt: pickOptString(source, ['createdAt']),
    updatedAt: pickOptString(source, ['updatedAt']),
  };
}

function normalizeLogistics(raw: unknown): LogisticsDto | null {
  if (!raw || typeof raw !== 'object') return null;
  const source = rec(raw);
  const nested = rec(source.logistics);
  const merged = Object.keys(nested).length ? { ...source, ...nested } : source;
  if (!pickOptString(merged, ['transportMode', 'transport_mode', 'status'])) return null;
  return {
    orderId: pickOptString(merged, ['orderId']),
    transportMode: (pickString(merged, ['transportMode', 'transport_mode'], 'Sea') as LogisticsDto['transportMode']) || 'Sea',
    carrier: pickString(merged, ['carrier']),
    forwarder: pickString(merged, ['forwarder']),
    trackingNo: pickString(merged, ['trackingNo', 'tracking_no']),
    trackingUrl: pickNullableString(merged, ['trackingUrl', 'tracking_url']),
    etaDate: pickNullableString(merged, ['etaDate', 'eta_date']),
    status: (pickString(merged, ['status'], 'PENDING') as LogisticsDto['status']) || 'PENDING',
    version: pickNumber(merged, ['version'], 1),
    promisedShipDate: pickNullableString(merged, ['promisedShipDate']),
    updatedByLabel: pickNullableString(merged, ['updatedByLabel']),
    updatedAt: pickOptString(merged, ['updatedAt']),
  };
}

function normalizeLogisticsHistory(raw: unknown): LogisticsHistoryEntryDto {
  const source = rec(raw);
  return {
    id: pickOptString(source, ['id']),
    orderId: pickOptString(source, ['orderId']),
    version: pickNumber(source, ['version'], 1),
    changedFields: arr(source.changedFields).map(value => String(value)),
    beforeData: rec(source.beforeData ?? source.before),
    afterData: rec(source.afterData ?? source.after),
    actorLabel: pickOptString(source, ['actorLabel', 'actor']),
    createdAt: pickString(source, ['createdAt']),
  };
}

function normalizeEvidence(raw: unknown): DeliveryEvidenceDto {
  const source = rec(raw);
  return {
    id: pickString(source, ['id', 'evidenceId']),
    orderId: pickOptString(source, ['orderId']),
    evidenceType: (pickString(source, ['evidenceType'], 'OTHER') as DeliveryEvidenceDto['evidenceType']) || 'OTHER',
    confirmedByType: pickString(source, ['confirmedByType'], 'internal'),
    actorLabel: pickOptString(source, ['actorLabel', 'confirmedByLabel']),
    note: pickString(source, ['note']),
    fileMimeType: pickNullableString(source, ['fileMimeType']),
    fileByteSize: pickOptNumber(source, ['fileByteSize']),
    fileSha256: pickNullableString(source, ['fileSha256']),
    // Internal completion always requires a stored evidence file; the detail
    // projection omits file metadata, so infer it from confirmedByType.
    hasFile: pickBool(
      source,
      ['hasFile'],
      Boolean(pickOptString(source, ['fileStorageKey', 'fileSha256'])) || pickString(source, ['confirmedByType']) === 'internal'
    ),
    capturedAt: pickNullableString(source, ['capturedAt']),
    createdAt: pickString(source, ['createdAt']),
  };
}

function normalizeFulfillmentEvent(raw: unknown): NonNullable<OrderFulfillmentDetailDto['events']>[number] {
  const source = rec(raw);
  return {
    id: pickString(source, ['id', 'eventId']),
    orderId: pickOptString(source, ['orderId']),
    eventType: pickString(source, ['eventType', 'event_type'], 'EVENT'),
    fromInventoryState: pickNullableString(source, ['fromInventoryState']),
    toInventoryState: pickNullableString(source, ['toInventoryState']),
    fromFulfillmentState: pickNullableString(source, ['fromFulfillmentState']),
    toFulfillmentState: pickNullableString(source, ['toFulfillmentState']),
    warehouseId: pickNullableString(source, ['warehouseId']),
    warehouseName: pickOptString(source, ['warehouseName']),
    details: rec(source.details),
    actorType: pickOptString(source, ['actorType']),
    actorLabel: pickOptString(source, ['actorLabel', 'actor']),
    createdAt: pickString(source, ['createdAt']),
  };
}

export function normalizeFulfillmentQueueRow(raw: unknown): FulfillmentQueueRowDto {
  const source = rec(raw);
  const order = rec(source.order);
  const merged = { ...order, ...source };
  return {
    orderId: pickString(merged, ['orderId', 'id']),
    orderNo: pickString(merged, ['orderNo']),
    companyId: pickOptString(merged, ['companyId']),
    companyName: pickOptString(merged, ['companyName']),
    customerName: pickOptString(merged, ['customerName', 'companyName']),
    salesUserName: pickOptString(merged, ['salesUserName', 'salesName']),
    status: pickOptString(merged, ['status']),
    financialState: pickOptString(merged, ['financialState']),
    riskState: pickOptString(merged, ['riskState']),
    inventoryState: pickOptString(merged, ['inventoryState']),
    fulfillmentState: pickOptString(merged, ['fulfillmentState']),
    promisedShipDate: pickNullableString(merged, ['promisedShipDate']),
    expectedShipDate: pickNullableString(merged, ['expectedShipDate']),
    orderTotalCents: pickOptNumber(merged, ['orderTotalCents', 'finalTotalCents']),
    totalQuantity: pickOptNumber(merged, ['totalQuantity', 'quantity']),
    dispatchedQuantity: pickOptNumber(merged, ['dispatchedQuantity']),
    warehouseCount: pickOptNumber(merged, ['warehouseCount']),
    dispatchedWarehouseCount: pickOptNumber(merged, ['dispatchedWarehouseCount']),
    hasActiveFreeze: pickOptBool(merged, ['hasActiveFreeze', 'frozen']),
    missingDocuments: arr(merged.missingDocuments).map(value => String(value) as DocType),
    blockers: arr(merged.blockers).map(value => String(value)),
    lastDispatchAt: pickNullableString(merged, ['lastDispatchAt']),
  };
}

export function normalizeOrderFulfillmentDetail(raw: unknown): OrderFulfillmentDetailDto {
  const source = rec(raw);
  const order = rec(source.order);
  const merged = { ...order, ...source };
  const reservation = rec(source.reservation);
  const packing = normalizePacking(source.packing ?? source);
  const logistics = normalizeLogistics(source.logistics ?? null);
  const linesRaw = arr(source.lines).length
    ? arr(source.lines)
    : arr(source.reservationLines).length
      ? arr(source.reservationLines)
      : arr(reservation.lines);
  const required = arr(source.requiredDocuments).map(item => {
    const entry = rec(item);
    return {
      docType: (pickString(entry, ['docType'], 'PI') as DocType) || 'PI',
      required: pickBool(entry, ['required'], true),
      satisfied: pickBool(entry, ['satisfied', 'issued', 'present'], false),
      documentId: pickNullableString(entry, ['documentId', 'id']),
      status: pickNullableString(entry, ['status']),
    };
  });
  return {
    orderId: pickString(merged, ['orderId', 'id']),
    orderNo: pickString(merged, ['orderNo']),
    companyId: pickOptString(merged, ['companyId']),
    companyName: pickOptString(merged, ['companyName']),
    customerName: pickOptString(merged, ['customerName', 'companyName']),
    salesUserName: pickOptString(merged, ['salesUserName', 'salesName']),
    status: pickOptString(merged, ['status']),
    financialState: pickOptString(merged, ['financialState']),
    riskState: pickOptString(merged, ['riskState']),
    inventoryState: pickOptString(merged, ['inventoryState']),
    fulfillmentState: pickOptString(merged, ['fulfillmentState']),
    promisedShipDate: pickNullableString(merged, ['promisedShipDate']),
    expectedShipDate: pickNullableString(merged, ['expectedShipDate']),
    shippedAt: pickNullableString(merged, ['shippedAt']),
    deliveredAt: pickNullableString(merged, ['deliveredAt']),
    completedAt: pickNullableString(merged, ['completedAt']),
    orderTotalCents: pickOptNumber(merged, ['orderTotalCents', 'finalTotalCents']),
    totalQuantity: pickOptNumber(merged, ['totalQuantity']),
    dispatchedQuantity: pickOptNumber(merged, ['dispatchedQuantity']),
    reservationId: pickNullableString(merged, ['reservationId']) ?? pickNullableString(reservation, ['id']),
    reservationStatus: pickNullableString(merged, ['reservationStatus']) ?? pickNullableString(reservation, ['status']),
    fulfillmentLockedAt: pickNullableString(merged, ['fulfillmentLockedAt']) ?? pickNullableString(reservation, ['fulfillmentLockedAt']),
    reservationLines: linesRaw.map(normalizeReservationLine),
    dispatches: arr(source.dispatches).map(normalizeDispatch),
    packing,
    documents: arr(source.documents).map(normalizeOrderDocument),
    logistics,
    logisticsHistory: arr(source.logisticsHistory ?? rec(source.logistics).history).map(normalizeLogisticsHistory),
    deliveryEvidence: arr(source.deliveryEvidence ?? source.deliveryEvidenceList ?? source.evidence).map(normalizeEvidence),
    requiredDocuments: required,
    missingDocuments: arr(source.missingDocuments).map(value => String(value) as DocType),
    events: arr(source.events ?? source.fulfillmentEvents).map(normalizeFulfillmentEvent),
    blockers: arr(source.blockers).map(value => String(value)),
  };
}

/* -------------------------------------------------------------------------- */
/* After-sales / corrections · normalisers                                    */
/* -------------------------------------------------------------------------- */

function normalizeAfterSalesLine(raw: unknown): AfterSalesLineDto {
  const source = rec(raw);
  const sku = rec(source.sku);
  return {
    id: pickString(source, ['id', 'caseLineId']),
    orderItemId: pickNullableString(source, ['orderItemId']),
    skuId: pickString(source, ['skuId']),
    skuCode: pickOptString(source, ['skuCode']) ?? pickOptString(sku, ['skuCode', 'code']),
    productCode: pickOptString(source, ['productCode']) ?? pickOptString(sku, ['productCode']),
    productTitle: pickOptString(source, ['productTitle', 'productName']),
    colorName: pickOptString(source, ['colorName']) ?? pickOptString(sku, ['colorName']),
    issueType: (pickString(source, ['issueType'], 'OTHER') as AfterSalesLineDto['issueType']) || 'OTHER',
    issueQuantity: pickNumber(source, ['issueQuantity']),
    returnedQuantity: pickNumber(source, ['returnedQuantity']),
    replacementQuantity: pickNumber(source, ['replacementQuantity']),
    completedQuantity: pickNumber(source, ['completedQuantity']),
    unitPriceCents: pickOptNumber(source, ['unitPriceCents', 'unitPrice']),
    description: pickString(source, ['description']),
  };
}

function normalizeAfterSalesEvent(raw: unknown): NonNullable<AfterSalesCaseDto['events']>[number] {
  const source = rec(raw);
  return {
    id: pickString(source, ['id', 'eventId']),
    caseId: pickOptString(source, ['caseId']),
    caseLineId: pickNullableString(source, ['caseLineId']),
    eventType: pickString(source, ['eventType', 'event_type'], 'NOTE_ADDED'),
    quantity: pickOptNumber(source, ['quantity']),
    details: rec(source.details),
    actorType: pickOptString(source, ['actorType']),
    actorLabel: pickOptString(source, ['actorLabel', 'actor']),
    createdAt: pickString(source, ['createdAt']),
  };
}

export function normalizeAfterSalesCase(raw: unknown): AfterSalesCaseDto {
  const source = rec(raw);
  const order = rec(source.order);
  return {
    id: pickString(source, ['id', 'caseId']),
    orderId: pickString(source, ['orderId']) || pickString(order, ['id']),
    orderNo: pickOptString(source, ['orderNo']) ?? pickOptString(order, ['orderNo']),
    companyId: pickOptString(source, ['companyId']),
    companyName: pickOptString(source, ['companyName', 'customerName']),
    salesUserId: pickOptString(source, ['salesUserId']),
    salesUserName: pickOptString(source, ['salesUserName', 'salesName']),
    reportedByType: pickString(source, ['reportedByType'], 'internal'),
    reportedByLabel: pickOptString(source, ['reportedByLabel', 'reportedBy']),
    status: pickString(source, ['status'], 'OPEN'),
    summary: pickString(source, ['summary']),
    liabilityStatus: pickString(source, ['liabilityStatus'], 'PENDING'),
    liabilityOwnerType: (pickNullableString(source, ['liabilityOwnerType']) as AfterSalesCaseDto['liabilityOwnerType']) ?? null,
    liabilityOwnerNote: pickNullableString(source, ['liabilityOwnerNote']),
    liabilityConfirmedByLabel: pickNullableString(source, ['liabilityConfirmedByLabel', 'liabilityConfirmedBy']),
    liabilityConfirmedAt: pickNullableString(source, ['liabilityConfirmedAt']),
    liabilityNote: pickNullableString(source, ['liabilityNote']),
    openedAt: pickString(source, ['openedAt', 'createdAt']),
    closedAt: pickNullableString(source, ['closedAt']),
    lines: arr(source.lines).map(normalizeAfterSalesLine),
    events: arr(source.events).map(normalizeAfterSalesEvent),
    correctionIds: arr(source.correctionIds ?? source.corrections).map(value =>
      typeof value === 'string' ? value : pickString(rec(value), ['id'])
    ),
  };
}

function normalizeStatsRow(raw: unknown): AfterSalesStatsRowDto {
  const source = rec(raw);
  return {
    key: pickOptString(source, ['key', 'id']),
    label: pickOptString(source, ['label', 'name']),
    skuId: pickOptString(source, ['skuId']),
    skuCode: pickOptString(source, ['skuCode', 'sku']),
    productCode: pickOptString(source, ['productCode']),
    issueType: pickOptString(source, ['issueType']),
    salesUserId: pickOptString(source, ['salesUserId']),
    salesUserName: pickOptString(source, ['salesUserName', 'salesName']),
    liabilityStatus: pickOptString(source, ['liabilityStatus']),
    liabilityOwnerType: pickOptString(source, ['liabilityOwnerType']),
    date: pickOptString(source, ['date', 'period']),
    caseCount: pickOptNumber(source, ['caseCount']),
    issueQuantity: pickOptNumber(source, ['issueQuantity']),
    returnedQuantity: pickOptNumber(source, ['returnedQuantity']),
    replacementQuantity: pickOptNumber(source, ['replacementQuantity']),
    completedQuantity: pickNumber(source, ['completedQuantity']),
  };
}

export function normalizeAfterSalesStats(raw: unknown): AfterSalesStatsDto {
  const source = rec(raw);
  const totalsRaw = rec(source.totals ?? source.summary);
  const rows = arr(source.rows ?? source.items).map(normalizeStatsRow);
  const pickGroup = (keys: string[]) => {
    for (const key of keys) if (Array.isArray(source[key])) return arr(source[key]).map(normalizeStatsRow);
    return [];
  };
  return {
    totals: {
      caseCount: pickOptNumber(totalsRaw, ['caseCount', 'cases']),
      issueQuantity: pickOptNumber(totalsRaw, ['issueQuantity']),
      returnedQuantity: pickOptNumber(totalsRaw, ['returnedQuantity']),
      replacementQuantity: pickOptNumber(totalsRaw, ['replacementQuantity']),
      completedQuantity: pickOptNumber(totalsRaw, ['completedQuantity']),
    },
    bySku: pickGroup(['bySku', 'bySKU', 'skuRows']),
    byType: pickGroup(['byType', 'byIssueType']),
    bySales: pickGroup(['bySales', 'bySalesUser']),
    byLiability: pickGroup(['byLiability', 'byOwner']),
    byDate: pickGroup(['byDate', 'byDay']),
    rows,
  };
}

function normalizeCorrectionLine(raw: unknown): CorrectionLineDto {
  const source = rec(raw);
  const sku = rec(source.sku);
  const warehouse = rec(source.warehouse);
  return {
    id: pickOptString(source, ['id', 'correctionLineId']),
    lineNumber: pickNumber(source, ['lineNumber'], 1),
    skuId: pickString(source, ['skuId']),
    skuCode: pickOptString(source, ['skuCode']) ?? pickOptString(sku, ['skuCode', 'code']),
    productCode: pickOptString(source, ['productCode']) ?? pickOptString(sku, ['productCode']),
    warehouseId: pickString(source, ['warehouseId']),
    warehouseCode: pickOptString(source, ['warehouseCode']) ?? pickOptString(warehouse, ['code']),
    warehouseName: pickOptString(source, ['warehouseName']) ?? pickOptString(warehouse, ['name', 'nameEn']),
    lineKind: (pickString(source, ['lineKind'], 'ADJUST_ON_HAND') as CorrectionLineDto['lineKind']) || 'ADJUST_ON_HAND',
    quantity: pickNumber(source, ['quantity']),
    deltaOnHand: pickNumber(source, ['deltaOnHand', 'deltaOnhand']),
    deltaReserved: pickNumber(source, ['deltaReserved']),
    referenceDispatchLineId: pickNullableString(source, ['referenceDispatchLineId']),
    referenceReservationLineId: pickNullableString(source, ['referenceReservationLineId']),
    referenceAfterSalesCaseLineId: pickNullableString(source, ['referenceAfterSalesCaseLineId']),
    referenceDiscrepancyId: pickNullableString(source, ['referenceDiscrepancyId']),
    note: pickString(source, ['note']),
  };
}

export function normalizeCorrectionRequest(raw: unknown): CorrectionRequestDto {
  const source = rec(raw);
  const order = rec(source.order);
  return {
    id: pickString(source, ['id', 'correctionRequestId']),
    requestType: pickString(source, ['requestType'], 'OTHER'),
    orderId: pickNullableString(source, ['orderId']),
    orderNo: pickOptString(source, ['orderNo']) ?? pickOptString(order, ['orderNo']),
    companyId: pickNullableString(source, ['companyId']),
    companyName: pickOptString(source, ['companyName', 'customerName']),
    discrepancyId: pickNullableString(source, ['discrepancyId']),
    afterSalesCaseId: pickNullableString(source, ['afterSalesCaseId']),
    reason: pickString(source, ['reason']),
    evidence: normalizeAttachment(source.evidence ?? source),
    status: pickString(source, ['status'], 'PENDING'),
    requestedByLabel: pickOptString(source, ['requestedByLabel', 'requestedBy']),
    requestedAt: pickString(source, ['requestedAt']),
    decidedByLabel: pickNullableString(source, ['decidedByLabel']),
    decidedAt: pickNullableString(source, ['decidedAt']),
    decisionNote: pickNullableString(source, ['decisionNote']),
    executedAt: pickNullableString(source, ['executedAt']),
    executedByLabel: pickNullableString(source, ['executedByLabel']),
    lines: arr(source.lines).map(normalizeCorrectionLine),
  };
}

/* -------------------------------------------------------------------------- */
/* Customer DTO normalisers (public fields only)                              */
/* -------------------------------------------------------------------------- */

function normalizeCustomerPayment(raw: unknown, fallbackKind: 'PAYMENT' | 'REFUND'): CustomerPaymentRecordDto {
  const source = rec(raw);
  return {
    id: pickString(source, ['id', 'paymentId', 'receiptId', 'refundId']),
    date: pickString(source, ['date', 'receivedAt', 'paidAt', 'createdAt']),
    amountCents: Math.abs(pickNumber(source, ['amountCents', 'amount'])),
    kind: pickString(source, ['kind', 'type'], fallbackKind),
    orderId: pickOptString(source, ['orderId']),
    orderNo: pickOptString(source, ['orderNo']),
    status: pickOptString(source, ['status']),
    method: pickOptString(source, ['method', 'paymentMethod']),
    goodsAmountCents: pickOptNumber(source, ['goodsAmountCents']),
    overpaymentCents: pickOptNumber(source, ['overpaymentCents']),
    refundKind: pickOptString(source, ['refundKind', 'kind']),
  };
}

export function normalizeCustomerOrderFinance(raw: unknown): CustomerOrderFinanceDto {
  const body = rec(raw);
  const source = rec(body.finance ?? body);
  const paymentsRaw = arr(source.payments ?? source.paymentRecords ?? source.records);
  const refundsRaw = arr(source.refunds ?? source.refundRecords);
  const payable = pickNumber(source, ['orderTotalCents', 'payableCents', 'amountDueCents', 'totalCents']);
  const paid = pickNumber(source, ['paidCents', 'paidAmountCents', 'receivedCents']);
  const refundedGoods = pickNumber(source, ['refundedGoodsCents']);
  const refundedOverpayment = pickNumber(source, ['refundedOverpaymentCents']);
  const refunded =
    refundedGoods + refundedOverpayment > 0
      ? refundedGoods + refundedOverpayment
      : pickNumber(source, ['refundedCents', 'refundCents']);
  return {
    orderId: pickOptString(source, ['orderId']),
    orderNo: pickOptString(source, ['orderNo']),
    currency: pickString(source, ['currency'], 'USD'),
    payableCents: payable,
    orderTotalCents: payable,
    paidCents: paid,
    refundedCents: refunded,
    refundedGoodsCents: refundedGoods,
    refundedOverpaymentCents: refundedOverpayment,
    outstandingCents:
      pickOptNumber(source, ['outstandingCents', 'balanceCents']) ?? Math.max(0, payable - paid),
    overpaymentCents: pickNumber(source, ['overpaymentCents']),
    pendingRefundCents: pickOptNumber(source, ['pendingRefundCents']),
    status: pickOptString(source, ['paymentStatus', 'status', 'financialState']),
    payments: paymentsRaw.map(value => normalizeCustomerPayment(value, 'PAYMENT')),
    refunds: refundsRaw.map(value => normalizeCustomerPayment(value, 'REFUND')),
  };
}

export function normalizeCustomerTimeline(raw: unknown): CustomerTimelineDto {
  const source = rec(raw);
  const events = arr(source.events ?? source.timeline ?? source.nodes).map(item => {
    const event = rec(item);
    return {
      id: pickOptString(event, ['id', 'eventId']),
      eventType: pickOptString(event, ['eventType', 'type']),
      type: pickOptString(event, ['type']),
      label: pickOptString(event, ['label', 'title', 'name']),
      title: pickOptString(event, ['title', 'label']),
      description: pickOptString(event, ['description', 'detail']),
      occurredAt: pickOptString(event, ['occurredAt', 'createdAt', 'at', 'date']),
      createdAt: pickOptString(event, ['createdAt', 'at']),
      at: pickOptString(event, ['at', 'occurredAt', 'createdAt']),
      node: pickOptString(event, ['node', 'stage', 'key']),
      completed: pickOptBool(event, ['completed', 'done']),
    };
  });
  return { events, currentStage: pickNullableString(source, ['currentStage', 'stage']) };
}

export function normalizeCustomerDocuments(raw: unknown): CustomerDocumentDto[] {
  // Backend envelopes: `{ documents: [...] }` (also tolerate a bare array).
  const list = Array.isArray(raw) ? raw : arr(rec(raw).documents ?? rec(raw).items);
  return list.map(item => {
    const source = rec(item);
    return {
      id: pickString(source, ['id', 'documentId']),
      docType: (pickString(source, ['docType'], 'PI') as DocType) || 'PI',
      version: pickNumber(source, ['version'], 1),
      documentNo: pickOptString(source, ['documentNo']),
      status: pickOptString(source, ['status']),
      issuedAt: pickNullableString(source, ['issuedAt']),
      publishedAt: pickNullableString(source, ['publishedAt']),
      fileName: pickOptString(source, ['fileName']),
      mimeType: pickOptString(source, ['mimeType']),
      byteSize: pickOptNumber(source, ['byteSize', 'fileByteSize']) ?? null,
      snapshotDigest: pickOptString(source, ['snapshotDigest']),
    };
  });
}

export function normalizeCustomerLogistics(raw: unknown): CustomerLogisticsDto {
  const source = rec(raw);
  const logisticsRaw = source.logistics ?? raw;
  const logistics = normalizeLogistics(logisticsRaw);
  return {
    logistics: logistics
      ? {
          transportMode: logistics.transportMode,
          carrier: logistics.carrier,
          forwarder: logistics.forwarder,
          trackingNo: logistics.trackingNo,
          trackingUrl: logistics.trackingUrl,
          etaDate: logistics.etaDate,
          status: logistics.status,
          updatedAt: logistics.updatedAt,
        }
      : null,
    history: arr(source.history).map(item => {
      const entry = rec(item);
      return {
        version: pickOptNumber(entry, ['version']),
        status: pickOptString(entry, ['status']),
        note: pickOptString(entry, ['note', 'description']),
        createdAt: pickOptString(entry, ['createdAt']),
      };
    }),
  };
}

export function normalizeCustomerAfterSales(raw: unknown): CustomerAfterSalesCaseDto[] {
  // Backend envelope: `{ cases: [...] }` (also tolerate a bare array).
  const list = Array.isArray(raw) ? raw : arr(rec(raw).cases ?? rec(raw).afterSalesCases ?? rec(raw).items);
  return list.map(item => {
    const source = rec(item);
    return {
      id: pickString(source, ['id', 'caseId']),
      orderId: pickOptString(source, ['orderId']),
      orderNo: pickOptString(source, ['orderNo']),
      status: pickString(source, ['status'], 'OPEN'),
      openedAt: pickOptString(source, ['openedAt', 'createdAt']),
      closedAt: pickNullableString(source, ['closedAt']),
      summary: pickOptString(source, ['summary']),
      lines: arr(source.lines).map(lineRaw => {
        const line = rec(lineRaw);
        return {
          issueType: pickOptString(line, ['issueType']),
          issueQuantity: pickOptNumber(line, ['issueQuantity']),
          completedQuantity: pickOptNumber(line, ['completedQuantity']),
        };
      }),
    };
  });
}

/* -------------------------------------------------------------------------- */
/* Scope / path helpers                                                       */
/* -------------------------------------------------------------------------- */

export type FinanceScope = V1FinanceScope;

type QueryValue = string | number | boolean | null | undefined;

function qs(params: Record<string, QueryValue>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') continue;
    search.set(key, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : '';
}

function financeBase(scope: FinanceScope): string {
  return scope === 'sales' ? '/api/sales/finance' : '/api/admin/finance';
}

/** Order-scoped fulfilment routes: admin uses `/api/admin/fulfillment`, sales uses `/api/sales`. */
function fulfillmentOrderBase(orderId: string, scope: FinanceScope): string {
  return scope === 'sales'
    ? `/api/sales/orders/${encodeURIComponent(orderId)}`
    : `/api/admin/fulfillment/orders/${encodeURIComponent(orderId)}`;
}

/**
 * Fulfilment reads always use the admin surface; the server enforces the
 * permission + current-assignment scope for sales users (same pattern as
 * finance). Scope-dependent writes still use `/api/sales/orders/:id/*`.
 */
function fulfillmentReadBase(orderId: string, _scope: FinanceScope): string {
  return `/api/admin/fulfillment/orders/${encodeURIComponent(orderId)}`;
}

function afterSalesBase(scope: FinanceScope): string {
  return scope === 'sales' ? '/api/sales/after-sales' : '/api/admin/after-sales';
}

export const FINANCE_ENDPOINTS = {
  /** Raw-body private voucher upload: `{ voucher: { storageKey, mimeType, byteSize, sha256 } }`. */
  attachmentUpload: '/api/admin/finance/vouchers',
  /** Provisional fulfilment attachment upload (aligned with backend-ops P24–P29 contract). */
  fulfillmentAttachmentUpload: '/api/admin/fulfillment/attachments',
  customer: '/api/customer',
} as const;

/* -------------------------------------------------------------------------- */
/* P18 · Bank accounts, receipts, attachments                                 */
/* -------------------------------------------------------------------------- */

export async function listBankAccounts(): Promise<BankAccountDto[]> {
  const body = await apiJson<unknown>('GET', '/api/admin/finance/bank-accounts');
  return listFrom(body, ['bankAccounts', 'accounts', 'items']).map(normalizeBankAccount);
}

export interface BankAccountInput {
  code?: string;
  displayName?: string;
  bankName?: string;
  accountLast4?: string;
  active?: boolean;
  /** Required by backend-finance for both create and patch (8–128 chars). */
  idempotencyKey: string;
}

export async function createBankAccount(input: BankAccountInput): Promise<BankAccountDto> {
  const body = await apiJson<unknown>('POST', '/api/admin/finance/bank-accounts', input);
  return normalizeBankAccount(oneFrom(body, ['bankAccount', 'account']));
}

export async function updateBankAccount(id: string, input: BankAccountInput): Promise<BankAccountDto> {
  const body = await apiJson<unknown>('PATCH', `/api/admin/finance/bank-accounts/${encodeURIComponent(id)}`, input);
  return normalizeBankAccount(oneFrom(body, ['bankAccount', 'account']));
}

export interface ReceiptQuery {
  orderId?: string;
  status?: string;
  search?: string;
  bankAccountId?: string;
  from?: string;
  to?: string;
}

export async function listReceipts(query: ReceiptQuery = {}): Promise<ReceiptDto[]> {
  const body = await apiJson<unknown>('GET', `/api/admin/finance/receipts${qs({ ...query })}`);
  return listFrom(body, ['receipts', 'items']).map(normalizeReceipt);
}

export async function getReceipt(id: string): Promise<ReceiptDto> {
  const body = await apiJson<unknown>('GET', `/api/admin/finance/receipts/${encodeURIComponent(id)}`);
  return normalizeReceipt(oneFrom(body, ['receipt']));
}

export interface RecordReceiptInput {
  orderId: string;
  bankAccountId: string;
  bankReference: string;
  payerName: string;
  amountCents: number;
  receivedAt: string;
  note?: string;
  voucher: AttachmentRefDto;
  allocation?: { goodsAmountCents: number; overpaymentCents: number };
  idempotencyKey: string;
}

export async function recordReceipt(input: RecordReceiptInput, scope: FinanceScope = 'admin'): Promise<ReceiptDto> {
  const body = await apiJson<unknown>('POST', `${financeBase(scope)}/receipts`, input);
  return normalizeReceipt(oneFrom(body, ['receipt']));
}

/** Private voucher download (authenticated stream, never a public URL). */
export async function downloadReceiptVoucher(receiptId: string): Promise<void> {
  await downloadPrivateFile(`/api/admin/finance/receipts/${encodeURIComponent(receiptId)}/voucher`, 'receipt-voucher');
}

/**
 * Upload a private attachment (receipt/refund/offline-purchase voucher, delivery
 * evidence, correction evidence). Raw bytes + CSRF, same pattern as product
 * images. Returns the metadata embedded into the following JSON write.
 */
export async function uploadPrivateAttachment(
  file: File,
  purpose: string,
  options: { base?: 'finance' | 'fulfillment' } = {}
): Promise<AttachmentRefDto> {
  const path = `${
    options.base === 'fulfillment' ? FINANCE_ENDPOINTS.fulfillmentAttachmentUpload : FINANCE_ENDPOINTS.attachmentUpload
  }${qs({ purpose })}`;
  const body = await apiUpload<unknown>(path, file);
  const normalized = normalizeAttachment(oneFrom(body, ['voucher', 'attachment', 'file']));
  if (!normalized) {
    throw new AuthApiError(500, 'invalid_response', 'The upload response did not include attachment metadata.');
  }
  return normalized;
}

/* -------------------------------------------------------------------------- */
/* P19 · Fee approvals, settlement, reconciliation                            */
/* -------------------------------------------------------------------------- */

export interface FeeApprovalQuery {
  orderId?: string;
  status?: string;
  search?: string;
}

export async function listFeeApprovals(query: FeeApprovalQuery = {}): Promise<FeeApprovalDto[]> {
  const body = await apiJson<unknown>('GET', `/api/admin/finance/fee-approvals${qs({ ...query })}`);
  return listFrom(body, ['feeApprovals', 'approvals', 'items']).map(normalizeFeeApproval);
}

export interface CreateFeeApprovalInput {
  orderId: string;
  amountCents: number;
  reason: string;
  bankReference?: string;
  evidence?: AttachmentRefDto;
  idempotencyKey: string;
}

export async function createFeeApproval(
  input: CreateFeeApprovalInput,
  scope: FinanceScope = 'admin'
): Promise<FeeApprovalDto> {
  const body = await apiJson<unknown>('POST', `${financeBase(scope)}/fee-approvals`, input);
  return normalizeFeeApproval(oneFrom(body, ['feeApproval', 'approval']));
}

export async function decideFeeApproval(
  id: string,
  decision: 'APPROVE' | 'REJECT' | 'CANCEL',
  note?: string,
  idempotencyKey?: string
): Promise<FeeApprovalDto> {
  const body = await apiJson<unknown>('POST', `/api/admin/finance/fee-approvals/${encodeURIComponent(id)}/decision`, {
    decision,
    ...(note ? { note } : {}),
    ...(idempotencyKey ? { idempotencyKey } : {}),
  });
  return normalizeFeeApproval(oneFrom(body, ['feeApproval', 'approval']));
}

export interface SettlementQuery {
  orderId?: string;
  status?: string;
}

export async function listSettlements(query: SettlementQuery = {}): Promise<SettlementDto[]> {
  const body = await apiJson<unknown>('GET', `/api/admin/finance/settlements${qs({ ...query })}`);
  return listFrom(body, ['settlements', 'items']).map(normalizeSettlement);
}

export interface ReconciliationQuery {
  search?: string;
  financialState?: string;
  riskState?: string;
  from?: string;
  to?: string;
  salesUserId?: string;
  companyId?: string;
  orderId?: string;
  page?: number;
  pageSize?: number;
}

export interface ReconciliationResult {
  rows: ReconciliationRowDto[];
  totals?: ReconciliationTotalsDto;
  total?: number;
  page?: number;
  pageSize?: number;
}

export async function getReconciliation(query: ReconciliationQuery = {}): Promise<ReconciliationResult> {
  const body = await apiJson<unknown>('GET', `/api/admin/finance/reconciliation${qs({ ...query })}`);
  const rows = listFrom(body, ['rows', 'orders', 'items', 'reconciliation']).map(normalizeReconciliationRow);
  const source = rec(body);
  const totalsRaw = rec(source.totals ?? source.summary);
  const totals: ReconciliationTotalsDto | undefined = Object.keys(totalsRaw).length
    ? {
        orderCount: pickOptNumber(totalsRaw, ['orderCount', 'count']),
        orderTotalCents: pickOptNumber(totalsRaw, ['orderTotalCents', 'receivableCents']),
        effectiveGoodsCashCents: pickOptNumber(totalsRaw, ['effectiveGoodsCashCents', 'paidCents']),
        outstandingCents: pickOptNumber(totalsRaw, ['outstandingCents']),
        pendingOverpaymentCents: pickOptNumber(totalsRaw, ['pendingOverpaymentCents']),
        refundedCents: pickOptNumber(totalsRaw, ['refundedCents']),
        reversedCents: pickOptNumber(totalsRaw, ['reversedCents']),
      }
    : undefined;
  return {
    rows,
    totals,
    total: pickOptNumber(source, ['total', 'totalCount', 'count']),
    page: pickOptNumber(source, ['page']),
    pageSize: pickOptNumber(source, ['pageSize', 'limit']),
  };
}

export interface SettleOrderInput {
  idempotencyKey: string;
  note?: string;
}

export async function settleOrder(
  orderId: string,
  input: SettleOrderInput,
  scope: FinanceScope = 'admin'
): Promise<SettlementDto> {
  const body = await apiJson<unknown>(
    'POST',
    `${financeBase(scope)}/orders/${encodeURIComponent(orderId)}/settle`,
    input
  );
  return normalizeSettlement(oneFrom(body, ['settlement']));
}

export async function getOrderLedger(orderId: string): Promise<FinanceOrderLedgerDto> {
  const body = await apiJson<unknown>('GET', `/api/admin/finance/orders/${encodeURIComponent(orderId)}/ledger`);
  const source = rec(body);
  const ledger = rec(source.ledger);
  const order = rec(source.order);
  const merged = { ...order, ...ledger, ...source };
  return {
    orderId: pickOptString(merged, ['orderId', 'id']),
    orderNo: pickOptString(merged, ['orderNo']),
    orderTotalCents: pickOptNumber(merged, ['orderTotalCents']),
    financialState: pickOptString(merged, ['financialState']),
    riskState: pickOptString(merged, ['riskState']),
    orderStatus: pickOptString(merged, ['status', 'orderStatus']),
    purchaseEntries: arr(merged.purchaseEntries ?? merged.purchaseLedger).map(normalizePurchaseEntry),
    performanceEntries: arr(
      merged.performanceEntries ?? merged.performanceLedger ?? merged.salesPerformanceLedger
    ).map(normalizePerformanceEntry),
    settlements: arr(merged.settlements).map(normalizeSettlement),
    refunds: arr(merged.refunds).map(normalizeRefundRequest),
    reversals: arr(merged.reversals).map(normalizeReversal),
    receipts: arr(merged.receipts).map(normalizeReceipt),
    events: arr(merged.events).map(normalizeOrderFinanceEvent),
    summary: merged.summary ? rec(merged.summary) : undefined,
  };
}

/* -------------------------------------------------------------------------- */
/* P20 · Refunds                                                              */
/* -------------------------------------------------------------------------- */

export interface RefundQuery {
  orderId?: string;
  status?: string;
  refundKind?: string;
  search?: string;
}

export async function listRefunds(query: RefundQuery = {}): Promise<RefundRequestDto[]> {
  const body = await apiJson<unknown>('GET', `/api/admin/finance/refunds${qs({ ...query })}`);
  return listFrom(body, ['refunds', 'refundRequests', 'items']).map(normalizeRefundRequest);
}

export interface CreateRefundInput {
  orderId: string;
  refundKind: 'GOODS' | 'OVERPAYMENT';
  amountCents: number;
  reason: string;
  idempotencyKey: string;
}

export async function createRefund(
  input: CreateRefundInput,
  scope: FinanceScope = 'admin'
): Promise<RefundRequestDto> {
  const body = await apiJson<unknown>('POST', `${financeBase(scope)}/refunds`, input);
  return normalizeRefundRequest(oneFrom(body, ['refund', 'refundRequest']));
}

export async function decideRefund(
  id: string,
  decision: 'APPROVE' | 'REJECT',
  note: string | undefined,
  idempotencyKey: string,
  stepUpToken?: string
): Promise<RefundRequestDto> {
  const body = await apiJson<unknown>(
    'POST',
    `/api/admin/finance/refunds/${encodeURIComponent(id)}/decision`,
    { decision, ...(note ? { note } : {}), idempotencyKey },
    { stepUpToken }
  );
  return normalizeRefundRequest(oneFrom(body, ['refund', 'refundRequest']));
}

export interface ExecuteRefundInput {
  bankAccountId: string;
  bankReference: string;
  paidAt: string;
  amountCents: number;
  voucher: AttachmentRefDto;
  note?: string;
  idempotencyKey: string;
}

export async function executeRefund(
  id: string,
  input: ExecuteRefundInput,
  stepUpToken?: string
): Promise<RefundRequestDto> {
  const body = await apiJson<unknown>(
    'POST',
    `/api/admin/finance/refunds/${encodeURIComponent(id)}/executions`,
    input,
    { stepUpToken }
  );
  return normalizeRefundRequest(oneFrom(body, ['refund', 'refundRequest']));
}

export async function downloadRefundVoucher(executionId: string): Promise<void> {
  await downloadPrivateFile(
    `/api/admin/finance/refund-executions/${encodeURIComponent(executionId)}/voucher`,
    'refund-voucher'
  );
}

export async function downloadFeeEvidence(feeApprovalId: string): Promise<void> {
  await downloadPrivateFile(
    `/api/admin/finance/fee-approvals/${encodeURIComponent(feeApprovalId)}/evidence`,
    'fee-evidence'
  );
}

export async function downloadOfflinePurchaseVoucher(offlinePurchaseId: string): Promise<void> {
  await downloadPrivateFile(
    `/api/admin/finance/offline-purchases/${encodeURIComponent(offlinePurchaseId)}/voucher`,
    'offline-purchase-voucher'
  );
}

/* -------------------------------------------------------------------------- */
/* P21 · Reversals, reviews, anomalies, risk freezes                          */
/* -------------------------------------------------------------------------- */

export interface ReversalQuery {
  orderId?: string;
  status?: string;
  targetType?: string;
}

export async function listReversals(query: ReversalQuery = {}): Promise<ReversalDto[]> {
  const body = await apiJson<unknown>('GET', `/api/admin/finance/reversals${qs({ ...query })}`);
  return listFrom(body, ['reversals', 'items']).map(normalizeReversal);
}

export interface CreateReversalInput {
  targetType: 'SETTLEMENT' | 'RECEIPT';
  targetId: string;
  reason: string;
  idempotencyKey: string;
}

export async function createReversal(input: CreateReversalInput): Promise<ReversalDto> {
  const body = await apiJson<unknown>('POST', '/api/admin/finance/reversals', input);
  return normalizeReversal(oneFrom(body, ['reversal']));
}

export async function decideReversal(
  id: string,
  decision: 'APPROVE' | 'REJECT',
  note: string | undefined,
  idempotencyKey: string,
  stepUpToken?: string
): Promise<ReversalDto> {
  const body = await apiJson<unknown>(
    'POST',
    `/api/admin/finance/reversals/${encodeURIComponent(id)}/decision`,
    { decision, ...(note ? { note } : {}), idempotencyKey },
    { stepUpToken }
  );
  return normalizeReversal(oneFrom(body, ['reversal']));
}

export async function executeReversal(
  id: string,
  input: { idempotencyKey: string; note?: string },
  stepUpToken?: string
): Promise<ReversalDto> {
  const body = await apiJson<unknown>(
    'POST',
    `/api/admin/finance/reversals/${encodeURIComponent(id)}/execute`,
    input,
    { stepUpToken }
  );
  return normalizeReversal(oneFrom(body, ['reversal']));
}

export interface ReviewQuery {
  orderId?: string;
  status?: string;
}

export async function listReviews(query: ReviewQuery = {}): Promise<FinanceReviewDto[]> {
  const body = await apiJson<unknown>('GET', `/api/admin/finance/reviews${qs({ ...query })}`);
  return listFrom(body, ['reviews', 'items']).map(normalizeReview);
}

export interface CreateReviewInput {
  orderId: string;
  reviewType?: 'POST_SETTLEMENT_SPOT_CHECK' | 'ANOMALY_FOLLOWUP';
  findings?: string;
  outcome: 'PASSED' | 'EXCEPTION_FOUND' | 'OPEN';
  anomaly?: {
    severity: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
    title: string;
    description: string;
  };
  idempotencyKey: string;
}

export async function createReview(input: CreateReviewInput): Promise<FinanceReviewDto> {
  const body = await apiJson<unknown>('POST', '/api/admin/finance/reviews', input);
  return normalizeReview(oneFrom(body, ['review']));
}

export async function closeReview(
  id: string,
  input: { note?: string; outcome?: 'PASSED' | 'CLOSED'; idempotencyKey: string }
): Promise<FinanceReviewDto> {
  const body = await apiJson<unknown>('POST', `/api/admin/finance/reviews/${encodeURIComponent(id)}/close`, input);
  return normalizeReview(oneFrom(body, ['review']));
}

export interface AnomalyQuery {
  orderId?: string;
  status?: string;
}

export async function listAnomalies(query: AnomalyQuery = {}): Promise<FinanceAnomalyDto[]> {
  const body = await apiJson<unknown>('GET', `/api/admin/finance/anomalies${qs({ ...query })}`);
  return listFrom(body, ['anomalies', 'items']).map(normalizeAnomaly);
}

export interface CreateAnomalyInput {
  orderId: string;
  severity: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  title: string;
  description: string;
  idempotencyKey: string;
}

export async function createAnomaly(input: CreateAnomalyInput): Promise<FinanceAnomalyDto> {
  const body = await apiJson<unknown>('POST', '/api/admin/finance/anomalies', input);
  return normalizeAnomaly(oneFrom(body, ['anomaly']));
}

export async function resolveAnomaly(
  id: string,
  input: { note: string; resolution?: 'RESOLVED' | 'DISMISSED'; idempotencyKey: string }
): Promise<FinanceAnomalyDto> {
  const body = await apiJson<unknown>('POST', `/api/admin/finance/anomalies/${encodeURIComponent(id)}/resolve`, {
    ...input,
    resolution: input.resolution ?? 'RESOLVED',
  });
  return normalizeAnomaly(oneFrom(body, ['anomaly']));
}

export interface FreezeQuery {
  orderId?: string;
  status?: string;
}

export async function listRiskFreezes(query: FreezeQuery = {}): Promise<RiskFreezeDto[]> {
  const body = await apiJson<unknown>('GET', `/api/admin/finance/risk-freezes${qs({ ...query })}`);
  return listFrom(body, ['riskFreezes', 'freezes', 'items']).map(normalizeRiskFreeze);
}

export async function releaseRiskFreeze(
  id: string,
  input: { reason: string; idempotencyKey: string }
): Promise<RiskFreezeDto> {
  const body = await apiJson<unknown>('POST', `/api/admin/finance/risk-freezes/${encodeURIComponent(id)}/release`, input);
  return normalizeRiskFreeze(oneFrom(body, ['riskFreeze', 'freeze']));
}

/* -------------------------------------------------------------------------- */
/* P22 · Offline purchases                                                    */
/* -------------------------------------------------------------------------- */

export interface OfflinePurchaseQuery {
  status?: string;
  companyId?: string;
  search?: string;
}

export async function listOfflinePurchases(query: OfflinePurchaseQuery = {}): Promise<OfflinePurchaseDto[]> {
  const body = await apiJson<unknown>('GET', `/api/admin/finance/offline-purchases${qs({ ...query })}`);
  return listFrom(body, ['offlinePurchases', 'purchases', 'items']).map(normalizeOfflinePurchase);
}

export interface CreateOfflinePurchaseInput {
  companyId: string;
  purchaseDate: string;
  amountCents: number;
  invoiceNo: string;
  description?: string;
  salesUserId?: string;
  voucher: AttachmentRefDto;
  idempotencyKey: string;
}

export async function createOfflinePurchase(
  input: CreateOfflinePurchaseInput,
  scope: FinanceScope = 'admin'
): Promise<OfflinePurchaseDto> {
  const body = await apiJson<unknown>('POST', `${financeBase(scope)}/offline-purchases`, input);
  return normalizeOfflinePurchase(oneFrom(body, ['offlinePurchase', 'purchase']));
}

export async function decideOfflinePurchase(
  id: string,
  decision: 'APPROVE' | 'REJECT',
  note: string | undefined,
  idempotencyKey: string
): Promise<OfflinePurchaseDto> {
  const body = await apiJson<unknown>(
    'POST',
    `/api/admin/finance/offline-purchases/${encodeURIComponent(id)}/decision`,
    { decision, ...(note ? { note } : {}), idempotencyKey }
  );
  return normalizeOfflinePurchase(oneFrom(body, ['offlinePurchase', 'purchase']));
}

/* -------------------------------------------------------------------------- */
/* P23 · Exports & downloads                                                  */
/* -------------------------------------------------------------------------- */

export interface CreateFinanceExportInput {
  reportType: FinanceExportReportType;
  format: FinanceExportFormat;
  filters?: Record<string, unknown>;
  columns?: string[];
  idempotencyKey: string;
}

export async function createFinanceExport(input: CreateFinanceExportInput): Promise<FinanceExportDto> {
  const body = await apiJson<unknown>('POST', '/api/admin/finance/exports', input);
  return normalizeExport(oneFrom(body, ['export', 'reportExport', 'job']));
}

export async function listFinanceExports(): Promise<FinanceExportDto[]> {
  const body = await apiJson<unknown>('GET', '/api/admin/finance/exports');
  return listFrom(body, ['exports', 'items']).map(normalizeExport);
}

export async function getFinanceExport(id: string): Promise<FinanceExportDto> {
  const body = await apiJson<unknown>('GET', `/api/admin/finance/exports/${encodeURIComponent(id)}`);
  return normalizeExport(oneFrom(body, ['export', 'reportExport', 'job']));
}

export async function downloadFinanceExport(id: string, downloadPath?: string): Promise<void> {
  await downloadPrivateFile(
    downloadPath ?? `/api/admin/finance/exports/${encodeURIComponent(id)}/download`,
    'finance-export'
  );
}

/** Authenticated private-file download (evidence/voucher/document/export). */
export async function downloadPrivateFile(path: string, fallbackName = 'download'): Promise<void> {
  const response = await fetch(path, { credentials: 'include', headers: { Accept: '*/*' } });
  if (!response.ok) {
    let code = 'download_failed';
    let message = 'The file could not be downloaded.';
    try {
      const body = (await response.json()) as { error?: { code?: string; message?: string } };
      code = body.error?.code ?? code;
      message = body.error?.message ?? message;
    } catch {
      /* non-JSON error body */
    }
    throw new AuthApiError(response.status, code, message);
  }
  const blob = await response.blob();
  const disposition = response.headers.get('Content-Disposition') ?? '';
  const match = /filename\*?=(?:UTF-8''|")?([^";]+)/i.exec(disposition);
  const name = match ? decodeURIComponent(match[1].replace(/"/g, '')) : fallbackName;
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  anchor.rel = 'noopener';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/* -------------------------------------------------------------------------- */
/* Fulfilment · queue / order detail                                          */
/* -------------------------------------------------------------------------- */

export interface FulfillmentQueueQuery {
  search?: string;
  fulfillmentState?: string;
  financialState?: string;
  overdue?: boolean | string;
  warehouseId?: string;
}

/**
 * Pending-dispatch queue. `GET /api/admin/fulfillment/dispatch-queue` is the
 * dedicated queue endpoint; if the backend only exposes the generic order
 * queue (`/orders`), the 404 fallback keeps the view working.
 */
export async function listFulfillmentQueue(query: FulfillmentQueueQuery = {}): Promise<FulfillmentQueueRowDto[]> {
  const suffix = qs({ ...query });
  try {
    const body = await apiJson<unknown>('GET', `/api/admin/fulfillment/dispatch-queue${suffix}`);
    return listFrom(body, ['orders', 'queue', 'items', 'rows']).map(normalizeFulfillmentQueueRow);
  } catch (error) {
    if (error instanceof AuthApiError && (error.status === 404 || error.status === 405)) {
      const body = await apiJson<unknown>('GET', `/api/admin/fulfillment/orders${suffix}`);
      return listFrom(body, ['orders', 'queue', 'items', 'rows']).map(normalizeFulfillmentQueueRow);
    }
    throw error;
  }
}

/**
 * Recent orders from the legacy order lists (`GET /api/admin/orders` or
 * `/api/sales/orders`). The dispatch queue only lists CONFIRMED orders, but
 * logistics updates, delivery-with-evidence and new document versions are also
 * needed after shipment, so the documents/logistics workbench tabs merge these
 * rows in (the order detail panel loads full V1 fulfilment state on demand).
 */
export async function listRecentOrdersForFulfillment(scope: FinanceScope = 'admin'): Promise<FulfillmentQueueRowDto[]> {
  const path = scope === 'sales' ? '/api/sales/orders' : '/api/admin/orders';
  try {
    const body = await apiJson<unknown>('GET', path);
    return listFrom(body, ['orders', 'items'])
      .map(raw => {
        const source = rec(raw);
        const company = rec(source.company);
        const orderId = pickString(source, ['id', 'orderId']);
        if (!orderId) return null;
        return {
          orderId,
          orderNo: pickString(source, ['orderNo'], orderId),
          companyId: pickOptString(company, ['id']) ?? pickOptString(source, ['companyId']),
          companyName: pickOptString(company, ['shortName', 'name']) ?? pickOptString(source, ['companyName']),
          customerName: pickOptString(source, ['submittedByUsername']),
          status: pickOptString(source, ['status']),
          promisedShipDate: pickNullableString(source, ['promisedShipDate', 'expectedShipDate']),
          expectedShipDate: pickNullableString(source, ['expectedShipDate']),
          orderTotalCents: pickOptNumber(source, ['finalTotalCents', 'referenceTotalCents']),
        } as FulfillmentQueueRowDto;
      })
      .filter((row): row is FulfillmentQueueRowDto => row !== null);
  } catch {
    return [];
  }
}

export async function getOrderFulfillment(
  orderId: string,
  scope: FinanceScope = 'admin'
): Promise<OrderFulfillmentDetailDto> {
  const body = await apiJson<unknown>('GET', fulfillmentReadBase(orderId, scope));
  return normalizeOrderFulfillmentDetail(oneFrom(body, ['fulfillment', 'detail'])
    && typeof oneFrom(body, ['fulfillment', 'detail']) === 'object'
    ? { ...rec(body), ...rec(oneFrom(body, ['fulfillment', 'detail'])) }
    : body);
}

/* -------------------------------------------------------------------------- */
/* P24 · Dispatches                                                           */
/* -------------------------------------------------------------------------- */

export interface CreateDispatchInput {
  warehouseId: string;
  lines: Array<{ reservationLineId: string; quantity: number }>;
  note?: string;
  idempotencyKey: string;
}

export async function createDispatch(
  orderId: string,
  input: CreateDispatchInput,
  scope: FinanceScope = 'admin'
): Promise<DispatchDto> {
  const body = await apiJson<unknown>(
    'POST',
    `${fulfillmentOrderBase(orderId, scope)}/dispatches`,
    input
  );
  return normalizeDispatch(oneFrom(body, ['dispatch']));
}

export async function listDispatches(orderId: string, scope: FinanceScope = 'admin'): Promise<DispatchDto[]> {
  const body = await apiJson<unknown>('GET', `${fulfillmentReadBase(orderId, scope)}/dispatches`);
  return listFrom(body, ['dispatches', 'items']).map(normalizeDispatch);
}

/* -------------------------------------------------------------------------- */
/* P25 · Packing                                                              */
/* -------------------------------------------------------------------------- */

export async function getPacking(orderId: string, scope: FinanceScope = 'admin'): Promise<PackingDto> {
  const body = await apiJson<unknown>('GET', `${fulfillmentReadBase(orderId, scope)}/packing`);
  return normalizePacking(oneFrom(body, ['packing']));
}

export async function savePacking(
  orderId: string,
  cartons: PackingCartonInput[],
  scope: FinanceScope = 'admin',
  options: { idempotencyKey?: string; expectedUpdatedAt?: string } = {}
): Promise<PackingDto> {
  const body = await apiJson<unknown>('PUT', `${fulfillmentOrderBase(orderId, scope)}/packing`, {
    cartons,
    ...(options.idempotencyKey ? { idempotencyKey: options.idempotencyKey } : {}),
    ...(options.expectedUpdatedAt ? { expectedUpdatedAt: options.expectedUpdatedAt } : {}),
  });
  return normalizePacking(oneFrom(body, ['packing']));
}

/* -------------------------------------------------------------------------- */
/* P26 · Documents / templates / required rules / defaults                    */
/* -------------------------------------------------------------------------- */

export interface DocumentQuery {
  search?: string;
  docType?: string;
  status?: string;
  orderId?: string;
}

export async function listDocuments(query: DocumentQuery = {}): Promise<OrderDocumentDto[]> {
  try {
    const body = await apiJson<unknown>('GET', `/api/admin/fulfillment/documents${qs({ ...query })}`);
    return listFrom(body, ['documents', 'items']).map(normalizeOrderDocument);
  } catch (error) {
    if (error instanceof AuthApiError && (error.status === 404 || error.status === 405)) {
      // Fall back to the queue endpoint's document projection when a global
      // document index is not exposed.
      const body = await apiJson<unknown>('GET', `/api/admin/fulfillment/document-queue${qs({ ...query })}`);
      return listFrom(body, ['documents', 'items']).map(normalizeOrderDocument);
    }
    throw error;
  }
}

export async function listOrderDocuments(orderId: string, scope: FinanceScope = 'admin'): Promise<OrderDocumentDto[]> {
  const body = await apiJson<unknown>('GET', `${fulfillmentReadBase(orderId, scope)}/documents`);
  return listFrom(body, ['documents', 'items']).map(normalizeOrderDocument);
}

export interface GenerateDocumentInput {
  docType: DocType;
  templateVersionId?: string;
  idempotencyKey: string;
  note?: string;
}

export async function generateDocument(
  orderId: string,
  input: GenerateDocumentInput,
  scope: FinanceScope = 'admin'
): Promise<OrderDocumentDto> {
  const body = await apiJson<unknown>(
    'POST',
    `${fulfillmentOrderBase(orderId, scope)}/documents`,
    input
  );
  return normalizeOrderDocument(oneFrom(body, ['document']));
}

export async function updateDocument(
  docId: string,
  input: Record<string, unknown>
): Promise<OrderDocumentDto> {
  const body = await apiJson<unknown>('PATCH', `/api/admin/fulfillment/documents/${encodeURIComponent(docId)}`, input);
  return normalizeOrderDocument(oneFrom(body, ['document']));
}

export async function issueDocument(docId: string, idempotencyKey?: string): Promise<OrderDocumentDto> {
  const body = await apiJson<unknown>('POST', `/api/admin/fulfillment/documents/${encodeURIComponent(docId)}/issue`, {
    ...(idempotencyKey ? { idempotencyKey } : {}),
  });
  return normalizeOrderDocument(oneFrom(body, ['document']));
}

export async function publishDocument(docId: string, idempotencyKey?: string): Promise<OrderDocumentDto> {
  const body = await apiJson<unknown>('POST', `/api/admin/fulfillment/documents/${encodeURIComponent(docId)}/publish`, {
    ...(idempotencyKey ? { idempotencyKey } : {}),
  });
  return normalizeOrderDocument(oneFrom(body, ['document']));
}

export async function supersedeDocument(
  docId: string,
  input: { idempotencyKey?: string; note?: string } = {}
): Promise<OrderDocumentDto> {
  const body = await apiJson<unknown>(
    'POST',
    `/api/admin/fulfillment/documents/${encodeURIComponent(docId)}/supersede`,
    input
  );
  return normalizeOrderDocument(oneFrom(body, ['document']));
}

/**
 * Download an issued/superseded document. `format` defaults to `native`
 * (PDF for V1 documents, HTML for legacy rows); `pdf` / `html` are rendered on
 * demand from the same immutable snapshot by the backend. Drafts and cancelled
 * versions are rejected server-side with 409 `document_not_issued`.
 */
export async function downloadOrderDocument(docId: string, format?: DocumentDownloadFormat): Promise<void> {
  const suffix = format && format !== 'native' ? qs({ format }) : '';
  await downloadPrivateFile(
    `/api/admin/fulfillment/documents/${encodeURIComponent(docId)}/download${suffix}`,
    format === 'html' ? 'document.html' : 'document.pdf'
  );
}

/**
 * Print-only customs declaration sheet (PDF) generated from the current
 * order/final lines, customs facts and packing facts. Does not create or
 * mutate an `order_documents` version; every download is audited. The server
 * responds with `${orderNo}-CUSTOMS.pdf`.
 */
export async function downloadCustomsPrint(orderId: string): Promise<void> {
  await downloadPrivateFile(
    `/api/admin/fulfillment/orders/${encodeURIComponent(orderId)}/customs-print`,
    'customs.pdf'
  );
}

/**
 * PATCH a DRAFT document. Only note / terms / buyerReference / consignee are
 * editable; prices, totals, customs snapshot and template body are immutable
 * (`document_field_not_editable`). Issued versions require a new version.
 */
export async function patchDraftDocument(docId: string, input: DraftDocumentPatchInput): Promise<OrderDocumentDto> {
  const body = await apiJson<unknown>('PATCH', `/api/admin/fulfillment/documents/${encodeURIComponent(docId)}`, input);
  return normalizeOrderDocument(oneFrom(body, ['document']));
}

export async function listDocumentTemplates(): Promise<DocumentTemplateDto[]> {
  const body = await apiJson<unknown>('GET', '/api/admin/fulfillment/document-templates');
  return listFrom(body, ['templates', 'documentTemplates', 'items']).map(normalizeTemplate);
}

export interface CreateTemplateVersionInput {
  version?: number;
  bodyFormat?: 'HTML' | 'TEXT';
  bodyTemplate: string;
  changeNote?: string;
}

export async function createTemplateVersion(
  templateId: string,
  input: CreateTemplateVersionInput
): Promise<DocumentTemplateVersionDto> {
  const body = await apiJson<unknown>(
    'POST',
    `/api/admin/fulfillment/document-templates/${encodeURIComponent(templateId)}/versions`,
    input
  );
  return normalizeTemplateVersion(oneFrom(body, ['version', 'templateVersion']));
}

export async function publishTemplateVersion(versionId: string): Promise<DocumentTemplateVersionDto> {
  const body = await apiJson<unknown>(
    'POST',
    `/api/admin/fulfillment/document-templates/versions/${encodeURIComponent(versionId)}/publish`,
    {}
  );
  return normalizeTemplateVersion(oneFrom(body, ['version', 'templateVersion']));
}

export async function getDocumentRules(): Promise<DocumentRequiredRuleDto[]> {
  const body = await apiJson<unknown>('GET', '/api/admin/fulfillment/document-rules');
  return listFrom(body, ['rules', 'documentRules', 'items']).map(item => {
    const source = rec(item);
    return {
      id: pickOptString(source, ['id']),
      shippingMethod: (pickString(source, ['shippingMethod'], 'Sea') as DocumentRequiredRuleDto['shippingMethod']) || 'Sea',
      docType: (pickString(source, ['docType'], 'PI') as DocType) || 'PI',
      required: pickBool(source, ['required'], true),
      active: pickBool(source, ['active'], true),
    };
  });
}

export async function saveDocumentRules(rules: Array<Omit<DocumentRequiredRuleDto, 'id'>>): Promise<DocumentRequiredRuleDto[]> {
  const body = await apiJson<unknown>('PUT', '/api/admin/fulfillment/document-rules', { rules });
  return listFrom(body, ['rules', 'documentRules', 'items']).map(item => {
    const source = rec(item);
    return {
      id: pickOptString(source, ['id']),
      shippingMethod: (pickString(source, ['shippingMethod'], 'Sea') as DocumentRequiredRuleDto['shippingMethod']) || 'Sea',
      docType: (pickString(source, ['docType'], 'PI') as DocType) || 'PI',
      required: pickBool(source, ['required'], true),
      active: pickBool(source, ['active'], true),
    };
  });
}

export async function getBusinessDefaults(): Promise<BusinessDefaultsDto> {
  const body = await apiJson<unknown>('GET', '/api/admin/fulfillment/business-defaults');
  const source = rec(body);
  const rawValues = source.values ?? source.defaults ?? source.businessDefaults ?? source;
  const values: Record<string, unknown> = {};
  const descriptions: Record<string, string> = {};
  for (const [key, value] of Object.entries(rec(rawValues))) {
    if (key === 'descriptions' || key === 'updatedAt' || key === 'updatedByLabel') continue;
    if (value && typeof value === 'object' && !Array.isArray(value) && 'value' in (value as Rec)) {
      const entry = value as Rec;
      values[key] = entry.value;
      if (typeof entry.description === 'string') descriptions[key] = entry.description;
    } else {
      values[key] = value;
    }
  }
  return {
    values,
    descriptions: Object.keys(rec(source.descriptions)).length ? rec(source.descriptions) as Record<string, string> : descriptions,
    updatedByLabel: pickNullableString(source, ['updatedByLabel']),
    updatedAt: pickNullableString(source, ['updatedAt']),
  };
}

export async function saveBusinessDefaults(values: Record<string, unknown>): Promise<BusinessDefaultsDto> {
  const body = await apiJson<unknown>('PUT', '/api/admin/fulfillment/business-defaults', { values });
  const source = rec(body);
  const rawValues = source.values ?? source.defaults ?? source.businessDefaults ?? source;
  return { values: rec(rawValues), updatedByLabel: pickNullableString(source, ['updatedByLabel']), updatedAt: pickNullableString(source, ['updatedAt']) };
}

/* -------------------------------------------------------------------------- */
/* P27 · Logistics & delivery confirmation                                    */
/* -------------------------------------------------------------------------- */

export interface LogisticsPatchInput {
  transportMode?: string;
  carrier?: string;
  forwarder?: string;
  trackingNo?: string;
  trackingUrl?: string | null;
  etaDate?: string | null;
  status?: string;
  promisedShipDate?: string | null;
  note?: string;
  idempotencyKey?: string;
}

export interface LogisticsResult {
  logistics: LogisticsDto | null;
  history: LogisticsHistoryEntryDto[];
}

export async function getOrderLogistics(
  orderId: string,
  scope: FinanceScope = 'admin'
): Promise<LogisticsResult> {
  const body = await apiJson<unknown>('GET', `${fulfillmentReadBase(orderId, scope)}/logistics`);
  const source = rec(body);
  return {
    logistics: normalizeLogistics(source.logistics ?? body),
    history: arr(source.history ?? source.logisticsHistory).map(normalizeLogisticsHistory),
  };
}

export async function updateOrderLogistics(
  orderId: string,
  input: LogisticsPatchInput,
  scope: FinanceScope = 'admin'
): Promise<LogisticsResult> {
  const body = await apiJson<unknown>('PATCH', `${fulfillmentOrderBase(orderId, scope)}/logistics`, input);
  const source = rec(body);
  return {
    logistics: normalizeLogistics(source.logistics ?? body),
    history: arr(source.history ?? source.logisticsHistory).map(normalizeLogisticsHistory),
  };
}

export interface ConfirmDeliveryInput {
  evidenceType: 'SIGNED_POD' | 'COURIER_PROOF' | 'OTHER';
  voucher: AttachmentRefDto;
  capturedAt?: string;
  note?: string;
  idempotencyKey: string;
}

export async function confirmDelivery(
  orderId: string,
  input: ConfirmDeliveryInput,
  scope: FinanceScope = 'admin'
): Promise<Record<string, unknown>> {
  const body = await apiJson<unknown>(
    'POST',
    `${fulfillmentOrderBase(orderId, scope)}/delivery-confirmations`,
    input
  );
  return rec(oneFrom(body, ['order', 'confirmation', 'evidence']));
}

/* -------------------------------------------------------------------------- */
/* P28 · After-sales                                                          */
/* -------------------------------------------------------------------------- */

export interface AfterSalesQuery {
  orderId?: string;
  status?: string;
  issueType?: string;
  search?: string;
  from?: string;
  to?: string;
}

/**
 * After-sales reads use the admin surface for every internal role; scope
 * (admin all, manager business scope, sales current assignment) is enforced
 * server-side from the authenticated user. Only registration has a `/sales`
 * alias per §4.8.
 */
export async function listAfterSalesCases(
  query: AfterSalesQuery = {},
  _scope: FinanceScope = 'admin'
): Promise<AfterSalesCaseDto[]> {
  const body = await apiJson<unknown>('GET', `/api/admin/after-sales${qs({ ...query })}`);
  return listFrom(body, ['cases', 'afterSalesCases', 'items']).map(normalizeAfterSalesCase);
}

export async function getAfterSalesCase(id: string, _scope: FinanceScope = 'admin'): Promise<AfterSalesCaseDto> {
  const body = await apiJson<unknown>('GET', `/api/admin/after-sales/${encodeURIComponent(id)}`);
  return normalizeAfterSalesCase(oneFrom(body, ['case', 'afterSalesCase']));
}

export interface CreateAfterSalesLineInput {
  skuId?: string;
  orderItemId?: string;
  skuCode?: string;
  issueType: string;
  issueQuantity: number;
  description?: string;
}

export interface CreateAfterSalesInput {
  orderId: string;
  summary: string;
  lines: CreateAfterSalesLineInput[];
  idempotencyKey: string;
}

export async function createAfterSalesCase(
  input: CreateAfterSalesInput,
  scope: FinanceScope = 'admin'
): Promise<AfterSalesCaseDto> {
  const base = scope === 'sales' ? `${afterSalesBase('sales')}` : '/api/admin/after-sales';
  const body = await apiJson<unknown>('POST', base, input);
  return normalizeAfterSalesCase(oneFrom(body, ['case', 'afterSalesCase']));
}

export interface LiabilityInput {
  liabilityStatus: 'CONFIRMED' | 'NOT_APPLICABLE';
  ownerType?: string;
  ownerNote?: string;
  note?: string;
  idempotencyKey: string;
}

export async function decideAfterSalesLiability(id: string, input: LiabilityInput): Promise<AfterSalesCaseDto> {
  const body = await apiJson<unknown>(
    'POST',
    `/api/admin/after-sales/${encodeURIComponent(id)}/liability`,
    input
  );
  return normalizeAfterSalesCase(oneFrom(body, ['case', 'afterSalesCase']));
}

export async function updateAfterSalesStatus(
  id: string,
  input: { status: string; note?: string; idempotencyKey: string },
  _scope: FinanceScope = 'admin'
): Promise<AfterSalesCaseDto> {
  const body = await apiJson<unknown>('POST', `/api/admin/after-sales/${encodeURIComponent(id)}/status`, input);
  return normalizeAfterSalesCase(oneFrom(body, ['case', 'afterSalesCase']));
}

export interface AfterSalesStatsQuery {
  from?: string;
  to?: string;
  groupBy?: string;
  salesUserId?: string;
  issueType?: string;
  liabilityOwnerType?: string;
}

export async function getAfterSalesStats(query: AfterSalesStatsQuery = {}): Promise<AfterSalesStatsDto> {
  const body = await apiJson<unknown>('GET', `/api/admin/after-sales/stats${qs({ ...query })}`);
  return normalizeAfterSalesStats(body);
}

/* -------------------------------------------------------------------------- */
/* P29 · Inventory corrections                                                */
/* -------------------------------------------------------------------------- */

export interface CorrectionQuery {
  orderId?: string;
  status?: string;
  requestType?: string;
  afterSalesCaseId?: string;
  search?: string;
}

export async function listCorrections(query: CorrectionQuery = {}): Promise<CorrectionRequestDto[]> {
  const body = await apiJson<unknown>('GET', `/api/admin/inventory/corrections${qs({ ...query })}`);
  return listFrom(body, ['corrections', 'requests', 'items']).map(normalizeCorrectionRequest);
}

export interface CorrectionLineInput {
  skuId: string;
  warehouseId: string;
  lineKind: CorrectionLineKind;
  quantity: number;
  deltaOnHand: number;
  deltaReserved: number;
  referenceDispatchLineId?: string;
  referenceReservationLineId?: string;
  referenceAfterSalesCaseLineId?: string;
  referenceDiscrepancyId?: string;
  note?: string;
}

export interface CreateCorrectionInput {
  requestType: string;
  orderId?: string;
  afterSalesCaseId?: string;
  discrepancyId?: string;
  reason: string;
  evidence?: AttachmentRefDto;
  lines: CorrectionLineInput[];
  idempotencyKey: string;
}

export async function createCorrection(input: CreateCorrectionInput): Promise<CorrectionRequestDto> {
  const body = await apiJson<unknown>('POST', '/api/admin/inventory/corrections', input);
  return normalizeCorrectionRequest(oneFrom(body, ['correction', 'request']));
}

export async function decideCorrection(
  id: string,
  decision: 'APPROVE' | 'REJECT',
  note: string | undefined,
  idempotencyKey: string,
  stepUpToken?: string
): Promise<CorrectionRequestDto> {
  const body = await apiJson<unknown>(
    'POST',
    `/api/admin/inventory/corrections/${encodeURIComponent(id)}/decision`,
    { decision, ...(note ? { note } : {}), idempotencyKey },
    { stepUpToken }
  );
  return normalizeCorrectionRequest(oneFrom(body, ['correction', 'request']));
}

export async function executeCorrection(
  id: string,
  input: { idempotencyKey: string; note?: string },
  stepUpToken?: string
): Promise<CorrectionRequestDto> {
  const body = await apiJson<unknown>(
    'POST',
    `/api/admin/inventory/corrections/${encodeURIComponent(id)}/execute`,
    input,
    { stepUpToken }
  );
  return normalizeCorrectionRequest(oneFrom(body, ['correction', 'request']));
}

/* -------------------------------------------------------------------------- */
/* Customer-facing endpoints (public DTOs only)                               */
/* -------------------------------------------------------------------------- */

export async function getCustomerOrderFinance(orderId: string): Promise<CustomerOrderFinanceDto> {
  const body = await apiJson<unknown>(
    'GET',
    `/api/customer/orders/${encodeURIComponent(orderId)}/finance`
  );
  return normalizeCustomerOrderFinance(body);
}

export async function getCustomerOrderTimeline(orderId: string): Promise<CustomerTimelineDto> {
  const body = await apiJson<unknown>('GET', `/api/customer/orders/${encodeURIComponent(orderId)}/timeline`);
  return normalizeCustomerTimeline(body);
}

export async function getCustomerOrderDocuments(orderId: string): Promise<CustomerDocumentDto[]> {
  const body = await apiJson<unknown>('GET', `/api/customer/orders/${encodeURIComponent(orderId)}/documents`);
  return normalizeCustomerDocuments(body);
}

export async function getCustomerOrderLogistics(orderId: string): Promise<CustomerLogisticsDto> {
  const body = await apiJson<unknown>('GET', `/api/customer/orders/${encodeURIComponent(orderId)}/logistics`);
  return normalizeCustomerLogistics(body);
}

export async function confirmCustomerReceipt(orderId: string, idempotencyKey: string): Promise<void> {
  await apiJson<unknown>(
    'POST',
    `/api/customer/orders/${encodeURIComponent(orderId)}/confirm-receipt`,
    { idempotencyKey }
  );
}

/**
 * Download a published customer document in `native` (default), `pdf` or
 * `html`. Only ISSUED/SUPERSEDED documents published to the customer's own
 * company are downloadable; everything else is a 404.
 */
export async function downloadCustomerDocument(docId: string, format?: DocumentDownloadFormat): Promise<void> {
  const suffix = format && format !== 'native' ? qs({ format }) : '';
  await downloadPrivateFile(
    `/api/customer/documents/${encodeURIComponent(docId)}/download${suffix}`,
    format === 'html' ? 'document.html' : 'document.pdf'
  );
}

export async function listCustomerAfterSales(orderId?: string): Promise<CustomerAfterSalesCaseDto[]> {
  const body = await apiJson<unknown>('GET', `/api/customer/after-sales${qs({ orderId })}`);
  return normalizeCustomerAfterSales(body);
}

export async function createCustomerAfterSales(
  orderId: string,
  input: { summary: string; lines: Array<{ skuId?: string; skuCode?: string; issueType: string; issueQuantity: number; description?: string }>; idempotencyKey: string }
): Promise<CustomerAfterSalesCaseDto[]> {
  await apiJson<unknown>('POST', `/api/customer/orders/${encodeURIComponent(orderId)}/after-sales`, input);
  return listCustomerAfterSales(orderId);
}

/* -------------------------------------------------------------------------- */
/* P24/P29 long-tail · dispatch anomalies, losses and overdue scans           */
/* -------------------------------------------------------------------------- */

function normalizeAnomalyRecord(raw: unknown): DispatchAnomalyRecordDto {
  const source = rec(raw);
  const correction = rec(source.correction);
  const anomaly = rec(source.anomaly);
  return {
    recordId: pickString(source, ['recordId', 'id', 'eventId']),
    kind: pickString(source, ['kind'], 'ANOMALY'),
    anomalyType: pickString(source, ['anomalyType'], 'OTHER'),
    severity: pickNullableString(source, ['severity']),
    reason: pickNullableString(source, ['reason']),
    estimatedLossCents: pickNumber(source, ['estimatedLossCents']),
    lines: arr(source.lines).map(line => rec(line)),
    correctionRequestId: pickNullableString(source, ['correctionRequestId']),
    correction: Object.keys(correction).length
      ? {
          id: pickString(correction, ['id']),
          status: pickString(correction, ['status'], 'PENDING'),
          requestedAt: pickNullableString(correction, ['requestedAt']),
          decidedByLabel: pickNullableString(correction, ['decidedByLabel']),
          executedAt: pickNullableString(correction, ['executedAt']),
          executedByLabel: pickNullableString(correction, ['executedByLabel']),
        }
      : null,
    anomaly: Object.keys(anomaly).length
      ? {
          id: pickString(anomaly, ['id']),
          status: pickString(anomaly, ['status'], 'OPEN'),
          sourceType: pickOptString(anomaly, ['sourceType']),
          resolvedAt: pickNullableString(anomaly, ['resolvedAt']),
          resolutionNote: pickNullableString(anomaly, ['resolutionNote']),
        }
      : null,
    evidenceSha256: pickNullableString(source, ['evidenceSha256']),
    riskFreezeId: pickNullableString(source, ['riskFreezeId']),
    skuFreezeIds: arr(source.skuFreezeIds).map(value => String(value)),
    accountingBoundary: pickOptString(source, ['accountingBoundary']),
    recordedAt: pickNullableString(source, ['recordedAt']),
    recordedBy: pickNullableString(source, ['recordedBy']),
    eventId: pickOptString(source, ['eventId']),
  };
}

export function normalizeDispatchAnomalyList(raw: unknown): DispatchAnomalyListDto {
  const source = rec(raw);
  return {
    anomalies: arr(source.anomalies).map(normalizeAnomalyRecord),
    losses: arr(source.losses).map(normalizeAnomalyRecord),
  };
}

function normalizeAnomalyRegistrationResult(raw: unknown): DispatchAnomalyRegistrationResultDto {
  const source = rec(raw);
  const record = rec(source.record);
  const anomaly = rec(source.anomaly);
  const correction = rec(source.correction);
  const freezes = rec(source.freezes);
  const riskState = rec(freezes.riskState);
  const orderFreeze = rec(freezes.orderFreeze);
  return {
    record: Object.keys(record).length
      ? {
          recordId: pickOptString(record, ['recordId']),
          kind: pickOptString(record, ['kind']),
          anomalyType: pickOptString(record, ['anomalyType']),
          severity: pickOptString(record, ['severity']),
          reason: pickOptString(record, ['reason']),
          estimatedLossCents: pickOptNumber(record, ['estimatedLossCents']),
          correctionRequestId: pickOptString(record, ['correctionRequestId']),
          anomalyId: pickOptString(record, ['anomalyId']),
          recordedAt: pickOptString(record, ['recordedAt']),
        }
      : undefined,
    anomaly: Object.keys(anomaly).length
      ? {
          id: pickOptString(anomaly, ['id']),
          status: pickOptString(anomaly, ['status']),
          severity: pickOptString(anomaly, ['severity']),
          sourceType: pickOptString(anomaly, ['sourceType']),
          anomalyCreated: pickOptBool(anomaly, ['anomalyCreated']),
          riskState: pickOptString(anomaly, ['riskState']),
          riskFreezeId: pickNullableString(anomaly, ['riskFreezeId']),
          correctionRequestId: pickOptString(anomaly, ['correctionRequestId']),
          createdAt: pickOptString(anomaly, ['createdAt']),
        }
      : undefined,
    correction: Object.keys(correction).length
      ? {
          id: pickOptString(correction, ['id']),
          status: pickOptString(correction, ['status']),
          reason: pickOptString(correction, ['reason']),
          lineCount: pickOptNumber(correction, ['lineCount']),
        }
      : undefined,
    freezes: Object.keys(freezes).length
      ? {
          riskState: Object.keys(riskState).length
            ? { from: pickOptString(riskState, ['from']), to: pickOptString(riskState, ['to']) }
            : undefined,
          orderFreeze: Object.keys(orderFreeze).length
            ? { id: pickOptString(orderFreeze, ['id']), created: pickOptBool(orderFreeze, ['created']), status: pickOptString(orderFreeze, ['status']) }
            : undefined,
          skuFreezes: arr(freezes.skuFreezes).map(item => {
            const entry = rec(item);
            return { id: pickString(entry, ['id']), status: pickOptString(entry, ['status']), created: pickOptBool(entry, ['created']) };
          }),
        }
      : undefined,
    accountingBoundary: pickOptString(source, ['accountingBoundary']),
  };
}

/**
 * Register a dispatch anomaly (P24/P29). The server atomically creates a
 * DISPATCH_ERROR inventory correction (PENDING), a FROZEN_DISPATCH finance
 * anomaly, an order risk freeze and SKU freeze(s). The corrective stock
 * movement happens only when the correction is approved and executed through
 * the inventory-corrections endpoints (which auto-resolve the anomaly and
 * release the linked freezes). `estimatedLossCents` is optional here.
 */
export async function reportDispatchAnomaly(
  orderId: string,
  input: DispatchAnomalyReportInput
): Promise<DispatchAnomalyRegistrationResultDto> {
  const body = await apiJson<unknown>(
    'POST',
    `/api/admin/fulfillment/orders/${encodeURIComponent(orderId)}/dispatch-anomalies`,
    input
  );
  return normalizeAnomalyRegistrationResult(body);
}

/** Register a dispatch loss (P24/P29): same chain as anomalies, `estimatedLossCents` required. */
export async function registerDispatchLoss(
  orderId: string,
  input: DispatchAnomalyReportInput
): Promise<DispatchAnomalyRegistrationResultDto> {
  const body = await apiJson<unknown>(
    'POST',
    `/api/admin/fulfillment/orders/${encodeURIComponent(orderId)}/losses`,
    input
  );
  return normalizeAnomalyRegistrationResult(body);
}

export async function listDispatchAnomalies(
  orderId: string,
  kind: 'all' | 'anomaly' | 'loss' = 'all'
): Promise<DispatchAnomalyListDto> {
  const body = await apiJson<unknown>(
    'GET',
    `/api/admin/fulfillment/orders/${encodeURIComponent(orderId)}/dispatch-anomalies${qs({ kind: kind === 'all' ? undefined : kind })}`
  );
  return normalizeDispatchAnomalyList(body);
}

export async function listDispatchLosses(
  orderId: string
): Promise<{ losses: DispatchAnomalyRecordDto[]; accountingBoundary?: string }> {
  const body = await apiJson<unknown>(
    'GET',
    `/api/admin/fulfillment/orders/${encodeURIComponent(orderId)}/losses`
  );
  const source = rec(body);
  return {
    losses: arr(source.losses).map(normalizeAnomalyRecord),
    accountingBoundary: pickOptString(source, ['accountingBoundary']),
  };
}

export function normalizeShipmentOverdueScan(raw: unknown): ShipmentOverdueScanResultDto {
  const source = rec(raw);
  const confirmation = rec(source.customerConfirmation);
  const receipt = rec(source.receiptOverdue);
  return {
    asOf: pickString(source, ['asOf']),
    graceHours: pickNumber(source, ['graceHours']),
    dryRun: pickBool(source, ['dryRun'], false),
    scanned: pickNumber(source, ['scanned']),
    enqueued: pickNumber(source, ['enqueued']),
    deduped: pickNumber(source, ['deduped']),
    orders: arr(source.orders).map(item => {
      const row = rec(item);
      return {
        orderId: pickString(row, ['orderId']),
        orderNo: pickString(row, ['orderNo']),
        companyId: pickOptString(row, ['companyId']),
        companyName: pickOptString(row, ['companyName']),
        status: pickOptString(row, ['status']),
        financialState: pickOptString(row, ['financialState']),
        fulfillmentState: pickOptString(row, ['fulfillmentState']),
        promisedShipDate: pickNullableString(row, ['promisedShipDate']),
        expectedShipDate: pickNullableString(row, ['expectedShipDate']),
        dueDate: pickNullableString(row, ['dueDate']),
        daysOverdue: pickOptNumber(row, ['daysOverdue']),
        hoursOverdue: pickOptNumber(row, ['hoursOverdue']),
      } as ShipmentOverdueOrderDto;
    }),
    customerConfirmation: Object.keys(confirmation).length
      ? {
          policy: pickOptString(confirmation, ['policy']),
          definition: pickOptString(confirmation, ['definition']),
          completedOrders: pickOptNumber(confirmation, ['completedOrders']),
          customerConfirmedOrders: pickOptNumber(confirmation, ['customerConfirmedOrders']),
          internallyConfirmedOrders: pickOptNumber(confirmation, ['internallyConfirmedOrders']),
          awaitingReceiptOrders: pickOptNumber(confirmation, ['awaitingReceiptOrders']),
        }
      : undefined,
    receiptOverdue: Object.keys(receipt).length
      ? {
          thresholdDays: pickOptNumber(receipt, ['thresholdDays']),
          count: pickOptNumber(receipt, ['count']),
          orders: arr(receipt.orders).map(item => {
            const row = rec(item);
            return {
              orderId: pickString(row, ['orderId']),
              orderNo: pickString(row, ['orderNo']),
              shippedAt: pickNullableString(row, ['shippedAt']),
              daysSinceShipped: pickOptNumber(row, ['daysSinceShipped']),
            };
          }),
        }
      : undefined,
  };
}

export function normalizeAfterSalesOverdueScan(raw: unknown): AfterSalesOverdueScanResultDto {
  const source = rec(raw);
  return {
    asOf: pickString(source, ['asOf']),
    olderThanDays: pickNumber(source, ['olderThanDays']),
    dryRun: pickBool(source, ['dryRun'], false),
    scanned: pickNumber(source, ['scanned']),
    enqueued: pickNumber(source, ['enqueued']),
    deduped: pickNumber(source, ['deduped']),
    cases: arr(source.cases).map(item => {
      const row = rec(item);
      return {
        caseId: pickString(row, ['caseId', 'id']),
        orderId: pickString(row, ['orderId']),
        orderNo: pickString(row, ['orderNo']),
        companyId: pickOptString(row, ['companyId']),
        companyName: pickOptString(row, ['companyName']),
        status: pickOptString(row, ['status']),
        ageDays: pickNumber(row, ['ageDays']),
        openedAt: pickNullableString(row, ['openedAt']),
        summary: pickOptString(row, ['summary']),
      } as AfterSalesOverdueCaseDto;
    }),
  };
}

/**
 * Shipment/receipt overdue reminder scan. Idempotent daily dedupe; reminder
 * only — never releases stock, auto-cancels or auto-completes delivery.
 * `dryRun: true` previews without enqueuing notifications.
 */
export async function runShipmentOverdueScan(
  input: FulfillmentOverdueScanInput = {}
): Promise<ShipmentOverdueScanResultDto> {
  const body = await apiJson<unknown>('POST', '/api/admin/fulfillment/overdue-scan', input);
  return normalizeShipmentOverdueScan(body);
}

/**
 * After-sales pending/overdue reminder scan. Idempotent daily dedupe; enqueues
 * one reminder per overdue open case (and records a system NOTE_ADDED event).
 * `dryRun: true` previews without enqueuing.
 */
export async function runAfterSalesOverdueScan(
  input: AfterSalesOverdueScanInput = {}
): Promise<AfterSalesOverdueScanResultDto> {
  const body = await apiJson<unknown>('POST', '/api/admin/after-sales/overdue-scan', input);
  return normalizeAfterSalesOverdueScan(body);
}

/* -------------------------------------------------------------------------- */
/* Cross-domain pickers (order lines, inventory rows, fulfilment attachments)  */
/* -------------------------------------------------------------------------- */

export interface OrderItemOptionDto {
  orderItemId?: string;
  skuId: string;
  skuCode?: string;
  productCode?: string;
  colorName?: string;
  quantity: number;
  unitPriceCents?: number;
}

/** Order lines for after-sales / correction pickers (existing order detail route). */
export async function getOrderItems(
  orderId: string,
  scope: FinanceScope = 'admin'
): Promise<{ orderNo?: string; status?: string; lines: OrderItemOptionDto[] }> {
  const path =
    scope === 'sales'
      ? `/api/sales/orders/${encodeURIComponent(orderId)}`
      : `/api/admin/orders/${encodeURIComponent(orderId)}`;
  const body = await apiJson<unknown>('GET', path);
  const order = rec(oneFrom(body, ['order']));
  const lines = arr(order.lines ?? order.items).map(item => {
    const source = rec(item);
    return {
      orderItemId: pickOptString(source, ['id', 'orderItemId']),
      skuId: pickString(source, ['skuId']),
      skuCode: pickOptString(source, ['skuCode']),
      productCode: pickOptString(source, ['productCode']),
      colorName: pickOptString(source, ['colorName', 'colorNameEn']),
      quantity: pickNumber(source, ['quantity']),
      unitPriceCents: pickOptNumber(source, ['effectiveUnitPriceCents', 'unitPriceCents']),
    };
  });
  return {
    orderNo: pickOptString(order, ['orderNo']),
    status: pickOptString(order, ['status']),
    lines,
  };
}

/** Inventory rows (SKU × warehouse) for correction pickers; requires inventory read. */
export async function listInventoryPickerRows(search?: string): Promise<InventoryPickerRowDto[]> {
  const body = await apiJson<unknown>('GET', `/api/admin/inventory${qs({ search })}`);
  return listFrom(body, ['inventory', 'rows', 'items']).map(item => {
    const source = rec(item);
    const sku = rec(source.sku);
    const product = rec(source.product);
    const warehouse = rec(source.warehouse);
    return {
      skuId: pickString(source, ['skuId']),
      skuCode: pickString(source, ['skuCode'], pickString(sku, ['skuCode', 'code'])),
      productCode: pickOptString(source, ['productCode']) ?? pickOptString(product, ['productCode', 'code']),
      productTitle: pickOptString(source, ['productTitle', 'productName']) ?? pickOptString(product, ['title', 'titleEn']),
      colorName: pickOptString(source, ['colorName']) ?? pickOptString(sku, ['colorName', 'colorNameEn']),
      warehouseId: pickString(source, ['warehouseId']),
      warehouseCode: pickOptString(source, ['warehouseCode']) ?? pickOptString(warehouse, ['code']),
      warehouseName: pickOptString(source, ['warehouseName']) ?? pickOptString(warehouse, ['name', 'nameEn']),
      onHand: pickOptNumber(source, ['onHand', 'on_hand']),
      reserved: pickOptNumber(source, ['reserved']),
      available: pickOptNumber(source, ['available']),
      unsellable: pickOptNumber(source, ['unsellable']),
    };
  });
}

/** Fulfilment private attachment (delivery evidence, correction evidence). */
export async function uploadFulfillmentAttachment(file: File, purpose: string): Promise<AttachmentRefDto> {
  return uploadPrivateAttachment(file, purpose, { base: 'fulfillment' });
}

/* -------------------------------------------------------------------------- */
/* Shared utilities                                                           */
/* -------------------------------------------------------------------------- */

/**
 * Step-up bindings (must match backend-finance's consumption exactly — the
 * canonical `params` digest is bound into the one-time token).
 *   REFUND_APPROVE   target `refund:<id>`       params `{ decision: 'approve'|'reject' }`
 *   REFUND_EXECUTE   target `refund:<id>`       params `{ amountCents }`
 *   REVERSAL_APPROVE target `reversal:<id>`     params `{ decision: 'approve'|'reject' }`
 *   REVERSAL_EXECUTE target `reversal:<id>`     params `{ targetType, targetId }`
 */
export const financeStepUp = {
  refundDecision(id: string, decision: 'APPROVE' | 'REJECT') {
    return {
      action: 'REFUND_APPROVE',
      target: `refund:${id}`,
      params: { decision: decision === 'APPROVE' ? 'approve' : 'reject' },
    } as const;
  },
  refundExecute(id: string, amountCents: number) {
    return {
      action: 'REFUND_EXECUTE',
      target: `refund:${id}`,
      params: { amountCents },
    } as const;
  },
  reversalDecision(id: string, decision: 'APPROVE' | 'REJECT') {
    return {
      action: 'REVERSAL_APPROVE',
      target: `reversal:${id}`,
      params: { decision: decision === 'APPROVE' ? 'approve' : 'reject' },
    } as const;
  },
  reversalExecute(id: string, targetType: 'SETTLEMENT' | 'RECEIPT', targetId: string) {
    return {
      action: 'REVERSAL_EXECUTE',
      target: `reversal:${id}`,
      params: { targetType, targetId },
    } as const;
  },
} as const;

/* -------------------------------------------------------------------------- */
/* Lookup options for offline purchase / correction forms                     */
/* -------------------------------------------------------------------------- */

export interface CompanyOptionDto {
  id: string;
  name: string;
  code?: string;
}

export interface SalesUserOptionDto {
  id: string;
  name: string;
  username?: string;
}

/**
 * Customer companies for pickers. Prefers the admin company list; when the
 * viewer lacks `companies.manage`, falls back to the distinct companies
 * visible in the finance reconciliation scope.
 */
async function companiesFromOrders(path: string): Promise<CompanyOptionDto[]> {
  try {
    const body = await apiJson<unknown>('GET', path);
    const map = new Map<string, CompanyOptionDto>();
    for (const item of listFrom(body, ['orders', 'items'])) {
      const order = rec(item);
      const company = rec(order.company);
      const id = pickString(company, ['id']) || pickString(order, ['companyId']);
      if (!id || map.has(id)) continue;
      map.set(id, {
        id,
        name: pickString(company, ['shortName', 'name', 'nameEn'], pickString(order, ['companyName'], id)),
        code: pickOptString(company, ['customerCode', 'code']) ?? pickOptString(order, ['customerCode']),
      });
    }
    return [...map.values()];
  } catch {
    return [];
  }
}

export async function listCompanyOptions(): Promise<CompanyOptionDto[]> {
  // 1) Admin company master (requires companies.manage).
  try {
    const body = await apiJson<unknown>('GET', '/api/admin/companies');
    const companies = listFrom(body, ['companies', 'items']).map(item => {
      const source = rec(item);
      return {
        id: pickString(source, ['id', 'companyId']),
        name: pickString(source, ['name', 'nameEn', 'displayName'], pickString(source, ['code'])),
        code: pickOptString(source, ['code', 'customerCode']),
      };
    });
    if (companies.length) return companies;
  } catch {
    /* fall through */
  }
  // 2) Manager/admin order scope: derive companies from visible orders
  //    (orders.read_all / sales.read_all), then sales scope (assigned orders).
  const fromAdminOrders = await companiesFromOrders('/api/admin/orders');
  if (fromAdminOrders.length) return fromAdminOrders;
  const fromSalesOrders = await companiesFromOrders('/api/sales/orders');
  if (fromSalesOrders.length) return fromSalesOrders;
  // 3) Finance reconciliation scope (finance.read).
  try {
    const recon = await getReconciliation({});
    const map = new Map<string, CompanyOptionDto>();
    for (const row of recon.rows) {
      if (row.companyId && !map.has(row.companyId)) {
        map.set(row.companyId, { id: row.companyId, name: row.customerName ?? row.companyName ?? row.orderNo });
      }
    }
    return [...map.values()];
  } catch {
    return [];
  }
}

/** Active sales users for optional attribution pickers (admin/manager only). */
export async function listSalesUserOptions(): Promise<SalesUserOptionDto[]> {
  try {
    const body = await apiJson<unknown>('GET', '/api/admin/sales-users');
    return listFrom(body, ['users', 'salesUsers', 'items']).map(item => {
      const source = rec(item);
      return {
        id: pickString(source, ['id', 'userId']),
        name: pickString(source, ['displayName', 'name', 'username'], pickString(source, ['username'])),
        username: pickOptString(source, ['username', 'email']),
      };
    });
  } catch {
    return [];
  }
}

/** Client-side idempotency key (UUID when available). */
export function makeIdempotencyKey(prefix = 'v1'): string {
  const random =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
  return `${prefix}-${random}`;
}

