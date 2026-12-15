/**
 * P12–P15 pricing views & exports for the Lead to mount.
 *
 * Recommended RealWorkspace integration (replacing the read-only `tiers` tab
 * when the user holds pricing permissions; keep `TierPreviewView` as read-only
 * preview for users without them):
 *
 *   <PricingWorkbenchView
 *     canBaseWrite={can('pricing.base.write')}
 *     canFloorWrite={can('pricing.floor.write')}
 *     canTierManage={can('pricing.tier.manage')}
 *     canPromotionsManage={can('promotions.manage')}
 *     canExceptionApprove={can('pricing.exception.approve')}
 *     canRead={canAny('catalog.read', 'catalog.manage')}
 *   />
 *
 * The workbench must be rendered inside the workspace `StepUpProvider`
 * (`components/v1Ops`) so floor-price and floor-exception writes can obtain
 * one-time `X-Step-Up-Token` values.
 */
export {
  PricingWorkbenchView,
  type PricingTabKey,
  type PricingWorkbenchViewProps,
} from './PricingWorkbenchView';
export { BasePricesView, type BasePricesViewProps } from './BasePricesView';
export { TiersView, type TiersViewProps } from './TiersView';
export { PromotionsView, type PromotionsViewProps } from './PromotionsView';
export { FloorExceptionsView, type FloorExceptionsViewProps } from './FloorExceptionsView';
export {
  PolicyHistoryDialog,
  bpToPercent,
  formatUtc,
  isoToUtcInput,
  parseUsdToCents,
  percentToBp,
  usd,
  utcInputToIso,
  type PolicyHistoryDialogProps,
} from './shared';
