/**
 * API client for the P09–P11 / P16 ops surfaces.
 *
 * Contract source: backend-ops P09–P11 final contract (UPPER_SNAKE step-up
 * actions, `X-Step-Up-Token` header only), backend-intel P16 final contract
 * (`/api/notifications`, `/api/sales/workbench`, `/api/admin/workbench`) and
 * docs/v1/V1_ARCHITECTURE.md §4.1/4.2/4.6/4.9.
 */
import { apiJson, type ApiRequestOptions } from '../../auth/api';
import type {
  AdminDirectDeleteResult,
  AdminEmployeeDto,
  AdminUserSecurityDto,
  AuditLogRowDto,
  CustomerAccountRequestDto,
  CustomerCompanyOptionDto,
  CustomerRequestCreateInput,
  CustomerRequestDecisionResult,
  EmployeeCreateInput,
  EmployeeMutationResult,
  EmployeeUpdateInput,
  NotificationCategoryDto,
  NotificationDetailResponse,
  NotificationListResponse,
  NotificationPreferencesResponse,
  NotificationReadAllResponse,
  NotificationReadResponse,
  NotificationUnreadCountResponse,
  OrderDeleteDecisionResult,
  OrderDeleteRequestCreateResult,
  OrderDeleteRequestDto,
  OrderListRowDto,
  RbacCatalogDto,
  RbacChangeResult,
  SalesAssignmentHistoryDto,
  SalespersonOptionDto,
  WorkbenchResponse,
} from '../typesV1Ops';

function withQuery(path: string, query: Record<string, string | number | boolean | undefined | null>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === '') continue;
    params.set(key, String(value));
  }
  const serialized = params.toString();
  return serialized ? `${path}?${serialized}` : path;
}

function stepUpOptions(stepUpToken?: string): ApiRequestOptions | undefined {
  return stepUpToken ? { stepUpToken } : undefined;
}

/* -------------------------------------------------------------------------- */
/* P10 · Employees & RBAC                                                     */
/* -------------------------------------------------------------------------- */

export async function listAdminEmployees(): Promise<AdminEmployeeDto[]> {
  return (await apiJson<{ users: AdminEmployeeDto[] }>('GET', '/api/admin/users')).users;
}

export async function createAdminEmployee(
  input: EmployeeCreateInput,
  stepUpToken?: string
): Promise<EmployeeMutationResult> {
  const payload: Record<string, unknown> = {
    name: input.name,
    email: input.email,
    role: input.role,
  };
  if (input.reason) payload.reason = input.reason;
  return apiJson<EmployeeMutationResult>('POST', '/api/admin/users', payload, stepUpOptions(stepUpToken));
}

export async function updateAdminEmployee(
  userId: string,
  input: EmployeeUpdateInput,
  stepUpToken?: string
): Promise<EmployeeMutationResult> {
  const payload: Record<string, unknown> = {};
  if (input.name !== undefined) payload.name = input.name;
  if (input.email !== undefined) payload.email = input.email;
  if (input.reason) payload.reason = input.reason;
  return apiJson<EmployeeMutationResult>(
    'PATCH',
    `/api/admin/users/${encodeURIComponent(userId)}`,
    payload,
    stepUpOptions(stepUpToken)
  );
}

export async function setAdminEmployeeStatus(
  userId: string,
  input: { status: 'active' | 'suspended'; reason?: string },
  stepUpToken?: string
): Promise<EmployeeMutationResult> {
  const payload: Record<string, unknown> = { status: input.status };
  if (input.reason) payload.reason = input.reason;
  return apiJson<EmployeeMutationResult>(
    'POST',
    `/api/admin/users/${encodeURIComponent(userId)}/status`,
    payload,
    stepUpOptions(stepUpToken)
  );
}

export async function resetAdminEmployeePassword(
  userId: string,
  input: { reason?: string },
  stepUpToken?: string
): Promise<{ temporaryPassword: string }> {
  const payload: Record<string, unknown> = {};
  if (input.reason) payload.reason = input.reason;
  return apiJson<{ temporaryPassword: string }>(
    'POST',
    `/api/admin/users/${encodeURIComponent(userId)}/reset-password`,
    payload,
    stepUpOptions(stepUpToken)
  );
}

export async function resetAdminEmployeeMfa(
  userId: string,
  input: { reason: string },
  stepUpToken?: string
): Promise<{ status: string; revokedSessions?: number; revokedRecoveryCodes?: number }> {
  return apiJson<{ status: string; revokedSessions?: number; revokedRecoveryCodes?: number }>(
    'POST',
    `/api/admin/users/${encodeURIComponent(userId)}/mfa-reset`,
    { reason: input.reason },
    stepUpOptions(stepUpToken)
  );
}

export async function getRbacCatalog(): Promise<RbacCatalogDto> {
  return apiJson<RbacCatalogDto>('GET', '/api/admin/rbac/catalog');
}

export async function changeUserRole(
  userId: string,
  input: { roleId: string; action: 'grant' | 'revoke'; reason?: string },
  stepUpToken?: string
): Promise<RbacChangeResult> {
  const payload: Record<string, unknown> = { roleId: input.roleId, action: input.action };
  if (input.reason) payload.reason = input.reason;
  return apiJson<RbacChangeResult>(
    'POST',
    `/api/admin/users/${encodeURIComponent(userId)}/roles`,
    payload,
    stepUpOptions(stepUpToken)
  );
}

export async function changeUserPermission(
  userId: string,
  input: { permissionId: string; action: 'grant' | 'revoke'; reason?: string },
  stepUpToken?: string
): Promise<RbacChangeResult> {
  const payload: Record<string, unknown> = { permissionId: input.permissionId, action: input.action };
  if (input.reason) payload.reason = input.reason;
  return apiJson<RbacChangeResult>(
    'POST',
    `/api/admin/users/${encodeURIComponent(userId)}/permissions`,
    payload,
    stepUpOptions(stepUpToken)
  );
}

export async function changeRolePermission(
  roleId: string,
  input: { permissionId: string; action: 'grant' | 'revoke'; reason?: string },
  stepUpToken?: string
): Promise<RbacChangeResult> {
  const payload: Record<string, unknown> = { permissionId: input.permissionId, action: input.action };
  if (input.reason) payload.reason = input.reason;
  return apiJson<RbacChangeResult>(
    'POST',
    `/api/admin/roles/${encodeURIComponent(roleId)}/permissions`,
    payload,
    stepUpOptions(stepUpToken)
  );
}

/* -------------------------------------------------------------------------- */
/* P09/P10 · Admin security view (employee MFA/session management)            */
/* -------------------------------------------------------------------------- */

export async function getAdminUserSecurity(userId: string): Promise<AdminUserSecurityDto> {
  return apiJson<AdminUserSecurityDto>(
    'GET',
    `/api/admin/security/users/${encodeURIComponent(userId)}`
  );
}

export async function revokeAdminUserSessions(
  userId: string,
  input: { scope: 'ALL' | 'SESSION'; sessionId?: string; reason?: string },
  stepUpToken?: string
): Promise<{ status: string; revokedSessions?: number }> {
  const payload: Record<string, unknown> = { scope: input.scope };
  if (input.sessionId) payload.sessionId = input.sessionId;
  if (input.reason) payload.reason = input.reason;
  return apiJson<{ status: string; revokedSessions?: number }>(
    'POST',
    `/api/admin/security/users/${encodeURIComponent(userId)}/sessions/revoke`,
    payload,
    stepUpOptions(stepUpToken)
  );
}

/* -------------------------------------------------------------------------- */
/* P10 · Customer account requests                                            */
/* -------------------------------------------------------------------------- */

export async function listAdminCustomerRequests(
  status?: string
): Promise<CustomerAccountRequestDto[]> {
  const path = withQuery('/api/admin/customer-requests', {
    status: status && status !== 'ALL' ? status : undefined,
  });
  return (await apiJson<{ requests: CustomerAccountRequestDto[] }>('GET', path)).requests;
}

export async function listSalesCustomerRequests(
  status?: string
): Promise<CustomerAccountRequestDto[]> {
  const path = withQuery('/api/sales/customer-requests', {
    status: status && status !== 'ALL' ? status : undefined,
  });
  return (await apiJson<{ requests: CustomerAccountRequestDto[] }>('GET', path)).requests;
}

export async function submitCustomerRequest(
  input: CustomerRequestCreateInput
): Promise<CustomerAccountRequestDto> {
  const payload: Record<string, unknown> = {
    companyId: input.companyId,
    note: input.note ?? '',
  };
  if (input.accountLetter) payload.accountLetter = input.accountLetter;
  if (input.contactName) payload.contactName = input.contactName;
  if (input.contactEmail) payload.contactEmail = input.contactEmail;
  if (input.resubmittedFromRequestId) payload.resubmittedFromRequestId = input.resubmittedFromRequestId;
  return (await apiJson<{ request: CustomerAccountRequestDto }>('POST', '/api/sales/customer-requests', payload))
    .request;
}

export async function decideCustomerAccountRequest(
  requestId: string,
  input: { decision: 'approve' | 'reject'; note?: string },
  stepUpToken?: string
): Promise<CustomerRequestDecisionResult> {
  const payload: Record<string, unknown> = { decision: input.decision };
  if (input.note) payload.note = input.note;
  return apiJson<CustomerRequestDecisionResult>(
    'POST',
    `/api/admin/customer-requests/${encodeURIComponent(requestId)}/decision`,
    payload,
    stepUpOptions(stepUpToken)
  );
}

/* -------------------------------------------------------------------------- */
/* P10 · Customer governance (assignment, suspend, history, sales options)    */
/* -------------------------------------------------------------------------- */

export async function listCompanyOptionsForAdmin(): Promise<CustomerCompanyOptionDto[]> {
  return (await apiJson<{ companies: CustomerCompanyOptionDto[] }>('GET', '/api/admin/companies')).companies;
}

export async function listCompanyOptionsForSales(): Promise<CustomerCompanyOptionDto[]> {
  return (await apiJson<{ companies: CustomerCompanyOptionDto[] }>('GET', '/api/sales/customers')).companies;
}

export async function assignCompanySalesperson(
  companyId: string,
  input: { salesUserId: string; reason?: string }
): Promise<CustomerCompanyOptionDto> {
  const payload: Record<string, unknown> = { salesUserId: input.salesUserId };
  if (input.reason) payload.reason = input.reason;
  return (
    await apiJson<{ company: CustomerCompanyOptionDto }>(
      'PATCH',
      `/api/admin/companies/${encodeURIComponent(companyId)}/sales-assignment`,
      payload
    )
  ).company;
}

export async function listSalesAssignmentHistory(
  companyId: string
): Promise<SalesAssignmentHistoryDto[]> {
  return (
    await apiJson<{ history: SalesAssignmentHistoryDto[] }>(
      'GET',
      `/api/admin/companies/${encodeURIComponent(companyId)}/sales-assignment-history`
    )
  ).history;
}

export async function setCustomerCompanyStatus(
  companyId: string,
  input: {
    status: 'active' | 'suspended';
    reason?: string;
    confirmAffectedOrders?: boolean;
    impactToken?: string;
  }
): Promise<CustomerCompanyOptionDto> {
  const payload: Record<string, unknown> = { status: input.status };
  if (input.reason) payload.reason = input.reason;
  if (input.confirmAffectedOrders) payload.confirmAffectedOrders = true;
  if (input.impactToken) payload.impactToken = input.impactToken;
  return (
    await apiJson<{ company: CustomerCompanyOptionDto }>(
      'PATCH',
      `/api/admin/companies/${encodeURIComponent(companyId)}/status`,
      payload
    )
  ).company;
}

export async function listSalespersonOptions(): Promise<SalespersonOptionDto[]> {
  return (await apiJson<{ users: SalespersonOptionDto[] }>('GET', '/api/admin/sales-users')).users;
}

/* -------------------------------------------------------------------------- */
/* P11 · Order logical delete / archive                                       */
/* -------------------------------------------------------------------------- */

export async function listOrdersForDeletion(
  scope: 'admin' | 'sales',
  options: { includeDeleted?: boolean } = {}
): Promise<OrderListRowDto[]> {
  const path =
    scope === 'admin'
      ? withQuery('/api/admin/orders', { includeDeleted: options.includeDeleted ? true : undefined })
      : '/api/sales/orders';
  return (await apiJson<{ orders: OrderListRowDto[] }>('GET', path)).orders;
}

export async function createOrderDeleteRequest(
  orderId: string,
  input: { kind?: 'DELETE' | 'ARCHIVE'; reason: string }
): Promise<OrderDeleteRequestCreateResult> {
  const payload: Record<string, unknown> = { reason: input.reason };
  if (input.kind) payload.kind = input.kind;
  return apiJson<OrderDeleteRequestCreateResult>(
    'POST',
    `/api/sales/orders/${encodeURIComponent(orderId)}/delete-requests`,
    payload
  );
}

export async function listSalesOrderDeleteRequests(
  status?: string
): Promise<OrderDeleteRequestDto[]> {
  const path = withQuery('/api/sales/order-delete-requests', {
    status: status && status !== 'ALL' ? status : undefined,
  });
  return (await apiJson<{ requests: OrderDeleteRequestDto[] }>('GET', path)).requests;
}

export async function listAdminOrderDeleteRequests(
  status?: string
): Promise<OrderDeleteRequestDto[]> {
  const path = withQuery('/api/admin/order-delete-requests', {
    status: status && status !== 'ALL' ? status : undefined,
  });
  return (await apiJson<{ requests: OrderDeleteRequestDto[] }>('GET', path)).requests;
}

export async function decideOrderDeleteRequest(
  requestId: string,
  input: { decision: 'approve' | 'reject'; note?: string },
  stepUpToken?: string
): Promise<OrderDeleteDecisionResult> {
  const payload: Record<string, unknown> = { decision: input.decision };
  if (input.note) payload.note = input.note;
  return apiJson<OrderDeleteDecisionResult>(
    'POST',
    `/api/admin/order-delete-requests/${encodeURIComponent(requestId)}/decision`,
    payload,
    stepUpOptions(stepUpToken)
  );
}

export async function adminDirectOrderDelete(
  orderId: string,
  input: { kind: 'DELETE' | 'ARCHIVE'; reason: string },
  stepUpToken?: string
): Promise<AdminDirectDeleteResult> {
  return apiJson<AdminDirectDeleteResult>(
    'POST',
    `/api/admin/orders/${encodeURIComponent(orderId)}/delete`,
    { kind: input.kind, reason: input.reason },
    stepUpOptions(stepUpToken)
  );
}

/* -------------------------------------------------------------------------- */
/* P16 · Internal notifications                                               */
/* -------------------------------------------------------------------------- */

export interface NotificationListQuery {
  category?: string;
  unread?: boolean;
  limit?: number;
  cursor?: string | null;
  locale?: 'en' | 'zh';
}

function notificationLocale(locale: 'en' | 'zh' | undefined): 'en' | 'zh-CN' | undefined {
  if (locale === 'zh') return 'zh-CN';
  return locale;
}

export async function listNotifications(query: NotificationListQuery = {}): Promise<NotificationListResponse> {
  const path = withQuery('/api/notifications', {
    category: query.category,
    unread: query.unread ? 1 : undefined,
    limit: query.limit,
    cursor: query.cursor ?? undefined,
    locale: notificationLocale(query.locale),
  });
  return apiJson<NotificationListResponse>('GET', path);
}

export async function getNotificationUnreadCount(): Promise<NotificationUnreadCountResponse> {
  return apiJson<NotificationUnreadCountResponse>('GET', '/api/notifications/unread-count');
}

export async function listNotificationCategories(): Promise<NotificationCategoryDto[]> {
  return (await apiJson<{ categories: NotificationCategoryDto[] }>('GET', '/api/notifications/categories'))
    .categories;
}

export async function getNotificationDetail(
  notificationId: string,
  locale?: 'en' | 'zh'
): Promise<NotificationDetailResponse> {
  const path = withQuery(`/api/notifications/${encodeURIComponent(notificationId)}`, {
    locale: notificationLocale(locale),
  });
  return apiJson<NotificationDetailResponse>('GET', path);
}

export async function markNotificationRead(notificationId: string): Promise<NotificationReadResponse> {
  return apiJson<NotificationReadResponse>(
    'POST',
    `/api/notifications/${encodeURIComponent(notificationId)}/read`,
    {}
  );
}

export async function markAllNotificationsRead(category?: string): Promise<NotificationReadAllResponse> {
  return apiJson<NotificationReadAllResponse>(
    'POST',
    '/api/notifications/read-all',
    category ? { category } : {}
  );
}

export async function getNotificationPreferences(): Promise<NotificationPreferencesResponse> {
  return apiJson<NotificationPreferencesResponse>('GET', '/api/notifications/preferences');
}

export async function updateNotificationPreferences(
  preferences: Array<{ category: string; inAppEnabled?: boolean; emailEnabled?: boolean; webhookEnabled?: boolean }>
): Promise<NotificationPreferencesResponse> {
  return apiJson<NotificationPreferencesResponse>('PUT', '/api/notifications/preferences', { preferences });
}

/* -------------------------------------------------------------------------- */
/* P16 · Customer notifications (public company events, four-language titles) */
/* -------------------------------------------------------------------------- */

export async function listCustomerNotifications(
  query: { limit?: number; cursor?: string | null; unread?: boolean; category?: string } = {}
): Promise<NotificationListResponse> {
  const path = withQuery('/api/customer/notifications', {
    category: query.category,
    unread: query.unread ? 1 : undefined,
    limit: query.limit,
    cursor: query.cursor ?? undefined,
  });
  return apiJson<NotificationListResponse>('GET', path);
}

export async function getCustomerUnreadCount(): Promise<NotificationUnreadCountResponse> {
  return apiJson<NotificationUnreadCountResponse>('GET', '/api/customer/notifications/unread-count');
}

export async function getCustomerNotificationDetail(notificationId: string): Promise<NotificationDetailResponse> {
  return apiJson<NotificationDetailResponse>(
    'GET',
    `/api/customer/notifications/${encodeURIComponent(notificationId)}`
  );
}

export async function markCustomerNotificationRead(notificationId: string): Promise<NotificationReadResponse> {
  return apiJson<NotificationReadResponse>(
    'POST',
    `/api/customer/notifications/${encodeURIComponent(notificationId)}/read`,
    {}
  );
}

export async function markAllCustomerNotificationsRead(): Promise<NotificationReadAllResponse> {
  return apiJson<NotificationReadAllResponse>('POST', '/api/customer/notifications/read-all', {});
}

/* -------------------------------------------------------------------------- */
/* P16 · Workbench / to-dos                                                   */
/* -------------------------------------------------------------------------- */

export interface WorkbenchQuery {
  kind?: string;
  limit?: number;
}

export async function getSalesWorkbench(query: WorkbenchQuery = {}): Promise<WorkbenchResponse> {
  const path = withQuery('/api/sales/workbench', { kind: query.kind, limit: query.limit });
  return apiJson<WorkbenchResponse>('GET', path);
}

export async function getAdminWorkbench(query: WorkbenchQuery = {}): Promise<WorkbenchResponse> {
  const path = withQuery('/api/admin/workbench', { kind: query.kind, limit: query.limit });
  return apiJson<WorkbenchResponse>('GET', path);
}

/* -------------------------------------------------------------------------- */
/* Security centre · existing audit log endpoint                              */
/* -------------------------------------------------------------------------- */

export async function listAuditLogRows(limit = 50, offset = 0): Promise<AuditLogRowDto[]> {
  return (await apiJson<{ logs: AuditLogRowDto[] }>('GET', withQuery('/api/admin/audit-logs', { limit, offset })))
    .logs;
}
