/**
 * Shared finance / fulfilment UI primitives (internal bilingual UI).
 *
 * These live under `v1Finance/` (task-18 write scope) and are reused by
 * `v1Fulfillment/` panels. They intentionally stay thin: money formatting,
 * status-label maps, error mapping, private voucher upload and a small summary
 * grid on top of the shared `components/v1Ops` primitives.
 */
import React, { useId, useRef, useState } from 'react';
import { CheckCircle2, Download, Paperclip, RefreshCw, ShieldAlert, Upload, X } from 'lucide-react';
import { useInternalLanguage } from '../../internalLanguage';
import { StatusBadge, type StatusTone } from '../../components/v1Ops/StatusBadge';
import { InlineAlert } from '../../components/v1Ops/states';
import { errorCode, errorStatus, opsErrorMessage } from '../../components/v1Ops/errors';
import { formatEnglishDate, formatEnglishDateTime } from '../../../utils/dateDisplay';
import type { AttachmentRefDto } from '../../typesV1Finance';

export type Translate = (en: string, zh?: string) => string;

/* -------------------------------------------------------------------------- */
/* Money / dates                                                              */
/* -------------------------------------------------------------------------- */

/** Format integer USD cents as `$1,234.56` (negative values keep a leading `-`). */
export function usd(cents: number | null | undefined): string {
  const value = typeof cents === 'number' && Number.isFinite(cents) ? cents : 0;
  const sign = value < 0 ? '-' : '';
  const formatted = (Math.abs(value) / 100).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return `${sign}$${formatted}`;
}

export function signedUsd(cents: number | null | undefined): string {
  const value = typeof cents === 'number' && Number.isFinite(cents) ? cents : 0;
  if (value === 0) return usd(0);
  return `${value > 0 ? '+' : ''}${usd(value)}`;
}

/** Parse a USD dollar string ("1,234.5") into integer cents; `null` when invalid. */
export function parseUsdToCents(raw: string): number | null {
  const cleaned = raw.replace(/[,$\s]/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) return null;
  const value = Math.round(Number(cleaned) * 100);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

/** Parse a non-negative USD amount (e.g. estimated loss 0.00) into integer cents. */
export function parseUsdCentsAllowZero(raw: string): number | null {
  const cleaned = raw.replace(/[,$\s]/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) return null;
  const value = Math.round(Number(cleaned) * 100);
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

export function centsToUsdInput(cents: number | null | undefined): string {
  if (typeof cents !== 'number' || !Number.isFinite(cents)) return '';
  return (cents / 100).toFixed(2);
}

export function fmtDate(value: string | null | undefined): string {
  if (!value) return '—';
  return formatEnglishDate(value) || '—';
}

export function fmtDateTime(value: string | null | undefined): string {
  if (!value) return '—';
  return formatEnglishDateTime(value) || '—';
}

/** `datetime-local` input value in local time from an ISO timestamp (for forms). */
export function toLocalDateTimeInput(iso?: string | null): string {
  const date = iso ? new Date(iso) : new Date();
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function localDateTimeToIso(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? new Date().toISOString() : date.toISOString();
}

export function todayInput(): string {
  return toLocalDateTimeInput().slice(0, 10);
}

/* -------------------------------------------------------------------------- */
/* Error mapping                                                              */
/* -------------------------------------------------------------------------- */

const FINANCE_ERRORS: Record<string, { en: string; zh: string }> = {
  invalid_request: { en: 'Some fields are invalid. Check the form and try again.', zh: '部分字段无效，请检查表单后重试。' },
  invalid_idempotency_key: { en: 'The request key is invalid. Reload and try again.', zh: '请求幂等键无效，请刷新后重试。' },
  invalid_amount: { en: 'Enter a valid USD amount greater than zero.', zh: '请输入大于 0 的有效美元金额。' },
  invalid_voucher: { en: 'The voucher file is missing or not supported (PDF, JPG, PNG, WebP up to 10 MB).', zh: '凭证缺失或格式不支持（PDF、JPG、PNG、WebP，最大 10 MB）。' },
  voucher_not_found: { en: 'The uploaded voucher could not be found. Upload it again.', zh: '未找到已上传的凭证，请重新上传。' },
  voucher_sha_mismatch: { en: 'The uploaded voucher does not match its checksum. Upload it again.', zh: '凭证校验值不一致，请重新上传。' },
  decision_note_required: { en: 'A reason/note is required for this decision.', zh: '此决定必须填写原因/备注。' },
  duplicate_bank_reference: { en: 'This bank reference was already recorded for this bank account. Each real transaction can only be recorded once.', zh: '该银行流水号在此银行账户下已登记，同一笔真实流水不可重复录入。' },
  duplicate_fee_reference: { en: 'A fee request with this bank reference already exists for the order.', zh: '该订单已存在相同银行流水号的手续费申请。' },
  fee_exceeds_outstanding: { en: 'The fee would exceed the order outstanding amount.', zh: '手续费金额将超过订单未结清金额。' },
  allocation_exceeds_outstanding: { en: 'The goods allocation exceeds the current outstanding amount. Reduce the goods amount or record the excess as overpayment.', zh: '货款分配超过当前未结清金额。请减少货款分配，或将超出部分列为超付。' },
  allocation_amount_mismatch: { en: 'Goods amount plus overpayment must equal the receipt amount.', zh: '货款金额与超付金额之和必须等于到账金额。' },
  not_fully_covered: { en: 'The order is not fully covered yet. Effective goods cash plus approved fees must equal the order total.', zh: '订单尚未足额覆盖：有效货款到账 + 已批手续费须等于订单应收。' },
  settlement_already_active: { en: 'This order already has an active settlement.', zh: '该订单已有生效中的结算。' },
  order_not_settleable: { en: 'This order cannot be settled in its current state.', zh: '当前订单状态不可核销。' },
  order_has_dispatch: { en: 'Goods have already been dispatched; the settlement cannot be changed.', zh: '订单已发生出库，无法再进行核销。' },
  goods_cash_required: { en: 'At least some goods cash must be received before settlement; fees alone cannot settle an order.', zh: '核销前必须至少收到部分货款；仅凭手续费不能结清订单。' },
  refund_exceeds_refundable: { en: 'The refund amount exceeds the refundable amount.', zh: '退款金额超过可退金额。' },
  refund_not_pending: { en: 'This refund request is no longer pending.', zh: '该退款申请已不在待审批状态。' },
  refund_not_approved: { en: 'Only an approved refund can be executed.', zh: '仅已批准的退款可以登记实退。' },
  refund_already_executed: { en: 'This refund was already executed.', zh: '该退款已登记实退，不能重复执行。' },
  refund_amount_mismatch: { en: 'The executed refund amount must equal the approved request amount.', zh: '实退金额必须与批准的退款申请金额一致。' },
  reversal_not_approved: { en: 'Only an approved reversal can be executed.', zh: '仅已批准的冲销可以执行。' },
  reversal_already_executed: { en: 'This reversal was already executed.', zh: '该冲销已执行，不能重复执行。' },
  reversal_already_open: { en: 'An open or approved reversal already exists for this target.', zh: '该目标已存在待处理或已批准的冲销申请。' },
  receipt_applied_to_settlement: { en: 'This receipt is applied to an active settlement. Reverse the settlement first.', zh: '该收款已应用于生效结算，请先冲销结算。' },
  target_not_reversible: { en: 'This target cannot be reversed in its current state.', zh: '该目标当前状态不可冲销。' },
  anomaly_not_open: { en: 'This anomaly is already closed.', zh: '该异常已关闭。' },
  anomaly_not_resolved: { en: 'Resolve the linked anomaly before releasing the freeze.', zh: '请先解决关联异常，再解除冻结。' },
  freeze_not_active: { en: 'This risk freeze is no longer active.', zh: '该风险冻结已不处于生效状态。' },
  self_approval_forbidden: { en: 'You cannot approve your own request. A different approver must decide it.', zh: '不能审批本人提交的申请，需由其他审批人处理。' },
  offline_purchase_already_decided: { en: 'This offline purchase was already decided.', zh: '该线下采购申请已审批。' },
  duplicate_offline_purchase_invoice: { en: 'This invoice number is already recorded for this customer.', zh: '该客户已存在相同发票号的线下采购。' },
  duplicate_voucher: { en: 'This voucher file was already used for another offline purchase.', zh: '该凭证文件已被其他线下采购使用。' },
  idempotency_conflict: { en: 'The same request key was reused with different data. Reload and retry.', zh: '同一幂等键被用于不同参数，请刷新后重试。' },
  step_up_required: { en: 'Re-authentication is required (or has expired). Please verify again.', zh: '需要再次认证（或认证已失效），请重新验证。' },
  invalid_export_column: { en: 'The selected export columns are not allowed for your scope.', zh: '所选导出列超出当前权限范围。' },
  invalid_export_format: { en: 'Only CSV and XLSX exports are supported.', zh: '仅支持 CSV 与 XLSX 导出。' },
  forbidden: { en: 'Your account does not have permission to perform this action.', zh: '当前账户没有执行该操作的权限。' },
  not_found: { en: 'The requested item is no longer available or is outside your scope.', zh: '请求的内容不存在或不在当前数据范围内。' },
  order_not_found: { en: 'The order was not found or is outside your data scope.', zh: '订单不存在或不在当前数据范围内。' },
  order_already_settled: { en: 'This order already has an active settlement; new receipts cannot be recorded against it.', zh: '该订单已有生效结算，不能再登记新的到账。' },
  currency_not_supported: { en: 'Only USD is supported for finance records.', zh: '财务记录仅支持美元（USD）。' },
  unsupported_voucher_type: { en: 'Unsupported voucher type. Upload a PDF, JPG, PNG or WebP file.', zh: '凭证类型不支持，请上传 PDF、JPG、PNG 或 WebP 文件。' },
  anomaly_already_open: { en: 'This order already has an open anomaly. Resolve it before opening another.', zh: '该订单已有待处理异常，请先处理后再登记新异常。' },
  export_expired: { en: 'This export has expired. Create a new export.', zh: '该导出已过期，请重新创建导出。' },
  export_scope_changed: { en: 'Your data scope changed, so this export is no longer downloadable. Create a new export.', zh: '你的数据范围已变化，该导出不可再下载；请重新创建导出。' },
  template_not_found: { en: 'The document template was not found.', zh: '未找到单据模板。' },
  invalid_template_version: { en: 'The template version was not found or is not published.', zh: '模板版本不存在或尚未发布。' },
  template_version_not_draft: { en: 'Only a DRAFT template version can be published.', zh: '仅草稿状态的模板版本可以发布。' },
  document_not_found: { en: 'The document was not found.', zh: '未找到该单据。' },
  order_not_documentable: { en: 'Deleted or archived orders cannot generate documents.', zh: '已删除或已归档订单不能生成单据。' },
  correction_not_pending: { en: 'This correction request was already decided.', zh: '该更正申请已审批，不能重复处理。' },
  correction_not_found: { en: 'The correction request was not found.', zh: '未找到该库存更正申请。' },
  evidence_not_found: { en: 'The evidence file was not found.', zh: '未找到证据文件。' },
  order_already_dispatched: { en: 'The order has already been dispatched.', zh: '订单已发生出库。' },
  after_sales_case_not_found: { en: 'The after-sales case was not found or is outside your scope.', zh: '售后单不存在或不在当前数据范围内。' },
  dispatch_not_found: { en: 'The dispatch record was not found.', zh: '未找到出库记录。' },
  reservation_not_found: { en: 'The reservation was not found.', zh: '未找到库存预留。' },
  reservation_line_not_found: { en: 'The reservation line was not found.', zh: '未找到预留行。' },
  warehouse_not_found: { en: 'The warehouse was not found or is inactive.', zh: '仓库不存在或已停用。' },
  // Fulfilment / after-sales / corrections
  order_not_dispatchable: { en: 'This order is not ready for dispatch.', zh: '该订单当前不可出库。' },
  order_not_settled: { en: 'The order must be fully settled before any goods can be dispatched.', zh: '订单必须整单结清后才可出库。' },
  order_risk_frozen: { en: 'The order is frozen for a finance/risk exception; dispatch is blocked.', zh: '订单因财务/风险异常被冻结，出库被阻止。' },
  order_not_ready_for_dispatch: { en: 'The order is not in a dispatchable fulfilment state.', zh: '订单当前履约状态不可出库。' },
  dispatch_exceeds_reservation: { en: 'The dispatch quantity exceeds the remaining reserved quantity.', zh: '本次出库数量超过预留行剩余可出库数量。' },
  dispatch_already_applied: { en: 'This dispatch was already applied. Retrying does not deduct stock again.', zh: '该出库已生效，重试不会重复扣减库存。' },
  reservation_not_fulfillment_locked: { en: 'The reservation is not locked for fulfilment yet.', zh: '预留尚未进入履约锁定状态。' },
  reservation_not_active: { en: 'The reservation is no longer active.', zh: '预留已失效。' },
  reservation_line_mismatch: { en: 'A dispatch line does not belong to this order/warehouse reservation.', zh: '出库行不属于该订单/仓库的预留。' },
  inventory_conflict: { en: 'Stock changed while you were working. Refresh and review the quantities.', zh: '库存数量已变化，请刷新后核对数量。' },
  inventory_not_found: { en: 'No inventory record exists for this SKU and warehouse.', zh: '该 SKU 与仓库不存在库存记录。' },
  reserved_insufficient: { en: 'Reserved stock is insufficient for this dispatch.', zh: '预留库存不足，无法完成本次出库。' },
  on_hand_insufficient: { en: 'On-hand stock is insufficient for this dispatch.', zh: '在手库存不足，无法完成本次出库。' },
  inventory_invariant_violation: { en: 'The stock change would break the on-hand/reserved invariant.', zh: '本次库存变更会破坏在手/预留约束。' },
  packing_locked: { en: 'Packing is locked (already packed, dispatched or used in an issued document).', zh: '装箱已锁定（已装箱、已出库或已用于正式单据）。' },
  missing_required_documents: { en: 'Required trade documents (PI/CI/PL) are missing or not published.', zh: '必需单据（PI/CI/PL）缺失或尚未发布。' },
  ci_amount_mismatch: { en: 'The CI amount does not match the approved order snapshot.', zh: 'CI 金额与已批准订单成交快照不一致。' },
  document_not_editable: { en: 'Issued documents cannot be edited. Create a new version instead.', zh: '已出具单据不可修改，请生成新版本。' },
  document_not_issued: { en: 'Only issued documents can be published, superseded or downloaded; draft documents are not available as issued files.', zh: '仅已出具的单据可以发布、替代或下载；草稿单据不可作为正式文件下载。' },
  document_field_not_editable: { en: 'Only note, terms, consignee and buyerReference can be edited on a draft. Prices, totals, customs facts and template content are immutable; issued documents need a new version.', zh: '草稿仅可修改备注、条款、收货人与买方参考号；价格、金额、报关数据与模板内容不可修改；已出具单据需生成新版本。' },
  invalid_consignee: { en: 'Consignee fields are invalid (allowed: name, address, contact, phone, email).', zh: '收货人信息无效（仅允许 name、address、contact、phone、email）。' },
  invalid_format: { en: 'The requested file format is not supported. Use PDF or HTML.', zh: '不支持的文件格式，请使用 PDF 或 HTML。' },
  invalid_template_body: { en: 'The template body is invalid: only controlled variables (e.g. {{orderNo}}) and {{#lines}}/{{#cartons}} blocks are allowed; no expressions, property paths or active HTML.', zh: '模板正文无效：仅允许受控变量（如 {{orderNo}}）及 {{#lines}}/{{#cartons}} 区块；不允许表达式、属性路径或可执行 HTML。' },
  invalid_template_variable: { en: 'The template uses an unknown variable. Check the supported variable list.', zh: '模板包含未知变量，请核对支持的变量清单。' },
  export_not_ready: { en: 'This export is not ready for download yet. Refresh and retry.', zh: '该导出尚不可下载，请刷新后重试。' },
  export_too_large: { en: 'The export is too large for synchronous generation. Narrow the filters and retry.', zh: '导出数据量过大，无法同步生成；请缩小筛选范围后重试。' },
  invalid_export_report_type: { en: 'The export report type is not supported.', zh: '不支持的导出报表类型。' },
  export_failed: { en: 'The original export job failed. Create a new export with a new request.', zh: '原导出任务失败，请重新创建导出。' },
  export_generation_failed: { en: 'The export file could not be generated. Retry with a new export.', zh: '导出文件生成失败，请重新创建导出。' },
  order_not_confirmed: { en: 'The order is not confirmed.', zh: '订单尚未确认。' },
  document_required: { en: 'This document is required for the order shipping method.', zh: '该单据为当前运输方式的必需单据。' },
  evidence_required: { en: 'Real signed delivery evidence is required to complete delivery.', zh: '内部完成签收必须上传真实签收证据。' },
  order_not_shipped: { en: 'The order has not been fully dispatched yet.', zh: '订单尚未全部出库。' },
  after_sales_case_closed: { en: 'This after-sales case is closed; it can no longer be changed.', zh: '该售后单已关闭，不可再修改。' },
  after_sales_quantity_exceeded: { en: 'The quantity exceeds the reported issue quantity.', zh: '数量超过登记的问题数量。' },
  after_sales_line_not_found: { en: 'The after-sales line could not be found.', zh: '未找到对应的售后行。' },
  correction_not_approved: { en: 'Only an approved correction can be executed.', zh: '仅已批准的更正可以执行。' },
  correction_already_executed: { en: 'This correction was already executed.', zh: '该更正已执行，不能重复执行。' },
  correction_already_applied: { en: 'This correction was already applied.', zh: '该更正已生效。' },
  correction_reference_mismatch: { en: 'A correction line reference does not match the SKU, warehouse or order.', zh: '更正行引用的 SKU、仓库或订单不匹配。' },
  correction_empty: { en: 'Add at least one correction line.', zh: '至少添加一行更正明细。' },
  dispatch_not_reversible: { en: 'This dispatch line cannot be reversed (quantity exceeds effective dispatched).', zh: '该出库行不可反向更正（数量超过有效出库量）。' },
  reservation_not_releasable: { en: 'The remaining reservation cannot be released in the current state.', zh: '当前状态下剩余预留不可释放。' },
  release_exceeds_remaining_reservation: { en: 'The release quantity exceeds the remaining reservation.', zh: '释放数量超过剩余预留。' },
  reservation_already_released: { en: 'The reservation was already released.', zh: '预留已释放。' },
  order_settled: { en: 'The order is settled; release/adjustment is not allowed without a reversal.', zh: '订单已结清，未冲销前不可释放或调整。' },
  overpayment_not_refunded: { en: 'Pending overpayment must be refunded before this action.', zh: '须先退回待退超付款项。' },
  discrepancy_not_open: { en: 'The linked stock discrepancy is no longer open.', zh: '关联的库存差异已不在待处理状态。' },
  invalid_state: { en: 'The record changed state. Refresh and try again.', zh: '记录状态已变化，请刷新后重试。' },
  invalid_filter: { en: 'The selected filter is invalid.', zh: '筛选条件无效。' },
  search_query_too_short: { en: 'Enter at least 2 characters to search.', zh: '至少输入 2 个字符进行搜索。' },
};

export function financeErrorCode(error: unknown): string {
  return errorCode(error);
}

/** Localized, actionable error message for the finance/fulfilment workbenches. */
export function financeErrorMessage(error: unknown, t: Translate): string {
  const code = errorCode(error);
  const known = FINANCE_ERRORS[code];
  if (known) return t(known.en, known.zh);
  const status = errorStatus(error);
  if (status === 403) {
    return t(
      'Your account does not have permission to perform this action.',
      '当前账户没有执行该操作的权限。'
    );
  }
  if (status === 404) {
    return t(
      'The requested item is no longer available or is outside your data scope.',
      '请求的内容不存在或不在当前数据范围内。'
    );
  }
  if (status === 409) {
    return t(
      'The data changed or the state no longer allows this action. Refresh and review before retrying.',
      '数据已变化或当前状态不允许此操作，请刷新核对后重试。'
    );
  }
  return opsErrorMessage(error, t);
}

/** True when the user cancelled the step-up dialog (not an error to display). */
export function isStepUpCancelled(error: unknown): boolean {
  return (
    (error instanceof Error && error.name === 'StepUpCancelledError') ||
    (typeof error === 'object' && error !== null && (error as { name?: string }).name === 'StepUpCancelledError')
  );
}

export function stepUpUnavailable(error: unknown): boolean {
  return (
    (error instanceof Error && error.name === 'StepUpUnavailableError') ||
    (typeof error === 'object' && error !== null && (error as { name?: string }).name === 'StepUpUnavailableError')
  );
}

/* -------------------------------------------------------------------------- */
/* Status badge maps (internal, bilingual)                                    */
/* -------------------------------------------------------------------------- */

export type BadgeKind =
  | 'financial'
  | 'risk'
  | 'receipt'
  | 'approval'
  | 'refund'
  | 'reversal'
  | 'review'
  | 'anomaly'
  | 'anomalySource'
  | 'anomalyType'
  | 'severity'
  | 'freeze'
  | 'freezeType'
  | 'offline'
  | 'export'
  | 'inventory'
  | 'fulfillment'
  | 'orderStatus'
  | 'doc'
  | 'docType'
  | 'carton'
  | 'cartonType'
  | 'logistics'
  | 'evidence'
  | 'afterSales'
  | 'liability'
  | 'liabilityOwner'
  | 'issueType'
  | 'correction'
  | 'correctionType'
  | 'correctionKind'
  | 'correctionLine'
  | 'transport'
  | 'payment';

interface BadgeMeta {
  en: string;
  zh: string;
  tone: StatusTone;
}

const M = (en: string, zh: string, tone: StatusTone): BadgeMeta => ({ en, zh, tone });

const BADGE_MAPS: Record<BadgeKind, Record<string, BadgeMeta>> = {
  financial: {
    UNPAID: M('Unpaid', '未付款', 'neutral'),
    PARTIALLY_PAID: M('Partially paid', '部分到账', 'warning'),
    PAID_PENDING_RECONCILE: M('Paid · pending settlement', '已足额待核销', 'info'),
    SETTLED: M('Settled', '已结清', 'success'),
    OVERPAID_PENDING_REFUND: M('Overpaid · refund due', '超付待退', 'warning'),
    REFUND_PENDING: M('Refund pending', '退款待执行', 'warning'),
    PARTIALLY_REFUNDED: M('Partially refunded', '部分退款', 'info'),
    FULLY_REFUNDED: M('Fully refunded', '已全额退款', 'neutral'),
    REVERSED: M('Reversed', '已冲销', 'danger'),
    PAID: M('Paid', '已付款', 'success'),
    OVERPAID: M('Overpaid', '超付', 'warning'),
    REFUNDED: M('Refunded', '已退款', 'neutral'),
    PROCESSING: M('Processing', '处理中', 'info'),
  },
  payment: {
    UNPAID: M('Unpaid', '未付款', 'neutral'),
    PARTIALLY_PAID: M('Partially paid', '部分到账', 'warning'),
    PAID: M('Paid', '已付款', 'success'),
    SETTLED: M('Settled', '已结清', 'success'),
    OVERPAID: M('Overpaid', '超付', 'warning'),
    REFUNDED: M('Refunded', '已退款', 'neutral'),
    PROCESSING: M('Processing', '处理中', 'info'),
  },
  risk: {
    NORMAL: M('Normal', '正常', 'neutral'),
    FROZEN: M('Risk frozen', '风险冻结', 'danger'),
  },
  receipt: {
    ACTIVE: M('Active', '有效', 'success'),
    REVERSED: M('Reversed', '已冲正', 'danger'),
  },
  approval: {
    PENDING: M('Pending approval', '待审批', 'warning'),
    APPROVED: M('Approved', '已批准', 'success'),
    REJECTED: M('Rejected', '已拒绝', 'danger'),
    CANCELLED: M('Cancelled', '已取消', 'neutral'),
  },
  refund: {
    PENDING: M('Pending approval', '待审批', 'warning'),
    APPROVED: M('Approved · awaiting execution', '已批准待实退', 'info'),
    REJECTED: M('Rejected', '已拒绝', 'danger'),
    CANCELLED: M('Cancelled', '已取消', 'neutral'),
    EXECUTED: M('Executed', '已实退', 'success'),
  },
  reversal: {
    PENDING: M('Pending approval', '待审批', 'warning'),
    APPROVED: M('Approved · awaiting execution', '已批准待执行', 'info'),
    REJECTED: M('Rejected', '已拒绝', 'danger'),
    CANCELLED: M('Cancelled', '已取消', 'neutral'),
    EXECUTED: M('Executed', '已执行', 'success'),
  },
  review: {
    OPEN: M('Open', '待完成', 'warning'),
    PASSED: M('Passed', '抽查通过', 'success'),
    EXCEPTION_FOUND: M('Exception found', '发现异常', 'danger'),
    CLOSED: M('Closed', '已关闭', 'neutral'),
  },
  anomaly: {
    OPEN: M('Open', '待处理', 'danger'),
    INVESTIGATING: M('Investigating', '调查中', 'warning'),
    RESOLVED: M('Resolved', '已解决', 'success'),
    DISMISSED: M('Dismissed', '已驳回', 'neutral'),
  },
  anomalySource: {
    REVIEW: M('Spot-check review', '抽查发现', 'info'),
    REVERSAL: M('Reversal', '冲销触发', 'warning'),
    MANUAL: M('Manual', '人工登记', 'neutral'),
    FROZEN_DISPATCH: M('Dispatch anomaly (fulfilment)', '出库异常（履约）', 'danger'),
    REFUND: M('Refund', '退款触发', 'warning'),
  },
  anomalyType: {
    SHORT_SHIPMENT: M('Short shipment', '少发/短装', 'warning'),
    WRONG_ITEM: M('Wrong item', '错发', 'danger'),
    DAMAGED: M('Damaged', '破损', 'danger'),
    LOST_IN_TRANSIT: M('Lost in transit', '运输丢失', 'danger'),
    OTHER: M('Other', '其他', 'neutral'),
  },
  severity: {
    LOW: M('Low', '低', 'neutral'),
    MEDIUM: M('Medium', '中', 'warning'),
    HIGH: M('High', '高', 'orange'),
    CRITICAL: M('Critical', '严重', 'danger'),
  },
  freeze: {
    ACTIVE: M('Active freeze', '冻结中', 'danger'),
    RELEASED: M('Released', '已解除', 'neutral'),
  },
  freezeType: {
    FINANCE_ANOMALY: M('Finance anomaly', '财务异常', 'danger'),
    REFUND_AFTER_SETTLEMENT: M('Refund after settlement', '结清后退款', 'warning'),
    SECURITY: M('Security', '安全', 'danger'),
    OTHER: M('Other', '其他', 'neutral'),
  },
  offline: {
    PENDING: M('Pending approval', '待审批', 'warning'),
    APPROVED: M('Approved', '已批准', 'success'),
    REJECTED: M('Rejected', '已拒绝', 'danger'),
    CANCELLED: M('Cancelled', '已取消', 'neutral'),
  },
  export: {
    pending: M('Queued', '排队中', 'warning'),
    running: M('Generating', '生成中', 'info'),
    completed: M('Completed', '已完成', 'success'),
    failed: M('Failed', '失败', 'danger'),
    expired: M('Expired', '已过期', 'neutral'),
  },
  inventory: {
    NONE: M('Not reserved', '未预留', 'neutral'),
    RESERVED: M('Reserved', '已预留', 'info'),
    FULFILLMENT_LOCKED: M('Locked for fulfilment', '履约锁定', 'orange'),
    PARTIALLY_DISPATCHED: M('Partially dispatched', '部分出库', 'warning'),
    EXHAUSTED: M('Fully dispatched', '已全部出库', 'success'),
    RELEASED: M('Released', '已释放', 'neutral'),
  },
  fulfillment: {
    NOT_STARTED: M('Not started', '未开始', 'neutral'),
    READY: M('Ready to dispatch', '待出库', 'orange'),
    PACKING: M('Packing', '装箱中', 'info'),
    PARTIALLY_DISPATCHED: M('Partially dispatched', '部分出库', 'warning'),
    DISPATCHED: M('Dispatched', '已发货', 'success'),
    DELIVERED: M('Delivered', '已签收', 'success'),
    COMPLETED: M('Completed', '已完成', 'success'),
  },
  orderStatus: {
    PENDING_CONFIRMATION: M('Pending confirmation', '待确认', 'warning'),
    CONFIRMED: M('Confirmed', '已确认', 'info'),
    SHIPPED: M('Shipped', '已发货', 'success'),
    COMPLETED: M('Completed', '已完成', 'success'),
    CANCELLED: M('Cancelled', '已取消', 'neutral'),
  },
  doc: {
    DRAFT: M('Draft', '草稿', 'neutral'),
    ISSUED: M('Issued', '已出具', 'info'),
    SUPERSEDED: M('Superseded', '已被替代', 'neutral'),
    CANCELLED: M('Cancelled', '已作废', 'neutral'),
  },
  docType: {
    PI: M('Proforma invoice (PI)', '形式发票 (PI)', 'info'),
    CI: M('Commercial invoice (CI)', '商业发票 (CI)', 'orange'),
    PL: M('Packing list (PL)', '装箱单 (PL)', 'neutral'),
  },
  carton: {
    DRAFT: M('Draft', '草稿', 'neutral'),
    PACKED: M('Packed', '已装箱', 'success'),
    CANCELLED: M('Cancelled', '已作废', 'neutral'),
  },
  cartonType: {
    FULL: M('Full carton', '整箱', 'info'),
    TAIL: M('Tail carton', '尾箱', 'warning'),
    MIXED: M('Mixed carton', '混装', 'orange'),
  },
  logistics: {
    PENDING: M('Pending', '待发运', 'neutral'),
    IN_TRANSIT: M('In transit', '运输中', 'info'),
    DELIVERED: M('Delivered', '已送达', 'success'),
    EXCEPTION: M('Exception', '异常', 'danger'),
  },
  evidence: {
    CUSTOMER_CONFIRMATION: M('Customer confirmation', '客户确认收货', 'success'),
    SIGNED_POD: M('Signed proof of delivery', '签收单', 'info'),
    COURIER_PROOF: M('Courier proof', '快递签收凭证', 'info'),
    OTHER: M('Other evidence', '其他凭证', 'neutral'),
  },
  afterSales: {
    OPEN: M('Open', '待处理', 'warning'),
    IN_REVIEW: M('In review', '审核中', 'info'),
    LIABILITY_CONFIRMED: M('Liability confirmed', '责任已确认', 'orange'),
    IN_PROGRESS: M('In progress', '处理中', 'info'),
    COMPLETED: M('Completed', '已完成', 'success'),
    REJECTED: M('Rejected', '已驳回', 'danger'),
    CANCELLED: M('Cancelled', '已取消', 'neutral'),
  },
  liability: {
    PENDING: M('Pending', '待认定', 'warning'),
    CONFIRMED: M('Confirmed', '已确认', 'success'),
    NOT_APPLICABLE: M('Not applicable', '不适用', 'neutral'),
  },
  liabilityOwner: {
    COMPANY: M('Company', '公司', 'info'),
    CARRIER: M('Carrier', '承运商', 'warning'),
    WAREHOUSE: M('Warehouse', '仓库', 'orange'),
    INTERNAL: M('Internal', '内部', 'danger'),
    CUSTOMER: M('Customer', '客户', 'neutral'),
    OTHER: M('Other', '其他', 'neutral'),
  },
  issueType: {
    EXCHANGE: M('Exchange', '换货', 'info'),
    RETURN: M('Return', '退货', 'warning'),
    SHORT_SHIPMENT_RESHIP: M('Short-shipment reship', '缺货补发', 'orange'),
    WRONG_ITEM: M('Wrong item', '错发', 'danger'),
    DAMAGED: M('Damaged', '破损', 'danger'),
    OTHER: M('Other', '其他', 'neutral'),
  },
  correction: {
    PENDING: M('Pending approval', '待审批', 'warning'),
    APPROVED: M('Approved · awaiting execution', '已批准待执行', 'info'),
    REJECTED: M('Rejected', '已拒绝', 'danger'),
    CANCELLED: M('Cancelled', '已取消', 'neutral'),
    EXECUTED: M('Executed', '已执行', 'success'),
  },
  correctionType: {
    DISPATCH_ERROR: M('Dispatch error', '出库错误', 'danger'),
    STOCK_COUNT_RESOLUTION: M('Stock count resolution', '盘点差异处理', 'warning'),
    RELEASE_REMAINING_RESERVATION: M('Release remaining reservation', '释放剩余预留', 'info'),
    AFTER_SALES_RETURN: M('After-sales return in', '售后退货入库', 'info'),
    AFTER_SALES_REPLACEMENT: M('After-sales replacement', '售后补发', 'orange'),
    OTHER: M('Other', '其他', 'neutral'),
  },
  correctionKind: {
    ADJUST_ON_HAND: M('Adjust on hand', '调整在手', 'info'),
    REVERSE_DISPATCH: M('Reverse dispatch', '反向出库更正', 'warning'),
    RELEASE_RESERVED: M('Release reserved', '释放预留', 'neutral'),
    AFTER_SALES_RETURN_IN: M('After-sales return in', '售后退货入库', 'info'),
    AFTER_SALES_REPLACEMENT_OUT: M('After-sales replacement out', '售后补发出库', 'orange'),
  },
  correctionLine: {
    ADJUST_ON_HAND: M('Adjust on hand', '调整在手', 'info'),
    REVERSE_DISPATCH: M('Reverse dispatch', '反向出库更正', 'warning'),
    RELEASE_RESERVED: M('Release reserved', '释放预留', 'neutral'),
    AFTER_SALES_RETURN_IN: M('After-sales return in', '售后退货入库', 'info'),
    AFTER_SALES_REPLACEMENT_OUT: M('After-sales replacement out', '售后补发出库', 'orange'),
  },
  transport: {
    Express: M('Express', '快递', 'info'),
    Air: M('Air', '空运', 'info'),
    Sea: M('Sea', '海运', 'info'),
    'Customer Pickup': M('Customer pickup', '客户自提', 'neutral'),
    Other: M('Other', '其他', 'neutral'),
  },
};

export interface FinanceBadgeProps {
  kind: BadgeKind;
  value: string | null | undefined;
  testId?: string;
  size?: 'sm' | 'md';
  className?: string;
}

/** Bilingual domain badge; unknown values render neutrally without raw codes. */
export const FinanceBadge: React.FC<FinanceBadgeProps> = ({ kind, value, testId, size, className }) => {
  const { language } = useInternalLanguage();
  const raw = value ?? '';
  const map = BADGE_MAPS[kind] ?? {};
  const meta = map[raw] ?? map[raw.toUpperCase()];
  const label = meta ? (language === 'zh' ? meta.zh : meta.en) : language === 'zh' ? '状态已更新' : 'Status updated';
  return (
    <StatusBadge
      value={raw || 'unknown'}
      label={label}
      tone={meta?.tone ?? 'neutral'}
      size={size}
      testId={testId}
      className={className}
    />
  );
};

const FINANCE_EVENT_LABELS: Record<string, { en: string; zh: string }> = {
  RECEIPT_RECORDED: { en: 'Receipt recorded', zh: '登记到账' },
  ALLOCATION_RECORDED: { en: 'Allocation recorded', zh: '记录分配' },
  RECEIPT_REVERSED: { en: 'Receipt reversed', zh: '收款冲正' },
  FEE_REQUESTED: { en: 'Fee requested', zh: '申请手续费' },
  FEE_APPROVED: { en: 'Fee approved', zh: '手续费已批准' },
  FEE_REJECTED: { en: 'Fee rejected', zh: '手续费已拒绝' },
  FEE_CANCELLED: { en: 'Fee cancelled', zh: '手续费已取消' },
  SETTLEMENT_EXECUTED: { en: 'Settlement executed', zh: '执行核销' },
  SETTLEMENT_REVERSED: { en: 'Settlement reversed', zh: '结算冲销' },
  OVERPAYMENT_DETECTED: { en: 'Overpayment detected', zh: '发现超付' },
  REFUND_REQUESTED: { en: 'Refund requested', zh: '申请退款' },
  REFUND_APPROVED: { en: 'Refund approved', zh: '退款已批准' },
  REFUND_REJECTED: { en: 'Refund rejected', zh: '退款已拒绝' },
  REFUND_EXECUTED: { en: 'Refund executed', zh: '实退登记' },
  RISK_FROZEN: { en: 'Risk frozen', zh: '风险冻结' },
  RISK_RELEASED: { en: 'Risk released', zh: '风险解除' },
  REVIEW_OPENED: { en: 'Spot check opened', zh: '发起抽查' },
  REVIEW_CLOSED: { en: 'Spot check closed', zh: '抽查关闭' },
  ANOMALY_OPENED: { en: 'Anomaly opened', zh: '创建异常' },
  ANOMALY_RESOLVED: { en: 'Anomaly resolved', zh: '异常处理' },
};

/** Bilingual label for `order_finance_events.event_type`; unknown codes show a neutral label. */
export function financeEventLabel(eventType: string | null | undefined, t: Translate): string {
  const meta = FINANCE_EVENT_LABELS[eventType ?? ''];
  return meta ? t(meta.en, meta.zh) : t('Finance event', '财务事件');
}

/** Localized label for a badge value, for use in selects / summaries. */
export function badgeLabel(kind: BadgeKind, value: string, language: 'en' | 'zh'): string {
  const meta = BADGE_MAPS[kind]?.[value] ?? BADGE_MAPS[kind]?.[value.toUpperCase()];
  if (!meta) return language === 'zh' ? '状态已更新' : 'Status updated';
  return language === 'zh' ? meta.zh : meta.en;
}

export function badgeOptions(kind: BadgeKind, language: 'en' | 'zh'): Array<{ value: string; label: string }> {
  return Object.entries(BADGE_MAPS[kind] ?? {}).map(([value, meta]) => ({
    value,
    label: language === 'zh' ? meta.zh : meta.en,
  }));
}

/** Bilingual label for finance anomaly `source_type`; unknown values stay neutral. */
export function anomalySourceLabel(sourceType: string | null | undefined, t: Translate): string {
  const meta = BADGE_MAPS.anomalySource[sourceType ?? ''];
  return meta ? t(meta.en, meta.zh) : t('Finance anomaly', '财务异常');
}

/** Bilingual label for `order_risk_freezes.freeze_type`. */
export function freezeTypeLabel(freezeType: string | null | undefined, t: Translate): string {
  const meta = BADGE_MAPS.freezeType[freezeType ?? ''];
  return meta ? t(meta.en, meta.zh) : t('Risk freeze', '风险冻结');
}

/** Dispatch anomaly type options used by the anomaly/loss registration dialogs. */
export const DISPATCH_ANOMALY_TYPE_OPTIONS: Array<{ value: 'SHORT_SHIPMENT' | 'WRONG_ITEM' | 'DAMAGED' | 'LOST_IN_TRANSIT' | 'OTHER'; en: string; zh: string }> = [
  { value: 'SHORT_SHIPMENT', en: 'Short shipment', zh: '少发/短装' },
  { value: 'WRONG_ITEM', en: 'Wrong item', zh: '错发' },
  { value: 'DAMAGED', en: 'Damaged', zh: '破损' },
  { value: 'LOST_IN_TRANSIT', en: 'Lost in transit', zh: '运输丢失' },
  { value: 'OTHER', en: 'Other', zh: '其他' },
];

/**
 * Bilingual labels for `order_fulfillment_events.event_type` values written by
 * the P24–P29 backend. Unknown values fall back to a neutral label (the raw
 * code is kept in the `title` tooltip, never shown as the main label).
 */
const FULFILLMENT_EVENT_LABELS: Record<string, { en: string; zh: string }> = {
  WAREHOUSE_DISPATCHED: { en: 'Warehouse dispatch posted', zh: '登记分仓出库' },
  ALL_WAREHOUSES_DISPATCHED: { en: 'All warehouses dispatched (order shipped)', zh: '全部仓库出库完成（订单已发货）' },
  PACKING_UPDATED: { en: 'Packing updated', zh: '装箱已更新' },
  DOCUMENT_GENERATED: { en: 'Document draft generated', zh: '生成单据草稿' },
  DOCUMENT_UPDATED: { en: 'Document draft edited', zh: '修改单据草稿' },
  DOCUMENT_ISSUED: { en: 'Document issued', zh: '单据已出具' },
  DOCUMENT_PUBLISHED: { en: 'Document published to customer', zh: '单据已发布给客户' },
  DOCUMENT_SUPERSEDED: { en: 'Document superseded by new version', zh: '单据已由新版本替代' },
  LOGISTICS_UPDATED: { en: 'Logistics updated', zh: '物流信息已更新' },
  DELIVERY_CONFIRMED: { en: 'Delivery confirmed (evidence recorded)', zh: '签收确认（已登记凭证）' },
  DISPATCH_ANOMALY_REPORTED: { en: 'Dispatch anomaly reported', zh: '登记出库异常' },
  DISPATCH_LOSS_RECORDED: { en: 'Dispatch loss recorded', zh: '登记出库损失' },
  DISPATCH_ANOMALY_RESOLVED: { en: 'Dispatch anomaly resolved', zh: '出库异常已解决' },
  DISPATCH_ANOMALY_FREEZE_RELEASED: { en: 'Dispatch anomaly freeze released', zh: '出库异常冻结已解除' },
  CORRECTION_EXECUTED: { en: 'Inventory correction executed', zh: '库存更正已执行' },
};

export function fulfillmentEventLabel(eventType: string | null | undefined, t: Translate): string {
  const meta = FULFILLMENT_EVENT_LABELS[eventType ?? ''];
  return meta ? t(meta.en, meta.zh) : t('Fulfilment event', '履约事件');
}

/** Bilingual labels for `after_sales_case_events.event_type`. */
const AFTER_SALES_EVENT_LABELS: Record<string, { en: string; zh: string }> = {
  REGISTERED: { en: 'After-sales case registered', zh: '登记售后单' },
  LIABILITY_CONFIRMED: { en: 'Liability confirmed', zh: '责任认定完成' },
  RETURN_RECEIVED: { en: 'Returned goods received in stock', zh: '退货已入库' },
  REPLACEMENT_DISPATCHED: { en: 'Replacement dispatched', zh: '补发已出库' },
  COMPLETED: { en: 'Case completed', zh: '售后完成' },
  REJECTED: { en: 'Case rejected', zh: '售后已驳回' },
  CANCELLED: { en: 'Case cancelled', zh: '售后已取消' },
  NOTE_ADDED: { en: 'Note / reminder added', zh: '备注/提醒' },
};

export function afterSalesEventLabel(eventType: string | null | undefined, t: Translate): string {
  const meta = AFTER_SALES_EVENT_LABELS[eventType ?? ''];
  return meta ? t(meta.en, meta.zh) : t('After-sales event', '售后事件');
}

/** Format tag (`PDF` / `HTML`) derived from the native mime type or filename. */
export function documentFormatTag(mimeType?: string | null, fileName?: string | null): 'PDF' | 'HTML' {
  const mime = (mimeType ?? '').toLowerCase();
  if (mime.includes('pdf')) return 'PDF';
  if (mime.includes('html')) return 'HTML';
  if ((fileName ?? '').toLowerCase().endsWith('.html')) return 'HTML';
  return 'PDF';
}

export function formatBytes(byteSize?: number | null): string {
  if (typeof byteSize !== 'number' || !Number.isFinite(byteSize) || byteSize <= 0) return '';
  if (byteSize < 1024) return `${byteSize} B`;
  return `${(byteSize / 1024).toFixed(1)} KB`;
}

/* -------------------------------------------------------------------------- */
/* Layout helpers                                                             */
/* -------------------------------------------------------------------------- */

export interface SummaryItem {
  label: string;
  value: React.ReactNode;
  hint?: React.ReactNode;
  tone?: 'default' | 'warning' | 'danger' | 'success';
  testId?: string;
}

const SUMMARY_TONE: Record<NonNullable<SummaryItem['tone']>, string> = {
  default: 'border-[var(--line)] bg-white',
  warning: 'border-amber-200 bg-amber-50/70',
  danger: 'border-rose-200 bg-rose-50/70',
  success: 'border-emerald-200 bg-emerald-50/70',
};

/** Compact KPI / amount summary grid used across finance and fulfilment. */
export const SummaryGrid: React.FC<{ items: SummaryItem[]; columns?: 2 | 3 | 4; testId?: string }> = ({
  items,
  columns = 4,
  testId,
}) => (
  <div
    data-testid={testId}
    className={`grid grid-cols-2 gap-2 sm:gap-3 ${columns === 2 ? 'sm:grid-cols-2' : columns === 3 ? 'sm:grid-cols-3' : 'sm:grid-cols-2 lg:grid-cols-4'}`}
  >
    {items.map(item => (
      <div
        key={item.label}
        data-testid={item.testId}
        className={`rounded-xl border px-3 py-2.5 ${SUMMARY_TONE[item.tone ?? 'default']}`}
      >
        <div className="text-[10px] font-bold uppercase tracking-wide text-[var(--muted)]">{item.label}</div>
        <div className="mt-0.5 break-words text-sm font-bold tabular-nums text-[var(--ink)]">{item.value}</div>
        {item.hint && <div className="mt-0.5 text-[10px] leading-snug text-[var(--muted)]">{item.hint}</div>}
      </div>
    ))}
  </div>
);

/** Section heading inside a card/dialog. */
export const SubHeading: React.FC<{ title: string; hint?: React.ReactNode; actions?: React.ReactNode }> = ({
  title,
  hint,
  actions,
}) => (
  <div className="mb-2 flex flex-wrap items-start justify-between gap-2">
    <div className="min-w-0">
      <h3 className="text-xs font-bold text-[var(--ink)]">{title}</h3>
      {hint && <div className="mt-0.5 text-[11px] leading-relaxed text-[var(--muted)]">{hint}</div>}
    </div>
    {actions && <div className="flex flex-wrap items-center gap-1.5">{actions}</div>}
  </div>
);

/** Inline empty block (compact) for sections inside panels. */
export const EmptyBlock: React.FC<{ children: React.ReactNode; testId?: string }> = ({ children, testId }) => (
  <div
    data-testid={testId}
    className="rounded-xl border border-dashed border-[var(--line)] bg-[var(--subtle-bg)]/60 px-3 py-5 text-center text-xs text-[var(--muted)]"
  >
    {children}
  </div>
);

/* -------------------------------------------------------------------------- */
/* Private voucher upload field                                               */
/* -------------------------------------------------------------------------- */

export interface VoucherFieldProps {
  id: string;
  label: string;
  hint?: string;
  value: AttachmentRefDto | null;
  onChange: (value: AttachmentRefDto | null) => void;
  upload: (file: File) => Promise<AttachmentRefDto>;
  disabled?: boolean;
  testId?: string;
}

const VOUCHER_ACCEPT = 'application/pdf,image/jpeg,image/png,image/webp';
const VOUCHER_MAX_BYTES = 10 * 1024 * 1024;

/**
 * Private attachment picker: validates type/size, uploads through the domain
 * upload helper and keeps only the returned metadata. The storage key is never
 * shown; downloads go through authenticated endpoints.
 */
export const VoucherField: React.FC<VoucherFieldProps> = ({
  id,
  label,
  hint,
  value,
  onChange,
  upload,
  disabled = false,
  testId = 'voucher-field',
}) => {
  const { t } = useInternalLanguage();
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [fileName, setFileName] = useState('');

  const handleFile = async (file: File | undefined) => {
    if (!file || busy) return;
    setError('');
    if (!VOUCHER_ACCEPT.split(',').includes(file.type)) {
      setError(t('Only PDF, JPG, PNG or WebP files are accepted.', '仅支持 PDF、JPG、PNG 或 WebP 文件。'));
      return;
    }
    if (file.size <= 0 || file.size > VOUCHER_MAX_BYTES) {
      setError(t('The file must be larger than 0 and no more than 10 MB.', '文件须大于 0 且不超过 10 MB。'));
      return;
    }
    setBusy(true);
    try {
      const result = await upload(file);
      setFileName(file.name);
      onChange(result);
    } catch (caught) {
      setError(financeErrorMessage(caught, t));
    } finally {
      setBusy(false);
      if (inputRef.current) inputRef.current.value = '';
    }
  };

  return (
    <div className="space-y-1.5" data-testid={testId}>
      <div className="text-xs font-semibold text-[var(--ink)]">
        {label}
        <span className="ml-1 text-rose-600" aria-hidden="true">
          *
        </span>
      </div>
      <input
        ref={inputRef}
        id={id}
        type="file"
        accept={VOUCHER_ACCEPT}
        className="sr-only"
        disabled={disabled || busy}
        data-testid={`${testId}-input`}
        onChange={event => void handleFile(event.target.files?.[0])}
      />
      {value ? (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50/70 px-3 py-2 text-xs text-emerald-900">
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1 break-all font-semibold">
            {fileName || value.fileName || t('Voucher uploaded', '凭证已上传')}
          </span>
          {value.sha256 && (
            <span className="font-mono text-[10px] text-emerald-800" title={value.sha256}>
              sha256:{value.sha256.slice(0, 10)}…
            </span>
          )}
          {typeof value.byteSize === 'number' && (
            <span className="text-[10px] text-emerald-800">{(value.byteSize / 1024).toFixed(0)} KB</span>
          )}
          <button
            type="button"
            onClick={() => {
              onChange(null);
              setFileName('');
            }}
            disabled={disabled || busy}
            data-testid={`${testId}-clear`}
            className="grid h-7 w-7 place-items-center rounded-lg hover:bg-emerald-100"
            aria-label={t('Remove voucher', '移除凭证')}
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => inputRef.current?.click()}
            disabled={disabled || busy}
            data-testid={`${testId}-choose`}
            className="fo-btn inline-flex min-h-[42px] items-center gap-1.5 disabled:opacity-50"
          >
            {busy ? (
              <RefreshCw className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />
            ) : (
              <Upload className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            {busy
              ? t('Uploading…', '正在上传…')
              : t('Upload voucher', '上传凭证')}
          </button>
          <span className="inline-flex items-center gap-1 text-[11px] text-[var(--muted)]">
            <Paperclip className="h-3 w-3" aria-hidden="true" />
            {t('PDF/JPG/PNG/WebP · up to 10 MB · private', 'PDF/JPG/PNG/WebP · 最大 10 MB · 私有存储')}
          </span>
        </div>
      )}
      {hint && <div className="text-[11px] leading-relaxed text-[var(--muted)]">{hint}</div>}
      {error && (
        <div role="alert" data-testid={`${testId}-error`} className="text-[11px] font-semibold text-rose-700">
          {error}
        </div>
      )}
    </div>
  );
};

/* -------------------------------------------------------------------------- */
/* Download button                                                            */
/* -------------------------------------------------------------------------- */

export const DownloadButton: React.FC<{
  label?: string;
  onClick: () => Promise<void>;
  disabled?: boolean;
  testId?: string;
  compact?: boolean;
  title?: string;
}> = ({ label, onClick, disabled, testId, compact, title }) => {
  const { t } = useInternalLanguage();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return (
    <span className="inline-flex flex-col items-start gap-1">
      <button
        type="button"
        disabled={disabled || busy}
        data-testid={testId}
        title={title}
        aria-label={title}
        onClick={async () => {
          setError('');
          setBusy(true);
          try {
            await onClick();
          } catch (caught) {
            setError(financeErrorMessage(caught, t));
          } finally {
            setBusy(false);
          }
        }}
        className={`fo-btn inline-flex items-center gap-1.5 disabled:opacity-50 ${compact ? 'min-h-[34px] px-2.5 text-[11px]' : 'min-h-[42px]'}`}
      >
        {busy ? (
          <RefreshCw className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />
        ) : (
          <Download className="h-3.5 w-3.5" aria-hidden="true" />
        )}
        {label ?? t('Download', '下载')}
      </button>
      {error && (
        <span role="alert" className="text-[10px] text-rose-700">
          {error}
        </span>
      )}
    </span>
  );
};

/* -------------------------------------------------------------------------- */
/* Access-denied block                                                        */
/* -------------------------------------------------------------------------- */

export const AccessDenied: React.FC<{ required: string }> = ({ required }) => {
  const { t } = useInternalLanguage();
  return (
    <div data-testid="finance-access-denied" className="fo-card mx-auto max-w-xl p-6 text-center">
      <div className="mx-auto mb-3 grid h-12 w-12 place-items-center rounded-xl bg-amber-50 text-amber-700">
        <ShieldAlert className="h-6 w-6" aria-hidden="true" />
      </div>
      <h2 className="text-base font-bold">
        {t('You do not have access to this section', '你没有访问此区域的权限')}
      </h2>
      <p className="mt-1.5 text-xs leading-relaxed text-[var(--muted)]">
        {t(
          'Your account does not have the permission required for this section. Ask a highest administrator to grant it if you need access.',
          '当前账户缺少此区域所需的权限。如确需访问，请联系最高管理员授予。'
        )}
      </p>
      <p className="mt-3 inline-block rounded-lg bg-[var(--subtle-bg)] px-2.5 py-1 font-mono text-[10px] text-[var(--muted)]">
        {required}
      </p>
    </div>
  );
};

/** Small status line for errors inside panels. */
export const PanelError: React.FC<{ error: unknown; testId?: string; onRetry?: () => void }> = ({
  error,
  testId,
  onRetry,
}) => {
  const { t } = useInternalLanguage();
  return (
    <InlineAlert
      tone="danger"
      live="assertive"
      testId={testId ?? 'finance-panel-error'}
      action={
        onRetry ? (
          <button type="button" onClick={onRetry} className="fo-btn min-h-[34px] px-2.5 text-[11px]">
            {t('Retry', '重试')}
          </button>
        ) : undefined
      }
    >
      {financeErrorMessage(error, t)}
    </InlineAlert>
  );
};

/** Field class helper for selects / textareas using the shared `fo-input` style. */
export const inputClass = 'fo-input min-h-[42px] w-full';

/** Unused import guard for `useId` consumers that want stable ids. */
export function useFieldId(prefix: string): string {
  const id = useId();
  return `${prefix}-${id.replace(/[:]/g, '')}`;
}
