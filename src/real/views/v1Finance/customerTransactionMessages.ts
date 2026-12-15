/**
 * Compatibility adapter for the customer-facing finance / fulfilment /
 * after-sales panels (P23, P27, P28 public views).
 *
 * The four-language copy was merged into the shared customer dictionary in
 * `src/i18n/customerMessages.ts` (ui-ux, task-18 follow-up). No translations
 * live in this file anymore: it keeps the existing `customerTx` /
 * `customerTxEnum` / `listCustomerTransactionKeys` / `TRANSACTION_MESSAGES`
 * exports so panel and index imports do not need to change.
 *
 * New customer copy must be added to `src/i18n/customerMessages.ts` (and the
 * i18n guard tests); new code should import `customerMessage` /
 * `customerEnumLabel` from `../../../i18n/customerMessages` directly. Once the
 * panels migrate their imports, this module can be deleted.
 *
 * Nothing here may mention internal approval, bank references, vouchers,
 * warehouses, risk freezes or liability findings.
 */
import {
  customerEnumLabel,
  customerMessage,
  customerMessageEntry,
  type CustomerEnumKind,
  type CustomerLocale,
} from '../../../i18n/customerMessages';

type Entry = Partial<Record<CustomerLocale, string>>;

/** Keys formerly owned by this module; all of them now live in customerMessages. */
const TRANSACTION_KEYS = [
  "Payment & refunds",
  "Fulfilment & delivery",
  "After-sales service",
  "Order documents",
  "Order progress",
  "Refresh",
  "Retry",
  "Download",
  "Close",
  "Cancel",
  "Loading…",
  "Amount due",
  "Paid",
  "Paid to date",
  "Refunded",
  "Outstanding",
  "Overpayment recorded",
  "Payment records",
  "Refund records",
  "No payment records yet.",
  "No refund records yet.",
  "Payment records appear here after our finance team confirms the receipt of funds.",
  "Amounts are shown in USD. This view only shows payments and refunds for this order.",
  "Payment status: awaiting payment",
  "Payment status: partially paid",
  "Payment status: paid",
  "Payment status: paid in full",
  "Payment status: overpayment recorded",
  "Payment status: refunded",
  "Payment status: processing",
  "Payment status: updated",
  "Payment received",
  "Payment adjusted",
  "Applied to this order",
  "Recorded as overpayment",
  "Goods refund",
  "Overpayment refund",
  "Refund completed",
  "Payment details could not be loaded.",
  "Delivery progress",
  "No delivery updates yet.",
  "Tracking information",
  "No tracking information has been registered yet.",
  "Transport mode",
  "Carrier",
  "Forwarder",
  "Tracking number",
  "Estimated arrival",
  "Delivery status",
  "Track shipment",
  "Logistics status: pending",
  "Logistics status: in transit",
  "Logistics status: delivered",
  "Logistics status: exception",
  "Logistics status: updated",
  "Transport: express",
  "Transport: air",
  "Transport: sea",
  "Transport: customer pickup",
  "Transport: other",
  "Confirm receipt",
  "Confirm you have received the goods?",
  "This confirms that your company has received the full order. It cannot be undone.",
  "Yes, confirm receipt",
  "Receipt confirmed. Thank you.",
  "Receipt can be confirmed once the order has been shipped.",
  "Delivery completed",
  "Order documents are available to download once published.",
  "No documents are available yet.",
  "Proforma invoice",
  "Commercial invoice",
  "Packing list",
  "Version {version}",
  "Download {doc}",
  "Progress: order submitted",
  "Progress: order confirmed",
  "Progress: payment received",
  "Progress: preparing shipment",
  "Progress: shipped",
  "Progress: delivered",
  "Progress: completed",
  "Progress: cancelled",
  "Progress: updated",
  "Timeline could not be loaded.",
  "Report an after-sales issue",
  "After-sales requests",
  "No after-sales requests yet.",
  "Describe the issue",
  "Issue type",
  "Affected item",
  "Affected quantity",
  "Submit request",
  "Submitting…",
  "Your request has been submitted. Our team will review it and follow up.",
  "Please describe the issue and add at least one affected item.",
  "After-sales requests are reviewed by our team. Returned goods must be received and replacements shipped before a request is completed; any refund follows the separate refund process.",
  "After-sales status: submitted",
  "After-sales status: under review",
  "After-sales status: processing",
  "After-sales status: completed",
  "After-sales status: closed",
  "After-sales status: cancelled",
  "After-sales status: updated",
  "Issue: exchange",
  "Issue: return",
  "Issue: short-shipment reship",
  "Issue: wrong item",
  "Issue: damaged",
  "Issue: other",
  "Reported quantity",
  "Handled quantity",
  "Submitted on",
  "After-sales details could not be loaded.",
] as const;

/** Backwards-compatible read-only view of the merged entries (zh-CN/es/fr). */
export const TRANSACTION_MESSAGES: Record<string, Entry> = Object.fromEntries(
  TRANSACTION_KEYS.map(key => [
    key,
    {
      'zh-CN': customerMessageEntry(key, 'zh-CN') ?? '',
      es: customerMessageEntry(key, 'es') ?? '',
      fr: customerMessageEntry(key, 'fr') ?? '',
    },
  ])
);

export function listCustomerTransactionKeys(): string[] {
  return [...TRANSACTION_KEYS];
}

/**
 * Four-language lookup for customer panels. All copy now resolves through the
 * shared `customerMessages` dictionary; unknown keys fall back to the English
 * source text (never a raw resource key) and `{name}` placeholders are filled
 * from controlled params.
 */
export function customerTx(
  locale: CustomerLocale,
  english: string,
  values?: Record<string, string | number>
): string {
  return customerMessage(locale, english, values ?? {});
}

export type CustomerTxEnumKind = Extract<
  CustomerEnumKind,
  | 'paymentStatus'
  | 'paymentRecord'
  | 'refundKind'
  | 'logistics'
  | 'transport'
  | 'timelineNode'
  | 'afterSales'
  | 'issueType'
  | 'docType'
>;

/** Localize a customer-visible enum; unknown values use the translated fallback key, never the raw code. */
export function customerTxEnum(
  locale: CustomerLocale,
  kind: CustomerTxEnumKind,
  value: string | null | undefined,
  fallbackKey: string
): string {
  return customerEnumLabel(locale, kind, value, fallbackKey);
}
