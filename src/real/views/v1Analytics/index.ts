/**
 * P30–P32 analytics, targets/performance, CRM follow-ups and quick order.
 * P35/P36 audit & operations lives in `src/real/views/v1Ops/AuditOpsView.tsx`.
 *
 * Mounting (Lead): tabs `analytics`, `performance`, `followups`, `quick-order`
 * (customer and internal); all views accept `user` + `onNavigate(link)`.
 */
export { AnalyticsDashboardView, type AnalyticsDashboardViewProps } from './AnalyticsDashboardView';
export { PerformanceTargetsView, type PerformanceTargetsViewProps } from './PerformanceTargetsView';
export { FollowUpsView, type FollowUpsViewProps } from './FollowUpsView';
export { QuickOrderView, type QuickOrderViewProps } from './QuickOrderView';
export { ExportBar, ExportJobsPanel, type ExportBarProps, type ExportJobsPanelProps } from './ExportBar';
export { PaginationBar, type PaginationBarProps } from './PaginationBar';
