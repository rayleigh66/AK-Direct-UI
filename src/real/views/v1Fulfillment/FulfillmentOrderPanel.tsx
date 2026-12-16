/**
 * P24–P27 · Fulfilment panel for the unified order drawer.
 *
 * Shows finance/risk/dispatch prechecks, per-warehouse reservation lines,
 * dispatch history, packing (P25), logistics history + delivery evidence
 * (P27) and embeds the documents panel (P26). `scope === 'customer'` renders
 * the four-language public progress panel instead.
 *
 * Exported for OrderDrawer shell:
 *   <FulfillmentOrderPanel orderId={id} scope="admin" can={can} onChanged={refresh} />
 */
import React, { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  MapPin,
  PackageCheck,
  RefreshCw,
  Send,
  Truck,
  XCircle,
} from 'lucide-react';
import { useInternalLanguage } from '../../internalLanguage';
import { useAsyncData } from '../../components/v1Ops/useAsyncData';
import { SectionCard } from '../../components/v1Ops/SectionCard';
import { ConfirmDialog } from '../../components/v1Ops/ConfirmDialog';
import { FormField } from '../../components/v1Ops/FormField';
import { EmptyState, ErrorState, InlineAlert, LoadingState } from '../../components/v1Ops/states';
import {
  confirmDelivery,
  createDispatch,
  getOrderFulfillment,
  listRiskFreezes,
  makeIdempotencyKey,
  updateOrderLogistics,
  uploadFulfillmentAttachment,
} from '../../api/v1Finance';
import type {
  AttachmentRefDto,
  DispatchDto,
  FulfillmentEventDto,
  LogisticsDto,
  LogisticsHistoryEntryDto,
  OrderFulfillmentDetailDto,
  RiskFreezeDto,
  V1FinanceScope,
} from '../../typesV1Finance';
import {
  AccessDenied,
  DownloadButton,
  EmptyBlock,
  FinanceBadge,
  PanelError,
  SubHeading,
  VoucherField,
  financeErrorMessage,
  fmtDate,
  fmtDateTime,
  fulfillmentEventLabel,
  inputClass,
  toLocalDateTimeInput,
  localDateTimeToIso,
  usd,
} from '../v1Finance/financeShared';
import { PackingEditor } from './PackingEditor';
import { DocumentsOrderPanel } from './DocumentsOrderPanel';
import { FulfillmentAnomaliesSection } from './FulfillmentAnomaliesSection';
import { CustomerOrderFulfillmentPanel } from './CustomerOrderFulfillmentPanel';

export interface FulfillmentOrderPanelProps {
  orderId: string;
  scope?: 'admin' | 'sales' | 'customer';
  can: (permission: string) => boolean;
  onChanged?: () => void;
}

// Mirrors backend FULFILLMENT_READ_PERMISSIONS (routes.ts) so any viewer who
// may read the order detail sees the panel; write actions stay gated by their
// dedicated permission below.
const FULFILLMENT_PERMISSIONS = [
  'fulfillment.dispatch',
  'fulfillment.pack',
  'fulfillment.document.write',
  'fulfillment.logistics.write',
  'fulfillment.template.manage',
  'fulfillment.defaults.manage',
  'after_sales.register',
  'after_sales.liability.confirm',
  'inventory.correction.request',
  'inventory.correction.approve',
  'inventory.correction.execute',
  'orders.read_all',
  'sales.read_all',
  'sales.read_assigned',
  'orders.operate_on_behalf',
];

/* -------------------------------------------------------------------------- */
/* Dispatch dialog (also reused by the dispatch workbench)                    */
/* -------------------------------------------------------------------------- */

export interface DispatchDialogProps {
  detail: OrderFulfillmentDetailDto;
  scope?: V1FinanceScope;
  onClose: () => void;
  onDone: (dispatch: DispatchDto) => void;
}

export const DispatchDialog: React.FC<DispatchDialogProps> = ({ detail, scope = 'admin', onClose, onDone }) => {
  const { t } = useInternalLanguage();
  const warehouseGroups = useMemo(() => {
    const map = new Map<string, { warehouseId: string; label: string; lines: OrderFulfillmentDetailDto['reservationLines'] }>();
    for (const line of detail.reservationLines) {
      if (line.remainingQuantity <= 0) continue;
      const existing = map.get(line.warehouseId);
      const label = `${line.warehouseCode ? `${line.warehouseCode} · ` : ''}${line.warehouseName ?? line.warehouseId}`;
      if (existing) {
        existing.lines.push(line);
      } else {
        map.set(line.warehouseId, { warehouseId: line.warehouseId, label, lines: [line] });
      }
    }
    return [...map.values()];
  }, [detail.reservationLines]);

  const [warehouseId, setWarehouseId] = useState(warehouseGroups[0]?.warehouseId ?? '');
  const [quantities, setQuantities] = useState<Record<string, string>>(() => {
    const initial: Record<string, string> = {};
    for (const line of detail.reservationLines) initial[line.reservationLineId] = String(line.remainingQuantity);
    return initial;
  });
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const keyRef = useRef(makeIdempotencyKey('dispatch'));

  const group = warehouseGroups.find(item => item.warehouseId === warehouseId) ?? null;
  const submittedTotal = group
    ? group.lines.reduce((sum, line) => sum + (Number(quantities[line.reservationLineId]) || 0), 0)
    : 0;

  // Precheck list (server re-validates everything inside the transaction).
  const settled = detail.financialState === 'SETTLED';
  const riskNormal = detail.riskState === 'NORMAL';
  const requiredDocs = detail.requiredDocuments.filter(item => item.required);
  const docsReady = requiredDocs.every(item => item.satisfied) && (detail.missingDocuments ?? []).length === 0;
  const lockReady = Boolean(detail.fulfillmentLockedAt);
  const inventoryReady = ['FULFILLMENT_LOCKED', 'PARTIALLY_DISPATCHED'].includes(detail.inventoryState ?? '');
  const stateReady = ['READY', 'PACKING', 'PARTIALLY_DISPATCHED'].includes(detail.fulfillmentState ?? '');
  const checks: Array<{ ok: boolean; label: string; hint?: string }> = [
    { ok: settled, label: t('Order settled in full', '订单已整单结清'), hint: t('financial_state = SETTLED', 'financial_state = SETTLED') },
    { ok: riskNormal, label: t('No risk freeze or anomaly block', '无风险冻结/异常阻断'), hint: t('risk_state = NORMAL', 'risk_state = NORMAL') },
    { ok: lockReady && inventoryReady, label: t('Reservation locked for fulfilment', '预留已进入履约锁定'), hint: t('fulfillment_locked_at set', '已设置履约锁定') },
    { ok: stateReady, label: t('Fulfilment state allows dispatch', '履约状态允许出库'), hint: detail.fulfillmentState ?? '—' },
    {
      ok: docsReady,
      label: requiredDocs.length
        ? t('Required PI/CI/PL issued & published', '必需 PI/CI/PL 已出具并发布')
        : t('No required-document rule configured', '未配置必需单据规则'),
      hint: requiredDocs.length ? requiredDocs.map(item => `${item.docType}:${item.satisfied ? '✓' : '✗'}`).join(' ') : undefined,
    },
  ];
  const blocked = checks.some(check => !check.ok);

  const submit = async () => {
    if (busy || blocked || !group) return;
    const lines = group.lines
      .map(line => ({ reservationLineId: line.reservationLineId, quantity: Math.trunc(Number(quantities[line.reservationLineId]) || 0) }))
      .filter(line => line.quantity > 0);
    if (lines.length === 0) {
      setError(t('Enter a dispatch quantity for at least one line.', '请至少为一行填写大于 0 的出库数量。'));
      return;
    }
    const over = group.lines.find(line => (Number(quantities[line.reservationLineId]) || 0) > line.remainingQuantity);
    if (over) {
      setError(
        t(
          `${over.skuCode} quantity exceeds the remaining reserved quantity (${over.remainingQuantity}).`,
          `${over.skuCode} 出库数量超过剩余预留（${over.remainingQuantity}）。`
        )
      );
      return;
    }
    setBusy(true);
    setError('');
    try {
      const dispatch = await createDispatch(
        detail.orderId,
        { warehouseId, lines, ...(note.trim() ? { note: note.trim() } : {}), idempotencyKey: keyRef.current },
        scope
      );
      onDone(dispatch);
    } catch (caught) {
      setError(financeErrorMessage(caught, t));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[100] flex items-end justify-center bg-black/40 sm:items-center sm:p-4" role="dialog" aria-modal="true" aria-label={t('Register actual dispatch', '登记实际出库')}>
      <div className="relative z-10 flex max-h-[94dvh] w-full max-w-3xl flex-col overflow-hidden rounded-t-2xl bg-white shadow-2xl sm:rounded-2xl">
        <div className="flex items-start justify-between gap-2 border-b border-[var(--line)] px-4 py-3">
          <div>
            <h2 className="text-sm font-extrabold">{t('Register actual dispatch', '登记实际出库')}</h2>
            <p className="mt-0.5 text-[11px] leading-relaxed text-[var(--muted)]">
              {t(
                'One warehouse per dispatch. Stock on hand/reserved is deducted atomically; partial warehouses never mark the order shipped for the customer.',
                '每次登记一个仓库的实际出库，原子扣减在手/预留；仅部分仓库出库不会向客户显示已发货。'
              )}
            </p>
          </div>
          <button type="button" className="fo-btn min-h-[36px] text-xs" onClick={onClose} disabled={busy}>
            {t('Close', '关闭')}
          </button>
        </div>
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-4">
          <div className="rounded-xl border border-[var(--line)] bg-[var(--subtle-bg)]/50 p-3" data-testid="dispatch-precheck">
            <SubHeading title={t('Pre-dispatch checks', '出库前校验')} hint={t('The server re-checks all of these inside the transaction; a failed check rejects the whole dispatch with no partial deduction.', '服务端会在事务内重新校验；任一项不满足将整单拒绝，不会部分扣减。')} />
            <ul className="grid gap-1.5 sm:grid-cols-2">
              {checks.map(check => (
                <li key={check.label} className={`flex items-start gap-1.5 text-[11px] ${check.ok ? 'text-emerald-800' : 'text-rose-800'}`}>
                  {check.ok ? <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" /> : <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />}
                  <span>
                    {check.label}
                    {check.hint && <span className="ml-1 text-[10px] text-[var(--muted)]">({check.hint})</span>}
                  </span>
                </li>
              ))}
            </ul>
            {(detail.blockers ?? []).length > 0 && (
              <div className="mt-2 text-[11px] font-semibold text-rose-800">
                {t('Server blockers', '服务端阻断原因')}: {(detail.blockers ?? []).join(', ')}
              </div>
            )}
          </div>

          {warehouseGroups.length === 0 ? (
            <EmptyBlock testId="dispatch-no-remaining">
              {t('No reserved quantity remains for dispatch. All warehouses are fully dispatched or the reservation is not locked.', '没有剩余可出库的预留数量：各仓已全部出库或预留尚未锁定。')}
            </EmptyBlock>
          ) : (
            <>
              <FormField id="dispatch-warehouse" label={t('Warehouse', '出库仓库')} required hint={t('Each warehouse is registered as a separate actual dispatch; retries with the same idempotency key do not deduct twice.', '每个仓库单独登记实际出库；同一幂等键重试不会重复扣减。')}>
                <select id="dispatch-warehouse" value={warehouseId} onChange={event => setWarehouseId(event.target.value)} className={inputClass} data-testid="dispatch-warehouse">
                  {warehouseGroups.map(item => (
                    <option key={item.warehouseId} value={item.warehouseId}>
                      {item.label} ({item.lines.length} {t('lines', '行')})
                    </option>
                  ))}
                </select>
              </FormField>
              {group && (
                <div className="overflow-x-auto rounded-xl border border-[var(--line)]">
                  <table className="fo-table w-full min-w-[620px] text-xs" data-testid="dispatch-lines-table">
                    <thead>
                      <tr>
                        <th>{t('SKU / product', 'SKU / 商品')}</th>
                        <th className="text-right">{t('Reserved', '预留')}</th>
                        <th className="text-right">{t('Dispatched', '已出库')}</th>
                        <th className="text-right">{t('Remaining', '剩余')}</th>
                        <th className="text-right">{t('Dispatch now', '本次出库')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {group.lines.map(line => (
                        <tr key={line.reservationLineId} data-testid={`dispatch-line-${line.reservationLineId}`}>
                          <td>
                            <div className="font-mono text-[11px] font-bold">{line.skuCode}</div>
                            <div className="text-[10px] text-[var(--muted)]">
                              {[line.productCode, line.colorName, line.productTitle].filter(Boolean).join(' · ')}
                            </div>
                          </td>
                          <td className="text-right tabular-nums">{line.reservedQuantity}</td>
                          <td className="text-right tabular-nums">{line.dispatchedQuantity}</td>
                          <td className="text-right tabular-nums font-bold">{line.remainingQuantity}</td>
                          <td className="text-right">
                            <input
                              type="number"
                              min="0"
                              max={line.remainingQuantity}
                              step="1"
                              value={quantities[line.reservationLineId] ?? ''}
                              onChange={event => setQuantities(prev => ({ ...prev, [line.reservationLineId]: event.target.value }))}
                              aria-label={t(`Dispatch quantity for ${line.skuCode}`, `${line.skuCode} 本次出库数量`)}
                              className="fo-input min-h-[38px] w-24 text-right text-xs"
                              data-testid={`dispatch-qty-${line.reservationLineId}`}
                            />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--line)] bg-[var(--subtle-bg)]/50 px-3 py-2 text-[11px]">
                    <span>
                      {t('Dispatch total for this warehouse', '本仓本次出库合计')}: <b>{submittedTotal}</b> PCS
                    </span>
                    <span className="text-[var(--muted)]">
                      {t('Lines left at 0 stay reserved and are not dispatched.', '数量为 0 的行保留预留、不出库。')}
                    </span>
                  </div>
                </div>
              )}
              <FormField id="dispatch-note" label={t('Dispatch note (optional)', '出库备注（可选）')}>
                <input id="dispatch-note" value={note} onChange={event => setNote(event.target.value)} maxLength={500} className={inputClass} data-testid="dispatch-note" />
              </FormField>
              <InlineAlert tone="warning">
                {t(
                  'If goods physically left the warehouse but registration failed, do NOT register another dispatch. Use an inventory correction or finance anomaly to handle the difference.',
                  '若货物已实际离仓但登记失败，请勿重复登记出库；请通过库存更正或财务异常流程处理差异。'
                )}
              </InlineAlert>
            </>
          )}
          {error && (
            <InlineAlert tone="danger" live="assertive" testId="dispatch-error">
              {error}
            </InlineAlert>
          )}
        </div>
        <div className="flex items-center justify-end gap-2 border-t border-[var(--line)] bg-[var(--subtle-bg)]/50 px-4 py-3">
          <button type="button" className="fo-btn min-h-[42px]" onClick={onClose} disabled={busy}>
            {t('Cancel', '取消')}
          </button>
          <button
            type="button"
            onClick={() => void submit()}
            disabled={busy || blocked || warehouseGroups.length === 0}
            data-testid="dispatch-submit"
            className="fo-btn fo-btn-primary min-h-[42px] inline-flex items-center gap-1.5 disabled:opacity-50"
          >
            {busy ? <RefreshCw className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <PackageCheck className="h-3.5 w-3.5" aria-hidden="true" />}
            {t('Register dispatch', '登记出库')}
          </button>
        </div>
      </div>
    </div>
  );
};

/* -------------------------------------------------------------------------- */
/* Logistics dialog                                                           */
/* -------------------------------------------------------------------------- */

export interface LogisticsDialogProps {
  orderId: string;
  scope?: V1FinanceScope;
  current: LogisticsDto | null;
  history: LogisticsHistoryEntryDto[];
  onClose: () => void;
  onDone: () => void;
}

const LOGISTICS_STATUSES = ['PENDING', 'IN_TRANSIT', 'DELIVERED', 'EXCEPTION'];
const TRANSPORT_MODES = ['Express', 'Air', 'Sea', 'Customer Pickup', 'Other'];

export const LogisticsDialog: React.FC<LogisticsDialogProps> = ({ orderId, scope = 'admin', current, history, onClose, onDone }) => {
  const { t } = useInternalLanguage();
  const [transportMode, setTransportMode] = useState(current?.transportMode ?? 'Sea');
  const [carrier, setCarrier] = useState(current?.carrier ?? '');
  const [forwarder, setForwarder] = useState(current?.forwarder ?? '');
  const [trackingNo, setTrackingNo] = useState(current?.trackingNo ?? '');
  const [trackingUrl, setTrackingUrl] = useState(current?.trackingUrl ?? '');
  const [etaDate, setEtaDate] = useState(current?.etaDate ?? '');
  const [status, setStatus] = useState(current?.status ?? 'PENDING');
  const [promisedShipDate, setPromisedShipDate] = useState(current?.promisedShipDate ?? '');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const keyRef = useRef(makeIdempotencyKey('logistics'));

  const submit = async () => {
    if (busy) return;
    if (trackingUrl.trim() && !/^https?:\/\//i.test(trackingUrl.trim())) {
      setError(t('The tracking URL must start with http:// or https://.', '物流链接必须以 http:// 或 https:// 开头。'));
      return;
    }
    setBusy(true);
    setError('');
    try {
      await updateOrderLogistics(
        orderId,
        {
          transportMode,
          carrier: carrier.trim(),
          forwarder: forwarder.trim(),
          trackingNo: trackingNo.trim(),
          trackingUrl: trackingUrl.trim() ? trackingUrl.trim() : null,
          etaDate: etaDate || null,
          status,
          promisedShipDate: promisedShipDate || null,
          ...(note.trim() ? { note: note.trim() } : {}),
          idempotencyKey: keyRef.current,
        },
        scope
      );
      onDone();
    } catch (caught) {
      setError(financeErrorMessage(caught, t));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[100] flex items-end justify-center bg-black/40 sm:items-center sm:p-4" role="dialog" aria-modal="true" aria-label={t('Edit logistics', '维护物流信息')}>
      <div className="relative z-10 flex max-h-[94dvh] w-full max-w-2xl flex-col overflow-hidden rounded-t-2xl bg-white shadow-2xl sm:rounded-2xl">
        <div className="flex items-start justify-between gap-2 border-b border-[var(--line)] px-4 py-3">
          <div>
            <h2 className="text-sm font-extrabold">{t('Logistics & promised ship date', '物流信息与承诺出货日')}</h2>
            <p className="mt-0.5 text-[11px] leading-relaxed text-[var(--muted)]">
              {t('Every change appends a history version and audit record. Editing logistics never changes dispatch, stock or finance facts. It never auto-completes delivery.', '每次修改都会追加历史版本与审计记录；物流修改不影响出库/库存/财务事实，也不会自动完成签收。')}
            </p>
          </div>
          <button type="button" className="fo-btn min-h-[36px] text-xs" onClick={onClose} disabled={busy}>
            {t('Close', '关闭')}
          </button>
        </div>
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <FormField id="logistics-mode" label={t('Transport mode', '运输方式')} required>
              <select id="logistics-mode" value={transportMode} onChange={event => setTransportMode(event.target.value as typeof transportMode)} className={inputClass} data-testid="logistics-mode">
                {TRANSPORT_MODES.map(mode => (
                  <option key={mode} value={mode}>
                    {mode}
                  </option>
                ))}
              </select>
            </FormField>
            <FormField id="logistics-status" label={t('Logistics status', '物流状态')} required>
              <select id="logistics-status" value={status} onChange={event => setStatus(event.target.value as typeof status)} className={inputClass} data-testid="logistics-status">
                {LOGISTICS_STATUSES.map(value => (
                  <option key={value} value={value}>
                    {value}
                  </option>
                ))}
              </select>
            </FormField>
            <FormField id="logistics-carrier" label={t('Carrier', '承运商')}>
              <input id="logistics-carrier" value={carrier} onChange={event => setCarrier(event.target.value)} maxLength={120} className={inputClass} data-testid="logistics-carrier" />
            </FormField>
            <FormField id="logistics-forwarder" label={t('Forwarder', '货代')}>
              <input id="logistics-forwarder" value={forwarder} onChange={event => setForwarder(event.target.value)} maxLength={120} className={inputClass} data-testid="logistics-forwarder" />
            </FormField>
            <FormField id="logistics-tracking" label={t('Tracking number', '运单号')}>
              <input id="logistics-tracking" value={trackingNo} onChange={event => setTrackingNo(event.target.value)} maxLength={120} className={inputClass} data-testid="logistics-tracking" />
            </FormField>
            <FormField id="logistics-url" label={t('Tracking URL (http/https)', '物流链接（http/https）')}>
              <input id="logistics-url" value={trackingUrl} onChange={event => setTrackingUrl(event.target.value)} maxLength={500} className={inputClass} data-testid="logistics-url" placeholder="https://" />
            </FormField>
            <FormField id="logistics-eta" label={t('Estimated arrival (ETA)', '预计送达日期')}>
              <input id="logistics-eta" type="date" value={etaDate} onChange={event => setEtaDate(event.target.value)} className={inputClass} data-testid="logistics-eta" />
            </FormField>
            <FormField id="logistics-promised" label={t('Promised ship date', '承诺出货日')} hint={t('Used only for internal overdue reminders; overdue never releases stock or auto-cancels.', '仅用于内部出货逾期提醒；逾期不释放库存、不自动取消。')}>
              <input id="logistics-promised" type="date" value={promisedShipDate} onChange={event => setPromisedShipDate(event.target.value)} className={inputClass} data-testid="logistics-promised" />
            </FormField>
          </div>
          <FormField id="logistics-note" label={t('Change note (optional)', '变更备注（可选）')}>
            <input id="logistics-note" value={note} onChange={event => setNote(event.target.value)} maxLength={500} className={inputClass} data-testid="logistics-note" />
          </FormField>
          {history.length > 0 && (
            <div className="rounded-xl border border-[var(--line)] p-3" data-testid="logistics-history">
              <SubHeading title={t('Logistics history', '物流历史')} hint={t('Append-only before/after history of every change.', '每次变更的前后值追加记录。')} />
              <ol className="max-h-48 space-y-1.5 overflow-y-auto">
                {[...history].sort((a, b) => b.version - a.version).map(entry => (
                  <li key={`${entry.version}-${entry.createdAt}`} className="rounded-lg bg-[var(--subtle-bg)] px-2.5 py-1.5 text-[11px]">
                    <div className="flex flex-wrap items-baseline gap-x-2">
                      <span className="font-mono font-bold">v{entry.version}</span>
                      <span className="text-[10px] text-[var(--muted)]">{fmtDateTime(entry.createdAt)} · {entry.actorLabel ?? '—'}</span>
                      <span className="text-[10px] text-[var(--muted)]">{entry.changedFields.join(', ')}</span>
                    </div>
                    {Object.keys(entry.afterData ?? {}).length > 0 && (
                      <div className="mt-0.5 break-words text-[10px] text-[var(--muted)]">
                        {Object.entries(entry.afterData ?? {})
                          .filter(([, value]) => value !== null && value !== '' && typeof value !== 'object')
                          .map(([key, value]) => `${key}: ${String(value)}`)
                          .join(' · ')}
                      </div>
                    )}
                  </li>
                ))}
              </ol>
            </div>
          )}
          {error && (
            <InlineAlert tone="danger" live="assertive" testId="logistics-error">
              {error}
            </InlineAlert>
          )}
        </div>
        <div className="flex items-center justify-end gap-2 border-t border-[var(--line)] bg-[var(--subtle-bg)]/50 px-4 py-3">
          <button type="button" className="fo-btn min-h-[42px]" onClick={onClose} disabled={busy}>
            {t('Cancel', '取消')}
          </button>
          <button type="button" className="fo-btn fo-btn-primary min-h-[42px] inline-flex items-center gap-1.5" onClick={() => void submit()} disabled={busy} data-testid="logistics-submit">
            {busy && <RefreshCw className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />}
            {t('Save logistics', '保存物流信息')}
          </button>
        </div>
      </div>
    </div>
  );
};

/* -------------------------------------------------------------------------- */
/* Delivery confirmation dialog (real signed evidence required)               */
/* -------------------------------------------------------------------------- */

export interface DeliveryConfirmDialogProps {
  orderId: string;
  scope?: V1FinanceScope;
  onClose: () => void;
  onDone: () => void;
}

export const DeliveryConfirmDialog: React.FC<DeliveryConfirmDialogProps> = ({ orderId, scope = 'admin', onClose, onDone }) => {
  const { t } = useInternalLanguage();
  const [evidenceType, setEvidenceType] = useState<'SIGNED_POD' | 'COURIER_PROOF' | 'OTHER'>('SIGNED_POD');
  const [capturedAt, setCapturedAt] = useState(toLocalDateTimeInput());
  const [note, setNote] = useState('');
  const [voucher, setVoucher] = useState<AttachmentRefDto | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const keyRef = useRef(makeIdempotencyKey('delivery'));

  const submit = async () => {
    if (busy) return;
    if (!voucher) {
      setError(t('Upload real signed delivery evidence. Completion without evidence is rejected.', '请上传真实签收凭证；无凭证不得完成签收。'));
      return;
    }
    setBusy(true);
    setError('');
    try {
      await confirmDelivery(
        orderId,
        {
          evidenceType,
          voucher,
          capturedAt: localDateTimeToIso(capturedAt),
          ...(note.trim() ? { note: note.trim() } : {}),
          idempotencyKey: keyRef.current,
        },
        scope
      );
      onDone();
    } catch (caught) {
      setError(financeErrorMessage(caught, t));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[100] flex items-end justify-center bg-black/40 sm:items-center sm:p-4" role="dialog" aria-modal="true" aria-label={t('Complete delivery with evidence', '凭签收凭证完成签收')}>
      <div className="relative z-10 w-full max-w-lg overflow-hidden rounded-t-2xl bg-white shadow-2xl sm:rounded-2xl">
        <div className="flex items-start justify-between gap-2 border-b border-[var(--line)] px-4 py-3">
          <div>
            <h2 className="text-sm font-extrabold">{t('Complete delivery with real evidence', '凭真实凭证完成签收')}</h2>
            <p className="mt-0.5 text-[11px] leading-relaxed text-[var(--muted)]">
              {t('Requires the order to be fully dispatched (SHIPPED). Delivery is never completed by timeout; customer confirmation or real signed evidence is required.', '要求订单已全部出库（SHIPPED）；不会按超时自动完成，必须由客户确认或真实签收证据完成。')}
            </p>
          </div>
          <button type="button" className="fo-btn min-h-[36px] text-xs" onClick={onClose} disabled={busy}>
            {t('Close', '关闭')}
          </button>
        </div>
        <div className="space-y-3 px-4 py-4">
          <FormField id="delivery-type" label={t('Evidence type', '签收凭证类型')} required>
            <select id="delivery-type" value={evidenceType} onChange={event => setEvidenceType(event.target.value as typeof evidenceType)} className={inputClass} data-testid="delivery-type">
              <option value="SIGNED_POD">{t('Signed proof of delivery', '签收单')}</option>
              <option value="COURIER_PROOF">{t('Courier proof', '快递签收凭证')}</option>
              <option value="OTHER">{t('Other evidence', '其他凭证')}</option>
            </select>
          </FormField>
          <FormField id="delivery-captured" label={t('Signed / captured at', '签收时间')} required>
            <input id="delivery-captured" type="datetime-local" value={capturedAt} onChange={event => setCapturedAt(event.target.value)} className={inputClass} data-testid="delivery-captured" />
          </FormField>
          <FormField id="delivery-note" label={t('Note (optional)', '备注（可选）')}>
            <input id="delivery-note" value={note} onChange={event => setNote(event.target.value)} maxLength={500} className={inputClass} data-testid="delivery-note" />
          </FormField>
          <VoucherField
            id="delivery-voucher"
            label={t('Signed delivery evidence file', '签收凭证文件')}
            hint={t('Private attachment (PDF/JPG/PNG/WebP, ≤10 MB). The customer cannot see internal attachments; only the completion status is public.', '私有附件（PDF/JPG/PNG/WebP，≤10 MB）；客户不可见内部附件，仅可见完成状态。')}
            value={voucher}
            onChange={setVoucher}
            upload={file => uploadFulfillmentAttachment(file, 'delivery_evidence')}
            testId="delivery-voucher"
          />
          {error && (
            <InlineAlert tone="danger" live="assertive" testId="delivery-error">
              {error}
            </InlineAlert>
          )}
        </div>
        <div className="flex items-center justify-end gap-2 border-t border-[var(--line)] bg-[var(--subtle-bg)]/50 px-4 py-3">
          <button type="button" className="fo-btn min-h-[42px]" onClick={onClose} disabled={busy}>
            {t('Cancel', '取消')}
          </button>
          <button type="button" className="fo-btn fo-btn-primary min-h-[42px] inline-flex items-center gap-1.5" onClick={() => void submit()} disabled={busy} data-testid="delivery-submit">
            {busy && <RefreshCw className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />}
            {t('Complete delivery', '完成签收')}
          </button>
        </div>
      </div>
    </div>
  );
};

/* -------------------------------------------------------------------------- */
/* Fulfilment order panel                                                     */
/* -------------------------------------------------------------------------- */

export const FulfillmentOrderPanel: React.FC<FulfillmentOrderPanelProps> = ({ orderId, scope = 'admin', can, onChanged }) => {
  const { t } = useInternalLanguage();
  const customerMode = scope === 'customer';
  const readScope: V1FinanceScope = scope === 'sales' ? 'sales' : 'admin';
  const canAny = FULFILLMENT_PERMISSIONS.some(permission => can(permission));

  const state = useAsyncData(async () => {
    const [detail, freezes] = await Promise.all([
      getOrderFulfillment(orderId, readScope),
      listRiskFreezes({ orderId }).catch(() => [] as RiskFreezeDto[]),
    ]);
    return { detail, freezes };
  }, [orderId, scope, canAny], { enabled: !customerMode && canAny });

  const [notice, setNotice] = useState('');
  const [actionError, setActionError] = useState('');
  const [dispatchOpen, setDispatchOpen] = useState(false);
  const [packingOpen, setPackingOpen] = useState(false);
  const [logisticsOpen, setLogisticsOpen] = useState(false);
  const [deliveryOpen, setDeliveryOpen] = useState(false);

  const refresh = (message?: string) => {
    if (message) {
      setNotice(message);
      setActionError('');
    }
    state.reload();
    onChanged?.();
  };

  if (customerMode) {
    return <CustomerOrderFulfillmentPanel orderId={orderId} />;
  }
  if (!canAny) {
    return <AccessDenied required="fulfillment.dispatch / fulfillment.pack / fulfillment.logistics.write" />;
  }
  if (state.error && !state.data) {
    return (
      <ErrorState
        title={t('Fulfilment details could not be loaded', '履约明细加载失败')}
        message={financeErrorMessage(state.error, t)}
        onRetry={state.reload}
        testId="fulfillment-order-panel-error"
      />
    );
  }
  if (!state.data) {
    return <LoadingState variant="section" label={t('Loading fulfilment details…', '正在加载履约明细…')} />;
  }

  const detail = state.data.detail;
  const freezes = state.data.freezes ?? [];
  const activeFreezes = freezes.filter(freeze => freeze.status === 'ACTIVE');
  const remainingLines = detail.reservationLines.filter(line => line.remainingQuantity > 0);
  const warehouses = [...new Set(detail.reservationLines.map(line => line.warehouseCode ?? line.warehouseId))];
  const dispatchedWarehouses = new Set(detail.dispatches.filter(dispatch => dispatch.status === 'POSTED').map(dispatch => dispatch.warehouseCode ?? dispatch.warehouseId));
  // Writes require their dedicated backend permission (orders.read_all is read-only).
  const canDispatch = can('fulfillment.dispatch');
  const canPack = can('fulfillment.pack');
  const canLogistics = can('fulfillment.logistics.write');
  const shipped = detail.status === 'SHIPPED' || detail.fulfillmentState === 'DISPATCHED' || detail.fulfillmentState === 'DELIVERED' || detail.fulfillmentState === 'COMPLETED';
  const completed = detail.status === 'COMPLETED' || detail.fulfillmentState === 'COMPLETED';
  const docsReadyForDispatch =
    detail.requiredDocuments.every(item => !item.required || item.satisfied) &&
    (detail.missingDocuments ?? []).length === 0;
  const dispatchStateReady = ['READY', 'PACKING', 'PARTIALLY_DISPATCHED'].includes(detail.fulfillmentState ?? '');
  const inventoryReadyForDispatch = ['FULFILLMENT_LOCKED', 'PARTIALLY_DISPATCHED'].includes(detail.inventoryState ?? '');
  const dispatchBlocked =
    detail.financialState !== 'SETTLED' ||
    detail.riskState !== 'NORMAL' ||
    activeFreezes.length > 0 ||
    !detail.fulfillmentLockedAt ||
    !inventoryReadyForDispatch ||
    !dispatchStateReady ||
    !docsReadyForDispatch ||
    remainingLines.length === 0;
  const packingLocked = detail.packing.locked || shipped;

  const events: FulfillmentEventDto[] = detail.events ?? [];

  return (
    <div data-testid="fulfillment-order-panel" className="space-y-4">
      {notice && (
        <InlineAlert tone="success" live="polite" dismissible onDismiss={() => setNotice('')} testId="fulfillment-order-notice">
          {notice}
        </InlineAlert>
      )}
      {actionError && (
        <InlineAlert tone="danger" live="assertive" dismissible onDismiss={() => setActionError('')} testId="fulfillment-order-action-error">
          {actionError}
        </InlineAlert>
      )}
      {state.error ? <PanelError error={state.error} onRetry={state.reload} testId="fulfillment-order-refresh-error" /> : null}

      <SectionCard
        title={t('Fulfilment overview', '履约概览')}
        description={t(
          'Prechecks: settled, no risk freeze/anomaly block, required documents issued & published, reservation locked, and remaining reserved lines. All are re-validated by the server at dispatch.',
          '出库前置：已结清、无风险冻结/异常阻断、必需单据已出具并发布、预留已锁定、存在剩余预留行；服务端在出库时全部重新校验。'
        )}
        actions={
          <div className="flex flex-wrap items-center gap-1.5">
            {canDispatch && (
              <button
                type="button"
                className="fo-btn fo-btn-primary min-h-[38px] text-[11px]"
                data-testid="fulfillment-dispatch-open"
                onClick={() => setDispatchOpen(true)}
                disabled={dispatchBlocked}
                title={dispatchBlocked ? t('Dispatch prechecks are not satisfied.', '出库前置条件未满足。') : undefined}
              >
                <Send className="h-3.5 w-3.5" aria-hidden="true" /> {t('Register dispatch', '登记出库')}
              </button>
            )}
            <button type="button" className="fo-btn min-h-[38px] text-[11px]" onClick={state.reload} data-testid="fulfillment-order-refresh">
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" /> {t('Refresh', '刷新')}
            </button>
          </div>
        }
        testId="fulfillment-order-overview"
      >
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <span className="font-mono text-sm font-bold">{detail.orderNo || orderId}</span>
          {detail.status && <FinanceBadge kind="orderStatus" value={detail.status} />}
          {detail.financialState && <FinanceBadge kind="financial" value={detail.financialState} />}
          {detail.riskState && <FinanceBadge kind="risk" value={detail.riskState} />}
          {detail.inventoryState && <FinanceBadge kind="inventory" value={detail.inventoryState} />}
          {detail.fulfillmentState && <FinanceBadge kind="fulfillment" value={detail.fulfillmentState} />}
          {(detail.companyName ?? detail.customerName) && (
            <span className="text-[11px] text-[var(--muted)]">{detail.companyName ?? detail.customerName}</span>
          )}
        </div>

        <div className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
          <div className="rounded-xl border border-[var(--line)] bg-white px-3 py-2.5">
            <div className="text-[10px] font-bold uppercase text-[var(--muted)]">{t('Promised ship date', '承诺出货日')}</div>
            <div className="mt-0.5 font-bold">{detail.promisedShipDate ? fmtDate(detail.promisedShipDate) : '—'}</div>
          </div>
          <div className="rounded-xl border border-[var(--line)] bg-white px-3 py-2.5">
            <div className="text-[10px] font-bold uppercase text-[var(--muted)]">{t('Warehouses', '仓库')}</div>
            <div className="mt-0.5 font-bold tabular-nums">
              {dispatchedWarehouses.size}/{warehouses.length} {t('dispatched', '已出库')}
            </div>
          </div>
          <div className="rounded-xl border border-[var(--line)] bg-white px-3 py-2.5">
            <div className="text-[10px] font-bold uppercase text-[var(--muted)]">{t('Dispatched / reserved', '已出库 / 预留')}</div>
            <div className="mt-0.5 font-bold tabular-nums">
              {detail.reservationLines.reduce((sum, line) => sum + line.dispatchedQuantity, 0)} / {detail.reservationLines.reduce((sum, line) => sum + line.reservedQuantity, 0)} PCS
            </div>
          </div>
          <div className="rounded-xl border border-[var(--line)] bg-white px-3 py-2.5">
            <div className="text-[10px] font-bold uppercase text-[var(--muted)]">{t('Ship / deliver / complete', '发货 / 签收 / 完成')}</div>
            <div className="mt-0.5 text-[11px] font-semibold">
              {detail.shippedAt ? fmtDate(detail.shippedAt) : '—'} / {detail.deliveredAt ? fmtDate(detail.deliveredAt) : '—'} / {detail.completedAt ? fmtDate(detail.completedAt) : '—'}
            </div>
          </div>
        </div>

        {(activeFreezes.length > 0 || detail.riskState === 'FROZEN') && (
          <InlineAlert tone="danger" className="mt-3" title={t('Dispatch blocked by risk freeze', '风险冻结阻断出库')} testId="fulfillment-frozen-alert">
            {activeFreezes.length
              ? activeFreezes.map(freeze => `${freeze.freezeType}: ${freeze.reason}`).join(' · ')
              : t('Order risk state is FROZEN.', '订单风险状态为冻结。')}
          </InlineAlert>
        )}
        {detail.financialState !== 'SETTLED' && (
          <InlineAlert tone="warning" className="mt-3" testId="fulfillment-not-settled-alert">
            {t(
              'The order is not settled in full. No goods can be dispatched until effective goods cash + approved fees cover the receivable and settlement is executed in Finance.',
              '订单尚未整单结清；在财务完成核销（有效货款到账 + 已批手续费覆盖应收）前，任何货物都不可出库。'
            )}
          </InlineAlert>
        )}
        {(detail.missingDocuments ?? []).length > 0 && (
          <InlineAlert tone="warning" className="mt-3" testId="fulfillment-missing-docs-alert">
            {t(`Required documents are missing: ${(detail.missingDocuments ?? []).join(', ')}. Issue and publish them below before dispatch.`, `缺失必需单据：${(detail.missingDocuments ?? []).join('、')}；请先在下方出具并发布后再出库。`)}
          </InlineAlert>
        )}
      </SectionCard>

      {/* Reservation lines */}
      <SectionCard
        title={t('Per-warehouse reservation & dispatch progress', '分仓预留与出库进度')}
        description={t(
          'Partial dispatch is an internal fulfilment record: the customer only sees shipped once all warehouses complete. Cumulative effective dispatch can never exceed the reserved quantity.',
          '部分出库是内部履约记录：仅当全部仓库完成出库后客户才看到“已发货”；有效出库累计不得超过预留数量。'
        )}
        testId="fulfillment-order-lines"
      >
        {detail.reservationLines.length === 0 ? (
          <EmptyBlock testId="fulfillment-lines-empty">
            {t('No reservation lines yet. The order must be confirmed with stock allocated, then settled, before fulfilment.', '暂无预留行；订单需先完成确认分配并核销后进入履约。')}
          </EmptyBlock>
        ) : (
          <div className="overflow-x-auto">
            <table className="fo-table w-full min-w-[760px] text-xs" data-testid="fulfillment-lines-table">
              <thead>
                <tr>
                  <th>{t('Warehouse', '仓库')}</th>
                  <th>{t('SKU / product', 'SKU / 商品')}</th>
                  <th className="text-right">{t('Reserved', '预留')}</th>
                  <th className="text-right">{t('Dispatched', '已出库')}</th>
                  <th className="text-right">{t('Remaining', '剩余')}</th>
                  <th className="text-right">{t('Unit price', '单价')}</th>
                </tr>
              </thead>
              <tbody>
                {detail.reservationLines.map(line => (
                  <tr key={line.reservationLineId} data-testid={`fulfillment-line-${line.reservationLineId}`}>
                    <td>
                      <span className="font-mono text-[11px] font-bold">{line.warehouseCode ?? line.warehouseId}</span>
                      <div className="text-[10px] text-[var(--muted)]">{line.warehouseName ?? ''}</div>
                    </td>
                    <td>
                      <span className="font-mono text-[11px] font-bold">{line.skuCode}</span>
                      <div className="text-[10px] text-[var(--muted)]">{[line.productCode, line.colorName].filter(Boolean).join(' · ')}</div>
                    </td>
                    <td className="text-right tabular-nums">{line.reservedQuantity}</td>
                    <td className="text-right tabular-nums">{line.dispatchedQuantity}</td>
                    <td className={`text-right tabular-nums font-bold ${line.remainingQuantity > 0 ? 'text-amber-800' : 'text-emerald-700'}`}>{line.remainingQuantity}</td>
                    <td className="text-right tabular-nums text-[var(--muted)]">{line.unitPriceCents ? usd(line.unitPriceCents) : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="mt-2 flex flex-wrap gap-3 text-[11px] text-[var(--muted)]">
          <span>{t('Total quantity', '总数量')}: {detail.totalQuantity ?? detail.reservationLines.reduce((sum, line) => sum + line.reservedQuantity, 0)} PCS</span>
          <span>{t('Total dispatched', '已出库合计')}: {detail.dispatchedQuantity ?? detail.reservationLines.reduce((sum, line) => sum + line.dispatchedQuantity, 0)} PCS</span>
        </div>
      </SectionCard>

      {/* Dispatch history */}
      <SectionCard
        title={t('Dispatch records', '出库记录')}
        description={t('Actual dispatches are append-only. Wrong dispatches are corrected through inventory corrections; records are never deleted or edited.', '实际出库记录只追加；错误出库通过库存更正反向处理，不删除、不修改原始记录。')}
        testId="fulfillment-dispatches"
      >
        {detail.dispatches.length === 0 ? (
          <EmptyBlock testId="fulfillment-dispatches-empty">{t('No dispatch recorded yet.', '尚未登记出库。')}</EmptyBlock>
        ) : (
          <ul className="space-y-2">
            {detail.dispatches.map(dispatch => (
              <li key={dispatch.id} data-testid={`fulfillment-dispatch-${dispatch.id}`} className="rounded-xl border border-[var(--line)] bg-white p-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="font-mono font-bold">{dispatch.warehouseCode ?? dispatch.warehouseId}</span>
                      <span className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${dispatch.status === 'POSTED' ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : 'border-rose-200 bg-rose-50 text-rose-800'}`}>
                        {dispatch.status === 'POSTED' ? t('Posted', '已生效') : t('Voided by correction', '已由更正冲销')}
                      </span>
                      <span className="text-[10px] text-[var(--muted)]">{dispatch.postedByLabel ?? '—'} · {fmtDateTime(dispatch.postedAt)}</span>
                    </div>
                    <div className="mt-1 text-[11px] text-[var(--muted)]">
                      {(dispatch.lines ?? []).map(line => `${line.skuCode ?? line.reservationLineId} × ${line.quantity}`).join(' · ') || '—'}
                    </div>
                    {dispatch.note && <div className="mt-0.5 text-[11px] text-[var(--muted)]">{t('Note', '备注')}: {dispatch.note}</div>}
                  </div>
                  <span className="font-mono text-[10px] text-[var(--muted)]">{dispatch.id.slice(0, 8)}…</span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </SectionCard>

      {/* P24/P29 long-tail: dispatch anomalies & losses (auto correction + finance anomaly + freezes) */}
      <FulfillmentAnomaliesSection orderId={orderId} detail={detail} can={can} onChanged={() => refresh()} />

      {/* Packing */}
      <SectionCard
        title={t('Packing & cartons', '装箱与箱规')}
        description={t(
          'Whole/tail/mixed cartons, dimensions, gross/net/actual weight and CBM (L×W×H cm / 1,000,000). Actual packing never writes back to product packaging defaults; saving any carton as PACKED, dispatch or an issued document locks the packing.',
          '整箱/尾箱/混装、尺寸、毛/净重/实际称重与 CBM（长×宽×高 cm / 1,000,000）；实际装箱不反写产品包装默认值；任一箱保存为 PACKED、出库或正式单据出具后装箱锁定。'
        )}
        actions={
          canPack ? (
            <button type="button" className="fo-btn min-h-[38px] text-[11px]" data-testid="fulfillment-packing-open" onClick={() => setPackingOpen(open => !open)}>
              <PackageCheck className="h-3.5 w-3.5" aria-hidden="true" /> {packingOpen ? t('Close packing editor', '收起装箱编辑') : t('Open packing editor', '编辑装箱')}
            </button>
          ) : undefined
        }
        testId="fulfillment-packing"
      >
        <div className="flex flex-wrap items-center gap-3 text-[11px] text-[var(--muted)]" data-testid="fulfillment-packing-summary">
          <span>{t('Cartons', '箱数')}: <b>{detail.packing.cartons.length}</b></span>
          <span>{t('Packed quantity', '装箱数量')}: <b>{detail.packing.totalQuantity ?? detail.packing.cartons.reduce((sum, carton) => sum + carton.items.reduce((inner, item) => inner + item.quantity, 0), 0)}</b> PCS</span>
          <span>{t('Total CBM', '总体积')}: <b>{detail.packing.totalCbm ?? detail.packing.cartons.reduce((sum, carton) => sum + (carton.cbm ?? 0), 0)}</b></span>
          <span>{t('Total gross weight', '总毛重')}: <b>{(detail.packing.totalGrossWeightKg ?? detail.packing.cartons.reduce((sum, carton) => sum + (carton.grossWeightKg ?? 0), 0)).toFixed(3)}</b> kg</span>
          {packingLocked && <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] font-bold text-amber-900">{t('Packing locked', '装箱已锁定')}</span>}
        </div>
        {detail.packing.cartons.length === 0 && !packingOpen && (
          <EmptyBlock testId="fulfillment-packing-empty">{t('No cartons recorded yet.', '尚未记录装箱。')}</EmptyBlock>
        )}
        {packingOpen && (
          <div className="mt-3">
            {packingLocked && (
              <InlineAlert tone="warning" className="mb-2">
                {t('Packing is locked because a carton was saved as PACKED, goods were dispatched, or an issued document uses it. The editor is view-only; corrections or a new document version are required instead of rewriting packing facts.', '因已有箱保存为 PACKED、已出库或已用于正式单据，装箱已锁定；当前仅可查看，变更需通过更正或新单据版本处理，不能改写已装箱事实。')}
              </InlineAlert>
            )}
            <PackingEditor
              orderId={orderId}
              scope={readScope}
              initial={detail.packing}
              lines={detail.reservationLines}
              locked={packingLocked}
              onSaved={() => {
                setNotice(t('Packing saved.', '装箱已保存。'));
                state.reload();
                onChanged?.();
              }}
            />
          </div>
        )}
      </SectionCard>

      {/* Logistics & delivery */}
      <SectionCard
        title={t('Logistics, delivery & evidence', '物流、签收与凭证')}
        description={t(
          'Logistics is updated manually with a full before/after history. Delivery completes only by customer confirmation or internal completion with real signed evidence — never by timeout. Editing logistics never changes dispatch, stock or finance.',
          '物流人工维护并保留前后值历史；签收仅由客户确认或内部凭真实签收证据完成，不按超时自动完成；物流修改不影响出库/库存/财务。'
        )}
        actions={
          <div className="flex flex-wrap items-center gap-1.5">
            {canLogistics && (
              <button type="button" className="fo-btn min-h-[38px] text-[11px]" data-testid="fulfillment-logistics-open" onClick={() => setLogisticsOpen(true)}>
                <Truck className="h-3.5 w-3.5" aria-hidden="true" /> {t('Edit logistics', '维护物流')}
              </button>
            )}
            {canLogistics && shipped && !completed && (
              <button type="button" className="fo-btn fo-btn-primary min-h-[38px] text-[11px]" data-testid="fulfillment-delivery-open" onClick={() => setDeliveryOpen(true)}>
                <MapPin className="h-3.5 w-3.5" aria-hidden="true" /> {t('Complete with evidence', '凭证据完成签收')}
              </button>
            )}
          </div>
        }
        testId="fulfillment-logistics"
      >
        {detail.logistics ? (
          <div className="rounded-xl border border-[var(--line)] bg-white p-3" data-testid="fulfillment-logistics-current">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <FinanceBadge kind="transport" value={detail.logistics.transportMode} />
              <FinanceBadge kind="logistics" value={detail.logistics.status} />
              <span className="text-[10px] text-[var(--muted)]">v{detail.logistics.version} · {detail.logistics.updatedByLabel ?? '—'} · {fmtDateTime(detail.logistics.updatedAt)}</span>
            </div>
            <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-[11px] sm:grid-cols-4">
              <div><dt className="text-[var(--muted)]">{t('Carrier', '承运商')}</dt><dd className="font-semibold">{detail.logistics.carrier || '—'}</dd></div>
              <div><dt className="text-[var(--muted)]">{t('Forwarder', '货代')}</dt><dd className="font-semibold">{detail.logistics.forwarder || '—'}</dd></div>
              <div><dt className="text-[var(--muted)]">{t('Tracking number', '运单号')}</dt><dd className="font-mono font-semibold">{detail.logistics.trackingNo || '—'}</dd></div>
              <div><dt className="text-[var(--muted)]">{t('ETA', '预计送达')}</dt><dd className="font-semibold">{detail.logistics.etaDate ? fmtDate(detail.logistics.etaDate) : '—'}</dd></div>
            </dl>
            {detail.logistics.trackingUrl && (
              <a href={detail.logistics.trackingUrl} target="_blank" rel="noreferrer noopener" className="mt-1 inline-block text-[11px] font-semibold text-[var(--accent,#c24400)] underline underline-offset-2" data-testid="fulfillment-tracking-link">
                {detail.logistics.trackingUrl}
              </a>
            )}
          </div>
        ) : (
          <EmptyBlock testId="fulfillment-logistics-empty">{t('No logistics registered yet.', '尚未登记物流信息。')}</EmptyBlock>
        )}

        {detail.logisticsHistory.length > 0 && (
          <div className="mt-3">
            <SubHeading title={t('Logistics history', '物流历史')} />
            <ol className="space-y-1">
              {detail.logisticsHistory.map(entry => (
                <li key={`${entry.version}-${entry.createdAt}`} className="flex flex-wrap items-baseline gap-x-2 rounded-lg border border-[var(--line)] bg-white px-2.5 py-1.5 text-[11px]">
                  <span className="font-mono font-bold">v{entry.version}</span>
                  <span className="text-[10px] text-[var(--muted)]">{fmtDateTime(entry.createdAt)} · {entry.actorLabel ?? '—'}</span>
                  <span className="text-[10px] text-[var(--muted)]">{entry.changedFields.join(', ')}</span>
                </li>
              ))}
            </ol>
          </div>
        )}

        <div className="mt-3">
          <SubHeading
            title={t('Delivery evidence', '签收证据')}
            hint={t('Customer confirmation or real internal signed evidence completes delivery (order must be SHIPPED). No timeout auto-completion. Already-dispatched facts are never rolled back.', '客户确认或内部真实签收证据可完成签收（订单需为 SHIPPED）；不按超时自动完成；已出库事实不回滚。')}
          />
          {detail.deliveryEvidence.length === 0 ? (
            <EmptyBlock testId="fulfillment-evidence-empty">
              {completed ? t('Completed without a listed evidence record.', '已完成签收（无列出的证据记录）。') : t('No delivery evidence yet. Waiting for customer confirmation or signed evidence.', '暂无签收证据；等待客户确认或上传签收凭证。')}
            </EmptyBlock>
          ) : (
            <ul className="space-y-1.5">
              {detail.deliveryEvidence.map(evidence => (
                <li key={evidence.id} data-testid={`fulfillment-evidence-${evidence.id}`} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--line)] bg-white px-3 py-2 text-[11px]">
                  <div className="flex flex-wrap items-center gap-2">
                    <FinanceBadge kind="evidence" value={evidence.evidenceType} />
                    <span className="text-[10px] text-[var(--muted)]">
                      {evidence.confirmedByType === 'customer' ? t('Customer', '客户') : t('Internal', '内部')} · {evidence.actorLabel ?? '—'} · {fmtDateTime(evidence.capturedAt ?? evidence.createdAt)}
                    </span>
                    {evidence.note && <span className="text-[var(--muted)]">{evidence.note}</span>}
                  </div>
                  {evidence.hasFile && <span className="text-[10px] text-[var(--muted)]">{t('Private evidence file attached', '已附私有凭证文件')}</span>}
                </li>
              ))}
            </ul>
          )}
        </div>
      </SectionCard>

      {/* Fulfilment events */}
      {events.length > 0 && (
        <SectionCard
          title={t('Fulfilment events', '履约事件')}
          description={t('Append-only event stream: dispatches, documents, packing, logistics, corrections and completion.', '只追加事件流：出库、单据、装箱、物流、更正与完成。')}
          testId="fulfillment-order-events"
        >
          <ol className="space-y-1">
            {[...events]
              .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
              .slice(0, 20)
              .map(event => (
                <li
                  key={event.id}
                  className="flex flex-wrap items-baseline gap-x-2 rounded-lg border border-[var(--line)] bg-white px-2.5 py-1.5 text-[11px]"
                  data-testid={`fulfillment-event-${event.id}`}
                  data-event-type={event.eventType}
                >
                  <Clock className="h-3 w-3 shrink-0 text-[var(--muted)]" aria-hidden="true" />
                  <span className="font-mono text-[10px] text-[var(--muted)]">{fmtDateTime(event.createdAt)}</span>
                  <span className="font-semibold" title={event.eventType}>{fulfillmentEventLabel(event.eventType, t)}</span>
                  {event.warehouseName && <span className="text-[10px] text-[var(--muted)]">{event.warehouseName}</span>}
                  {event.toFulfillmentState && <span className="text-[10px] text-[var(--muted)]">→ <FinanceBadge kind="fulfillment" value={event.toFulfillmentState} /></span>}
                  {event.actorLabel && <span className="text-[10px] text-[var(--muted)]">{event.actorLabel}</span>}
                </li>
              ))}
          </ol>
        </SectionCard>
      )}

      {/* Documents (P26) */}
      <DocumentsOrderPanel orderId={orderId} scope={scope} can={can} onChanged={() => refresh()} />

      {/* Dialogs */}
      {dispatchOpen && (
        <DispatchDialog
          detail={detail}
          scope={readScope}
          onClose={() => setDispatchOpen(false)}
          onDone={() => {
            setDispatchOpen(false);
            refresh(t('Dispatch registered. If all warehouses are complete the order is now shipped.', '出库已登记；若全部仓库完成，订单将标记为已发货。'));
          }}
        />
      )}
      {logisticsOpen && (
        <LogisticsDialog
          orderId={orderId}
          scope={readScope}
          current={detail.logistics}
          history={detail.logisticsHistory}
          onClose={() => setLogisticsOpen(false)}
          onDone={() => {
            setLogisticsOpen(false);
            refresh(t('Logistics updated; a history version was appended.', '物流信息已更新并追加历史版本。'));
          }}
        />
      )}
      {deliveryOpen && (
        <DeliveryConfirmDialog
          orderId={orderId}
          scope={readScope}
          onClose={() => setDeliveryOpen(false)}
          onDone={() => {
            setDeliveryOpen(false);
            refresh(t('Delivery completed with evidence; the order is now COMPLETED.', '已凭证据完成签收；订单状态为已完成。'));
          }}
        />
      )}
      {actionError && (
        <InlineAlert tone="danger" live="assertive" testId="fulfillment-order-action-error-inline">
          {actionError}
        </InlineAlert>
      )}
      {!canDispatch && !canPack && !canLogistics && (
        <InlineAlert tone="info" testId="fulfillment-readonly-note">
          {t('You have read access only; dispatch, packing and logistics actions require their dedicated permissions.', '当前仅可查看；出库、装箱与物流操作需对应独立权限。')}
        </InlineAlert>
      )}
      {!shipped && detail.fulfillmentState === 'PARTIALLY_DISPATCHED' && (
        <InlineAlert tone="info" testId="fulfillment-partial-note">
          {t('Partially dispatched: internal records show progress, but the customer still sees the order as not shipped until every warehouse completes.', '部分出库：内部可见进度，但全部仓库完成前客户侧仍显示未发货。')}
        </InlineAlert>
      )}
    </div>
  );
};

export default FulfillmentOrderPanel;
