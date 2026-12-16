/**
 * P24/P28 long-tail · overdue reminder scans (idempotent; safe for cron/API).
 *
 * - Shipment/receipt scan: CONFIRMED orders whose promised/expected ship date
 *   passed by more than `graceHours` end-of-day, plus shipped orders awaiting
 *   receipt confirmation beyond `receiptOverdueDays`. Enqueues one daily
 *   SHIPMENT_OVERDUE reminder per order (deduped); reminder only — it never
 *   releases stock, auto-cancels or auto-completes delivery.
 * - After-sales scan: open after-sales cases older than `olderThanDays`;
 *   enqueues one daily AFTER_SALES_OVERDUE reminder per case (deduped) and
 *   records a system NOTE_ADDED event only when the outbox row is inserted.
 *
 * Both scans support `dryRun` (preview without enqueuing). Buttons are gated
 * by the backend permission lists; the results are internal-only.
 */
import React, { useState } from 'react';
import { AlertTriangle, BellRing, RefreshCw } from 'lucide-react';
import { useInternalLanguage } from '../../internalLanguage';
import { SectionCard } from '../../components/v1Ops/SectionCard';
import { FormField } from '../../components/v1Ops/FormField';
import { InlineAlert } from '../../components/v1Ops/states';
import { runAfterSalesOverdueScan, runShipmentOverdueScan } from '../../api/v1Finance';
import type {
  AfterSalesOverdueCaseDto,
  AfterSalesOverdueScanResultDto,
  ShipmentOverdueScanResultDto,
} from '../../typesV1Finance';
import { EmptyBlock, FinanceBadge, fmtDate, fmtDateTime, inputClass } from '../v1Finance/financeShared';

function parseOptionalInt(raw: string, min: number, max: number): number | undefined | null {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (!/^\d+$/.test(trimmed)) return null;
  const value = Number(trimmed);
  return value >= min && value <= max ? value : null;
}

/* -------------------------------------------------------------------------- */
/* Shipment / receipt overdue scan                                            */
/* -------------------------------------------------------------------------- */

/** Mirrors backend `scanPermission` on POST /api/admin/fulfillment/overdue-scan. */
const SHIPMENT_SCAN_PERMISSIONS = [
  'orders.read_all',
  'sales.read_all',
  'orders.operate_on_behalf',
  'fulfillment.dispatch',
  'fulfillment.logistics.write',
];

export interface ShipmentOverdueScanCardProps {
  can: (permission: string) => boolean;
  onScanned?: (result: ShipmentOverdueScanResultDto) => void;
}

export const ShipmentOverdueScanCard: React.FC<ShipmentOverdueScanCardProps> = ({ can, onScanned }) => {
  const { t } = useInternalLanguage();
  const canScan = SHIPMENT_SCAN_PERMISSIONS.some(permission => can(permission));
  // Default to a preview: nothing is enqueued until the operator unchecks dryRun.
  const [dryRun, setDryRun] = useState(true);
  const [graceHours, setGraceHours] = useState('');
  const [receiptOverdueDays, setReceiptOverdueDays] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<ShipmentOverdueScanResultDto | null>(null);

  if (!canScan) return null;

  const run = async () => {
    if (busy) return;
    setError('');
    const grace = parseOptionalInt(graceHours, 0, 720);
    if (grace === null) {
      setError(t('Grace hours must be an integer between 0 and 720.', '宽限小时须为 0–720 的整数。'));
      return;
    }
    const receiptDays = parseOptionalInt(receiptOverdueDays, 1, 365);
    if (receiptDays === null) {
      setError(t('Receipt overdue days must be an integer between 1 and 365.', '签收超期天数须为 1–365 的整数。'));
      return;
    }
    setBusy(true);
    try {
      const next = await runShipmentOverdueScan({
        dryRun,
        ...(grace !== undefined ? { graceHours: grace } : {}),
        ...(receiptDays !== undefined ? { receiptOverdueDays: receiptDays } : {}),
      });
      setResult(next);
      onScanned?.(next);
    } catch (caught) {
      setError(
        t(
          `The overdue scan failed: ${caught instanceof Error ? caught.message : 'unknown error'}`,
          `逾期扫描失败：${caught instanceof Error ? caught.message : '未知错误'}`
        )
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <SectionCard
      title={t('Overdue reminders (shipment & receipt)', '逾期提醒（出货与签收）')}
      description={t(
        'Preview or enqueue one daily reminder per overdue order (current salesperson + managers + admin, deduped per day). Reminders only: the scan never releases stock, never auto-cancels an order and never auto-completes delivery. Overdue is measured after the promised/expected ship date plus the grace hours, and receipt overdue after shipment.',
        '可预览或为每个逾期订单加入每日提醒（当前业务员 + 经理 + 管理员，按天去重）；仅提醒：不释放库存、不自动取消订单、不自动完成签收；出货逾期按承诺/预计出货日期 + 宽限小时计算，签收逾期按发货后天数计算。'
      )}
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <label className="inline-flex items-center gap-1.5 text-[11px] text-[var(--ink)]">
            <input type="checkbox" checked={dryRun} onChange={event => setDryRun(event.target.checked)} data-testid="overdue-scan-dry-run" />
            {t('Dry run (preview only)', '演练（仅预览）')}
          </label>
          <button type="button" className="fo-btn fo-btn-primary min-h-[38px] text-[11px] inline-flex items-center gap-1.5" onClick={() => void run()} disabled={busy} data-testid="overdue-scan-run">
            {busy ? <RefreshCw className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <BellRing className="h-3.5 w-3.5" aria-hidden="true" />}
            {busy ? t('Scanning…', '扫描中…') : t('Run overdue scan', '执行逾期扫描')}
          </button>
        </div>
      }
      testId="overdue-scan-panel"
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <FormField
          id="overdue-scan-grace"
          label={t('Grace hours after promised ship date (optional)', '承诺出货日期后宽限小时（选填）')}
          hint={t('Defaults to the server setting (0 when unset). Range 0–720.', '留空使用服务端配置（未配置为 0）；范围 0–720。')}
        >
          <input
            id="overdue-scan-grace"
            value={graceHours}
            onChange={event => setGraceHours(event.target.value)}
            inputMode="numeric"
            placeholder="0"
            className={inputClass}
            data-testid="overdue-scan-grace-hours"
          />
        </FormField>
        <FormField
          id="overdue-scan-receipt-days"
          label={t('Receipt overdue after days (optional)', '签收超期天数（选填）')}
          hint={t('Defaults to the server setting (7 when unset). Range 1–365.', '留空使用服务端配置（未配置为 7）；范围 1–365。')}
        >
          <input
            id="overdue-scan-receipt-days"
            value={receiptOverdueDays}
            onChange={event => setReceiptOverdueDays(event.target.value)}
            inputMode="numeric"
            placeholder="7"
            className={inputClass}
            data-testid="overdue-scan-receipt-days"
          />
        </FormField>
      </div>
      {error && (
        <InlineAlert tone="danger" live="assertive" className="mt-3" testId="overdue-scan-error">
          {error}
        </InlineAlert>
      )}
      {result && (
        <div className="mt-4 space-y-3" data-testid="overdue-scan-result">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-bold ${
                result.dryRun ? 'bg-slate-100 text-slate-700' : 'bg-emerald-100 text-emerald-800'
              }`}
              data-testid="overdue-scan-mode"
            >
              {result.dryRun ? t('Dry run', '演练') : t('Enqueued', '已入队')}
            </span>
            <span className="text-[11px] text-[var(--muted)]">
              {t('As of', '扫描时点')} {fmtDateTime(result.asOf)} · {t('Grace', '宽限')} {result.graceHours}h · {t('Receipt threshold', '签收阈值')}{' '}
              {result.receiptOverdue?.thresholdDays ?? '—'}d
            </span>
          </div>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
            {[
              { label: t('Scanned', '扫描'), value: result.scanned, testId: 'overdue-scan-scanned' },
              { label: t('Overdue orders', '逾期订单'), value: result.orders.length, testId: 'overdue-scan-overdue-count' },
              { label: t('Enqueued', '已入队'), value: result.enqueued, testId: 'overdue-scan-enqueued' },
              { label: t('Deduped', '已去重'), value: result.deduped, testId: 'overdue-scan-deduped' },
              { label: t('Receipt overdue', '签收超期'), value: result.receiptOverdue?.count ?? 0, testId: 'overdue-scan-receipt-count' },
            ].map(item => (
              <div key={item.testId} className="rounded-xl border border-[var(--line)] bg-white px-3 py-2" data-testid={item.testId}>
                <div className="text-[10px] text-[var(--muted)]">{item.label}</div>
                <div className="text-sm font-bold tabular-nums">{item.value}</div>
              </div>
            ))}
          </div>
          {result.dryRun && (
            <InlineAlert tone="info" testId="overdue-scan-dry-run-note">
              {t(
                'Dry run: no reminders were enqueued and no case events were written. Uncheck "Dry run" and run again to enqueue reminders.',
                '演练模式：未入队任何提醒，也未写入售后事件；取消“演练”后重新执行才会入队提醒。'
              )}
            </InlineAlert>
          )}
          {!result.dryRun && result.enqueued > 0 && (
            <InlineAlert tone="success" testId="overdue-scan-enqueued-note">
              {t(
                `Enqueued ${result.enqueued} reminder(s); ${result.deduped} already reminded today were deduped. Recipients see them in the notification center.`,
                `已入队 ${result.enqueued} 条提醒；${result.deduped} 条今日已提醒被去重；接收人可在通知中心查看。`
              )}
            </InlineAlert>
          )}
          <div className="rounded-xl border border-[var(--line)] bg-white p-3" data-testid="overdue-scan-orders">
            <div className="mb-1.5 text-[11px] font-bold">{t('Overdue shipment orders', '出货逾期订单')}</div>
            {result.orders.length === 0 ? (
              <div className="text-[11px] text-[var(--muted)]" data-testid="overdue-scan-orders-empty">
                {t('No orders are overdue for shipment.', '暂无出货逾期订单。')}
              </div>
            ) : (
              <ul className="space-y-1.5">
                {result.orders.map(order => (
                  <li
                    key={order.orderId}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--line)] bg-[var(--subtle-bg)]/40 px-2.5 py-1.5 text-[11px]"
                    data-testid={`overdue-scan-order-${order.orderId}`}
                  >
                    <div className="min-w-0">
                      <span className="font-mono font-bold">{order.orderNo}</span>
                      <span className="ml-2 text-[var(--muted)]">{order.companyName ?? '—'}</span>
                      <div className="mt-0.5 text-[10px] text-[var(--muted)]">
                        {t('Due', '应出货')} {fmtDate(order.dueDate ?? order.promisedShipDate ?? order.expectedShipDate)} ·{' '}
                        {t('Overdue', '逾期')} {order.daysOverdue ?? 0}d / {order.hoursOverdue ?? 0}h
                        {order.promisedShipDate ? ` · ${t('Promised', '承诺')} ${fmtDate(order.promisedShipDate)}` : ''}
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-1">
                      {order.fulfillmentState && <FinanceBadge kind="fulfillment" value={order.fulfillmentState} />}
                      {order.status && <FinanceBadge kind="orderStatus" value={order.status} />}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
          {result.receiptOverdue && (
            <div className="rounded-xl border border-[var(--line)] bg-white p-3" data-testid="overdue-scan-receipts">
              <div className="mb-1.5 text-[11px] font-bold">
                {t('Receipt overdue (shipped, awaiting receipt confirmation)', '签收超期（已发货、待签收确认）')} · {result.receiptOverdue.count ?? result.receiptOverdue.orders.length}
              </div>
              {result.receiptOverdue.orders.length === 0 ? (
                <div className="text-[11px] text-[var(--muted)]" data-testid="overdue-scan-receipts-empty">
                  {t('No shipped orders are awaiting receipt beyond the threshold.', '暂无超过阈值的待签收订单。')}
                </div>
              ) : (
                <ul className="space-y-1.5">
                  {result.receiptOverdue.orders.map(order => (
                    <li
                      key={order.orderId}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--line)] bg-[var(--subtle-bg)]/40 px-2.5 py-1.5 text-[11px]"
                      data-testid={`overdue-scan-receipt-${order.orderId}`}
                    >
                      <span className="font-mono font-bold">{order.orderNo}</span>
                      <span className="text-[10px] text-[var(--muted)]">
                        {t('Shipped', '发货')} {order.shippedAt ? fmtDate(order.shippedAt) : '—'} · {t('Days since shipped', '发货天数')} {order.daysSinceShipped ?? '—'}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
          {result.customerConfirmation && (
            <div className="rounded-xl border border-[var(--line)] bg-white p-3 text-[11px]" data-testid="overdue-scan-customer-confirmation">
              <div className="mb-1.5 font-bold">{t('Customer confirmation accounting (conservative legacy policy)', '客户确认口径（沿用保守口径）')}</div>
              <div className="flex flex-wrap gap-x-4 gap-y-1 text-[var(--muted)]">
                <span>{t('Completed orders', '已完成订单')}: <b className="text-[var(--ink)]">{result.customerConfirmation.completedOrders ?? '—'}</b></span>
                <span>{t('Customer-confirmed', '客户确认收货')}: <b className="text-[var(--ink)]">{result.customerConfirmation.customerConfirmedOrders ?? '—'}</b></span>
                <span>{t('Internally confirmed', '内部签收')}: <b className="text-[var(--ink)]">{result.customerConfirmation.internallyConfirmedOrders ?? '—'}</b></span>
                <span>{t('Awaiting receipt', '待签收')}: <b className="text-[var(--ink)]">{result.customerConfirmation.awaitingReceiptOrders ?? '—'}</b></span>
              </div>
              <p className="mt-1.5 text-[10px] leading-relaxed text-[var(--muted)]">
                {t(
                  'Internal confirmation with evidence and customer confirmation remain separate facts; an internal delivery confirmation does not imply the customer confirmed receipt. The scan never changes order status.',
                  '内部凭证据签收与客户确认收货仍为两个独立事实；内部签收不代表客户已确认收货；扫描不会修改订单状态。'
                )}
              </p>
            </div>
          )}
        </div>
      )}
    </SectionCard>
  );
};

/* -------------------------------------------------------------------------- */
/* After-sales overdue scan                                                   */
/* -------------------------------------------------------------------------- */

/** Mirrors backend AFTER_SALES_READ_PERMISSIONS (the scan reuses readPerm). */
const AFTER_SALES_SCAN_PERMISSIONS = [
  'after_sales.register',
  'after_sales.liability.confirm',
  'orders.read_all',
  'sales.read_all',
  'analytics.read',
];

export interface AfterSalesOverdueScanCardProps {
  can: (permission: string) => boolean;
  onScanned?: (result: AfterSalesOverdueScanResultDto) => void;
}

export const AfterSalesOverdueScanCard: React.FC<AfterSalesOverdueScanCardProps> = ({ can, onScanned }) => {
  const { t } = useInternalLanguage();
  const canScan = AFTER_SALES_SCAN_PERMISSIONS.some(permission => can(permission));
  const [dryRun, setDryRun] = useState(true);
  const [olderThanDays, setOlderThanDays] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<AfterSalesOverdueScanResultDto | null>(null);

  if (!canScan) return null;

  const run = async () => {
    if (busy) return;
    setError('');
    const days = parseOptionalInt(olderThanDays, 1, 365);
    if (days === null) {
      setError(t('Older-than days must be an integer between 1 and 365.', '超期天数须为 1–365 的整数。'));
      return;
    }
    setBusy(true);
    try {
      const next = await runAfterSalesOverdueScan({ dryRun, ...(days !== undefined ? { olderThanDays: days } : {}) });
      setResult(next);
      onScanned?.(next);
    } catch (caught) {
      setError(
        t(
          `The after-sales overdue scan failed: ${caught instanceof Error ? caught.message : 'unknown error'}`,
          `售后逾期扫描失败：${caught instanceof Error ? caught.message : '未知错误'}`
        )
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <SectionCard
      title={t('After-sales overdue reminders', '售后超期提醒')}
      description={t(
        'Scans open after-sales cases older than the threshold (default server setting: 7 days) and enqueues one daily reminder per case to the current salesperson, liability-confirm managers and admin (deduped per day). A system NOTE_ADDED event is recorded only when a reminder is actually inserted. Preview with dry run first; reminders never change case status or stock.',
        '扫描超过阈值（服务端默认 7 天）的未结案售后单，为每单加入每日提醒给当前业务员、责任确认经理与管理员（按天去重）；仅在实际入队提醒时写入系统 NOTE_ADDED 事件；可先演练预览；提醒不会修改售后状态或库存。'
      )}
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <label className="inline-flex items-center gap-1.5 text-[11px] text-[var(--ink)]">
            <input type="checkbox" checked={dryRun} onChange={event => setDryRun(event.target.checked)} data-testid="after-sales-overdue-dry-run" />
            {t('Dry run (preview only)', '演练（仅预览）')}
          </label>
          <button
            type="button"
            className="fo-btn fo-btn-primary min-h-[38px] text-[11px] inline-flex items-center gap-1.5"
            onClick={() => void run()}
            disabled={busy}
            data-testid="after-sales-overdue-scan-run"
          >
            {busy ? <RefreshCw className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />}
            {busy ? t('Scanning…', '扫描中…') : t('Run overdue scan', '执行逾期扫描')}
          </button>
        </div>
      }
      testId="after-sales-overdue-panel"
    >
      <FormField
        id="after-sales-overdue-days"
        label={t('Case older than days (optional)', '售后单超过天数（选填）')}
        hint={t('Defaults to the server setting (7 when unset). Range 1–365.', '留空使用服务端配置（未配置为 7）；范围 1–365。')}
      >
        <input
          id="after-sales-overdue-days"
          value={olderThanDays}
          onChange={event => setOlderThanDays(event.target.value)}
          inputMode="numeric"
          placeholder="7"
          className={`${inputClass} max-w-[140px]`}
          data-testid="after-sales-overdue-days"
        />
      </FormField>
      {error && (
        <InlineAlert tone="danger" live="assertive" className="mt-3" testId="after-sales-overdue-error">
          {error}
        </InlineAlert>
      )}
      {result && (
        <div className="mt-4 space-y-3" data-testid="after-sales-overdue-result">
          <div className="flex flex-wrap items-center gap-2 text-[11px] text-[var(--muted)]">
            <span
              className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-bold ${
                result.dryRun ? 'bg-slate-100 text-slate-700' : 'bg-emerald-100 text-emerald-800'
              }`}
              data-testid="overdue-scan-mode"
            >
              {result.dryRun ? t('Dry run', '演练') : t('Enqueued', '已入队')}
            </span>
            <span>
              {t('As of', '扫描时点')} {fmtDateTime(result.asOf)} · {t('Older than', '超过')} {result.olderThanDays}d · {t('Scanned', '扫描')} {result.scanned} ·{' '}
              {t('Enqueued', '已入队')} {result.enqueued} · {t('Deduped', '已去重')} {result.deduped}
            </span>
          </div>
          {result.dryRun && (
            <InlineAlert tone="info" testId="after-sales-overdue-dry-run-note">
              {t('Dry run: no reminders were enqueued and no case events were written.', '演练模式：未入队任何提醒，也未写入售后事件。')}
            </InlineAlert>
          )}
          {!result.dryRun && result.enqueued > 0 && (
            <InlineAlert tone="success" testId="after-sales-overdue-enqueued-note">
              {t(
                `Enqueued ${result.enqueued} reminder(s); ${result.deduped} already reminded today were deduped.`,
                `已入队 ${result.enqueued} 条提醒；${result.deduped} 条今日已提醒被去重。`
              )}
            </InlineAlert>
          )}
          <div className="rounded-xl border border-[var(--line)] bg-white p-3" data-testid="after-sales-overdue-cases">
            <div className="mb-1.5 text-[11px] font-bold">{t('Overdue cases', '超期售后单')}</div>
            {result.cases.length === 0 ? (
              <div className="text-[11px] text-[var(--muted)]" data-testid="after-sales-overdue-cases-empty">
                {t('No open after-sales cases are overdue.', '暂无超期的未结案售后单。')}
              </div>
            ) : (
              <ul className="space-y-1.5">
                {result.cases.map((item: AfterSalesOverdueCaseDto) => (
                  <li
                    key={item.caseId}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--line)] bg-[var(--subtle-bg)]/40 px-2.5 py-1.5 text-[11px]"
                    data-testid={`after-sales-overdue-case-${item.caseId}`}
                  >
                    <div className="min-w-0">
                      <span className="font-mono font-bold">{item.orderNo}</span>
                      <span className="ml-2 text-[var(--muted)]">{item.companyName ?? '—'}</span>
                      <div className="mt-0.5 text-[10px] text-[var(--muted)]">
                        {t('Open', '开启')} {fmtDate(item.openedAt)} · {t('Age', '已持续')} {item.ageDays}d · {item.summary ?? ''}
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-1">
                      <span className="rounded-full border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[10px] font-bold text-amber-900">
                        {t('Overdue', '超期')} {item.ageDays}d
                      </span>
                      {item.status && <FinanceBadge kind="afterSales" value={item.status} />}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
      {!result && !error && (
        <EmptyBlock testId="after-sales-overdue-hint">
          {t('Run the scan to preview overdue open cases; dry run is on by default.', '执行扫描可预览超期的未结案售后单；默认开启演练模式。')}
        </EmptyBlock>
      )}
    </SectionCard>
  );
};

export default ShipmentOverdueScanCard;
