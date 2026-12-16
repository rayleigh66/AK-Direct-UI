/**
 * AOKING Direct V1.0 · P18–P29 finance / fulfilment / after-sales DTOs.
 *
 * Contract source: docs/v1/V1_ARCHITECTURE.md §4.7/§4.8/§5.3/§5.4/§8/§9 and
 * migrations 012_v1_finance.sql / 013_v1_fulfillment.sql. All money values are
 * integer USD cents; dates are ISO strings. Fields marked optional are either
 * nullable in the schema or added by backend projections; the API client
 * normalises the handful of naming variants documented there.
 */

export type V1FinanceScope = 'admin' | 'sales';

export type FinanceTabKey =
  | 'overview'
  | 'receipts'
  | 'reconcile'
  | 'refunds'
  | 'reversals'
  | 'reviews'
  | 'offline'
  | 'ledger'
  | 'exports';

export type FulfillmentTabKey = 'dispatch' | 'packing' | 'documents' | 'logistics' | 'corrections';

export interface FinanceApiErrorInfo {
  status: number;
  code: string;
  message: string;
  details: Record<string, unknown>;
}

/* -------------------------------------------------------------------------- */
/* Finance · shared enums (mirror migration 012)                              */
/* -------------------------------------------------------------------------- */

export type FinancialState =
  | 'UNPAID'
  | 'PARTIALLY_PAID'
  | 'PAID_PENDING_RECONCILE'
  | 'SETTLED'
  | 'OVERPAID_PENDING_REFUND'
  | 'REFUND_PENDING'
  | 'PARTIALLY_REFUNDED'
  | 'FULLY_REFUNDED'
  | 'REVERSED';

export type RiskState = 'NORMAL' | 'FROZEN';
export type ReceiptStatus = 'ACTIVE' | 'REVERSED';
export type ApprovalStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED';
export type RefundStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED' | 'EXECUTED';
export type RefundKind = 'GOODS' | 'OVERPAYMENT';
export type ReversalTargetType = 'SETTLEMENT' | 'RECEIPT';
export type ReversalStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED' | 'EXECUTED';
export type ReviewType = 'POST_SETTLEMENT_SPOT_CHECK' | 'ANOMALY_FOLLOWUP';
export type ReviewStatus = 'OPEN' | 'PASSED' | 'EXCEPTION_FOUND' | 'CLOSED';
export type AnomalySourceType = 'REVIEW' | 'REVERSAL' | 'MANUAL' | 'FROZEN_DISPATCH' | 'REFUND';
export type AnomalySeverity = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
export type AnomalyStatus = 'OPEN' | 'INVESTIGATING' | 'RESOLVED' | 'DISMISSED';
export type FreezeType = 'FINANCE_ANOMALY' | 'REFUND_AFTER_SETTLEMENT' | 'SECURITY' | 'OTHER';
export type FreezeStatus = 'ACTIVE' | 'RELEASED';
export type OfflinePurchaseStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED';
export type LedgerEntryKind =
  | 'ORDER_PURCHASE'
  | 'ORDER_REFUND'
  | 'ORDER_REVERSAL'
  | 'OFFLINE_PURCHASE'
  | 'ORDER_NET_RECEIPT';

export type FinanceExportReportType = 'FINANCE_DETAIL' | 'FINANCE_RECONCILIATION';
export type FinanceExportFormat = 'CSV' | 'XLSX';
export type FinanceExportStatus = 'pending' | 'running' | 'completed' | 'failed' | 'expired';

/* -------------------------------------------------------------------------- */
/* Finance · vouchers / attachments                                           */
/* -------------------------------------------------------------------------- */

/** Private attachment metadata. Storage keys are never rendered or linked. */
export interface AttachmentRefDto {
  storageKey?: string;
  mimeType?: string;
  byteSize?: number;
  sha256?: string;
  fileName?: string;
}

export interface BankAccountDto {
  id: string;
  code: string;
  displayName: string;
  bankName: string;
  /** Masked account, e.g. `•••• 1234`; the full number is never stored or returned. */
  accountMasked?: string;
  accountLast4: string;
  currency: string;
  active: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export interface FinanceOrderRef {
  orderId: string;
  orderNo?: string;
  companyId?: string;
  companyName?: string;
  customerName?: string;
}

export interface ReceiptAllocationDto {
  id?: string;
  receiptId?: string;
  orderId?: string;
  receiptAmountCents?: number;
  goodsAmountCents: number;
  overpaymentCents: number;
  appliedSettlementId?: string | null;
  allocatedByLabel?: string;
  allocatedAt?: string;
  reversedAt?: string | null;
  reversalId?: string | null;
}

export interface ReceiptDto {
  id: string;
  orderId: string;
  orderNo?: string;
  companyId?: string;
  companyName?: string;
  customerName?: string;
  bankAccountId: string;
  bankAccount?: Pick<BankAccountDto, 'id' | 'code' | 'displayName' | 'bankName' | 'accountMasked' | 'accountLast4' | 'active'>;
  bankReference: string;
  payerName: string;
  amountCents: number;
  currency: string;
  receivedAt: string;
  voucher?: AttachmentRefDto;
  note?: string;
  status: ReceiptStatus;
  reversedAt?: string | null;
  recordedByLabel?: string;
  recordedAt?: string;
  allocation?: ReceiptAllocationDto | null;
  allocations?: ReceiptAllocationDto[];
}

export interface FeeApprovalDto {
  id: string;
  orderId: string;
  orderNo?: string;
  companyId?: string;
  companyName?: string;
  amountCents: number;
  reason: string;
  bankReference?: string | null;
  evidence?: AttachmentRefDto | null;
  status: ApprovalStatus;
  requestedByLabel?: string;
  requestedAt: string;
  decidedByLabel?: string | null;
  decidedAt?: string | null;
  decisionNote?: string | null;
  appliedSettlementId?: string | null;
  appliedAt?: string | null;
}

export interface SettlementDto {
  id: string;
  orderId: string;
  orderNo?: string;
  companyId?: string;
  companyName?: string;
  settlementSeq: number;
  orderTotalCents: number;
  goodsCashCents: number;
  approvedFeeCents: number;
  totalCoveredCents: number;
  overpaymentPendingCents: number;
  currency?: string;
  status: 'ACTIVE' | 'REVERSED';
  settledByLabel?: string;
  settledAt?: string;
  reversedAt?: string | null;
  reversalId?: string | null;
}

export interface ReconciliationRowDto {
  orderId: string;
  orderNo: string;
  companyId?: string;
  companyName?: string;
  customerName?: string;
  salesUserName?: string;
  orderTotalCents: number;
  orderStatus?: string;
  effectiveGoodsCashCents: number;
  approvedUnappliedFeeCents: number;
  appliedFeeCents?: number;
  coverageCents: number;
  outstandingCents: number;
  pendingOverpaymentCents: number;
  refundedCents: number;
  refundedGoodsCents?: number;
  refundedOverpaymentCents?: number;
  reversedCents?: number;
  receiptsCount?: number;
  lastReceiptAt?: string | null;
  settledAt?: string | null;
  financialState: FinancialState | string;
  riskState: RiskState | string;
  settlementStatus?: 'ACTIVE' | 'REVERSED' | null;
  activeSettlementId?: string | null;
  settlementSeq?: number | null;
  hasActiveFreeze?: boolean;
  dispatchStatus?: string | null;
  promisedShipDate?: string | null;
  lastActionAt?: string | null;
  updatedAt?: string | null;
}

export interface ReconciliationTotalsDto {
  orderCount?: number;
  orderTotalCents?: number;
  effectiveGoodsCashCents?: number;
  outstandingCents?: number;
  pendingOverpaymentCents?: number;
  refundedCents?: number;
  reversedCents?: number;
}

export interface RefundExecutionDto {
  id: string;
  refundRequestId?: string;
  orderId?: string;
  refundKind?: RefundKind;
  amountCents: number;
  bankAccountId?: string;
  bankAccount?: Pick<BankAccountDto, 'id' | 'code' | 'displayName' | 'bankName' | 'accountMasked' | 'accountLast4'>;
  bankReference?: string;
  paidAt: string;
  voucher?: AttachmentRefDto;
  note?: string;
  recordedByLabel?: string;
  recordedAt?: string;
}

export interface RefundRequestDto {
  id: string;
  orderId: string;
  orderNo?: string;
  companyId?: string;
  companyName?: string;
  refundKind: RefundKind;
  amountCents: number;
  currency?: string;
  reason: string;
  status: RefundStatus;
  requestedByLabel?: string;
  requestedAt: string;
  decidedByLabel?: string | null;
  decidedAt?: string | null;
  decisionNote?: string | null;
  executedAt?: string | null;
  execution?: RefundExecutionDto | null;
  /** Limits the UI uses to pre-validate the request form. */
  maxRefundableCents?: number;
  effectiveGoodsCashCents?: number;
  pendingOverpaymentCents?: number;
}

export interface ReversalDto {
  id: string;
  orderId: string;
  orderNo?: string;
  companyId?: string;
  companyName?: string;
  targetType: ReversalTargetType;
  targetId: string;
  targetLabel?: string;
  targetAmountCents?: number | null;
  reason: string;
  status: ReversalStatus;
  requestedByLabel?: string;
  requestedAt: string;
  decidedByLabel?: string | null;
  decidedAt?: string | null;
  decisionNote?: string | null;
  executedByLabel?: string | null;
  executedAt?: string | null;
  executionNote?: string | null;
}

export interface FinanceReviewDto {
  id: string;
  orderId: string;
  orderNo?: string;
  companyId?: string;
  companyName?: string;
  settlementId?: string | null;
  reviewType: ReviewType;
  status: ReviewStatus;
  findings: string;
  checkedByLabel?: string;
  checkedAt: string;
  closedAt?: string | null;
  closedByLabel?: string | null;
  closeNote?: string | null;
  anomalyId?: string | null;
}

export interface FinanceAnomalyDto {
  id: string;
  orderId: string;
  orderNo?: string;
  companyId?: string;
  companyName?: string;
  sourceType: AnomalySourceType;
  sourceId?: string | null;
  severity: AnomalySeverity;
  status: AnomalyStatus;
  title: string;
  description: string;
  detectedByLabel?: string;
  detectedAt: string;
  resolvedByLabel?: string | null;
  resolvedAt?: string | null;
  resolutionNote?: string | null;
  freezeId?: string | null;
  dispatchedQuantity?: number;
  remainingQuantity?: number;
}

export interface RiskFreezeDto {
  id: string;
  orderId: string;
  orderNo?: string;
  companyId?: string;
  companyName?: string;
  freezeType: FreezeType;
  status: FreezeStatus;
  reason: string;
  anomalyId?: string | null;
  createdByLabel?: string;
  createdAt: string;
  releasedByLabel?: string | null;
  releasedAt?: string | null;
  releaseNote?: string | null;
}

export interface OfflinePurchaseDto {
  id: string;
  companyId: string;
  companyName?: string;
  salesUserId?: string;
  salesUserName?: string;
  purchaseDate: string;
  amountCents: number;
  currency?: string;
  invoiceNo: string;
  description?: string;
  voucher?: AttachmentRefDto;
  status: OfflinePurchaseStatus;
  requestedByLabel?: string;
  requestedAt: string;
  decidedByLabel?: string | null;
  decidedAt?: string | null;
  decisionNote?: string | null;
}

export interface PurchaseLedgerEntryDto {
  id: string;
  companyId?: string;
  orderId?: string | null;
  orderNo?: string;
  offlinePurchaseId?: string | null;
  entryKind: LedgerEntryKind;
  amountCents: number;
  effectiveAt: string;
  sourceType?: string;
  sourceId?: string;
  originalEntryId?: string | null;
  salesUserId?: string | null;
  salesUserName?: string;
  note?: string;
  createdAt?: string;
}

export interface PerformanceLedgerEntryDto {
  id: string;
  salesUserId?: string;
  salesUserName?: string;
  companyId?: string;
  orderId?: string | null;
  orderNo?: string;
  offlinePurchaseId?: string | null;
  entryKind: LedgerEntryKind;
  amountCents: number;
  effectiveAt: string;
  sourceType?: string;
  sourceId?: string;
  originalEntryId?: string | null;
  note?: string;
  createdAt?: string;
}

export interface OrderFinanceEventDto {
  id: string;
  orderId?: string;
  eventType: string;
  fromFinancialState?: string | null;
  toFinancialState?: string | null;
  amountCents?: number | null;
  details?: Record<string, unknown>;
  actorType?: 'internal' | 'system' | string;
  actorLabel?: string;
  createdAt: string;
}

export interface FinanceOrderLedgerDto {
  orderId?: string;
  orderNo?: string;
  orderTotalCents?: number;
  financialState?: string;
  riskState?: string;
  orderStatus?: string;
  purchaseEntries: PurchaseLedgerEntryDto[];
  performanceEntries: PerformanceLedgerEntryDto[];
  settlements?: SettlementDto[];
  refunds?: RefundRequestDto[];
  reversals?: ReversalDto[];
  receipts?: ReceiptDto[];
  events?: OrderFinanceEventDto[];
  summary?: {
    orderTotalCents?: number;
    effectiveGoodsCashCents?: number;
    approvedUnappliedFeeCents?: number;
    coverageCents?: number;
    outstandingCents?: number;
    pendingOverpaymentCents?: number;
    refundedCents?: number;
  };
}

export interface FinanceExportDto {
  id: string;
  reportType: FinanceExportReportType | string;
  format: FinanceExportFormat | string;
  scope?: string;
  status: FinanceExportStatus | string;
  params?: Record<string, unknown>;
  rowCount?: number;
  fileName?: string;
  byteSize?: number;
  fileSha256?: string;
  errorMessage?: string | null;
  createdAt?: string;
  completedAt?: string | null;
  expiresAt?: string | null;
  downloadPath?: string;
  downloadUrl?: string;
}

/* -------------------------------------------------------------------------- */
/* Finance · customer-facing public DTO (never internal fields)               */
/* -------------------------------------------------------------------------- */

export interface CustomerPaymentRecordDto {
  id: string;
  date: string;
  amountCents: number;
  kind: 'PAYMENT' | 'REFUND' | string;
  orderId?: string;
  orderNo?: string;
  status?: string;
  method?: string;
  goodsAmountCents?: number;
  overpaymentCents?: number;
  refundKind?: string;
}

export interface CustomerOrderFinanceDto {
  orderId?: string;
  orderNo?: string;
  currency?: string;
  payableCents?: number;
  orderTotalCents?: number;
  paidCents?: number;
  refundedCents?: number;
  refundedGoodsCents?: number;
  refundedOverpaymentCents?: number;
  outstandingCents?: number;
  overpaymentCents?: number;
  pendingRefundCents?: number;
  status?: string;
  payments: CustomerPaymentRecordDto[];
  refunds: CustomerPaymentRecordDto[];
}

/* -------------------------------------------------------------------------- */
/* Fulfilment · shared enums (mirror migration 013)                           */
/* -------------------------------------------------------------------------- */

export type InventoryState =
  | 'NONE'
  | 'RESERVED'
  | 'FULFILLMENT_LOCKED'
  | 'PARTIALLY_DISPATCHED'
  | 'EXHAUSTED'
  | 'RELEASED';

export type FulfillmentState =
  | 'NOT_STARTED'
  | 'READY'
  | 'PACKING'
  | 'PARTIALLY_DISPATCHED'
  | 'DISPATCHED'
  | 'DELIVERED'
  | 'COMPLETED';

export type TransportMode = 'Express' | 'Air' | 'Sea' | 'Customer Pickup' | 'Other';
export type LogisticsStatus = 'PENDING' | 'IN_TRANSIT' | 'DELIVERED' | 'EXCEPTION';
export type DocType = 'PI' | 'CI' | 'PL';
export type OrderDocumentStatus = 'DRAFT' | 'ISSUED' | 'SUPERSEDED' | 'CANCELLED';
export type CartonType = 'FULL' | 'TAIL' | 'MIXED';
export type CartonStatus = 'DRAFT' | 'PACKED' | 'CANCELLED';
export type DeliveryEvidenceType = 'CUSTOMER_CONFIRMATION' | 'SIGNED_POD' | 'COURIER_PROOF' | 'OTHER';

export type AfterSalesStatus =
  | 'OPEN'
  | 'IN_REVIEW'
  | 'LIABILITY_CONFIRMED'
  | 'IN_PROGRESS'
  | 'COMPLETED'
  | 'REJECTED'
  | 'CANCELLED';

export type LiabilityStatus = 'PENDING' | 'CONFIRMED' | 'NOT_APPLICABLE';
export type LiabilityOwnerType = 'COMPANY' | 'CARRIER' | 'WAREHOUSE' | 'INTERNAL' | 'CUSTOMER' | 'OTHER';
export type IssueType = 'EXCHANGE' | 'RETURN' | 'SHORT_SHIPMENT_RESHIP' | 'WRONG_ITEM' | 'DAMAGED' | 'OTHER';
export type AfterSalesEventType =
  | 'REGISTERED'
  | 'LIABILITY_CONFIRMED'
  | 'RETURN_RECEIVED'
  | 'REPLACEMENT_DISPATCHED'
  | 'COMPLETED'
  | 'REJECTED'
  | 'CANCELLED'
  | 'NOTE_ADDED';

export type CorrectionRequestType =
  | 'DISPATCH_ERROR'
  | 'STOCK_COUNT_RESOLUTION'
  | 'RELEASE_REMAINING_RESERVATION'
  | 'AFTER_SALES_RETURN'
  | 'AFTER_SALES_REPLACEMENT'
  | 'OTHER';
export type CorrectionStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED';
export type CorrectionLineKind =
  | 'ADJUST_ON_HAND'
  | 'REVERSE_DISPATCH'
  | 'RELEASE_RESERVED'
  | 'AFTER_SALES_RETURN_IN'
  | 'AFTER_SALES_REPLACEMENT_OUT';

/* -------------------------------------------------------------------------- */
/* Fulfilment · order / dispatch / packing / documents / logistics            */
/* -------------------------------------------------------------------------- */

export interface ReservationLineViewDto {
  id: string;
  reservationLineId: string;
  orderItemId?: string;
  skuId: string;
  skuCode: string;
  productCode?: string;
  productTitle?: string;
  colorName?: string;
  warehouseId: string;
  warehouseCode?: string;
  warehouseName?: string;
  reservedQuantity: number;
  dispatchedQuantity: number;
  remainingQuantity: number;
  unitPriceCents?: number;
}

export interface DispatchLineDto {
  id?: string;
  reservationLineId: string;
  skuId?: string;
  skuCode?: string;
  productCode?: string;
  colorName?: string;
  warehouseId?: string;
  warehouseCode?: string;
  quantity: number;
  unitPriceCents?: number;
  lineTotalCents?: number;
}

export interface DispatchDto {
  id: string;
  orderId?: string;
  orderNo?: string;
  reservationId?: string;
  warehouseId: string;
  warehouseCode?: string;
  warehouseName?: string;
  status: 'POSTED' | 'VOIDED_BY_CORRECTION' | string;
  postedByLabel?: string;
  postedAt: string;
  note?: string;
  lines?: DispatchLineDto[];
}

export interface FulfillmentQueueRowDto {
  orderId: string;
  orderNo: string;
  companyId?: string;
  companyName?: string;
  customerName?: string;
  salesUserName?: string;
  status?: string;
  financialState?: FinancialState | string;
  riskState?: RiskState | string;
  inventoryState?: InventoryState | string;
  fulfillmentState?: FulfillmentState | string;
  promisedShipDate?: string | null;
  expectedShipDate?: string | null;
  orderTotalCents?: number;
  totalQuantity?: number;
  dispatchedQuantity?: number;
  warehouseCount?: number;
  dispatchedWarehouseCount?: number;
  hasActiveFreeze?: boolean;
  missingDocuments?: DocType[];
  blockers?: string[];
  lastDispatchAt?: string | null;
}

export interface OrderFulfillmentDetailDto {
  orderId: string;
  orderNo: string;
  companyId?: string;
  companyName?: string;
  customerName?: string;
  salesUserName?: string;
  status?: string;
  financialState?: FinancialState | string;
  riskState?: RiskState | string;
  inventoryState?: InventoryState | string;
  fulfillmentState?: FulfillmentState | string;
  promisedShipDate?: string | null;
  expectedShipDate?: string | null;
  shippedAt?: string | null;
  deliveredAt?: string | null;
  completedAt?: string | null;
  orderTotalCents?: number;
  totalQuantity?: number;
  dispatchedQuantity?: number;
  reservationId?: string | null;
  reservationStatus?: string | null;
  fulfillmentLockedAt?: string | null;
  reservationLines: ReservationLineViewDto[];
  dispatches: DispatchDto[];
  packing: PackingDto;
  documents: OrderDocumentDto[];
  logistics: LogisticsDto | null;
  logisticsHistory: LogisticsHistoryEntryDto[];
  deliveryEvidence: DeliveryEvidenceDto[];
  requiredDocuments: RequiredDocStatusDto[];
  missingDocuments?: DocType[];
  events?: FulfillmentEventDto[];
  blockers?: string[];
}

export interface RequiredDocStatusDto {
  docType: DocType;
  required: boolean;
  satisfied: boolean;
  documentId?: string | null;
  status?: string | null;
}

export interface CartonItemDto {
  id?: string;
  skuId: string;
  skuCode?: string;
  productCode?: string;
  colorName?: string;
  quantity: number;
  measuredWeightKg?: number | null;
  description?: string;
}

export interface CartonDto {
  id?: string;
  cartonNo: string;
  cartonType: CartonType;
  status: CartonStatus;
  lengthCm?: number | null;
  widthCm?: number | null;
  heightCm?: number | null;
  grossWeightKg?: number | null;
  netWeightKg?: number | null;
  measuredWeightKg?: number | null;
  cbm?: number | null;
  shippingMarks?: string;
  items: CartonItemDto[];
}

export interface PackingDto {
  orderId?: string;
  cartons: CartonDto[];
  locked?: boolean;
  updatedAt?: string | null;
  totalCbm?: number | null;
  totalGrossWeightKg?: number | null;
  totalNetWeightKg?: number | null;
  totalQuantity?: number | null;
}

export interface PackingCartonInput {
  id?: string;
  cartonNo: string;
  cartonType: CartonType;
  status: CartonStatus;
  lengthCm?: number | null;
  widthCm?: number | null;
  heightCm?: number | null;
  grossWeightKg?: number | null;
  netWeightKg?: number | null;
  measuredWeightKg?: number | null;
  shippingMarks?: string;
  items: Array<{ skuId: string; quantity: number; measuredWeightKg?: number | null; description?: string }>;
}

export interface OrderDocumentDto {
  id: string;
  orderId?: string;
  orderNo?: string;
  docType: DocType;
  version: number;
  status: OrderDocumentStatus;
  documentNo: string;
  snapshot?: Record<string, unknown>;
  snapshotDigest?: string;
  templateVersionId?: string | null;
  issuedByLabel?: string | null;
  issuedAt?: string | null;
  publishedToCustomer: boolean;
  publishedAt?: string | null;
  publishedByLabel?: string | null;
  supersedesDocumentId?: string | null;
  createdAt?: string;
  updatedAt?: string;
  fileName?: string;
  mimeType?: string;
  byteSize?: number;
  /** Editable draft note (snapshot.note); issued versions are immutable. */
  note?: string | null;
}

/** `format` query value accepted by document download endpoints (default: native). */
export type DocumentDownloadFormat = 'native' | 'pdf' | 'html';

/**
 * PATCH /api/admin/fulfillment/documents/:id — draft documents may only edit
 * note / terms / buyerReference / consignee (prices, totals, customs facts and
 * template body are immutable; issued versions require a new version).
 */
export interface DraftDocumentPatchInput {
  note?: string;
  terms?: string;
  buyerReference?: string;
  consignee?: {
    name?: string;
    address?: string;
    contact?: string;
    phone?: string;
    email?: string;
  };
  idempotencyKey?: string;
}

export interface DocumentTemplateVersionDto {
  id: string;
  templateId?: string;
  version: number;
  status: 'DRAFT' | 'PUBLISHED' | 'RETIRED' | string;
  bodyFormat?: string;
  bodyTemplate?: string;
  checksum?: string;
  changeNote?: string;
  publishedByLabel?: string | null;
  publishedAt?: string | null;
  createdAt?: string;
}

export interface DocumentTemplateDto {
  id: string;
  docType: DocType;
  name: string;
  description?: string;
  active: boolean;
  versions?: DocumentTemplateVersionDto[];
  createdAt?: string;
  updatedAt?: string;
}

export interface DocumentRequiredRuleDto {
  id?: string;
  shippingMethod: TransportMode;
  docType: DocType;
  required: boolean;
  active: boolean;
}

export interface BusinessDefaultsDto {
  values: Record<string, unknown>;
  descriptions?: Record<string, string>;
  updatedByLabel?: string | null;
  updatedAt?: string | null;
}

export interface LogisticsDto {
  orderId?: string;
  transportMode: TransportMode;
  carrier: string;
  forwarder: string;
  trackingNo: string;
  trackingUrl?: string | null;
  etaDate?: string | null;
  status: LogisticsStatus;
  version: number;
  promisedShipDate?: string | null;
  updatedByLabel?: string | null;
  updatedAt?: string;
}

export interface LogisticsHistoryEntryDto {
  id?: string;
  orderId?: string;
  version: number;
  changedFields: string[];
  beforeData?: Record<string, unknown>;
  afterData?: Record<string, unknown>;
  actorLabel?: string;
  createdAt: string;
}

export interface DeliveryEvidenceDto {
  id: string;
  orderId?: string;
  evidenceType: DeliveryEvidenceType;
  confirmedByType: 'customer' | 'internal' | string;
  actorLabel?: string;
  note?: string;
  fileMimeType?: string | null;
  fileByteSize?: number | null;
  fileSha256?: string | null;
  hasFile?: boolean;
  capturedAt?: string | null;
  createdAt: string;
}

export interface FulfillmentEventDto {
  id: string;
  orderId?: string;
  eventType: string;
  fromInventoryState?: string | null;
  toInventoryState?: string | null;
  fromFulfillmentState?: string | null;
  toFulfillmentState?: string | null;
  warehouseId?: string | null;
  warehouseName?: string | null;
  details?: Record<string, unknown>;
  actorType?: string;
  actorLabel?: string;
  createdAt: string;
}

/* -------------------------------------------------------------------------- */
/* After-sales & inventory corrections                                        */
/* -------------------------------------------------------------------------- */

export interface AfterSalesLineDto {
  id: string;
  orderItemId?: string | null;
  skuId: string;
  skuCode?: string;
  productCode?: string;
  productTitle?: string;
  colorName?: string;
  issueType: IssueType;
  issueQuantity: number;
  returnedQuantity: number;
  replacementQuantity: number;
  completedQuantity: number;
  unitPriceCents?: number | null;
  description?: string;
}

export interface AfterSalesEventDto {
  id: string;
  caseId?: string;
  caseLineId?: string | null;
  eventType: AfterSalesEventType | string;
  quantity?: number | null;
  details?: Record<string, unknown>;
  actorType?: string;
  actorLabel?: string;
  createdAt: string;
}

export interface AfterSalesCaseDto {
  id: string;
  orderId: string;
  orderNo?: string;
  companyId?: string;
  companyName?: string;
  salesUserId?: string;
  salesUserName?: string;
  reportedByType: 'customer' | 'internal' | string;
  reportedByLabel?: string;
  status: AfterSalesStatus | string;
  summary: string;
  liabilityStatus: LiabilityStatus | string;
  liabilityOwnerType?: LiabilityOwnerType | null;
  liabilityOwnerNote?: string | null;
  liabilityConfirmedByLabel?: string | null;
  liabilityConfirmedAt?: string | null;
  liabilityNote?: string | null;
  openedAt: string;
  closedAt?: string | null;
  lines: AfterSalesLineDto[];
  events?: AfterSalesEventDto[];
  correctionIds?: string[];
}

export interface AfterSalesStatsRowDto {
  key?: string;
  label?: string;
  skuId?: string;
  skuCode?: string;
  productCode?: string;
  issueType?: IssueType | string;
  salesUserId?: string;
  salesUserName?: string;
  liabilityStatus?: LiabilityStatus | string;
  liabilityOwnerType?: LiabilityOwnerType | string;
  date?: string;
  caseCount?: number;
  issueQuantity?: number;
  returnedQuantity?: number;
  replacementQuantity?: number;
  completedQuantity: number;
}

export interface AfterSalesStatsDto {
  totals?: {
    caseCount?: number;
    issueQuantity?: number;
    returnedQuantity?: number;
    replacementQuantity?: number;
    completedQuantity?: number;
  };
  bySku?: AfterSalesStatsRowDto[];
  byType?: AfterSalesStatsRowDto[];
  bySales?: AfterSalesStatsRowDto[];
  byLiability?: AfterSalesStatsRowDto[];
  byDate?: AfterSalesStatsRowDto[];
  rows?: AfterSalesStatsRowDto[];
}

export interface CorrectionLineDto {
  id?: string;
  lineNumber: number;
  skuId: string;
  skuCode?: string;
  productCode?: string;
  warehouseId: string;
  warehouseCode?: string;
  warehouseName?: string;
  lineKind: CorrectionLineKind;
  quantity: number;
  deltaOnHand: number;
  deltaReserved: number;
  referenceDispatchLineId?: string | null;
  referenceReservationLineId?: string | null;
  referenceAfterSalesCaseLineId?: string | null;
  referenceDiscrepancyId?: string | null;
  note?: string;
}

export interface CorrectionRequestDto {
  id: string;
  requestType: CorrectionRequestType | string;
  orderId?: string | null;
  orderNo?: string;
  companyId?: string | null;
  companyName?: string;
  discrepancyId?: string | null;
  afterSalesCaseId?: string | null;
  reason: string;
  evidence?: AttachmentRefDto | null;
  status: CorrectionStatus | string;
  requestedByLabel?: string;
  requestedAt: string;
  decidedByLabel?: string | null;
  decidedAt?: string | null;
  decisionNote?: string | null;
  executedAt?: string | null;
  executedByLabel?: string | null;
  lines: CorrectionLineDto[];
}

/** Inventory row used by pickers in the correction form (subset of legacy DTO). */
export interface InventoryPickerRowDto {
  skuId: string;
  skuCode: string;
  productCode?: string;
  productTitle?: string;
  colorName?: string;
  warehouseId: string;
  warehouseCode?: string;
  warehouseName?: string;
  onHand?: number;
  reserved?: number;
  available?: number;
  unsellable?: number;
}

/* -------------------------------------------------------------------------- */
/* P24/P29 long-tail · dispatch anomalies, dispatch losses & overdue scans     */
/* -------------------------------------------------------------------------- */

export type DispatchAnomalyType = 'SHORT_SHIPMENT' | 'WRONG_ITEM' | 'DAMAGED' | 'LOST_IN_TRANSIT' | 'OTHER';
export type DispatchAnomalyKind = 'ANOMALY' | 'LOSS';
export type DispatchStockAction = 'REVERSE_DISPATCH' | 'ADJUST_ON_HAND';

export interface DispatchAnomalyLineInput {
  /** Reverse a full POSTED dispatch line (REVERSE_DISPATCH). */
  dispatchLineId?: string;
  /** Stock write-off target (ADJUST_ON_HAND) — requires skuId + warehouseId + quantity. */
  skuId?: string;
  warehouseId?: string;
  quantity?: number;
  stockAction?: DispatchStockAction;
  note?: string;
}

export interface DispatchAnomalyReportInput {
  anomalyType: DispatchAnomalyType;
  reason: string;
  /** Required for loss registration; optional (default 0) for anomalies. */
  estimatedLossCents?: number;
  evidence?: AttachmentRefDto;
  lines: DispatchAnomalyLineInput[];
  idempotencyKey: string;
}

export interface DispatchAnomalyCorrectionSummaryDto {
  id: string;
  status: string;
  requestedAt?: string | null;
  decidedByLabel?: string | null;
  executedAt?: string | null;
  executedByLabel?: string | null;
}

export interface DispatchAnomalyFinanceSummaryDto {
  id: string;
  status: string;
  sourceType?: string;
  resolvedAt?: string | null;
  resolutionNote?: string | null;
}

export interface DispatchAnomalyRecordDto {
  recordId: string;
  kind: DispatchAnomalyKind | string;
  anomalyType: DispatchAnomalyType | string;
  severity?: string | null;
  reason?: string | null;
  estimatedLossCents: number;
  lines: Array<Record<string, unknown>>;
  correctionRequestId?: string | null;
  correction?: DispatchAnomalyCorrectionSummaryDto | null;
  anomaly?: DispatchAnomalyFinanceSummaryDto | null;
  evidenceSha256?: string | null;
  riskFreezeId?: string | null;
  skuFreezeIds?: string[];
  accountingBoundary?: string;
  recordedAt?: string | null;
  recordedBy?: string | null;
  eventId?: string;
}

export interface DispatchAnomalyListDto {
  anomalies: DispatchAnomalyRecordDto[];
  losses: DispatchAnomalyRecordDto[];
}

export interface DispatchAnomalyRegistrationResultDto {
  record?: {
    recordId?: string;
    kind?: string;
    anomalyType?: string;
    severity?: string;
    reason?: string;
    estimatedLossCents?: number;
    correctionRequestId?: string;
    anomalyId?: string;
    recordedAt?: string;
  };
  anomaly?: {
    id?: string;
    status?: string;
    severity?: string;
    sourceType?: string;
    anomalyCreated?: boolean;
    riskState?: string;
    riskFreezeId?: string | null;
    correctionRequestId?: string;
    createdAt?: string;
  };
  correction?: {
    id?: string;
    status?: string;
    reason?: string;
    lineCount?: number;
  };
  freezes?: {
    riskState?: { from?: string; to?: string };
    orderFreeze?: { id?: string; created?: boolean; status?: string };
    skuFreezes?: Array<{ id: string; status?: string; created?: boolean }>;
  };
  accountingBoundary?: string;
}

export type FulfillmentOverdueScanInput = {
  asOf?: string;
  /** End-of-day grace hours before a promised ship date counts as overdue. */
  graceHours?: number;
  /** Days after shipment before receipt is considered overdue. */
  receiptOverdueDays?: number;
  dryRun?: boolean;
};

export interface ShipmentOverdueOrderDto {
  orderId: string;
  orderNo: string;
  companyId?: string;
  companyName?: string;
  status?: string;
  financialState?: string;
  fulfillmentState?: string;
  promisedShipDate?: string | null;
  expectedShipDate?: string | null;
  dueDate?: string | null;
  daysOverdue?: number;
  hoursOverdue?: number;
}

export interface ShipmentOverdueScanResultDto {
  asOf: string;
  graceHours: number;
  dryRun: boolean;
  scanned: number;
  enqueued: number;
  deduped: number;
  orders: ShipmentOverdueOrderDto[];
  customerConfirmation?: {
    policy?: string;
    definition?: string;
    completedOrders?: number;
    customerConfirmedOrders?: number;
    internallyConfirmedOrders?: number;
    awaitingReceiptOrders?: number;
  };
  receiptOverdue?: {
    thresholdDays?: number;
    count?: number;
    orders: Array<{ orderId: string; orderNo: string; shippedAt?: string | null; daysSinceShipped?: number }>;
  };
}

export type AfterSalesOverdueScanInput = {
  asOf?: string;
  olderThanDays?: number;
  dryRun?: boolean;
};

export interface AfterSalesOverdueCaseDto {
  caseId: string;
  orderId: string;
  orderNo: string;
  companyId?: string;
  companyName?: string;
  status?: string;
  ageDays: number;
  openedAt?: string | null;
  summary?: string;
}

export interface AfterSalesOverdueScanResultDto {
  asOf: string;
  olderThanDays: number;
  dryRun: boolean;
  scanned: number;
  enqueued: number;
  deduped: number;
  cases: AfterSalesOverdueCaseDto[];
}

/* -------------------------------------------------------------------------- */
/* Customer-facing fulfilment / after-sales DTOs (public, four-language UI)    */
/* -------------------------------------------------------------------------- */

export interface CustomerTimelineEventDto {
  id?: string;
  eventType?: string;
  type?: string;
  label?: string;
  title?: string;
  description?: string;
  occurredAt?: string;
  createdAt?: string;
  at?: string;
  /** Public progress node key such as PAID / READY / SHIPPED / COMPLETED. */
  node?: string;
  completed?: boolean;
}

export interface CustomerTimelineDto {
  events: CustomerTimelineEventDto[];
  currentStage?: string | null;
}

export interface CustomerDocumentDto {
  id: string;
  docType: DocType;
  version: number;
  documentNo?: string;
  status?: string;
  issuedAt?: string | null;
  publishedAt?: string | null;
  fileName?: string;
  mimeType?: string;
  byteSize?: number | null;
  snapshotDigest?: string;
}

export interface PublicLogisticsDto {
  transportMode?: TransportMode | string;
  carrier?: string;
  forwarder?: string;
  trackingNo?: string;
  trackingUrl?: string | null;
  etaDate?: string | null;
  status?: LogisticsStatus | string;
  updatedAt?: string | null;
}

export interface CustomerLogisticsDto {
  logistics: PublicLogisticsDto | null;
  history?: Array<{
    version?: number;
    status?: string;
    note?: string;
    createdAt?: string;
  }>;
}

export interface CustomerAfterSalesCaseDto {
  id: string;
  orderId?: string;
  orderNo?: string;
  status: string;
  openedAt?: string;
  closedAt?: string | null;
  summary?: string;
  lines?: Array<{
    issueType?: string;
    issueQuantity?: number;
    completedQuantity?: number;
  }>;
}

/* -------------------------------------------------------------------------- */
/* Step-up action names (must match apps/api/src/security/stepUp.ts registry)  */
/* -------------------------------------------------------------------------- */

export const FINANCE_STEP_UP_ACTIONS = {
  REFUND_APPROVE: 'REFUND_APPROVE',
  REFUND_EXECUTE: 'REFUND_EXECUTE',
  REVERSAL_APPROVE: 'REVERSAL_APPROVE',
  REVERSAL_EXECUTE: 'REVERSAL_EXECUTE',
} as const;
