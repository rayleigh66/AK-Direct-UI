/**
 * API client for P30 (analytics + exports), P31 (targets / performance / CRM),
 * P32 (quick order), P35/P36 (audit, archive, backups, maintenance, thresholds,
 * alerts, security summary) and the P32 add-to-cart revision read.
 *
 * Contract source: backend-intel's landed routers (see typesV1Analytics.ts).
 * High-risk writes send the step-up token only in `X-Step-Up-Token` through
 * `apiJson(..., { stepUpToken })`. Private export downloads use cookie auth +
 * fetch → blob (no query tokens, no window.open).
 */
import { apiJson, AuthApiError, type ApiRequestOptions } from '../../auth/api';
import type {
  AfterSalesReportResponse,
  AlertIncidentDto,
  AlertIncidentListResponse,
  AnalyticsListQuery,
  AnalyticsOverviewDto,
  AuditArchiveDetailResponse,
  AuditArchiveRunDto,
  AuditLogListResponse,
  AuditLogQuery,
  BackupCreateInput,
  BackupRunDto,
  CustomerNoteDto,
  CustomerPublicNoteDto,
  CustomerReportRowDto,
  CustomersReportResponse,
  ExportFormat,
  ExportJobCreateResult,
  ExportJobDto,
  ExportJobListResponse,
  ExportReportType,
  FollowupDto,
  FollowupType,
  InventoryReportResponse,
  MaintenanceCreateInput,
  MaintenanceWindowDto,
  NoteVersionDto,
  NotificationChannelSummaryDto,
  OrderReportRowDto,
  PerformanceResponseDto,
  QuickOrderAddToCartResult,
  QuickOrderItemInput,
  QuickOrderListImportPreviewDto,
  QuickOrderPreviewDto,
  ReportEnvelope,
  RestoreDrillCreateInput,
  RestoreDrillDto,
  SalesTargetDto,
  SalesTargetUpsertInput,
  SecuritySummaryDto,
  SkuReportRowDto,
  TargetPeriodType,
  ThresholdDto,
  ThresholdUpdateDto,
} from '../typesV1Analytics';
import type { AnalyticsScope } from '../typesV1Analytics';

function withQuery(
  path: string,
  query: Record<string, string | number | boolean | undefined | null>
): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === '') continue;
    params.set(key, String(value));
  }
  const serialized = params.toString();
  return serialized ? `${path}?${serialized}` : path;
}

function encode(value: string): string {
  return encodeURIComponent(value);
}

/** Random idempotency key (8..128 chars) for export/retry-safe writes. */
export function newIdempotencyKey(prefix = 'ui'): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return `${prefix}-${crypto.randomUUID()}`;
    }
  } catch {
    /* fall through */
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}

function analyticsBase(scope: AnalyticsScope): string {
  return scope === 'all' ? '/api/admin/analytics' : '/api/sales/analytics';
}

function crmBase(scope: AnalyticsScope): string {
  return scope === 'all' ? '/api/admin' : '/api/sales';
}

/* -------------------------------------------------------------------------- */
/* P30 · Analytics reports                                                   */
/* -------------------------------------------------------------------------- */

export async function getAnalyticsOverview(
  scope: AnalyticsScope,
  query: { from?: string; to?: string } = {}
): Promise<AnalyticsOverviewDto> {
  return apiJson<AnalyticsOverviewDto>(
    'GET',
    withQuery(`${analyticsBase(scope)}/overview`, { from: query.from, to: query.to })
  );
}

export async function getAnalyticsOrders(
  scope: AnalyticsScope,
  query: AnalyticsListQuery = {}
): Promise<ReportEnvelope<OrderReportRowDto>> {
  return apiJson<ReportEnvelope<OrderReportRowDto>>(
    'GET',
    withQuery(`${analyticsBase(scope)}/orders`, {
      from: query.from,
      to: query.to,
      status: query.status,
      customerId: query.customerId,
      salesUserId: query.salesUserId,
      q: query.q,
      page: query.page,
      pageSize: query.pageSize,
    })
  );
}

export async function getAnalyticsCustomers(
  scope: AnalyticsScope,
  query: AnalyticsListQuery = {}
): Promise<CustomersReportResponse> {
  return apiJson<CustomersReportResponse>(
    'GET',
    withQuery(`${analyticsBase(scope)}/customers`, {
      from: query.from,
      to: query.to,
      activity: query.activity,
      salesUserId: query.salesUserId,
      q: query.q,
      page: query.page,
      pageSize: query.pageSize,
    })
  );
}

export async function getAnalyticsSkus(
  scope: AnalyticsScope,
  query: AnalyticsListQuery = {}
): Promise<ReportEnvelope<SkuReportRowDto>> {
  return apiJson<ReportEnvelope<SkuReportRowDto>>(
    'GET',
    withQuery(`${analyticsBase(scope)}/skus`, {
      from: query.from,
      to: query.to,
      brandId: query.brandId,
      q: query.q,
      page: query.page,
      pageSize: query.pageSize,
    })
  );
}

export async function getAnalyticsInventory(
  scope: AnalyticsScope,
  query: AnalyticsListQuery = {}
): Promise<InventoryReportResponse> {
  return apiJson<InventoryReportResponse>(
    'GET',
    withQuery(`${analyticsBase(scope)}/inventory`, {
      warehouseId: query.warehouseId,
      brandId: query.brandId,
      q: query.q,
      frozen: query.frozen,
      page: query.page,
      pageSize: query.pageSize,
    })
  );
}

export async function getAnalyticsAfterSales(
  scope: AnalyticsScope,
  query: AnalyticsListQuery = {}
): Promise<AfterSalesReportResponse> {
  return apiJson<AfterSalesReportResponse>(
    'GET',
    withQuery(`${analyticsBase(scope)}/after-sales`, {
      from: query.from,
      to: query.to,
      status: query.status,
      issueType: query.issueType,
      customerId: query.customerId,
      q: query.q,
      page: query.page,
      pageSize: query.pageSize,
    })
  );
}

export async function getAnalyticsPerformance(
  scope: AnalyticsScope,
  query: { from?: string; to?: string; limit?: number } = {}
): Promise<PerformanceResponseDto> {
  return apiJson<PerformanceResponseDto>(
    'GET',
    withQuery(`${analyticsBase(scope)}/performance`, {
      from: query.from,
      to: query.to,
      limit: query.limit,
    })
  );
}

/* -------------------------------------------------------------------------- */
/* P30/P35 · Exports, list, private download                                 */
/* -------------------------------------------------------------------------- */

export async function createAnalyticsExport(
  scope: AnalyticsScope,
  input: {
    reportType: Exclude<ExportReportType, 'AUDIT_LOGS'>;
    format: ExportFormat;
    idempotencyKey: string;
    params?: Record<string, unknown>;
  }
): Promise<ExportJobCreateResult> {
  return apiJson<ExportJobCreateResult>('POST', `${analyticsBase(scope)}/exports`, {
    reportType: input.reportType,
    format: input.format,
    idempotencyKey: input.idempotencyKey,
    params: input.params ?? {},
  });
}

export async function createAuditExport(input: {
  format: ExportFormat;
  idempotencyKey: string;
  params?: Record<string, unknown>;
}): Promise<ExportJobCreateResult> {
  return apiJson<ExportJobCreateResult>('POST', '/api/admin/ops/audit-exports', {
    format: input.format,
    idempotencyKey: input.idempotencyKey,
    params: input.params ?? {},
  });
}

export async function listExportJobs(
  query: { reportType?: ExportReportType; limit?: number; offset?: number } = {}
): Promise<ExportJobListResponse> {
  return apiJson<ExportJobListResponse>(
    'GET',
    withQuery('/api/admin/exports', {
      reportType: query.reportType,
      limit: query.limit,
      offset: query.offset,
    })
  );
}

export async function getExportJob(id: string): Promise<ExportJobDto> {
  return (await apiJson<{ export: ExportJobDto }>('GET', `/api/admin/exports/${encode(id)}`)).export;
}

/**
 * Authenticated private-file download (cookie session, no query token).
 * Surfaces JSON error codes (410 `export_expired` / `export_file_missing`,
 * 403 `forbidden`, 404 `export_not_found`) as `AuthApiError`.
 */
export async function downloadExportJob(id: string, downloadPath?: string): Promise<string> {
  const path = downloadPath ?? `/api/admin/exports/${encode(id)}/download`;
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
  let name = 'aoking-export';
  if (match) {
    try {
      name = decodeURIComponent(match[1].replace(/"/g, ''));
    } catch {
      name = match[1].replace(/"/g, '');
    }
  }
  if (typeof URL.createObjectURL !== 'function') {
    throw new AuthApiError(500, 'download_unavailable', 'Downloads are not available in this browser.');
  }
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  anchor.rel = 'noopener';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  return name;
}

/* -------------------------------------------------------------------------- */
/* P31 · Sales targets                                                        */
/* -------------------------------------------------------------------------- */

export async function listAdminSalesTargets(
  query: { periodType?: TargetPeriodType | ''; salesUserId?: string; limit?: number } = {}
): Promise<SalesTargetDto[]> {
  return (
    await apiJson<{ targets: SalesTargetDto[] }>(
      'GET',
      withQuery('/api/admin/sales-targets', {
        periodType: query.periodType || undefined,
        salesUserId: query.salesUserId,
        limit: query.limit,
      })
    )
  ).targets;
}

export async function listSalesSalesTargets(
  query: { periodType?: TargetPeriodType | '' } = {}
): Promise<SalesTargetDto[]> {
  return (
    await apiJson<{ targets: SalesTargetDto[] }>(
      'GET',
      withQuery('/api/sales/sales-targets', { periodType: query.periodType || undefined })
    )
  ).targets;
}

export async function upsertSalesTarget(input: SalesTargetUpsertInput): Promise<SalesTargetDto> {
  return (
    await apiJson<{ target: SalesTargetDto }>('PUT', '/api/admin/sales-targets', {
      salesUserId: input.salesUserId,
      periodType: input.periodType,
      periodStart: input.periodStart,
      targetAmountCents: input.targetAmountCents,
      ...(input.note ? { note: input.note } : {}),
    })
  ).target;
}

/* -------------------------------------------------------------------------- */
/* P31 · CRM follow-ups and notes                                             */
/* -------------------------------------------------------------------------- */

export async function listFollowups(
  scope: AnalyticsScope,
  companyId: string,
  query: { status?: string } = {}
): Promise<FollowupDto[]> {
  return (
    await apiJson<{ followups: FollowupDto[] }>(
      'GET',
      withQuery(`${crmBase(scope)}/customers/${encode(companyId)}/followups`, {
        status: query.status || undefined,
      })
    )
  ).followups;
}

export async function createFollowup(
  scope: AnalyticsScope,
  companyId: string,
  input: { followupType: FollowupType; content: string; nextContactAt?: string | null }
): Promise<FollowupDto> {
  return (
    await apiJson<{ followup: FollowupDto }>(
      'POST',
      `${crmBase(scope)}/customers/${encode(companyId)}/followups`,
      {
        followupType: input.followupType,
        content: input.content,
        ...(input.nextContactAt ? { nextContactAt: input.nextContactAt } : {}),
      }
    )
  ).followup;
}

export async function updateFollowup(
  scope: AnalyticsScope,
  companyId: string,
  followupId: string,
  input: { followupType?: FollowupType; content?: string; nextContactAt?: string | null }
): Promise<FollowupDto> {
  return (
    await apiJson<{ followup: FollowupDto }>(
      'PATCH',
      `${crmBase(scope)}/customers/${encode(companyId)}/followups/${encode(followupId)}`,
      {
        ...(input.followupType ? { followupType: input.followupType } : {}),
        ...(input.content !== undefined ? { content: input.content } : {}),
        ...(input.nextContactAt !== undefined ? { nextContactAt: input.nextContactAt } : {}),
      }
    )
  ).followup;
}

export async function completeFollowup(scope: AnalyticsScope, followupId: string): Promise<FollowupDto> {
  return (
    await apiJson<{ followup: FollowupDto }>(
      'POST',
      `${crmBase(scope)}/followups/${encode(followupId)}/complete`,
      {}
    )
  ).followup;
}

export async function listCustomerNotesForInternal(
  scope: AnalyticsScope,
  companyId: string,
  query: { visibility?: string } = {}
): Promise<CustomerNoteDto[]> {
  return (
    await apiJson<{ notes: CustomerNoteDto[] }>(
      'GET',
      withQuery(`${crmBase(scope)}/customers/${encode(companyId)}/notes`, {
        visibility: query.visibility || undefined,
      })
    )
  ).notes;
}

export async function createCustomerNote(
  scope: AnalyticsScope,
  companyId: string,
  input: { visibility: 'INTERNAL' | 'CUSTOMER'; content: string; orderId?: string; changeNote?: string }
): Promise<CustomerNoteDto> {
  return (
    await apiJson<{ note: CustomerNoteDto }>('POST', `${crmBase(scope)}/customers/${encode(companyId)}/notes`, {
      visibility: input.visibility,
      content: input.content,
      ...(input.orderId ? { orderId: input.orderId } : {}),
      ...(input.changeNote ? { changeNote: input.changeNote } : {}),
    })
  ).note;
}

export async function updateCustomerNote(
  scope: AnalyticsScope,
  companyId: string,
  noteId: string,
  input: { content: string; changeNote?: string }
): Promise<CustomerNoteDto> {
  return (
    await apiJson<{ note: CustomerNoteDto }>(
      'PATCH',
      `${crmBase(scope)}/customers/${encode(companyId)}/notes/${encode(noteId)}`,
      {
        content: input.content,
        ...(input.changeNote ? { changeNote: input.changeNote } : {}),
      }
    )
  ).note;
}

export async function listCustomerNoteVersions(
  scope: AnalyticsScope,
  companyId: string,
  noteId: string
): Promise<NoteVersionDto[]> {
  return (
    await apiJson<{ versions: NoteVersionDto[] }>(
      'GET',
      `${crmBase(scope)}/customers/${encode(companyId)}/notes/${encode(noteId)}/versions`
    )
  ).versions;
}

/** Customer-visible notes of the own company only. */
export async function listCustomerPublicNotes(limit = 50): Promise<CustomerPublicNoteDto[]> {
  return (
    await apiJson<{ notes: CustomerPublicNoteDto[] }>(
      'GET',
      withQuery('/api/customer/notes', { limit })
    )
  ).notes;
}

/* -------------------------------------------------------------------------- */
/* P32 · Quick order                                                          */
/* -------------------------------------------------------------------------- */

export async function getCustomerQuickOrderReorder(query: { limit?: number } = {}): Promise<QuickOrderPreviewDto> {
  return apiJson<QuickOrderPreviewDto>('GET', withQuery('/api/customer/quick-order/reorder', { limit: query.limit }));
}

export async function previewCustomerQuickOrder(items: QuickOrderItemInput[]): Promise<QuickOrderPreviewDto> {
  return apiJson<QuickOrderPreviewDto>('POST', '/api/customer/quick-order/preview', { items });
}

export async function previewCustomerQuickOrderList(input: {
  text?: string;
  rows?: Array<{ skuCode: string; quantity?: number }>;
}): Promise<QuickOrderListImportPreviewDto> {
  return apiJson<QuickOrderListImportPreviewDto>('POST', '/api/customer/quick-order/list-import', input);
}

export async function addCustomerQuickOrderToCart(input: {
  expectedRevision: number;
  items: QuickOrderItemInput[];
}): Promise<QuickOrderAddToCartResult> {
  return apiJson<QuickOrderAddToCartResult>('POST', '/api/customer/quick-order/add-to-cart', {
    expectedRevision: input.expectedRevision,
    items: input.items,
  });
}

export async function getSalesQuickOrderReorder(
  companyId: string,
  query: { limit?: number } = {}
): Promise<QuickOrderPreviewDto> {
  return apiJson<QuickOrderPreviewDto>(
    'GET',
    withQuery('/api/sales/quick-order/reorder', { companyId, limit: query.limit })
  );
}

export async function previewSalesQuickOrder(
  companyId: string,
  items: QuickOrderItemInput[]
): Promise<QuickOrderPreviewDto> {
  return apiJson<QuickOrderPreviewDto>('POST', '/api/sales/quick-order/preview', { companyId, items });
}

export async function previewSalesQuickOrderList(
  companyId: string,
  input: { text?: string; rows?: Array<{ skuCode: string; quantity?: number }> }
): Promise<QuickOrderListImportPreviewDto> {
  return apiJson<QuickOrderListImportPreviewDto>('POST', '/api/sales/quick-order/list-import', {
    companyId,
    ...input,
  });
}

/** Current shared cart revision (customer only) for quick-order add-to-cart. */
export async function getMyCartRevision(): Promise<{ revision: number; [key: string]: unknown }> {
  const body = await apiJson<{ cart: { revision: number; [key: string]: unknown } }>('GET', '/api/cart');
  return body.cart;
}

/* -------------------------------------------------------------------------- */
/* P35/P36 · Audit, archive, backups, maintenance, thresholds, alerts          */
/* -------------------------------------------------------------------------- */

export async function listAuditLogs(query: AuditLogQuery = {}): Promise<AuditLogListResponse> {
  return apiJson<AuditLogListResponse>(
    'GET',
    withQuery('/api/admin/audit-logs', {
      from: query.from,
      to: query.to,
      action: query.action,
      actor: query.actor,
      targetType: query.targetType,
      targetId: query.targetId,
      archived: query.archived,
      archiveRunId: query.archiveRunId,
      privileged: query.privileged,
      source: query.source,
      q: query.q,
      limit: query.limit,
      offset: query.offset,
    })
  );
}

export async function listAuditArchives(limit = 50): Promise<AuditArchiveRunDto[]> {
  return (await apiJson<{ runs: AuditArchiveRunDto[] }>('GET', withQuery('/api/admin/ops/audit-archives', { limit }))).runs;
}

export async function getAuditArchive(id: string): Promise<AuditArchiveDetailResponse> {
  return apiJson<AuditArchiveDetailResponse>('GET', `/api/admin/ops/audit-archives/${encode(id)}`);
}

export async function createAuditArchive(input: {
  category?: string;
  periodStart: string;
  periodEnd: string;
}): Promise<AuditArchiveRunDto> {
  return (
    await apiJson<{ run: AuditArchiveRunDto }>('POST', '/api/admin/ops/audit-archives', {
      category: input.category ?? 'STANDARD',
      periodStart: input.periodStart,
      periodEnd: input.periodEnd,
    })
  ).run;
}

export async function listBackups(limit = 50): Promise<BackupRunDto[]> {
  return (await apiJson<{ backups: BackupRunDto[] }>('GET', withQuery('/api/admin/ops/backups', { limit }))).backups;
}

export async function createBackup(input: BackupCreateInput): Promise<BackupRunDto> {
  return (await apiJson<{ backup: BackupRunDto }>('POST', '/api/admin/ops/backups', input)).backup;
}

export async function listRestoreDrills(limit = 50): Promise<RestoreDrillDto[]> {
  return (await apiJson<{ drills: RestoreDrillDto[] }>('GET', withQuery('/api/admin/ops/restore-drills', { limit }))).drills;
}

export async function createRestoreDrill(input: RestoreDrillCreateInput): Promise<RestoreDrillDto> {
  return (await apiJson<{ drill: RestoreDrillDto }>('POST', '/api/admin/ops/restore-drills', input)).drill;
}

export async function listMaintenanceWindows(query: { status?: string; limit?: number } = {}): Promise<MaintenanceWindowDto[]> {
  return (
    await apiJson<{ windows: MaintenanceWindowDto[] }>(
      'GET',
      withQuery('/api/admin/ops/maintenance-windows', { status: query.status, limit: query.limit })
    )
  ).windows;
}

export async function createMaintenanceWindow(input: MaintenanceCreateInput): Promise<MaintenanceWindowDto> {
  return (
    await apiJson<{ window: MaintenanceWindowDto }>('POST', '/api/admin/ops/maintenance-windows', {
      mode: input.mode,
      reason: input.reason,
      ...(input.backupRunId ? { backupRunId: input.backupRunId } : {}),
      ...(input.restoreDrillId ? { restoreDrillId: input.restoreDrillId } : {}),
      ...(input.notes ? { notes: input.notes } : {}),
    })
  ).window;
}

export async function approveMaintenanceWindow(id: string, stepUpToken?: string): Promise<MaintenanceWindowDto> {
  const options: ApiRequestOptions | undefined = stepUpToken ? { stepUpToken } : undefined;
  return (
    await apiJson<{ window: MaintenanceWindowDto }>(
      'POST',
      `/api/admin/ops/maintenance-windows/${encode(id)}/approve`,
      {},
      options
    )
  ).window;
}

export async function startMaintenanceWindow(id: string, stepUpToken?: string): Promise<MaintenanceWindowDto> {
  const options: ApiRequestOptions | undefined = stepUpToken ? { stepUpToken } : undefined;
  return (
    await apiJson<{ window: MaintenanceWindowDto }>(
      'POST',
      `/api/admin/ops/maintenance-windows/${encode(id)}/start`,
      {},
      options
    )
  ).window;
}

export async function endMaintenanceWindow(
  id: string,
  input: { notes?: string; backupRunId?: string; restoreDrillId?: string } = {}
): Promise<MaintenanceWindowDto> {
  return (
    await apiJson<{ window: MaintenanceWindowDto }>(
      'POST',
      `/api/admin/ops/maintenance-windows/${encode(id)}/end`,
      {
        ...(input.notes ? { notes: input.notes } : {}),
        ...(input.backupRunId ? { backupRunId: input.backupRunId } : {}),
        ...(input.restoreDrillId ? { restoreDrillId: input.restoreDrillId } : {}),
      }
    )
  ).window;
}

export async function cancelMaintenanceWindow(id: string): Promise<MaintenanceWindowDto> {
  return (
    await apiJson<{ window: MaintenanceWindowDto }>(
      'POST',
      `/api/admin/ops/maintenance-windows/${encode(id)}/cancel`,
      {}
    )
  ).window;
}

export async function listThresholds(category?: string): Promise<ThresholdDto[]> {
  return (
    await apiJson<{ thresholds: ThresholdDto[] }>(
      'GET',
      withQuery('/api/admin/ops/thresholds', { category: category || undefined })
    )
  ).thresholds;
}

export async function updateThresholds(
  updates: ThresholdUpdateDto[],
  stepUpToken?: string
): Promise<{ updated: Array<{ category: string; thresholdKey: string }>; stepUpChallengeId: string | null }> {
  return apiJson<{ updated: Array<{ category: string; thresholdKey: string }>; stepUpChallengeId: string | null }>(
    'PATCH',
    '/api/admin/ops/thresholds',
    { updates },
    stepUpToken ? { stepUpToken } : undefined
  );
}

export async function getSecuritySummary(): Promise<SecuritySummaryDto> {
  return apiJson<SecuritySummaryDto>('GET', '/api/admin/security/summary');
}

export async function listAlertIncidents(
  query: { status?: string; category?: string; severity?: string; limit?: number } = {}
): Promise<AlertIncidentListResponse> {
  return apiJson<AlertIncidentListResponse>(
    'GET',
    withQuery('/api/admin/alerts/incidents', {
      status: query.status,
      category: query.category,
      severity: query.severity,
      limit: query.limit,
    })
  );
}

export async function acknowledgeAlertIncident(id: string): Promise<AlertIncidentDto> {
  return (await apiJson<{ incident: AlertIncidentDto }>('POST', `/api/admin/alerts/incidents/${encode(id)}/ack`, {}))
    .incident;
}

export async function resolveAlertIncident(id: string, resolutionNote: string): Promise<AlertIncidentDto> {
  return (
    await apiJson<{ incident: AlertIncidentDto }>('POST', `/api/admin/alerts/incidents/${encode(id)}/resolve`, {
      resolutionNote,
    })
  ).incident;
}

export async function listNotificationChannels(): Promise<NotificationChannelSummaryDto[]> {
  return (await apiJson<{ channels: NotificationChannelSummaryDto[] }>('GET', '/api/admin/notifications/channels'))
    .channels;
}
