/**
 * DTOs for the P09–P11 / P16 ops surfaces (security centre, team & RBAC,
 * customer account requests / governance, order logical delete, notifications
 * and workbench). Paths and shapes follow backend-ops / backend-intel's final
 * contracts; optional aliases are accepted where the backend returns either
 * the canonical or the architecture-spec field name.
 */

/* -------------------------------------------------------------------------- */
/* P10 · Employees & RBAC                                                     */
/* -------------------------------------------------------------------------- */

export type InternalRoleId = 'admin' | 'business_admin' | 'sales' | 'auditor' | 'sales_writer' | string;

export interface RbacRoleDto {
  id: string;
  name: string;
  permissions: string[];
}

export interface RbacPermissionDto {
  id: string;
  description: string;
}

export interface RbacCatalogDto {
  roles: RbacRoleDto[];
  permissions: RbacPermissionDto[];
}

export interface AdminEmployeeDto {
  id: string;
  name: string;
  email: string;
  roles: string[];
  status: 'active' | 'suspended';
  mfaEnrolled: boolean;
  mustChangePassword: boolean;
  lastLoginAt?: string | null;
  createdAt?: string | null;
  statusReason?: string | null;
  /** Effective permissions (role permissions ∪ direct grants), when returned. */
  permissions?: string[];
  /** Direct (non-role) permission grants, when returned. */
  directPermissions?: string[];
}

export interface EmployeeMutationResult {
  user: AdminEmployeeDto;
  temporaryPassword?: string;
}

export interface EmployeeCreateInput {
  name: string;
  email: string;
  role: string;
  reason?: string;
}

export interface EmployeeUpdateInput {
  name?: string;
  email?: string;
  reason?: string;
}

export interface RbacChangeInput {
  roleId?: string;
  permissionId?: string;
  action: 'grant' | 'revoke';
  reason?: string;
}

export interface RbacChangeResult {
  user?: AdminEmployeeDto;
  role?: RbacRoleDto;
  changed: boolean;
}

export interface AdminUserSecurityDto {
  user?: {
    id: string;
    name?: string;
    email?: string;
    status?: string;
    roles?: string[];
    mfaRequired?: boolean;
    lastLoginAt?: string | null;
    createdAt?: string | null;
    [key: string]: unknown;
  };
  mfa?: {
    state?: 'not_enrolled' | 'pending' | 'active' | 'revoked' | string;
    enrolledAt?: string | null;
    lastUsedStep?: number | string | null;
    [key: string]: unknown;
  };
  recoveryCodes?: {
    remaining?: number;
    used?: number;
    revoked?: number;
    [key: string]: unknown;
  };
  sessions?: Array<{
    id: string;
    current?: boolean;
    createdAt?: string;
    lastSeenAt?: string | null;
    idleExpiresAt?: string | null;
    absoluteExpiresAt?: string | null;
    mfaVerified?: boolean;
    [key: string]: unknown;
  }>;
  [key: string]: unknown;
}

/* -------------------------------------------------------------------------- */
/* P10 · Customer account requests & company governance                      */
/* -------------------------------------------------------------------------- */

export type CustomerAccountRequestStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED';

export interface CustomerAccountRequestDto {
  id: string;
  companyId: string;
  accountLetter: string;
  contactName?: string | null;
  contactEmail?: string | null;
  note?: string | null;
  status: CustomerAccountRequestStatus;
  requestedByUserId?: string;
  requestedByLabel: string;
  requestedAt: string;
  resubmittedFromRequestId?: string | null;
  decidedByUserId?: string | null;
  decidedByLabel?: string | null;
  decidedAt?: string | null;
  decisionNote?: string | null;
  resultingCustomerUserId?: string | null;
  credentialIssuedAt?: string | null;
  createdAt?: string | null;
  /** Company projection fields, when the backend joins them. */
  companyCode?: string | null;
  customerCode?: string | null;
  companyShortName?: string | null;
  shortName?: string | null;
  companyName?: string | null;
}

export interface CustomerRequestDecisionResult {
  request: CustomerAccountRequestDto;
  account?: { id: string; username: string; accountLetter: string };
  temporaryPassword?: string;
}

export interface CustomerRequestCreateInput {
  companyId: string;
  accountLetter?: string;
  contactName?: string;
  contactEmail?: string;
  note?: string;
  resubmittedFromRequestId?: string;
}

export interface CustomerCompanyOptionDto {
  id: string;
  customerCode?: string | null;
  shortName?: string | null;
  status?: 'active' | 'suspended' | string;
  assignedSalesUserId?: string | null;
  countryAlpha3?: string | null;
  internalNickname?: string | null;
  /** Alias used by some projections. */
  companyCode?: string | null;
}

export interface SalesAssignmentHistoryDto {
  id: string;
  previousSalesUserId?: string | null;
  newSalesUserId?: string | null;
  previousSalesUserName?: string | null;
  newSalesUserName?: string | null;
  changedByUserId?: string | null;
  changedByLabel: string;
  reason?: string | null;
  createdAt: string;
}

export interface SalespersonOptionDto {
  id: string;
  name: string;
  email: string;
}

/* -------------------------------------------------------------------------- */
/* P11 · Order logical delete / archive                                       */
/* -------------------------------------------------------------------------- */

export type OrderDeleteRequestKind = 'DELETE' | 'ARCHIVE';
export type OrderDeleteRequestStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED' | 'EXECUTED';

export interface OrderDeleteRequestDto {
  id: string;
  orderId: string;
  companyId?: string | null;
  requestKind: OrderDeleteRequestKind;
  reason: string;
  orderStatusSnapshot: string;
  status: OrderDeleteRequestStatus;
  requestedByUserId?: string;
  requestedByLabel: string;
  requestedAt: string;
  decidedByUserId?: string | null;
  decidedByLabel?: string | null;
  decidedAt?: string | null;
  decisionNote?: string | null;
  executedByUserId?: string | null;
  executedByLabel?: string | null;
  executedAt?: string | null;
  privilegedDirect?: boolean;
  /** Optional joined projections. */
  orderNo?: string | null;
  customerCode?: string | null;
  companyShortName?: string | null;
  customerName?: string | null;
  orderTotalCents?: number | null;
  [key: string]: unknown;
}

export interface OrderDeleteEligibility {
  kind?: OrderDeleteRequestKind;
  canDelete?: boolean;
  canArchive?: boolean;
  blockers?: string[];
  [key: string]: unknown;
}

export interface OrderDeleteRequestCreateResult {
  request: OrderDeleteRequestDto;
  eligibility?: OrderDeleteEligibility;
}

export interface OrderDeleteDecisionResult {
  request: OrderDeleteRequestDto;
}

export interface AdminDirectDeleteResult {
  request: OrderDeleteRequestDto;
  order?: Record<string, unknown>;
}

/** Order row enriched with P11 logical-delete/archive flags. */
export interface OrderListRowDto {
  id: string;
  orderNo: string;
  status: string;
  company?: { id?: string; customerCode?: string; shortName?: string };
  customerCode?: string;
  companyShortName?: string;
  customerName?: string;
  finalTotalCents?: number | null;
  submittedAt?: string | null;
  softDeletedAt?: string | null;
  softDeleteReason?: string | null;
  archivedAt?: string | null;
  archiveReason?: string | null;
  deleteRequestId?: string | null;
  assignedSalesUserId?: string | null;
  [key: string]: unknown;
}

/* -------------------------------------------------------------------------- */
/* P16 · Notifications & workbench                                            */
/* -------------------------------------------------------------------------- */

export type NotificationCategoryId = 'order' | 'finance' | 'approval' | 'inventory' | 'security' | 'system' | string;

export interface NotificationItemDto {
  id: string;
  category: NotificationCategoryId;
  eventType: string;
  title: string;
  body: string;
  deepLink: string | null;
  orderId: string | null;
  mandatory?: boolean;
  createdAt: string;
  readAt: string | null;
  isRead: boolean;
}

export interface NotificationListResponse {
  items: NotificationItemDto[];
  unreadCount: number;
  categoryUnreadCounts?: Record<string, number>;
  total: number;
  hasMore: boolean;
  nextCursor: string | null;
  generatedAt?: string;
}

export interface NotificationCategoryDto {
  id: string;
  labelEn: string;
  labelZh: string;
  sortOrder: number;
  unreadCount: number;
}

export interface NotificationUnreadCountResponse {
  unreadCount: number;
  categoryUnreadCounts?: Record<string, number>;
  generatedAt?: string;
}

export interface NotificationDetailResponse {
  notification: NotificationItemDto;
  unreadCount?: number;
}

export interface NotificationReadResponse {
  notification: NotificationItemDto;
  unreadCount: number;
  alreadyRead?: boolean;
}

export interface NotificationReadAllResponse {
  markedCount: number;
  unreadCount: number;
}

export interface NotificationPreferenceDto {
  category: string;
  inAppEnabled: boolean;
  emailEnabled: boolean;
  webhookEnabled: boolean;
  locked: boolean;
  hasMandatoryEvents: boolean;
}

export interface NotificationPreferencesResponse {
  preferences: NotificationPreferenceDto[];
  mandatoryEvents: string[];
  note?: string;
}

export type WorkbenchKind =
  | 'pending_confirmation'
  | 'price_approval'
  | 'pending_payment'
  | 'reservation_expiring'
  | 'reservation_overdue'
  | 'pending_dispatch'
  | 'dispatch_overdue'
  | 'customer_followup'
  | 'order_delete_approval'
  | 'customer_account_approval'
  | 'inventory_correction_approval'
  | string;

export interface WorkbenchCounts {
  total: number;
  [kind: string]: number;
}

export interface WorkbenchItemDto {
  id: string;
  kind: WorkbenchKind;
  title: string;
  titleZh?: string;
  orderId: string | null;
  orderNo: string | null;
  customerName?: string | null;
  dueAt: string | null;
  urgency: 'overdue' | 'due_soon' | 'normal';
  link: string | null;
}

export interface WorkbenchResponse {
  scope: 'self' | 'all' | string;
  generatedAt?: string;
  counts: WorkbenchCounts;
  items: WorkbenchItemDto[];
  hasMore?: boolean;
}

/* -------------------------------------------------------------------------- */
/* Security centre · audit log projection                                     */
/* -------------------------------------------------------------------------- */

export interface AuditLogRowDto {
  id: string;
  actorType?: string;
  actor_type?: string;
  actorId?: string | null;
  actor_id?: string | null;
  actorLabel?: string;
  actor_label?: string;
  actorRole?: string | null;
  actor_role?: string | null;
  action: string;
  targetType?: string | null;
  target_type?: string | null;
  targetId?: string | null;
  target_id?: string | null;
  details?: Record<string, unknown> | null;
  reason?: string | null;
  privileged?: boolean;
  source?: string | null;
  createdAt?: string;
  created_at?: string;
  beforeData?: Record<string, unknown> | null;
  before_data?: Record<string, unknown> | null;
  afterData?: Record<string, unknown> | null;
  after_data?: Record<string, unknown> | null;
}
