/**
 * P25 · Packing editor (cartons / items / weights / CBM).
 *
 * Reused by the order-drawer `FulfillmentOrderPanel` and the `packing`
 * sub-tab of `FulfillmentWorkbenchView`. All authoritative validation is
 * server-side; the editor pre-validates the obvious rules (packed cartons need
 * dimensions + gross/net weight, gross ≥ net, unique carton numbers, item
 * quantities and totals not exceeding the reserved order quantity) and shows
 * the packing-vs-order reconciliation.
 */
import React, { useMemo, useRef, useState } from 'react';
import { Box, Plus, RefreshCw, Trash2, TriangleAlert } from 'lucide-react';
import { useInternalLanguage } from '../../internalLanguage';
import { FormField } from '../../components/v1Ops/FormField';
import { InlineAlert } from '../../components/v1Ops/states';
import { savePacking, makeIdempotencyKey } from '../../api/v1Finance';
import type {
  CartonStatus,
  CartonType,
  PackingCartonInput,
  PackingDto,
  ReservationLineViewDto,
  V1FinanceScope,
} from '../../typesV1Finance';
import { FinanceBadge, financeErrorMessage, inputClass, usd } from '../v1Finance/financeShared';

interface ItemDraft {
  skuId: string;
  quantity: string;
}

interface CartonDraft {
  key: string;
  id?: string;
  cartonNo: string;
  cartonType: CartonType;
  status: CartonStatus;
  lengthCm: string;
  widthCm: string;
  heightCm: string;
  grossWeightKg: string;
  netWeightKg: string;
  measuredWeightKg: string;
  shippingMarks: string;
  items: ItemDraft[];
}

export interface PackingEditorProps {
  orderId: string;
  scope?: V1FinanceScope;
  initial?: PackingDto | null;
  lines?: ReservationLineViewDto[];
  /**
   * Packing is frozen once a carton is saved as PACKED (backend locks the
   * packing) or once goods were dispatched. Editing is view-only in that case.
   */
  locked?: boolean;
  onSaved?: (packing: PackingDto) => void;
}

function numOrNull(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === '') return null;
  const value = Number(trimmed);
  return Number.isFinite(value) ? value : null;
}

function strNum(value: number | null | undefined): string {
  return typeof value === 'number' && Number.isFinite(value) ? String(value) : '';
}

function cbmOf(length: string, width: string, height: string): number | null {
  const l = numOrNull(length);
  const w = numOrNull(width);
  const h = numOrNull(height);
  if (l === null || w === null || h === null || l <= 0 || w <= 0 || h <= 0) return null;
  return Math.round(((l * w * h) / 1e6) * 1e6) / 1e6;
}

export const PackingEditor: React.FC<PackingEditorProps> = ({
  orderId,
  scope = 'admin',
  initial,
  lines = [],
  locked = false,
  onSaved,
}) => {
  const { t } = useInternalLanguage();
  const keyCounter = useRef(0);
  const nextKey = () => {
    keyCounter.current += 1;
    return `carton-${keyCounter.current}`;
  };

  const initialCartons: CartonDraft[] = useMemo(
    () =>
      (initial?.cartons ?? []).map(carton => ({
        key: `init-${carton.id ?? carton.cartonNo}`,
        id: carton.id,
        cartonNo: carton.cartonNo,
        cartonType: carton.cartonType,
        status: carton.status,
        lengthCm: strNum(carton.lengthCm),
        widthCm: strNum(carton.widthCm),
        heightCm: strNum(carton.heightCm),
        grossWeightKg: strNum(carton.grossWeightKg),
        netWeightKg: strNum(carton.netWeightKg),
        measuredWeightKg: strNum(carton.measuredWeightKg),
        shippingMarks: carton.shippingMarks ?? '',
        items: carton.items.map(item => ({
          skuId: item.skuId,
          quantity: String(item.quantity),
        })),
      })),
    [initial]
  );

  const [cartons, setCartons] = useState<CartonDraft[]>(initialCartons);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const idemKey = useRef(makeIdempotencyKey('packing'));

  const skuOptions = useMemo(() => {
    const map = new Map<string, { skuId: string; skuCode: string; label: string; orderQty: number }>();
    for (const line of lines) {
      const existing = map.get(line.skuId);
      if (existing) {
        existing.orderQty += line.reservedQuantity;
      } else {
        map.set(line.skuId, {
          skuId: line.skuId,
          skuCode: line.skuCode || line.skuId,
          label: `${line.skuCode || line.skuId}${line.productCode ? ` · ${line.productCode}` : ''}${line.colorName ? ` · ${line.colorName}` : ''}`,
          orderQty: line.reservedQuantity,
        });
      }
    }
    return [...map.values()];
  }, [lines]);

  const orderTotalQty = useMemo(() => lines.reduce((sum, line) => sum + line.reservedQuantity, 0), [lines]);
  const dispatchedTotalQty = useMemo(() => lines.reduce((sum, line) => sum + line.dispatchedQuantity, 0), [lines]);

  const packedBySku = useMemo(() => {
    const map = new Map<string, number>();
    for (const carton of cartons) {
      if (carton.status === 'CANCELLED') continue;
      for (const item of carton.items) {
        const qty = Number(item.quantity);
        if (!Number.isFinite(qty) || qty <= 0) continue;
        map.set(item.skuId, (map.get(item.skuId) ?? 0) + qty);
      }
    }
    return map;
  }, [cartons]);

  const totalPacked = [...packedBySku.values()].reduce((sum, qty) => sum + qty, 0);
  const totalCbm = cartons.reduce((sum, carton) => sum + (cbmOf(carton.lengthCm, carton.widthCm, carton.heightCm) ?? 0), 0);
  const totalGross = cartons.reduce((sum, carton) => sum + (numOrNull(carton.grossWeightKg) ?? 0), 0);

  const overSku = skuOptions.filter(option => (packedBySku.get(option.skuId) ?? 0) > option.orderQty);
  const reconcileWarning =
    orderTotalQty > 0 && totalPacked !== orderTotalQty
      ? t(
          `Packed ${totalPacked} PCS vs reserved order quantity ${orderTotalQty} PCS. Packing must match the order before documents/final dispatch.`,
          `已装箱 ${totalPacked} 件，预留订单数量 ${orderTotalQty} 件；单据/最终出库前装箱数量须与订单一致。`
        )
      : '';

  const updateCarton = (index: number, patch: Partial<CartonDraft>) => {
    setCartons(prev => prev.map((carton, i) => (i === index ? { ...carton, ...patch } : carton)));
  };

  const updateItem = (cartonIndex: number, itemIndex: number, patch: Partial<ItemDraft>) => {
    setCartons(prev =>
      prev.map((carton, i) =>
        i === cartonIndex
          ? { ...carton, items: carton.items.map((item, j) => (j === itemIndex ? { ...item, ...patch } : item)) }
          : carton
      )
    );
  };

  const addCarton = () => {
    const nextNo = `C${cartons.length + 1}`;
    setCartons(prev => [
      ...prev,
      {
        key: nextKey(),
        cartonNo: nextNo,
        cartonType: 'FULL',
        status: 'DRAFT',
        lengthCm: '',
        widthCm: '',
        heightCm: '',
        grossWeightKg: '',
        netWeightKg: '',
        measuredWeightKg: '',
        shippingMarks: '',
        items: [{ skuId: skuOptions[0]?.skuId ?? '', quantity: '' }],
      },
    ]);
  };

  const removeCarton = (index: number) => {
    setCartons(prev => prev.filter((_, i) => i !== index));
  };

  const addItem = (cartonIndex: number) => {
    setCartons(prev =>
      prev.map((carton, i) =>
        i === cartonIndex ? { ...carton, items: [...carton.items, { skuId: skuOptions[0]?.skuId ?? '', quantity: '' }] } : carton
      )
    );
  };

  const removeItem = (cartonIndex: number, itemIndex: number) => {
    setCartons(prev =>
      prev.map((carton, i) =>
        i === cartonIndex ? { ...carton, items: carton.items.filter((_, j) => j !== itemIndex) } : carton
      )
    );
  };

  const validate = (): string | null => {
    const numbers = new Set<string>();
    const seenSkus = new Set<string>();
    for (const carton of cartons) {
      if (carton.status === 'CANCELLED') continue;
      const no = carton.cartonNo.trim();
      if (!no) return t('Every carton needs a carton number.', '每个箱子必须填写箱号。');
      if (numbers.has(no)) return t(`Duplicate carton number "${no}".`, `箱号重复：${no}。`);
      numbers.add(no);
      if (carton.items.length === 0 || carton.items.some(item => !item.skuId || !(Number(item.quantity) > 0))) {
        return t(`Carton ${no} needs at least one item with a positive quantity.`, `箱 ${no} 至少需要一行数量大于 0 的明细。`);
      }
      const itemSkus = new Set<string>();
      for (const item of carton.items) {
        if (itemSkus.has(item.skuId)) return t(`Carton ${no} repeats the same SKU; merge the quantities into one line.`, `箱 ${no} 重复同一 SKU，请合并数量。`);
        itemSkus.add(item.skuId);
        seenSkus.add(item.skuId);
      }
      if (carton.status === 'PACKED') {
        const dims = [carton.lengthCm, carton.widthCm, carton.heightCm].map(numOrNull);
        if (dims.some(value => value === null || value <= 0)) {
          return t(`Packed carton ${no} needs positive length, width and height (cm).`, `已装箱的箱 ${no} 需填写大于 0 的长宽高（cm）。`);
        }
        const gross = numOrNull(carton.grossWeightKg);
        const net = numOrNull(carton.netWeightKg);
        if (gross === null || gross <= 0 || net === null || net <= 0) {
          return t(`Packed carton ${no} needs positive gross and net weights (kg).`, `已装箱的箱 ${no} 需填写大于 0 的毛重与净重（kg）。`);
        }
        if (gross < net) {
          return t(`Carton ${no}: gross weight cannot be less than net weight.`, `箱 ${no}：毛重不能小于净重。`);
        }
        const measured = numOrNull(carton.measuredWeightKg);
        if (carton.measuredWeightKg.trim() !== '' && (measured === null || measured <= 0)) {
          return t(`Carton ${no}: measured weight must be positive when provided.`, `箱 ${no}：填写实际称重时必须大于 0。`);
        }
      }
    }
    if (overSku.length > 0) {
      const first = overSku[0];
      return t(
        `Packed quantity for ${first.skuCode} (${packedBySku.get(first.skuId)}) exceeds the reserved order quantity (${first.orderQty}).`,
        `${first.skuCode} 装箱数量（${packedBySku.get(first.skuId)}）超过订单预留数量（${first.orderQty}）。`
      );
    }
    if (skuOptions.length > 0 && [...packedBySku.keys()].some(skuId => !skuOptions.some(option => option.skuId === skuId))) {
      return t('A carton item is not part of this order.', '存在不属于本订单的装箱商品。');
    }
    return null;
  };

  const save = async () => {
    if (busy || locked) return;
    setError('');
    setNotice('');
    const validation = validate();
    if (validation) {
      setError(validation);
      return;
    }
    const payload: PackingCartonInput[] = cartons.map(carton => ({
      ...(carton.id ? { id: carton.id } : {}),
      cartonNo: carton.cartonNo.trim(),
      cartonType: carton.cartonType,
      status: carton.status,
      lengthCm: numOrNull(carton.lengthCm),
      widthCm: numOrNull(carton.widthCm),
      heightCm: numOrNull(carton.heightCm),
      grossWeightKg: numOrNull(carton.grossWeightKg),
      netWeightKg: numOrNull(carton.netWeightKg),
      measuredWeightKg: numOrNull(carton.measuredWeightKg),
      shippingMarks: carton.shippingMarks.trim(),
      items: carton.items
        .filter(item => item.skuId && Number(item.quantity) > 0)
        // 013 has no per-item description/measured-weight columns; only SKU + quantity persist.
        .map(item => ({
          skuId: item.skuId,
          quantity: Math.trunc(Number(item.quantity)),
        })),
    }));
    setBusy(true);
    try {
      const result = await savePacking(orderId, payload, scope, { idempotencyKey: idemKey.current });
      setNotice(t('Packing saved. Actual packing facts never write back to product packaging defaults.', '装箱已保存；实际装箱数据不会反写产品包装默认值。'));
      idemKey.current = makeIdempotencyKey('packing');
      onSaved?.(result);
    } catch (caught) {
      setError(financeErrorMessage(caught, t));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div data-testid="packing-editor" className="space-y-3">
      {locked && (
        <InlineAlert tone="warning" testId="packing-locked-note">
          {t(
            'Packing is locked: a carton was saved as PACKED, goods were dispatched, or an issued document uses this packing. Saving further changes is disabled; use an inventory correction or a new document version instead of rewriting packing facts.',
            '装箱已锁定：已有箱保存为已装箱（PACKED）、货物已出库，或正式单据已使用该装箱。保存修改已禁用；如需变更请通过库存更正或新单据版本处理，不能改写已装箱事实。'
          )}
        </InlineAlert>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-xs font-bold">{t('Actual packing (cartons)', '实际装箱（箱）')}</h3>
          <p className="mt-0.5 text-[11px] leading-relaxed text-[var(--muted)]">
            {t(
              'Full / tail / mixed cartons; CBM = L × W × H (cm) / 1,000,000. Actual measured weight takes precedence in documents. Marking a carton PACKED requires dimensions and gross/net weights and freezes the packing after saving.',
              '整箱/尾箱/混装；CBM = 长×宽×高（cm）/ 1,000,000；单据以实际称重优先。装箱标记为 PACKED 需填写尺寸与毛净重，保存后装箱即锁定。'
            )}
          </p>
        </div>
        <button type="button" className="fo-btn min-h-[38px] text-[11px]" data-testid="packing-add-carton" onClick={addCarton}>
          <Plus className="h-3.5 w-3.5" aria-hidden="true" /> {t('Add carton', '新增箱')}
        </button>
      </div>

      <div
        className={`rounded-xl border px-3 py-2 text-[11px] ${
          overSku.length > 0
            ? 'border-rose-200 bg-rose-50 text-rose-900'
            : reconcileWarning
              ? 'border-amber-200 bg-amber-50 text-amber-900'
              : 'border-[var(--line)] bg-[var(--subtle-bg)] text-[var(--muted)]'
        }`}
        data-testid="packing-reconcile"
      >
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          <span>{t('Cartons', '箱数')}: <b>{cartons.filter(carton => carton.status !== 'CANCELLED').length}</b></span>
          <span>{t('Packed', '已装箱')}: <b>{totalPacked}</b> PCS</span>
          {orderTotalQty > 0 && <span>{t('Reserved order quantity', '预留订单数量')}: <b>{orderTotalQty}</b> PCS</span>}
          {dispatchedTotalQty > 0 && <span>{t('Dispatched', '已出库')}: <b>{dispatchedTotalQty}</b> PCS</span>}
          <span>{t('Total gross weight', '总毛重')}: <b>{totalGross.toFixed(3)}</b> kg</span>
          <span>{t('Total CBM', '总体积')}: <b>{totalCbm.toFixed(4)}</b> CBM</span>
        </div>
        {skuOptions.length > 0 && (
          <div className="mt-1 flex flex-wrap gap-1.5">
            {skuOptions.map(option => {
              const packed = packedBySku.get(option.skuId) ?? 0;
              const over = packed > option.orderQty;
              return (
                <span
                  key={option.skuId}
                  className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                    over
                      ? 'border-rose-300 bg-rose-100 text-rose-900'
                      : packed === option.orderQty && option.orderQty > 0
                        ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                        : 'border-[var(--line)] bg-white text-[var(--muted)]'
                  }`}
                >
                  {option.skuCode}: {packed}/{option.orderQty}
                </span>
              );
            })}
          </div>
        )}
        {overSku.length > 0 && (
          <div className="mt-1 font-semibold">{t('Packed quantity exceeds the order quantity.', '装箱数量超过订单数量。')}</div>
        )}
        {overSku.length === 0 && reconcileWarning && <div className="mt-1">{reconcileWarning}</div>}
      </div>

      {cartons.length === 0 && (
        <div className="rounded-xl border border-dashed border-[var(--line)] bg-[var(--subtle-bg)]/60 px-3 py-6 text-center text-xs text-[var(--muted)]" data-testid="packing-empty">
          {t('No cartons yet. Add the first carton to record actual packing.', '暂无箱；请新增第一个箱以记录实际装箱。')}
        </div>
      )}

      <ul className="space-y-3">
        {cartons.map((carton, index) => {
          const cbm = cbmOf(carton.lengthCm, carton.widthCm, carton.heightCm);
          const cardId = `${carton.key}-${index}`;
          return (
            <li key={carton.key} className="rounded-2xl border border-[var(--line)] bg-white p-3" data-testid={`packing-carton-${index}`}>
              <div className="mb-2 flex flex-wrap items-end justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <Box className="h-4 w-4 text-[var(--muted)]" aria-hidden="true" />
                  <span className="text-xs font-bold">{t('Carton', '箱')} #{index + 1}</span>
                  <FinanceBadge kind="cartonType" value={carton.cartonType} />
                  <FinanceBadge kind="carton" value={carton.status} />
                  {cbm !== null && <span className="text-[10px] text-[var(--muted)]">CBM {cbm.toFixed(4)}</span>}
                </div>
                <button
                  type="button"
                  onClick={() => removeCarton(index)}
                  className="fo-btn min-h-[34px] px-2.5 text-[11px] text-rose-700"
                  data-testid={`packing-carton-remove-${index}`}
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" /> {t('Remove', '移除')}
                </button>
              </div>
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                <FormField id={`${cardId}-no`} label={t('Carton no.', '箱号')} required>
                  <input id={`${cardId}-no`} value={carton.cartonNo} onChange={event => updateCarton(index, { cartonNo: event.target.value })} maxLength={64} className={inputClass} data-testid={`packing-carton-no-${index}`} />
                </FormField>
                <FormField id={`${cardId}-type`} label={t('Type', '箱型')} required>
                  <select id={`${cardId}-type`} value={carton.cartonType} onChange={event => updateCarton(index, { cartonType: event.target.value as CartonType })} className={inputClass} data-testid={`packing-carton-type-${index}`}>
                    <option value="FULL">{t('Full carton', '整箱')}</option>
                    <option value="TAIL">{t('Tail carton', '尾箱')}</option>
                    <option value="MIXED">{t('Mixed carton', '混装')}</option>
                  </select>
                </FormField>
                <FormField id={`${cardId}-status`} label={t('Status', '状态')} required>
                  <select id={`${cardId}-status`} value={carton.status} onChange={event => updateCarton(index, { status: event.target.value as CartonStatus })} className={inputClass} data-testid={`packing-carton-status-${index}`}>
                    <option value="DRAFT">{t('Draft', '草稿')}</option>
                    <option value="PACKED">{t('Packed', '已装箱')}</option>
                    <option value="CANCELLED">{t('Cancelled', '作废')}</option>
                  </select>
                </FormField>
                <FormField id={`${cardId}-marks`} label={t('Shipping marks', '唛头')}>
                  <input id={`${cardId}-marks`} value={carton.shippingMarks} onChange={event => updateCarton(index, { shippingMarks: event.target.value })} maxLength={500} className={inputClass} data-testid={`packing-carton-marks-${index}`} />
                </FormField>
                <FormField id={`${cardId}-length`} label={t('Length (cm)', '长（cm）')}>
                  <input id={`${cardId}-length`} type="number" min="0" step="0.01" value={carton.lengthCm} onChange={event => updateCarton(index, { lengthCm: event.target.value })} className={inputClass} data-testid={`packing-carton-length-${index}`} />
                </FormField>
                <FormField id={`${cardId}-width`} label={t('Width (cm)', '宽（cm）')}>
                  <input id={`${cardId}-width`} type="number" min="0" step="0.01" value={carton.widthCm} onChange={event => updateCarton(index, { widthCm: event.target.value })} className={inputClass} data-testid={`packing-carton-width-${index}`} />
                </FormField>
                <FormField id={`${cardId}-height`} label={t('Height (cm)', '高（cm）')}>
                  <input id={`${cardId}-height`} type="number" min="0" step="0.01" value={carton.heightCm} onChange={event => updateCarton(index, { heightCm: event.target.value })} className={inputClass} data-testid={`packing-carton-height-${index}`} />
                </FormField>
                <FormField id={`${cardId}-gross`} label={t('Gross weight (kg)', '毛重（kg）')}>
                  <input id={`${cardId}-gross`} type="number" min="0" step="0.001" value={carton.grossWeightKg} onChange={event => updateCarton(index, { grossWeightKg: event.target.value })} className={inputClass} data-testid={`packing-carton-gross-${index}`} />
                </FormField>
                <FormField id={`${cardId}-net`} label={t('Net weight (kg)', '净重（kg）')}>
                  <input id={`${cardId}-net`} type="number" min="0" step="0.001" value={carton.netWeightKg} onChange={event => updateCarton(index, { netWeightKg: event.target.value })} className={inputClass} data-testid={`packing-carton-net-${index}`} />
                </FormField>
                <FormField id={`${cardId}-measured`} label={t('Measured weight (kg, actual)', '实际称重（kg）')} hint={t('Precedence over gross weight in documents.', '单据中优先于毛重。')}>
                  <input id={`${cardId}-measured`} type="number" min="0" step="0.001" value={carton.measuredWeightKg} onChange={event => updateCarton(index, { measuredWeightKg: event.target.value })} className={inputClass} data-testid={`packing-carton-measured-${index}`} />
                </FormField>
              </div>

              <div className="mt-3">
                <div className="mb-1.5 flex items-center justify-between">
                  <span className="text-[11px] font-bold text-[var(--ink)]">{t('Items in carton', '箱内明细')}</span>
                  <button type="button" className="fo-btn min-h-[34px] px-2.5 text-[11px]" onClick={() => addItem(index)} data-testid={`packing-add-item-${index}`}>
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" /> {t('Add item', '添加明细')}
                  </button>
                </div>
                {carton.items.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-[var(--line)] px-2.5 py-2 text-[11px] text-[var(--muted)]">
                    {t('No items. Add at least one SKU and quantity.', '暂无明细，请至少添加一行 SKU 与数量。')}
                  </div>
                ) : (
                  <ul className="space-y-2">
                    {carton.items.map((item, itemIndex) => (
                      <li key={`${carton.key}-item-${itemIndex}`} className="grid gap-2 rounded-xl border border-[var(--line)] bg-[var(--subtle-bg)]/40 p-2 sm:grid-cols-[minmax(0,1.6fr)_110px_auto]">
                        <FormField id={`${cardId}-item-${itemIndex}-sku`} label={t('SKU', 'SKU')} required>
                          {skuOptions.length > 0 ? (
                            <select
                              id={`${cardId}-item-${itemIndex}-sku`}
                              value={item.skuId}
                              onChange={event => updateItem(index, itemIndex, { skuId: event.target.value })}
                              className={inputClass}
                              data-testid={`packing-item-sku-${index}-${itemIndex}`}
                            >
                              <option value="">{t('Select SKU…', '请选择 SKU…')}</option>
                              {skuOptions.map(option => (
                                <option key={option.skuId} value={option.skuId}>
                                  {option.label}
                                </option>
                              ))}
                            </select>
                          ) : (
                            <input
                              id={`${cardId}-item-${itemIndex}-sku`}
                              value={item.skuId}
                              onChange={event => updateItem(index, itemIndex, { skuId: event.target.value })}
                              placeholder={t('SKU UUID', 'SKU UUID')}
                              className={inputClass}
                              data-testid={`packing-item-sku-${index}-${itemIndex}`}
                            />
                          )}
                        </FormField>
                        <FormField id={`${cardId}-item-${itemIndex}-qty`} label={t('Qty', '数量')} required>
                          <input
                            id={`${cardId}-item-${itemIndex}-qty`}
                            type="number"
                            min="1"
                            step="1"
                            value={item.quantity}
                            onChange={event => updateItem(index, itemIndex, { quantity: event.target.value })}
                            className={inputClass}
                            data-testid={`packing-item-qty-${index}-${itemIndex}`}
                          />
                        </FormField>
                        <div className="flex items-end">
                          <button
                            type="button"
                            onClick={() => removeItem(index, itemIndex)}
                            className="fo-btn min-h-[42px] px-2.5 text-[11px] text-rose-700"
                            data-testid={`packing-item-remove-${index}-${itemIndex}`}
                            aria-label={t('Remove item', '移除明细')}
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </li>
          );
        })}
      </ul>

      {notice && (
        <InlineAlert tone="success" live="polite" testId="packing-notice">
          {notice}
        </InlineAlert>
      )}
      {error && (
        <InlineAlert tone="danger" live="assertive" testId="packing-error">
          <div className="flex items-start gap-1.5">
            <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>{error}</span>
          </div>
        </InlineAlert>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--line)] bg-white p-3">
        <div className="text-[11px] leading-relaxed text-[var(--muted)]">
          {t(
            'Saving replaces the carton set for this order. Packing freezes as soon as any carton is saved as PACKED, goods are dispatched, or a formal document is issued (409 packing_locked).',
            '保存将替换本订单箱集合；任一箱保存为 PACKED、货物出库或正式单据出具后，装箱即冻结（409 packing_locked）。'
          )}
        </div>
        <button
          type="button"
          onClick={() => void save()}
          disabled={busy || locked}
          title={locked ? t('Packing is locked and cannot be saved.', '装箱已锁定，无法保存。') : undefined}
          className="fo-btn fo-btn-primary min-h-[42px] inline-flex items-center gap-1.5 disabled:opacity-50"
          data-testid="packing-save"
        >
          {busy ? <RefreshCw className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <Box className="h-3.5 w-3.5" aria-hidden="true" />}
          {locked ? t('Packing locked', '装箱已锁定') : t('Save packing', '保存装箱')}
        </button>
      </div>
      {lines.length === 0 && (
        <div className="text-[11px] text-[var(--muted)]">
          {t('Order reservation lines are not loaded; SKU selection is limited to manual entry.', '未加载订单预留行；SKU 仅可手动输入。')}
        </div>
      )}
      {orderTotalQty > 0 && (
        <div className="text-[10px] text-[var(--muted)]">
          {t('Order value reference', '订单金额参考')}: {usd(lines.reduce((sum, line) => sum + (line.unitPriceCents ?? 0) * line.reservedQuantity, 0))}
        </div>
      )}
    </div>
  );
};
