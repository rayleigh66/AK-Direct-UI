/**
 * DTOs for P30 (analytics), P31 (targets / performance / CRM follow-ups and
 * notes), P32 (quick order) and P35/P36 (audit, exports, archive, backups,
 * maintenance, thresholds, alerts, security summary).
 *
 * Source of truth: backend-intel's landed routers
 * (`apps/api/src/analytics/*`, `intelligence/quickOrder*`, `ops/*`,
 * `notifications/alertAdmin.ts`, `notifications/channelAdmin.ts`).
 * Amounts are integer USD cents (a `_usd` suffix means a decimal USD value in
 * exports only); N/A is `null`, never an invented zero.
 */
import type { AuditLogRowDto } from './typesV1Ops';

export type AnalyticsScope = 'self' | 'all';
export type AnalyticsReportType =
  | 'ANALYTICS_ORDERS'
  | 'ANALYTICS_CUSTOMERS'
  | 'ANALYTICS_SKU'
  | 'ANALYTICS_INVENTORY'
  | 'ANALYTICS_PERFORMANCE'
  | 'AFTER_SALES_STATS';
export type ExportReportType = AnalyticsReportType | 'AUDIT_LOGS';
export type ExportFormat = 'CSV' | 'XLSX';

/* -------------------------------------------------------------------------- */
/* P30 · Analytics reports                                                    */
/* -------------------------------------------------------------------------- */

export interface AnalyticsPeriodDto {
  from: string;
  to: string;
  fromTimestamp?: string;
  toTimestamp?: string;
}

export interface ReportEnvelope<T> {
  scope: AnalyticsScope;
  period?: AnalyticsPeriodDto;
  asOf?: string;
  page: number;
  pageSize: number;
  total: number;
  hasMore: boolean;
  rows: T[];
  summary?: Record<string, unknown>;
  thresholds?: Record<string, unknown>;
  generatedAt: string;
  notes: string[];
}

export interface AnalyticsOverviewDto {
  scope: AnalyticsScope;
  period: AnalyticsPeriodDto;
  orders: {
    total: number;
    pendingConfirmation: number;
    confirmed: number;
    shipped: number;
    completed: number;
    cancelled: number;
    confirmedOrderAmountCents: number;
    confirmedTotalCents: number;
  };
  finance: {
    receiptsRecordedCents: number;
    netPerformanceCents: number;
    orderNetReceiptCents: number;
    offlinePurchaseCents: number;
    refundReversalCents: number;
  };
  generatedAt: string;
  notes: string[];
}

export interface OrderReportRowDto {
  orderId: string;
  orderNo: string;
  customerId: string;
  customerCode: string;
  customerName: string;
  status: string;
  salesName: string | null;
  submittedAt: string;
  confirmedAt: string | null;
  confirmedTotalCents: number | null;
  goodsAmountCents: number;
  netReceiptCents: number;
}

export type CustomerActivityStatus = 'NEW' | 'ACTIVE' | 'AT_RISK' | 'DORMANT';

export interface CustomerReportRowDto {
  customerId: string;
  customerCode: string;
  customerName: string;
  countryAlpha3: string;
  companyStatus: string;
  salesUserId: string | null;
  salesName: string | null;
  activityStatus: CustomerActivityStatus;
  lastPurchaseAt: string | null;
  daysSinceLastPurchase: number | null;
  ordersInPeriod: number;
  confirmedAmountInPeriodCents: number;
  purchase12mCents: number;
  netPerformanceInPeriodCents: number;
}

export interface CustomersReportResponse extends ReportEnvelope<CustomerReportRowDto> {
  activityCounts: Record<string, number>;
  thresholds?: { activeDays?: number; dormantDays?: number };
}

export interface SkuReportRowDto {
  skuId: string;
  skuCode: string;
  productCode: string;
  productTitle: string;
  brandId: string;
  brandName: string;
  quantity: number;
  amountCents: number;
  ordersCount: number;
}

export interface InventoryReportRowDto {
  skuId: string;
  skuCode: string;
  productTitle: string;
  brandId: string;
  brandName: string;
  warehouseId: string;
  warehouseCode: string;
  warehouseName: string;
  onHand: number;
  reserved: number;
  unsellable: number;
  available: number;
  frozen: boolean;
  freezeId: string | null;
  reservedValueEstimateCents: number;
  estimatePriceSource: 'last_confirmed_unit_price' | 'base_price';
}

export interface InventoryReportResponse extends ReportEnvelope<InventoryReportRowDto> {
  totals: {
    onHand?: number;
    reserved?: number;
    unsellable?: number;
    available?: number;
    frozenRows?: number;
    reservedValueEstimateCurrentPageCents?: number;
    [key: string]: unknown;
  };
}

export interface AfterSalesReportRowDto {
  caseId: string;
  orderId: string;
  orderNo: string;
  customerId: string;
  customerCode: string;
  customerName: string;
  salesName: string | null;
  status: string;
  liabilityStatus: string;
  liabilityOwnerType: string | null;
  summary: string;
  issueTypes: string[];
  issueQuantity: number;
  openedAt: string;
  closedAt: string | null;
  handlingDays: number | null;
}

export interface AfterSalesReportResponse extends ReportEnvelope<AfterSalesReportRowDto> {
  summary: {
    total?: number;
    open?: number;
    inProgress?: number;
    completed?: number;
    rejectedOrCancelled?: number;
    liabilityConfirmed?: number;
    avgHandlingDays?: number | null;
    [key: string]: unknown;
  };
}

export interface PerformanceRowDto {
  salesUserId: string;
  salesName: string;
  netPerformanceCents: number;
  orderNetReceiptCents: number;
  offlinePurchaseCents: number;
  refundReversalCents: number;
  rank: number;
}

export interface TeamRankingRowDto {
  rank: number;
  salesName: string;
  netPerformanceCents: number;
  isSelf: boolean;
}

export interface PerformanceResponseDto {
  scope: AnalyticsScope;
  period: AnalyticsPeriodDto;
  rows: PerformanceRowDto[];
  teamRanking: TeamRankingRowDto[];
  generatedAt: string;
  notes: string[];
}

export interface AnalyticsListQuery {
  from?: string;
  to?: string;
  page?: number;
  pageSize?: number;
  status?: string;
  customerId?: string;
  salesUserId?: string;
  q?: string;
  activity?: string;
  brandId?: string;
  warehouseId?: string;
  frozen?: string;
  issueType?: string;
  limit?: number;
}

/* -------------------------------------------------------------------------- */
/* P30/P35 · Export jobs                                                      */
/* -------------------------------------------------------------------------- */

export interface ExportJobDto {
  id: string;
  reportType: ExportReportType;
  format: ExportFormat;
  scope: 'SELF' | 'ALL';
  status: 'pending' | 'running' | 'completed' | 'failed' | 'expired';
  requestedByUserId: string;
  requestedByLabel: string;
  params: Record<string, unknown>;
  rowCount: number | null;
  byteSize: number | null;
  sha256: string | null;
  expiresAt: string | null;
  completedAt: string | null;
  createdAt: string | null;
  errorCode: string | null;
  downloadPath: string;
}

export interface ExportJobCreateResult {
  export: ExportJobDto;
  idempotentReplay?: boolean;
}

export interface ExportJobListResponse {
  exports: ExportJobDto[];
  limit: number;
  offset: number;
}

/* -------------------------------------------------------------------------- */
/* P31 · Sales targets, performance, follow-ups and notes                     */
/* -------------------------------------------------------------------------- */

export type TargetPeriodType = 'MONTH' | 'QUARTER' | 'YEAR';

export interface SalesTargetDto {
  id: string;
  salesUserId: string;
  salesName: string;
  periodType: TargetPeriodType;
  periodStart: string;
  periodEnd: string;
  targetAmountCents: number;
  currency: 'USD';
  note: string;
  netPerformanceCents: number;
  achievementPercent: number | null;
  remainingCents: number | null;
}

export interface SalesTargetUpsertInput {
  salesUserId: string;
  periodType: TargetPeriodType;
  periodStart: string;
  targetAmountCents: number;
  note?: string;
}

export type FollowupType = 'CALL' | 'EMAIL' | 'VISIT' | 'MESSAGE' | 'OTHER';
export type FollowupStatus = 'OPEN' | 'DONE' | 'CANCELLED';

export interface FollowupDto {
  id: string;
  companyId: string;
  salesUserId: string;
  salesName: string;
  followupType: FollowupType | string;
  content: string;
  nextContactAt: string | null;
  status: FollowupStatus | string;
  completedAt: string | null;
  createdByLabel: string;
  createdAt: string | null;
  updatedAt: string | null;
}

export type NoteVisibility = 'INTERNAL' | 'CUSTOMER';

export interface CustomerNoteDto {
  id: string;
  companyId: string;
  orderId: string | null;
  visibility: NoteVisibility;
  content: string;
  version: number;
  createdByLabel: string;
  updatedByLabel: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface NoteVersionDto {
  version: number;
  content: string;
  changeNote: string | null;
  changedByLabel: string;
  createdAt: string | null;
}

export interface CustomerPublicNoteDto {
  id: string;
  orderId: string | null;
  content: string;
  version: number;
  createdAt: string | null;
  updatedAt: string | null;
}

/* -------------------------------------------------------------------------- */
/* P32 · Quick order                                                          */
/* -------------------------------------------------------------------------- */

export interface QuickOrderReasonDto {
  code: string;
  message: string;
}

export interface QuickOrderLineDto {
  skuId: string;
  skuCode: string;
  productId: string;
  productTitle: string;
  productTitleEn: string;
  colorName: string;
  colorNameEn: string;
  brandId: string;
  quantity: number;
  eligible: boolean;
  reasons: QuickOrderReasonDto[];
  unitPriceCents: number | null;
  lineTotalCents: number | null;
  priceSource: string | null;
  pricingBlockers: Array<{ code: string; message?: string }>;
  stockAvailable: number;
  frozen: boolean;
  moq: number;
  minQuantity: number;
  lastOrderedAt?: string | null;
  lastQuantity?: number | null;
  lastPaidUnitPriceCents?: number | null;
}

export interface QuickOrderPreviewDto {
  companyId: string;
  generatedAt: string;
  currency: 'USD';
  lines: QuickOrderLineDto[];
  totals: {
    lines: number;
    eligibleLines: number;
    blockedLines: number;
    eligibleTotalCents: number;
    allEligible: boolean;
  };
  notes: string[];
  historyWindow?: string;
}

export interface QuickOrderImportRowErrorDto {
  row: number;
  raw: string;
  message: string;
}

export interface QuickOrderListImportPreviewDto extends QuickOrderPreviewDto {
  importErrors: QuickOrderImportRowErrorDto[];
}

export interface QuickOrderItemInput {
  skuId: string;
  quantity: number;
}

export interface QuickOrderAddToCartResult {
  cart: { revision: number; [key: string]: unknown };
  addedSkuIds: string[];
  preview: QuickOrderPreviewDto;
}

/* -------------------------------------------------------------------------- */
/* P35/P36 · Audit, archive, backups, maintenance, thresholds, alerts         */
/* -------------------------------------------------------------------------- */

export interface AuditLogQuery {
  from?: string;
  to?: string;
  action?: string;
  actor?: string;
  targetType?: string;
  targetId?: string;
  archived?: 'true' | 'false';
  archiveRunId?: string;
  privileged?: 'true' | 'false';
  source?: string;
  q?: string;
  limit?: number;
  offset?: number;
}

export interface AuditLogListResponse {
  logs: AuditLogRowDto[];
  total?: number;
  limit: number;
  offset: number;
  hasMore?: boolean;
  filters?: Record<string, unknown>;
}

export interface AuditArchiveRunDto {
  id: string;
  category: string;
  periodStart: string | null;
  periodEnd: string | null;
  status: 'pending' | 'running' | 'completed' | 'failed' | string;
  rowCount: number;
  archiveStorageKey: string | null;
  archiveSha256: string | null;
  encryptionKeyRef: string | null;
  manifest: Record<string, unknown>;
  startedAt: string | null;
  completedAt: string | null;
  errorCode: string | null;
  triggeredByUserId: string | null;
  createdAt: string | null;
}

export interface AuditArchiveDetailResponse {
  run: AuditArchiveRunDto;
  items: Array<{ auditLogId: string; auditCreatedAt: string | null }>;
  itemsTruncated: boolean;
  note: string;
}

export type BackupType = 'daily_full' | 'hourly_wal' | 'pre_upgrade' | 'restore_drill' | 'manual_full';
export type BackupStatus = 'pending' | 'running' | 'completed' | 'failed' | 'verified';

export interface BackupRunDto {
  id: string;
  backupType: BackupType | string;
  status: BackupStatus | string;
  startedAt: string | null;
  completedAt: string | null;
  sourceSnapshotAt: string | null;
  sizeBytes: number | null;
  checksumSha256: string | null;
  storageLocationRef: string | null;
  encryptionKeyRef: string | null;
  manifest: Record<string, unknown>;
  rpoMinutes: number | null;
  errorCode: string | null;
  notes: string;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface BackupCreateInput {
  backupType: BackupType;
  status?: BackupStatus;
  startedAt?: string;
  completedAt?: string;
  sourceSnapshotAt?: string;
  sizeBytes?: number;
  checksumSha256?: string;
  storageLocationRef?: string;
  encryptionKeyRef?: string;
  manifest?: Record<string, unknown>;
  rpoMinutes?: number;
  errorCode?: string;
  notes?: string;
}

export type RestoreDrillStatus = 'planned' | 'running' | 'passed' | 'failed';

export interface RestoreDrillDto {
  id: string;
  backupRunId: string | null;
  status: RestoreDrillStatus | string;
  startedAt: string | null;
  completedAt: string | null;
  durationSeconds: number | null;
  verifiedChecks: Record<string, unknown>;
  rpoMinutes: number | null;
  rtoMinutes: number | null;
  performedByUserId: string | null;
  notes: string;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface RestoreDrillCreateInput {
  backupRunId?: string | null;
  status: RestoreDrillStatus;
  startedAt?: string;
  completedAt?: string;
  durationSeconds?: number;
  verifiedChecks?: Record<string, unknown>;
  rpoMinutes?: number;
  rtoMinutes?: number;
  notes?: string;
}

export type MaintenanceMode = 'MAINTENANCE' | 'RESTORE';
export type MaintenanceStatus = 'REQUESTED' | 'APPROVED' | 'ACTIVE' | 'COMPLETED' | 'CANCELLED';

export interface MaintenanceWindowDto {
  id: string;
  mode: MaintenanceMode;
  status: MaintenanceStatus;
  reason: string;
  requestedByUserId: string;
  requestedByLabel: string;
  requestedAt: string | null;
  approvedByUserId: string | null;
  approvedByLabel: string | null;
  approvedAt: string | null;
  stepUpChallengeId: string | null;
  startedAt: string | null;
  endedAt: string | null;
  backupRunId: string | null;
  restoreDrillId: string | null;
  notes: string;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface MaintenanceCreateInput {
  mode: MaintenanceMode;
  reason: string;
  backupRunId?: string;
  restoreDrillId?: string;
  notes?: string;
}

export interface ThresholdDto {
  category: string;
  thresholdKey: string;
  value: unknown;
  description: string | null;
  updatedByUserId: string | null;
  updatedAt: string | null;
}

export interface ThresholdUpdateDto {
  category: string;
  thresholdKey: string;
  value: number | string | boolean;
}

export type AlertSeverity = 'info' | 'warning' | 'critical';
export type AlertStatus = 'open' | 'acknowledged' | 'resolved';

export interface AlertIncidentDto {
  id: string;
  incidentKey: string;
  category: string;
  severity: AlertSeverity | string;
  title: string;
  summary: string;
  status: AlertStatus | string;
  source: string;
  details: unknown;
  detectedAt: string | null;
  firstNotifiedAt: string | null;
  acknowledgedByUserId: string | null;
  acknowledgedAt: string | null;
  resolvedByUserId: string | null;
  resolvedAt: string | null;
  resolutionNote: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface AlertIncidentListResponse {
  items: AlertIncidentDto[];
  hasMore: boolean;
  limit: number;
}

export interface SecuritySummaryDto {
  generatedAt: string;
  accounts: {
    internalTotal: number;
    internalActive: number;
    internalMfaActive: number;
    internalMfaCoveragePercent: number | null;
    customerTotal: number;
    customerActive: number;
    customerMfaActive: number;
  };
  sessions: { activeInternal: number; activeCustomer: number };
  loginSecurity: { failedAttemptsLast24h: number; lockedKeysNow: number; note?: string };
  alerts: {
    open: number;
    acknowledged: number;
    resolved: number;
    openCritical: number;
    openWarning: number;
    total: number;
  };
  audit: {
    total: number;
    last24h: number;
    archived: number;
    unarchived: number;
    pendingArchiveRuns: number;
    lastArchiveCompletedAt: string | null;
  };
  maintenance: {
    active: { id: string; mode: string; startedAt: string | null } | null;
    requested: number;
    approved: number;
  };
  backups: {
    lastCompletedAt: string | null;
    lastCompletedType: string | null;
    ageHours: number | null;
    ageAlertThresholdHours: number;
    ageBreach: boolean | null;
    failedLast7d: number;
  };
  notifications: {
    channelsTotal: number;
    channelsEnabled: number;
    deliveriesPending: number;
    deliveriesRetry: number;
    deliveriesDeadLetter: number;
    deliveriesUncertain: number;
  };
  notes: string[];
}

export interface NotificationChannelSummaryDto {
  id: string;
  channelType: 'email' | 'wecom_group_webhook' | 'wecom_ws_alert' | string;
  name?: string | null;
  status: 'disabled' | 'enabled' | 'testing' | string;
  eventTypes?: string[];
  allowedHosts?: string[];
  createdAt?: string | null;
  updatedAt?: string | null;
  [key: string]: unknown;
}
