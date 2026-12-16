/**
 * P24/P29 long-tail · dispatch anomalies & dispatch losses for an order.
 *
 * Registering an anomaly/loss atomically (server-side):
 *   - creates a DISPATCH_ERROR inventory correction (PENDING),
 *   - creates a FROZEN_DISPATCH finance anomaly,
 *   - creates an order risk freeze (+ SKU freeze(s)) that blocks further dispatch.
 *
 * The corrective stock movement only happens when the correction is approved
 * (inventory.correction.approve) and independently executed
 * (inventory.correction.execute, step-up) in the inventory-corrections panel.
 * Execution auto-resolves the FROZEN_DISPATCH anomaly and releases the linked
 * order/SKU freezes; finance-owned anomalies stay open for the finance review.
 *
 * This component is internal-only (embedded in FulfillmentOrderPanel); it is
 * never rendered for `scope === 'customer'`.
 */
import React, { useMemo, useRef, useState } from 'react';
import { AlertTriangle, PackageX, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { useInternalLanguage } from '../../internalLanguage';
import { useAsyncData } from '../../components/v1Ops/useAsyncData';
import { SectionCard } from '../../components/v1Ops/SectionCard';
import { FormField } from '../../components/v1Ops/FormField';
import { InlineAlert } from '../../components/v1Ops/states';
import {
  listDispatchAnomalies,
  makeIdempotencyKey,
  registerDispatchLoss,
  reportDispatchAnomaly,
  uploadFulfillmentAttachment,
} from '../../api/v1Finance';
import type {
  AttachmentRefDto,
  DispatchAnomalyLineInput,
  DispatchAnomalyRecordDto,
  DispatchAnomalyRegistrationResultDto,
  DispatchAnomalyType,
  OrderFulfillmentDetailDto,
} from '../../typesV1Finance';
import {
  DISPATCH_ANOMALY_TYPE_OPTIONS,
  EmptyBlock,
  FinanceBadge,
  PanelError,
  SubHeading,
  VoucherField,
  financeErrorMessage,
  fmtDateTime,
  inputClass,
  parseUsdCentsAllowZero,
  usd,
} from '../v1Finance/financeShared';

export interface FulfillmentAnomaliesSectionProps {
  orderId: string;
  detail: OrderFulfillmentDetailDto;
  can: (permission: string) => boolean;
  onChanged?: () => void;
}

/** Mirrors backend FULFILLMENT_READ_PERMISSIONS (routes.ts readPerm). */
const ANOMALY_READ_PERMISSIONS = [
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
  'orders.operate_on_behalf',
];

/** Mirrors backend `anomalyWrite` permission list. */
const ANOMALY_WRITE_PERMISSIONS = ['fulfillment.dispatch', 'fulfillment.logistics.write', 'inventory.correction.request'];

interface DispatchLineOption {
  dispatchLineId: string;
  label: string;
  skuCode: string;
  warehouseCode: string;
  quantity: number;
}

interface WriteOffOption {
  key: string;
  skuId: string;
  warehouseId: string;
  skuCode: string;
  warehouseCode: string;
  remaining: number;
  reserved: number;
}

type LineMode = 'REVERSE' | 'WRITE_OFF';

interface DraftLine {
  mode: LineMode;
  dispatchLineId: string;
  skuKey: string;
  quantity: string;
  note: string;
}

type DialogKind = 'ANOMALY' | 'LOSS';

function buildLineOptions(detail: OrderFulfillmentDetailDto): { dispatch: DispatchLineOption[]; writeOff: WriteOffOption[] } {
  const dispatch: DispatchLineOption[] = [];
  for (const record of detail.dispatches ?? []) {
    if (record.status !== 'POSTED') continue;
    const warehouseCode = record.warehouseCode ?? record.warehouseId;
    for (const line of record.lines ?? []) {
      if (!line.id) continue;
      dispatch.push({
        dispatchLineId: line.id,
        label: `${warehouseCode} · ${line.skuCode ?? line.skuId ?? line.reservationLineId} × ${line.quantity}`,
        skuCode: line.skuCode ?? '',
        warehouseCode,
        quantity: line.quantity,
      });
    }
  }
  const seen = new Set<string>();
  const writeOff: WriteOffOption[] = [];
  for (const line of detail.reservationLines ?? []) {
    const key = `${line.skuId}::${line.warehouseId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    writeOff.push({
      key,
      skuId: line.skuId,
      warehouseId: line.warehouseId,
      skuCode: line.skuCode,
      warehouseCode: line.warehouseCode ?? line.warehouseId,
      remaining: line.remainingQuantity,
      reserved: line.reservedQuantity,
    });
  }
  return { dispatch, writeOff };
}

function initialLine(dispatch: DispatchLineOption[], writeOff: WriteOffOption[]): DraftLine {
  if (dispatch.length > 0) {
    return { mode: 'REVERSE', dispatchLineId: dispatch[0].dispatchLineId, skuKey: '', quantity: '', note: '' };
  }
  return {
    mode: 'WRITE_OFF',
    dispatchLineId: '',
    skuKey: writeOff[0]?.key ?? '',
    quantity: '1',
    note: '',
  };
}

function shortId(value: string | null | undefined): string {
  return value ? `${value.slice(0, 8)}…` : '—';
}

/* -------------------------------------------------------------------------- */
/* Registration dialog                                                        */
/* -------------------------------------------------------------------------- */

interface AnomalyDialogProps {
  kind: DialogKind;
  orderId: string;
  detail: OrderFulfillmentDetailDto;
  onClose: () => void;
  onDone: (result: DispatchAnomalyRegistrationResultDto, kind: DialogKind) => void;
}

const AnomalyDialog: React.FC<AnomalyDialogProps> = ({ kind, orderId, detail, onClose, onDone }) => {
  const { t } = useInternalLanguage();
  const { dispatch: dispatchOptions, writeOff: writeOffOptions } = useMemo(() => buildLineOptions(detail), [detail]);
  const prefix = kind === 'LOSS' ? 'loss-register' : 'anomaly-report';
  const [anomalyType, setAnomalyType] = useState<DispatchAnomalyType>('SHORT_SHIPMENT');
  const [reason, setReason] = useState('');
  const [lossInput, setLossInput] = useState('');
  const [evidence, setEvidence] = useState<AttachmentRefDto | null>(null);
  const [lines, setLines] = useState<DraftLine[]>(() => [initialLine(dispatchOptions, writeOffOptions)]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const keyRef = useRef(makeIdempotencyKey(kind === 'LOSS' ? 'dispatch-loss' : 'dispatch-anomaly'));

  const updateLine = (index: number, patch: Partial<DraftLine>) => {
    setLines(prev => prev.map((line, i) => (i === index ? { ...line, ...patch } : line)));
  };

  const addLine = () => {
    setLines(prev => [...prev, initialLine(dispatchOptions, writeOffOptions)]);
  };

  const submit = async () => {
    if (busy) return;
    setError('');
    if (!reason.trim()) {
      setError(t('Describe the anomaly or loss reason.', '请填写异常/损失原因。'));
      return;
    }
    let estimatedLossCents: number | undefined;
    const lossRaw = lossInput.trim();
    if (kind === 'LOSS' || lossRaw) {
      const parsed = parseUsdCentsAllowZero(lossRaw);
      if (parsed === null) {
        setError(
          kind === 'LOSS'
            ? t('Enter the estimated loss in USD (e.g. 120.00; 0 is allowed).', '请输入预估损失金额（USD，如 120.00；可为 0）。')
            : t('The estimated loss must be a USD amount such as 120.00.', '预估损失须为 USD 金额，如 120.00。')
        );
        return;
      }
      estimatedLossCents = parsed;
    }
    const payloadLines: DispatchAnomalyLineInput[] = [];
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index];
      if (line.mode === 'REVERSE') {
        if (!line.dispatchLineId) {
          setError(t(`Line ${index + 1}: select a POSTED dispatch line to reverse.`, `第 ${index + 1} 行：请选择要反向出库的已过账出库行。`));
          return;
        }
        // The backend reverses the full dispatch line quantity; quantity is omitted.
        payloadLines.push({
          dispatchLineId: line.dispatchLineId,
          ...(line.note.trim() ? { note: line.note.trim() } : {}),
        });
      } else {
        const option = writeOffOptions.find(item => item.key === line.skuKey);
        const quantity = Math.trunc(Number(line.quantity));
        if (!option || !(quantity > 0)) {
          setError(t(`Line ${index + 1}: select the SKU/warehouse and enter a positive quantity to write off.`, `第 ${index + 1} 行：请选择 SKU/仓库并填写正的核销数量。`));
          return;
        }
        payloadLines.push({
          skuId: option.skuId,
          warehouseId: option.warehouseId,
          quantity,
          stockAction: 'ADJUST_ON_HAND',
          ...(line.note.trim() ? { note: line.note.trim() } : {}),
        });
      }
    }
    if (payloadLines.length === 0) {
      setError(t('Add at least one line.', '请至少添加一行。'));
      return;
    }
    setBusy(true);
    try {
      const input = {
        anomalyType,
        reason: reason.trim(),
        ...(estimatedLossCents !== undefined ? { estimatedLossCents } : {}),
        ...(evidence ? { evidence } : {}),
        lines: payloadLines,
        idempotencyKey: keyRef.current,
      };
      const result = kind === 'LOSS' ? await registerDispatchLoss(orderId, input) : await reportDispatchAnomaly(orderId, input);
      keyRef.current = makeIdempotencyKey(kind === 'LOSS' ? 'dispatch-loss' : 'dispatch-anomaly');
      onDone(result, kind);
    } catch (caught) {
      setError(financeErrorMessage(caught, t));
    } finally {
      setBusy(false);
    }
  };

  const needsWriteOffHint = writeOffOptions.length === 0;

  return (
    <div
      className="fixed inset-0 z-[100] flex items-end justify-center bg-black/40 sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label={kind === 'LOSS' ? t('Register dispatch loss', '登记出库损失') : t('Report dispatch anomaly', '登记出库异常')}
      data-testid={`${prefix}-dialog`}
    >
      <div className="relative z-10 flex max-h-[94dvh] w-full max-w-3xl flex-col overflow-hidden rounded-t-2xl bg-white shadow-2xl sm:rounded-2xl">
        <div className="flex items-start justify-between gap-2 border-b border-[var(--line)] px-4 py-3">
          <div>
            <h2 className="text-sm font-extrabold">
              {kind === 'LOSS' ? t('Register dispatch loss', '登记出库损失') : t('Report dispatch anomaly', '登记出库异常')}
            </h2>
            <p className="mt-0.5 text-[11px] leading-relaxed text-[var(--muted)]">
              {t(
                'Creates a PENDING dispatch-error correction, a FROZEN_DISPATCH finance anomaly, an order risk freeze and SKU freeze(s); further dispatch is blocked. Stock only moves when the correction is approved and independently executed in Inventory corrections. Reversing a dispatch line voids it and restores reserved stock; a stock write-off reduces on-hand and requires enough free stock.',
                '将创建待审批的出库错误更正、FROZEN_DISPATCH 财务异常、订单风险冻结与 SKU 冻结，并阻止继续出库；库存仅在更正经审批并由独立人员执行后变动。反向出库会作废出库行并恢复预留；库存核销会减少在库并需有足够可用库存。'
              )}
            </p>
          </div>
          <button type="button" className="fo-btn min-h-[36px] text-xs" onClick={onClose} disabled={busy} data-testid={`${prefix}-close`}>
            {t('Close', '关闭')}
          </button>
        </div>
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <FormField id={`${prefix}-type`} label={t('Anomaly type', '异常类型')} required>
              <select
                id={`${prefix}-type`}
                value={anomalyType}
                onChange={event => setAnomalyType(event.target.value as DispatchAnomalyType)}
                className={inputClass}
                data-testid={`${prefix}-type`}
              >
                {DISPATCH_ANOMALY_TYPE_OPTIONS.map(option => (
                  <option key={option.value} value={option.value}>
                    {t(option.en, option.zh)}
                  </option>
                ))}
              </select>
            </FormField>
            <FormField
              id={`${prefix}-loss`}
              label={kind === 'LOSS' ? t('Estimated loss (USD, required)', '预估损失（USD，必填）') : t('Estimated loss (USD, optional)', '预估损失（USD，选填）')}
              required={kind === 'LOSS'}
              hint={t('Recorded on the finance anomaly, event, audit log and response only; no GL/P&L, refund or settlement entry is posted here.', '仅登记在财务异常、事件、审计与响应中；此处不记总账/损益、退款或核销分录。')}
            >
              <input
                id={`${prefix}-loss`}
                value={lossInput}
                onChange={event => setLossInput(event.target.value)}
                inputMode="decimal"
                placeholder={kind === 'LOSS' ? '0.00' : '0.00'}
                className={inputClass}
                data-testid={`${prefix}-loss`}
              />
            </FormField>
          </div>
          <FormField id={`${prefix}-reason`} label={t('Reason', '原因')} required>
            <textarea
              id={`${prefix}-reason`}
              value={reason}
              onChange={event => setReason(event.target.value)}
              rows={2}
              maxLength={1000}
              className={inputClass}
              data-testid={`${prefix}-reason`}
            />
          </FormField>
          <VoucherField
            id={`${prefix}-evidence`}
            label={t('Supporting evidence (optional)', '证明材料（选填）')}
            hint={t('PDF / JPG / PNG / WebP up to 10 MB; stored privately with SHA-256 and linked to the auto-created correction.', '支持 PDF/JPG/PNG/WebP（≤10 MB）；私有存储并记录 SHA-256，关联到自动创建的更正申请。')}
            value={evidence}
            onChange={setEvidence}
            upload={file => uploadFulfillmentAttachment(file, 'correction_evidence')}
            testId={`${prefix}-evidence`}
          />

          <div>
            <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
              <SubHeading
                title={t('Affected lines', '影响行')}
                hint={t(
                  'Reverse a dispatch line (full quantity, restores reserved stock) or write off stock (ADJUST_ON_HAND, reduces on-hand).',
                  '可反向出库（整行数量，恢复预留）或核销库存（ADJUST_ON_HAND，减少在库）。'
                )}
              />
              <button type="button" className="fo-btn min-h-[34px] text-[11px]" onClick={addLine} data-testid={`${prefix}-add-line`}>
                <Plus className="h-3.5 w-3.5" aria-hidden="true" /> {t('Add line', '添加行')}
              </button>
            </div>
            {dispatchOptions.length === 0 && (
              <InlineAlert tone="info" className="mb-2" testId={`${prefix}-no-dispatch-note`}>
                {t('No POSTED dispatch lines exist for this order; only stock write-off (ADJUST_ON_HAND) lines are available.', '该订单暂无已过账出库行，仅可登记库存核销（ADJUST_ON_HAND）行。')}
              </InlineAlert>
            )}
            {needsWriteOffHint && (
              <InlineAlert tone="warning" className="mb-2" testId={`${prefix}-no-sku-note`}>
                {t('No order reservation lines are available for a stock write-off. Refresh the order; the write-off needs an SKU and warehouse from the order.', '没有可用于库存核销的订单预留行；请刷新订单；核销需要订单中的 SKU 与仓库。')}
              </InlineAlert>
            )}
            <ul className="space-y-2">
              {lines.map((line, index) => (
                <li key={`${prefix}-line-${index}`} className="rounded-xl border border-[var(--line)] bg-[var(--subtle-bg)]/40 p-2.5">
                  <div className="grid gap-2 sm:grid-cols-[minmax(0,150px)_minmax(0,1fr)_110px_auto]">
                    <FormField id={`${prefix}-mode-${index}`} label={t('Action', '动作')}>
                      <select
                        id={`${prefix}-mode-${index}`}
                        value={line.mode}
                        onChange={event => updateLine(index, { mode: event.target.value as LineMode })}
                        className={inputClass}
                        data-testid={`${prefix}-line-mode-${index}`}
                      >
                        <option value="REVERSE" disabled={dispatchOptions.length === 0}>
                          {t('Reverse dispatch line', '反向出库行')}
                        </option>
                        <option value="WRITE_OFF">{t('Write off stock', '核销库存')}</option>
                      </select>
                    </FormField>
                    {line.mode === 'REVERSE' ? (
                      <FormField id={`${prefix}-dispatch-line-${index}`} label={t('POSTED dispatch line (full quantity)', '已过账出库行（整行数量）')} required>
                        <select
                          id={`${prefix}-dispatch-line-${index}`}
                          value={line.dispatchLineId}
                          onChange={event => updateLine(index, { dispatchLineId: event.target.value })}
                          className={inputClass}
                          data-testid={`${prefix}-dispatch-line-${index}`}
                        >
                          <option value="">{t('Select dispatch line…', '请选择出库行…')}</option>
                          {dispatchOptions.map(option => (
                            <option key={option.dispatchLineId} value={option.dispatchLineId}>
                              {option.label}
                            </option>
                          ))}
                        </select>
                      </FormField>
                    ) : (
                      <FormField id={`${prefix}-sku-${index}`} label={t('SKU @ warehouse', 'SKU @ 仓库')} required>
                        <select
                          id={`${prefix}-sku-${index}`}
                          value={line.skuKey}
                          onChange={event => updateLine(index, { skuKey: event.target.value })}
                          className={inputClass}
                          data-testid={`${prefix}-sku-${index}`}
                        >
                          <option value="">{t('Select SKU and warehouse…', '请选择 SKU 与仓库…')}</option>
                          {writeOffOptions.map(option => (
                            <option key={option.key} value={option.key}>
                              {option.skuCode} @ {option.warehouseCode} ({t('reserved', '预留')} {option.reserved}
                              {option.remaining > 0 ? `, ${t('undispatched', '未出库')} ${option.remaining}` : ''})
                            </option>
                          ))}
                        </select>
                      </FormField>
                    )}
                    {line.mode === 'WRITE_OFF' ? (
                      <FormField id={`${prefix}-qty-${index}`} label={t('Qty to write off', '核销数量')} required>
                        <input
                          id={`${prefix}-qty-${index}`}
                          value={line.quantity}
                          onChange={event => updateLine(index, { quantity: event.target.value })}
                          inputMode="numeric"
                          className={inputClass}
                          data-testid={`${prefix}-qty-${index}`}
                        />
                      </FormField>
                    ) : (
                      <div className="flex items-end pb-2 text-[11px] text-[var(--muted)]">
                        {t('Full line qty', '整行数量')}
                      </div>
                    )}
                    <div className="flex items-end">
                      <button
                        type="button"
                        className="fo-btn min-h-[38px] px-2 text-[11px]"
                        onClick={() => setLines(prev => prev.filter((_, i) => i !== index))}
                        disabled={lines.length <= 1}
                        aria-label={t('Remove line', '删除行')}
                        data-testid={`${prefix}-remove-line-${index}`}
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                  <div className="mt-2">
                    <FormField id={`${prefix}-line-note-${index}`} label={t('Line note (optional)', '行备注（选填）')}>
                      <input
                        id={`${prefix}-line-note-${index}`}
                        value={line.note}
                        onChange={event => updateLine(index, { note: event.target.value })}
                        maxLength={500}
                        className={inputClass}
                        data-testid={`${prefix}-line-note-${index}`}
                      />
                    </FormField>
                  </div>
                </li>
              ))}
            </ul>
          </div>
          {kind === 'LOSS' && (
            <InlineAlert tone="warning" testId={`${prefix}-accounting-boundary`}>
              {t(
                'Accounting boundary: stock is written off only by the executed correction (ledger + inventory movement). The estimated loss is recorded on the finance anomaly/event/audit/response; this step does not post GL/P&L, refund or settlement entries — finance reviews the anomaly and any refund through its own workflow.',
                '会计边界：库存仅由已执行的更正核销（写入库存台账与库存流水）；预估损失登记在财务异常/事件/审计/响应中，本步骤不记总账/损益、退款或核销分录——财务异常与退款仍由财务流程处理。'
              )}
            </InlineAlert>
          )}
          {error && (
            <InlineAlert tone="danger" live="assertive" testId={`${prefix}-error`}>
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
            className="fo-btn fo-btn-primary min-h-[42px] inline-flex items-center gap-1.5"
            onClick={() => void submit()}
            disabled={busy}
            data-testid={`${prefix}-submit`}
          >
            {busy && <RefreshCw className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />}
            {kind === 'LOSS' ? t('Record loss & freeze', '登记损失并冻结') : t('Report anomaly & freeze', '登记异常并冻结')}
          </button>
        </div>
      </div>
    </div>
  );
};

/* -------------------------------------------------------------------------- */
/* Section                                                                    */
/* -------------------------------------------------------------------------- */

export const FulfillmentAnomaliesSection: React.FC<FulfillmentAnomaliesSectionProps> = ({ orderId, detail, can, onChanged }) => {
  const { t } = useInternalLanguage();
  const canRead = ANOMALY_READ_PERMISSIONS.some(permission => can(permission));
  const canReport = ANOMALY_WRITE_PERMISSIONS.some(permission => can(permission));
  const state = useAsyncData(() => listDispatchAnomalies(orderId, 'all'), [orderId], { enabled: canRead });
  const [dialog, setDialog] = useState<DialogKind | null>(null);
  const [notice, setNotice] = useState('');
  const [actionError, setActionError] = useState('');

  const records: DispatchAnomalyRecordDto[] = useMemo(() => {
    const list = [...(state.data?.losses ?? []), ...(state.data?.anomalies ?? [])];
    return list.sort((a, b) => (b.recordedAt ?? '').localeCompare(a.recordedAt ?? ''));
  }, [state.data]);

  if (!canRead) return null;

  const refresh = () => {
    state.reload();
    onChanged?.();
  };

  const handleDone = (result: DispatchAnomalyRegistrationResultDto, kind: DialogKind) => {
    setDialog(null);
    setActionError('');
    const parts: string[] = [];
    parts.push(kind === 'LOSS' ? t('Dispatch loss recorded', '出库损失已登记') : t('Dispatch anomaly reported', '出库异常已登记'));
    const typeLabel = DISPATCH_ANOMALY_TYPE_OPTIONS.find(option => option.value === result.record?.anomalyType);
    if (typeLabel) parts.push(t(typeLabel.en, typeLabel.zh));
    if (result.record?.severity) parts.push(`${t('Severity', '等级')} ${result.record.severity}`);
    if (typeof result.record?.estimatedLossCents === 'number') parts.push(`${t('Estimated loss', '预估损失')} ${usd(result.record.estimatedLossCents)}`);
    if (result.correction?.id) {
      parts.push(
        t(
          `Auto-created correction ${result.correction.id.slice(0, 8)}… is ${result.correction.status ?? 'PENDING'} — approve and independently execute it in Inventory corrections`,
          `已自动创建更正 ${result.correction.id.slice(0, 8)}…（${result.correction.status ?? 'PENDING'}）——请在“库存更正”中审批并由独立人员执行`
        )
      );
    }
    if (result.freezes?.orderFreeze?.id || result.anomaly?.riskFreezeId) {
      parts.push(
        t(
          'Order frozen for further dispatch; linked SKU freeze(s) active until execution releases them',
          '订单已冻结、暂停后续出库；关联 SKU 冻结将在更正执行后自动解除'
        )
      );
    }
    if (result.anomaly?.status) {
      parts.push(t(`Finance anomaly ${result.anomaly.status}`, `财务异常 ${result.anomaly.status}`));
    }
    setNotice(`${parts.join(' · ')}.`);
    refresh();
  };

  return (
    <SectionCard
      title={t('Dispatch anomalies & losses', '出库异常与损失')}
      description={t(
        'Registering an anomaly/loss atomically creates a PENDING dispatch-error inventory correction, a FROZEN_DISPATCH finance anomaly, an order risk freeze and SKU freeze(s), and blocks further dispatch. Stock/ledger changes happen only when the correction is approved and independently executed (step-up) in Inventory corrections; execution auto-resolves the FROZEN_DISPATCH anomaly and releases the linked order/SKU freezes. Finance-owned anomalies stay open for the finance review; the estimated loss is not a GL/P&L, refund or settlement entry.',
        '登记出库异常/损失会在同一事务内创建待审批的出库错误库存更正、FROZEN_DISPATCH 财务异常、订单风险冻结与 SKU 冻结，并阻止后续出库。库存/台账变动仅在更正经审批并由独立人员执行（step-up）后发生；执行后自动关闭 FROZEN_DISPATCH 异常并解除关联订单/SKU 冻结；财务类异常仍由财务审核处理；预估损失不记总账/损益、退款或核销分录。'
      )}
      actions={
        <div className="flex flex-wrap items-center gap-1.5">
          {canReport && (
            <>
              <button
                type="button"
                className="fo-btn fo-btn-primary min-h-[38px] text-[11px]"
                onClick={() => {
                  setActionError('');
                  setDialog('ANOMALY');
                }}
                data-testid="fulfillment-anomaly-report-open"
              >
                <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" /> {t('Report anomaly', '登记异常')}
              </button>
              <button
                type="button"
                className="fo-btn min-h-[38px] text-[11px]"
                onClick={() => {
                  setActionError('');
                  setDialog('LOSS');
                }}
                data-testid="fulfillment-loss-register-open"
              >
                <PackageX className="h-3.5 w-3.5" aria-hidden="true" /> {t('Register loss', '登记损失')}
              </button>
            </>
          )}
          <button type="button" className="fo-btn min-h-[38px] text-[11px]" onClick={state.reload} data-testid="fulfillment-anomalies-refresh">
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" /> {t('Refresh', '刷新')}
          </button>
        </div>
      }
      testId="fulfillment-anomalies"
    >
      {notice && (
        <InlineAlert tone="success" live="polite" dismissible onDismiss={() => setNotice('')} testId="fulfillment-anomalies-notice" className="mb-3">
          {notice}
        </InlineAlert>
      )}
      {actionError && (
        <InlineAlert tone="danger" live="assertive" dismissible onDismiss={() => setActionError('')} testId="fulfillment-anomalies-action-error" className="mb-3">
          {actionError}
        </InlineAlert>
      )}
      {state.error ? <PanelError error={state.error} onRetry={state.reload} testId="fulfillment-anomalies-error" /> : null}
      {!state.data && !state.error ? (
        <div role="status" className="py-3 text-xs text-[var(--muted)]">
          {t('Loading anomalies and losses…', '正在加载出库异常与损失…')}
        </div>
      ) : null}
      {state.data && records.length === 0 ? (
        <EmptyBlock testId="fulfillment-anomalies-empty">
          {t('No dispatch anomalies or losses recorded for this order.', '该订单暂无出库异常或损失记录。')}
        </EmptyBlock>
      ) : null}
      {records.length > 0 ? (
        <ul className="space-y-2" data-testid="fulfillment-anomalies-list">
          {records.map(record => {
            const correction = record.correction;
            const correctionStatus = correction?.executedAt ? 'EXECUTED' : correction?.status;
            const lines = record.lines ?? [];
            return (
              <li key={record.recordId} data-testid={`fulfillment-anomaly-record-${record.recordId}`} className="rounded-xl border border-[var(--line)] bg-white p-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span
                      className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-bold ${
                        record.kind === 'LOSS' ? 'bg-rose-100 text-rose-800' : 'bg-amber-100 text-amber-900'
                      }`}
                      data-testid={`fulfillment-anomaly-kind-${record.recordId}`}
                    >
                      {record.kind === 'LOSS' ? t('Loss', '损失') : t('Anomaly', '异常')}
                    </span>
                    <FinanceBadge kind="anomalyType" value={String(record.anomalyType)} />
                    {record.severity && <FinanceBadge kind="severity" value={record.severity} />}
                    <span className="text-[11px] font-semibold tabular-nums">
                      {t('Est. loss', '预估损失')} {usd(record.estimatedLossCents ?? 0)}
                    </span>
                  </div>
                  <span className="text-[10px] text-[var(--muted)]">
                    {fmtDateTime(record.recordedAt)} · {record.recordedBy ?? '—'}
                  </span>
                </div>
                <p className="mt-1.5 whitespace-pre-wrap text-[11px] leading-relaxed text-[var(--ink)]">{record.reason ?? '—'}</p>
                {lines.length > 0 && (
                  <ul className="mt-1.5 space-y-0.5 text-[10px] text-[var(--muted)]">
                    {lines.map((line, index) => (
                      <li key={`${record.recordId}-line-${index}`}>
                        <span className="font-semibold text-[var(--ink)]">
                          {line.lineKind === 'REVERSE_DISPATCH' ? t('Reverse dispatch', '反向出库') : t('Stock write-off', '库存核销')}
                        </span>{' '}
                        {String(line.skuCode ?? '')} @ {String(line.warehouseCode ?? '')} × {String(line.quantity ?? '')}
                        {typeof line.deltaOnHand === 'number' ? ` (${t('on-hand Δ', '在库 Δ')} ${line.deltaOnHand > 0 ? '+' : ''}${line.deltaOnHand})` : ''}
                        {typeof line.deltaReserved === 'number' && line.deltaReserved !== 0 ? ` (${t('reserved Δ', '预留 Δ')} ${line.deltaReserved > 0 ? '+' : ''}${line.deltaReserved})` : ''}
                      </li>
                    ))}
                  </ul>
                )}
                <div className="mt-2 flex flex-wrap items-center gap-1.5 border-t border-dashed border-[var(--line)] pt-2 text-[10px] text-[var(--muted)]">
                  {record.anomaly ? (
                    <span className="inline-flex items-center gap-1">
                      {t('Finance anomaly', '财务异常')}:
                      <FinanceBadge kind="anomaly" value={record.anomaly.status} />
                      {record.anomaly.sourceType && <FinanceBadge kind="anomalySource" value={record.anomaly.sourceType} />}
                    </span>
                  ) : null}
                  {correction?.id ? (
                    <span className="inline-flex items-center gap-1">
                      {t('Correction', '更正')}:
                      <span className="font-mono">{shortId(correction.id)}</span>
                      <FinanceBadge kind="correction" value={correctionStatus ?? 'PENDING'} />
                      {correction.executedByLabel ? <span>· {correction.executedByLabel}</span> : null}
                    </span>
                  ) : null}
                  {record.riskFreezeId ? (
                    <span>
                      {t('Order freeze', '订单冻结')}: <span className="font-mono">{shortId(record.riskFreezeId)}</span>
                    </span>
                  ) : null}
                  {record.skuFreezeIds && record.skuFreezeIds.length > 0 ? (
                    <span>
                      {t('SKU freezes', 'SKU 冻结')}: {record.skuFreezeIds.length}
                    </span>
                  ) : null}
                  {record.evidenceSha256 ? (
                    <span>
                      {t('Evidence', '证据')}: <span className="font-mono">{record.evidenceSha256.slice(0, 12)}…</span>
                    </span>
                  ) : null}
                </div>
                {record.kind === 'LOSS' && (
                  <p className="mt-1.5 text-[10px] leading-relaxed text-[var(--muted)]">
                    {t(
                      'Accounting boundary: stock is written off only by the executed correction; the estimated loss is not posted to GL/P&L, refunds or settlement here.',
                      '会计边界：库存仅由已执行的更正核销；预估损失不在此记总账/损益、退款或核销分录。'
                    )}
                  </p>
                )}
                {correctionStatus === 'PENDING' || correctionStatus === 'APPROVED' ? (
                  <p className="mt-1.5 text-[10px] leading-relaxed text-[var(--muted)]">
                    {t(
                      'Next step: approve and independently execute the linked correction in Inventory corrections. After execution the FROZEN_DISPATCH anomaly is auto-resolved and the linked order/SKU freezes are released (finance-owned anomalies stay open).',
                      '下一步：请在“库存更正”中审批并由独立人员执行关联更正；执行后 FROZEN_DISPATCH 异常自动解决、关联订单/SKU 冻结自动解除（财务类异常保持开启）。'
                    )}
                  </p>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
      {dialog && (
        <AnomalyDialog
          kind={dialog}
          orderId={orderId}
          detail={detail}
          onClose={() => setDialog(null)}
          onDone={handleDone}
        />
      )}
    </SectionCard>
  );
};

export default FulfillmentAnomaliesSection;
