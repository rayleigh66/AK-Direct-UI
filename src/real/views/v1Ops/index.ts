/**
 * P09–P11/P16 ops views. Mounted by Lead in RealWorkspace under the tab keys:
 * `security`, `team`, `customer-requests`, `workbench`, `notifications`,
 * `order-deletion` (see the handoff notes for props/permission mapping).
 */
export { SecurityCenterView, type SecurityCenterViewProps, type SecurityTab } from './SecurityCenterView';
export { AccountSecurityPanel, type AccountSecurityPanelProps } from './AccountSecurityPanel';
export { TeamView, type TeamViewProps } from './TeamView';
export { CustomerRequestsView, type CustomerRequestsViewProps } from './CustomerRequestsView';
export {
  OrderDeletionView,
  OrderDeletePanel,
  type OrderDeletionViewProps,
  type OrderDeletePanelProps,
} from './OrderDeletionView';
export { NotificationsView, type NotificationsViewProps } from './NotificationsView';
export { WorkbenchView, type WorkbenchViewProps } from './WorkbenchView';
export {
  CustomerNotificationsView,
  CustomerNotificationBell,
  type CustomerNotificationsViewProps,
  type CustomerNotificationBellProps,
} from './CustomerNotifications';
export { useMyMfaState } from './useMyMfa';
export { AuditOpsView, type AuditOpsViewProps, type AuditOpsTabKey } from './AuditOpsView';

export { CustomerTierProgressPanel, type CustomerTierProgressPanelProps } from './CustomerTierProgressPanel';
export {
  CustomerPriceInline,
  CustomerPriceBreakdown,
  customerPriceBadgeKey,
  customerPriceSourceLabel,
} from './CustomerPriceDisplay';
export {
  normalizeCustomerSkuPricing,
  normalizeCartPricing,
  normalizeCartItemPricing,
  normalizeCustomerTier,
  extractPreviewTier,
  loadCustomerTier,
  customerCartPriceNote,
  type CustomerPriceView,
  type CustomerTierView,
  type CustomerTierLoadResult,
} from './customerPricing';
