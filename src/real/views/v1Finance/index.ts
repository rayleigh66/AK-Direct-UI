/**
 * P18–P23 finance views + order-drawer panels (task-18).
 *
 * Mounting snippet for Lead (RealWorkspace):
 *   import { FinanceWorkbenchView, FINANCE_VIEW_PERMISSIONS, FinanceOrderPanel,
 *            FulfillmentOrderPanel, DocumentsOrderPanel, AfterSalesOrderPanel,
 *            OrderActivityPanel } from './views/v1Finance';
 *
 *   // top-level `finance` tab (visible when any FINANCE_VIEW_PERMISSIONS held)
 *   {activeTab === 'finance' && (
 *     <FinanceWorkbenchView
 *       can={can}
 *       scope={can('sales.read_all') ? 'admin' : 'sales'}
 *     />
 *   )}
 *
 *   // OrderDrawer slots (scope 'admin' | 'sales' | 'customer'):
 *   <FinanceOrderPanel orderId={id} scope={drawerScope} can={can} onChanged={refresh} />
 *   <FulfillmentOrderPanel orderId={id} scope={drawerScope} can={can} onChanged={refresh} />
 *   <DocumentsOrderPanel orderId={id} scope={drawerScope} can={can} onChanged={refresh} />
 *   <AfterSalesOrderPanel orderId={id} scope={drawerScope} can={can} onChanged={refresh} />
 *   <OrderActivityPanel orderId={id} scope={drawerScope} can={can} />
 *
 * `StepUpProvider` (from components/v1Ops/StepUpProvider) must be mounted at
 * the workspace root for refund/reversal approval and execution.
 */
export {
  FinanceWorkbenchView,
  FINANCE_VIEW_PERMISSIONS,
  FINANCE_TAB_PERMISSIONS,
  financeVisibleTabs,
  type FinanceWorkbenchViewProps,
} from './FinanceWorkbenchView';
export { FinanceOrderPanel, type OrderPanelProps } from './FinanceOrderPanel';
export { CustomerOrderFinancePanel } from './CustomerOrderFinancePanel';
export { SettleDialog, FeeRequestDialog, FeeDecisionDialog, RefundRequestDialog, RefundDecisionDialog, RefundExecuteDialog, ReversalRequestDialog, ReversalDecisionDialog, ReversalExecuteDialog, ReviewCreateDialog, AnomalyCreateDialog, AnomalyResolveDialog, FreezeReleaseDialog, ReceiptRecordDialog } from './financeActions';
export {
  customerTx,
  customerTxEnum,
  listCustomerTransactionKeys,
  TRANSACTION_MESSAGES,
} from './customerTransactionMessages';
