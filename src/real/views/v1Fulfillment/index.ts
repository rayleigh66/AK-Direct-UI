/**
 * P24–P29 fulfilment / after-sales views + order-drawer panels (task-18).
 *
 * Mounting snippet for Lead (RealWorkspace):
 *   import { FulfillmentWorkbenchView, FULFILLMENT_VIEW_PERMISSIONS,
 *            AfterSalesView, AFTER_SALES_VIEW_PERMISSIONS } from './views/v1Fulfillment';
 *
 *   // top-level `fulfillment` tab
 *   {activeTab === 'fulfillment' && (
 *     <FulfillmentWorkbenchView can={can} scope={can('sales.read_all') ? 'admin' : 'sales'} />
 *   )}
 *   // top-level `after-sales` tab
 *   {activeTab === 'after-sales' && (
 *     <AfterSalesView can={can} scope={can('sales.read_all') ? 'admin' : 'sales'} />
 *   )}
 *
 * P24–P29 long-tail (task-34) additions are embedded automatically:
 *   - DocumentsOrderPanel: PDF/HTML downloads (`?format=pdf|html`), customs
 *     print, draft editing (note/terms/buyerReference/consignee), MIME/bytes.
 *   - FulfillmentOrderPanel: dispatch anomalies/losses + overdue scan card.
 *   - AfterSalesView: after-sales overdue scan + overdue badges.
 *   - CustomerDocumentsList: published PDF/HTML download (four-language,
 *     reuses shared dictionary keys + universal format tokens).
 *
 * OrderDrawer slots (scope 'admin' | 'sales' | 'customer'):
 *   <FulfillmentOrderPanel orderId={id} scope={drawerScope} can={can} onChanged={refresh} />
 *   <DocumentsOrderPanel orderId={id} scope={drawerScope} can={can} onChanged={refresh} />
 *   <AfterSalesOrderPanel orderId={id} scope={drawerScope} can={can} onChanged={refresh} />
 *   <OrderActivityPanel orderId={id} scope={drawerScope} can={can} />
 *
 * Customer standalone pages can embed:
 *   <CustomerOrderFulfillmentPanel orderId={id} />
 *   <CustomerAfterSalesPanel orderId={id} />
 *   <CustomerDocumentsList orderId={id} />
 */
export {
  FulfillmentWorkbenchView,
  FULFILLMENT_VIEW_PERMISSIONS,
  FULFILLMENT_TAB_PERMISSIONS,
  fulfillmentVisibleTabs,
  type FulfillmentWorkbenchViewProps,
} from './FulfillmentWorkbenchView';
export { FulfillmentOrderPanel, DispatchDialog, LogisticsDialog, DeliveryConfirmDialog, type FulfillmentOrderPanelProps } from './FulfillmentOrderPanel';
export { DocumentsOrderPanel, CustomerDocumentsList, type DocumentsOrderPanelProps } from './DocumentsOrderPanel';
export { AfterSalesView, AFTER_SALES_VIEW_PERMISSIONS, type AfterSalesViewProps } from './AfterSalesView';
export { AfterSalesOrderPanel, CustomerAfterSalesPanel, type AfterSalesOrderPanelProps } from './AfterSalesOrderPanel';
export { OrderActivityPanel, type OrderActivityPanelProps } from './OrderActivityPanel';
export { CustomerOrderFulfillmentPanel, CustomerTimeline, CustomerLogisticsCard } from './CustomerOrderFulfillmentPanel';
export { PackingEditor, type PackingEditorProps } from './PackingEditor';
export { CorrectionsPanel, type CorrectionsPanelProps } from './CorrectionsPanel';
export { FulfillmentAnomaliesSection, type FulfillmentAnomaliesSectionProps } from './FulfillmentAnomaliesSection';
export { ShipmentOverdueScanCard, AfterSalesOverdueScanCard, type ShipmentOverdueScanCardProps, type AfterSalesOverdueScanCardProps } from './OverdueScanCards';
