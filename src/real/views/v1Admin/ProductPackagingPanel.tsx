import React, { useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronUp, PackageCheck, RotateCcw } from 'lucide-react';
import { useInternalLanguage } from '../../internalLanguage';
import type { AdminProductDto, AdminSkuDto, PackagingDto } from '../../typesV1Admin';
import { updateProductPackaging, updateSkuPackaging } from '../../api/v1Admin';
import { describeUiError } from '../../components/v1/errors';
import { InlineAlert } from '../../components/v1/StateBlocks';

const inputClass =
  'w-full h-10 px-3 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-[#ff681e] disabled:bg-slate-50 disabled:text-slate-500';
const numInputClass =
  'w-full h-10 px-3 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-[#ff681e] disabled:bg-slate-50 disabled:text-slate-500';

interface TextFieldDef {
  key: keyof PackagingDto;
  en: string;
  zh: string;
  placeholder?: string;
  mono?: boolean;
  maxLength?: number;
}

const TEXT_FIELDS: TextFieldDef[] = [
  { key: 'packagingType', en: 'Packaging type', zh: '包装类型', placeholder: 'e.g. carton / polybag' },
  { key: 'hsCode', en: 'HS code', zh: 'HS Code', mono: true, maxLength: 32 },
  { key: 'customsNameEn', en: 'Customs name (EN)', zh: '报关品名（英文）' },
  { key: 'customsNameZh', en: 'Customs name (ZH)', zh: '报关品名（中文）' },
  { key: 'customsMaterial', en: 'Customs material', zh: '报关材质' },
  {
    key: 'customsOriginCountry',
    en: 'Origin country (ISO3)',
    zh: '原产国（ISO3）',
    placeholder: 'CHN',
    mono: true,
    maxLength: 3,
  },
  { key: 'customsUnit', en: 'Customs unit', zh: '申报单位', placeholder: 'PCS' },
  { key: 'customsUsage', en: 'Customs usage', zh: '申报用途' },
];

interface NumericFieldDef {
  key: keyof PackagingDto;
  en: string;
  zh: string;
  step: string;
  integer?: boolean;
}

const NUMERIC_FIELDS: NumericFieldDef[] = [
  { key: 'unitsPerCarton', en: 'Units per carton', zh: '每箱数量', step: '1', integer: true },
  { key: 'cartonLengthCm', en: 'Carton length (cm)', zh: '箱长（cm）', step: '0.01' },
  { key: 'cartonWidthCm', en: 'Carton width (cm)', zh: '箱宽（cm）', step: '0.01' },
  { key: 'cartonHeightCm', en: 'Carton height (cm)', zh: '箱高（cm）', step: '0.01' },
  { key: 'cartonGrossWeightKg', en: 'Gross weight (kg)', zh: '毛重（kg）', step: '0.001' },
  { key: 'cartonNetWeightKg', en: 'Net weight (kg)', zh: '净重（kg）', step: '0.001' },
];

function str(value: unknown): string {
  if (value === null || value === undefined) return '';
  return String(value);
}

function numStr(value: unknown): string {
  if (value === null || value === undefined) return '';
  return String(value);
}

function jsonText(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'object' && Object.keys(value as object).length === 0) return '';
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return '';
  }
}

function formatCbm(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(Number(value))) return '—';
  return Number(value).toFixed(4);
}

type DefaultsState = Record<string, string>;

function defaultsFromDto(packaging: PackagingDto | undefined): DefaultsState {
  const state: DefaultsState = {};
  for (const field of TEXT_FIELDS) state[field.key as string] = str(packaging?.[field.key]);
  for (const field of NUMERIC_FIELDS) state[field.key as string] = numStr(packaging?.[field.key]);
  state.declarationElements = jsonText(packaging?.declarationElements);
  return state;
}

function parseDefaultsForm(state: DefaultsState): {
  patch: Record<string, unknown>;
  errors: Record<string, string>;
} {
  const errors: Record<string, string> = {};
  const patch: Record<string, unknown> = {};
  for (const field of TEXT_FIELDS) {
    const value = (state[field.key as string] ?? '').trim();
    if (field.key === 'customsOriginCountry' && value && !/^[A-Z]{3}$/.test(value.toUpperCase())) {
      errors[field.key as string] = 'ISO3';
      continue;
    }
    patch[field.key as string] = value;
  }
  for (const field of NUMERIC_FIELDS) {
    const raw = (state[field.key as string] ?? '').trim();
    if (!raw) {
      patch[field.key as string] = null;
      continue;
    }
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed <= 0 || (field.integer && !Number.isInteger(parsed))) {
      errors[field.key as string] = 'invalid';
      continue;
    }
    patch[field.key as string] = parsed;
  }
  const rawJson = (state.declarationElements ?? '').trim();
  if (!rawJson) {
    patch.declarationElements = {};
  } else {
    try {
      const parsed = JSON.parse(rawJson);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        errors.declarationElements = 'object';
      } else {
        patch.declarationElements = parsed;
      }
    } catch {
      errors.declarationElements = 'json';
    }
  }
  return { patch, errors };
}

/* ------------------------------------------------------------------ */
/* SKU override editor                                                 */
/* ------------------------------------------------------------------ */

type OverrideMode = 'inherit' | 'set' | 'clear';

interface OverrideState {
  mode: OverrideMode;
  value: string;
}

type OverrideMap = Record<string, OverrideState>;

function overrideFromDto(packaging: PackagingDto | null | undefined): OverrideMap {
  const map: OverrideMap = {};
  for (const field of TEXT_FIELDS) {
    const raw = packaging?.[field.key];
    if (raw === null || raw === undefined) map[field.key as string] = { mode: 'inherit', value: '' };
    else if (raw === '') map[field.key as string] = { mode: 'clear', value: '' };
    else map[field.key as string] = { mode: 'set', value: String(raw) };
  }
  for (const field of NUMERIC_FIELDS) {
    const raw = packaging?.[field.key];
    map[field.key as string] =
      raw === null || raw === undefined
        ? { mode: 'inherit', value: '' }
        : { mode: 'set', value: String(raw) };
  }
  const decl = packaging?.declarationElements;
  if (decl === null || decl === undefined) {
    map.declarationElements = { mode: 'inherit', value: '' };
  } else if (typeof decl === 'object' && Object.keys(decl).length === 0) {
    map.declarationElements = { mode: 'clear', value: '' };
  } else {
    map.declarationElements = { mode: 'set', value: JSON.stringify(decl, null, 2) };
  }
  return map;
}

function buildOverridePatch(map: OverrideMap): {
  patch: Record<string, unknown>;
  errors: Record<string, string>;
} {
  const errors: Record<string, string> = {};
  const patch: Record<string, unknown> = {};
  for (const field of TEXT_FIELDS) {
    const entry = map[field.key as string] ?? { mode: 'inherit', value: '' };
    if (entry.mode === 'inherit') patch[field.key as string] = null;
    else if (entry.mode === 'clear') patch[field.key as string] = '';
    else {
      const value = entry.value.trim();
      if (field.key === 'customsOriginCountry' && value && !/^[A-Z]{3}$/.test(value.toUpperCase())) {
        errors[field.key as string] = 'ISO3';
        continue;
      }
      patch[field.key as string] = value;
    }
  }
  for (const field of NUMERIC_FIELDS) {
    const entry = map[field.key as string] ?? { mode: 'inherit', value: '' };
    if (entry.mode === 'inherit') {
      patch[field.key as string] = null;
    } else {
      const raw = entry.value.trim();
      const parsed = Number(raw);
      if (!raw || !Number.isFinite(parsed) || parsed <= 0 || (field.integer && !Number.isInteger(parsed))) {
        errors[field.key as string] = 'invalid';
        continue;
      }
      patch[field.key as string] = parsed;
    }
  }
  const declEntry = map.declarationElements ?? { mode: 'inherit', value: '' };
  if (declEntry.mode === 'inherit') patch.declarationElements = null;
  else if (declEntry.mode === 'clear') patch.declarationElements = {};
  else {
    const raw = declEntry.value.trim();
    if (!raw) {
      patch.declarationElements = {};
    } else {
      try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          errors.declarationElements = 'object';
        } else {
          patch.declarationElements = parsed;
        }
      } catch {
        errors.declarationElements = 'json';
      }
    }
  }
  return { patch, errors };
}

function overrideSummary(packaging: PackagingDto | null | undefined): {
  kind: 'inherit' | 'override' | 'cleared';
  count: number;
} {
  if (!packaging) return { kind: 'inherit', count: 0 };
  let overrides = 0;
  let cleared = 0;
  for (const field of TEXT_FIELDS) {
    const raw = packaging[field.key];
    if (raw === null || raw === undefined) continue;
    if (raw === '') cleared += 1;
    else overrides += 1;
  }
  for (const field of NUMERIC_FIELDS) {
    if (packaging[field.key] !== null && packaging[field.key] !== undefined) overrides += 1;
  }
  const decl = packaging.declarationElements;
  if (decl && typeof decl === 'object') {
    if (Object.keys(decl).length === 0) cleared += 1;
    else overrides += 1;
  }
  if (overrides > 0) return { kind: 'override', count: overrides };
  if (cleared > 0) return { kind: 'cleared', count: cleared };
  return { kind: 'inherit', count: 0 };
}

const SkuOverrideEditor: React.FC<{
  sku: AdminSkuDto;
  language: 'en' | 'zh';
  t: (en: string, zh?: string) => string;
  onSaved: (success: string) => Promise<void>;
}> = ({ sku, language, t, onSaved }) => {
  const [open, setOpen] = useState(false);
  const [map, setMap] = useState<OverrideMap>(() => overrideFromDto(sku.packaging));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState('');
  const [busy, setBusy] = useState(false);
  const summary = overrideSummary(sku.packaging);

  useEffect(() => {
    setMap(overrideFromDto(sku.packaging));
    setErrors({});
    setFormError('');
  }, [sku.packaging, sku.id]);

  const update = (key: string, patch: Partial<OverrideState>) => {
    setMap(prev => ({ ...prev, [key]: { ...(prev[key] ?? { mode: 'inherit', value: '' }), ...patch } }));
    setErrors(prev => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  };

  const reset = () => {
    setMap(overrideFromDto(sku.packaging));
    setErrors({});
    setFormError('');
  };

  const save = async () => {
    if (busy) return;
    const { patch, errors: found } = buildOverridePatch(map);
    setErrors(found);
    setFormError('');
    if (Object.keys(found).length) {
      setFormError(t('Fix the highlighted packaging values before saving.', '请先修正标记的包装/报关数值后再保存。'));
      return;
    }
    setBusy(true);
    try {
      await updateSkuPackaging(sku.id, patch);
      await onSaved(
        t(
          `Packaging override saved for ${sku.skuCode}.`,
          `${sku.skuCode} 的包装/报关覆盖已保存。`
        )
      );
      setOpen(false);
    } catch (err) {
      setFormError(describeUiError(err, language).message);
    } finally {
      setBusy(false);
    }
  };

  const effective = sku.effectivePackaging;
  const fieldError = (key: string) => {
    if (!errors[key]) return null;
    const field = TEXT_FIELDS.find(item => item.key === key) ?? NUMERIC_FIELDS.find(item => item.key === key);
    const label = field ? (language === 'zh' ? field.zh : field.en) : key;
    return (
      <p role="alert" className="mt-1 text-[10px] font-bold text-rose-700">
        {errors[key] === 'json' || errors[key] === 'object'
          ? t('Enter a valid JSON object.', '请输入合法 JSON 对象。')
          : errors[key] === 'ISO3'
            ? t('Use a 3-letter ISO country code, e.g. CHN.', '请填写 3 位 ISO 国家代码，例如 CHN。')
            : t(`${label} must be a positive number.`, `${label} 必须为正数。`)}
      </p>
    );
  };

  return (
    <div className="rounded-xl border border-slate-200 bg-white" data-testid={`sku-packaging-${sku.skuCode}`}>
      <div className="flex flex-wrap items-center gap-2 p-3 text-xs">
        <span className="h-4 w-4 rounded-full border border-slate-300" style={{ backgroundColor: sku.colorHex }} aria-hidden="true" />
        <span className="font-mono text-[11px] font-bold">{sku.skuCode}</span>
        <span className="text-[11px] text-slate-500">{sku.colorNameEn}</span>
        <span
          className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${
            summary.kind === 'override'
              ? 'border-orange-200 bg-orange-50 text-orange-900'
              : summary.kind === 'cleared'
                ? 'border-sky-200 bg-sky-50 text-sky-800'
                : 'border-slate-200 bg-slate-100 text-slate-600'
          }`}
          data-testid={`sku-packaging-status-${sku.skuCode}`}
        >
          {summary.kind === 'override'
            ? t(`Overridden (${summary.count})`, `已覆盖（${summary.count} 项）`)
            : summary.kind === 'cleared'
              ? t(`Cleared (${summary.count})`, `已显式清空（${summary.count} 项）`)
              : t('Inherited', '继承产品默认')}
        </span>
        <span className="hidden text-[10px] text-slate-500 sm:inline">
          {t('Effective', '生效值')}: {effective?.unitsPerCarton ?? '—'} {t('pcs/carton', '件/箱')} ·{' '}
          {formatCbm(effective?.cartonCbm)} CBM · HS {effective?.hsCode || '—'}
        </span>
        <button
          type="button"
          onClick={() => setOpen(value => !value)}
          aria-expanded={open}
          data-testid={`sku-packaging-toggle-${sku.skuCode}`}
          className="ml-auto inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-slate-300 px-2.5 text-[11px] font-semibold"
        >
          {open ? <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" /> : <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />}
          {open ? t('Close override', '收起覆盖') : t('Edit override', '编辑覆盖')}
        </button>
      </div>
      {open && (
        <div className="space-y-3 border-t border-slate-100 p-3" data-testid={`sku-packaging-form-${sku.skuCode}`}>
          <p className="text-[11px] leading-relaxed text-slate-500">
            {t(
              'Inherit = use the product default; Override = this SKU value wins; Explicit clear = store an empty value (text only). Numeric fields can only inherit or override.',
              '继承 = 使用产品默认值；覆盖 = 该 SKU 值优先生效；显式清空 = 写入空值（仅文本字段）。数值字段只能继承或覆盖。'
            )}
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            {TEXT_FIELDS.map(field => {
              const entry = map[field.key as string] ?? { mode: 'inherit', value: '' };
              const inherited = str(effective?.[field.key]);
              return (
                <div key={field.key as string}>
                  <div className="flex items-center justify-between gap-2">
                    <label htmlFor={`${sku.id}-${field.key as string}-mode`} className="text-[11px] font-bold text-slate-700">
                      {language === 'zh' ? field.zh : field.en}
                    </label>
                    <select
                      id={`${sku.id}-${field.key as string}-mode`}
                      value={entry.mode}
                      onChange={event => update(field.key as string, { mode: event.target.value as OverrideMode })}
                      className="h-8 rounded-lg border border-slate-300 bg-white px-1.5 text-[10px] font-bold"
                      data-testid={`sku-packaging-mode-${sku.skuCode}-${field.key as string}`}
                    >
                      <option value="inherit">{t('Inherit default', '继承默认')}</option>
                      <option value="set">{t('Override', '覆盖')}</option>
                      <option value="clear">{t('Explicit clear', '显式清空')}</option>
                    </select>
                  </div>
                  <input
                    value={entry.mode === 'set' ? entry.value : ''}
                    placeholder={
                      entry.mode === 'clear'
                        ? t('Explicitly cleared (empty)', '已显式清空（空值）')
                        : entry.mode === 'inherit'
                          ? t(`Inherited: ${inherited || '(empty)'}`, `继承默认：${inherited || '（空）'}`)
                          : ''
                    }
                    disabled={entry.mode !== 'set'}
                    maxLength={field.maxLength}
                    onChange={event => update(field.key as string, { value: event.target.value })}
                    className={`${inputClass} mt-1 font-mono text-[11px]`}
                    data-testid={`sku-packaging-${sku.skuCode}-${field.key as string}`}
                  />
                  {fieldError(field.key as string)}
                </div>
              );
            })}
            {NUMERIC_FIELDS.map(field => {
              const entry = map[field.key as string] ?? { mode: 'inherit', value: '' };
              const inherited = numStr(effective?.[field.key]);
              return (
                <div key={field.key as string}>
                  <div className="flex items-center justify-between gap-2">
                    <label htmlFor={`${sku.id}-${field.key as string}-mode`} className="text-[11px] font-bold text-slate-700">
                      {language === 'zh' ? field.zh : field.en}
                    </label>
                    <select
                      id={`${sku.id}-${field.key as string}-mode`}
                      value={entry.mode === 'set' ? 'set' : 'inherit'}
                      onChange={event => update(field.key as string, { mode: event.target.value as OverrideMode })}
                      className="h-8 rounded-lg border border-slate-300 bg-white px-1.5 text-[10px] font-bold"
                      data-testid={`sku-packaging-mode-${sku.skuCode}-${field.key as string}`}
                    >
                      <option value="inherit">{t('Inherit default', '继承默认')}</option>
                      <option value="set">{t('Override', '覆盖')}</option>
                    </select>
                  </div>
                  <input
                    type="number"
                    min="0"
                    step={field.step}
                    value={entry.mode === 'set' ? entry.value : ''}
                    placeholder={t(`Inherited: ${inherited || '(empty)'}`, `继承默认：${inherited || '（空）'}`)}
                    disabled={entry.mode !== 'set'}
                    onChange={event => update(field.key as string, { value: event.target.value })}
                    className={numInputClass}
                    data-testid={`sku-packaging-${sku.skuCode}-${field.key as string}`}
                  />
                  {fieldError(field.key as string)}
                </div>
              );
            })}
          </div>
          <div>
            <div className="flex items-center justify-between gap-2">
              <label htmlFor={`${sku.id}-decl-mode`} className="text-[11px] font-bold text-slate-700">
                {t('Declaration elements (JSON object)', '申报要素（JSON 对象）')}
              </label>
              <select
                id={`${sku.id}-decl-mode`}
                value={(map.declarationElements ?? { mode: 'inherit', value: '' }).mode}
                onChange={event => update('declarationElements', { mode: event.target.value as OverrideMode })}
                className="h-8 rounded-lg border border-slate-300 bg-white px-1.5 text-[10px] font-bold"
              >
                <option value="inherit">{t('Inherit default', '继承默认')}</option>
                <option value="set">{t('Override', '覆盖')}</option>
                <option value="clear">{t('Explicit empty', '显式空对象')}</option>
              </select>
            </div>
            <textarea
              value={(map.declarationElements ?? { mode: 'inherit', value: '' }).mode === 'set' ? (map.declarationElements?.value ?? '') : ''}
              disabled={(map.declarationElements ?? { mode: 'inherit' }).mode !== 'set'}
              onChange={event => update('declarationElements', { value: event.target.value })}
              rows={3}
              placeholder={
                (map.declarationElements ?? { mode: 'inherit' }).mode === 'clear'
                  ? '{}'
                  : t('Inherited from product default', '继承产品默认值')
              }
              className="fo-input mt-1 min-h-[72px] font-mono text-[11px]"
            />
            {fieldError('declarationElements')}
          </div>
          {formError && (
            <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-[11px] text-rose-800">
              {formError}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void save()}
              disabled={busy}
              data-testid={`sku-packaging-save-${sku.skuCode}`}
              className="fo-btn-primary min-h-[38px] rounded-[10px] px-4 text-xs font-bold disabled:opacity-50"
            >
              {busy ? t('Saving…', '保存中…') : t('Save override', '保存覆盖')}
            </button>
            <button
              type="button"
              onClick={reset}
              disabled={busy}
              className="inline-flex min-h-[38px] items-center gap-1 rounded-[10px] border border-slate-300 px-3 text-xs font-semibold"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              {t('Reset changes', '重置修改')}
            </button>
            <span className="text-[10px] text-slate-500">
              {t(
                'Saving with every field inherited removes the SKU override row.',
                '所有字段都设为继承时，将移除该 SKU 的覆盖行。'
              )}
            </span>
          </div>
        </div>
      )}
    </div>
  );
};

export interface ProductPackagingPanelProps {
  product: AdminProductDto;
  canWrite: boolean;
  onSaved: (success: string) => Promise<void>;
}

/**
 * P03 packaging & customs workbench: product-level defaults plus per-SKU
 * overrides (inherit / override / explicit clear). Never writes shipment
 * facts: actual packing/weight/customs are snapshotted by later stages.
 */
export const ProductPackagingPanel: React.FC<ProductPackagingPanelProps> = ({
  product,
  canWrite,
  onSaved,
}) => {
  const { t, language } = useInternalLanguage();
  const [defaults, setDefaults] = useState<DefaultsState>(() => defaultsFromDto(product.packaging));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setDefaults(defaultsFromDto(product.packaging));
    setErrors({});
    setFormError('');
  }, [product.packaging, product.id]);

  const computedCbm = useMemo(() => {
    const l = Number(defaults.cartonLengthCm);
    const w = Number(defaults.cartonWidthCm);
    const h = Number(defaults.cartonHeightCm);
    if ([l, w, h].some(value => !Number.isFinite(value) || value <= 0)) return null;
    return (l * w * h) / 1_000_000;
  }, [defaults.cartonLengthCm, defaults.cartonWidthCm, defaults.cartonHeightCm]);

  const fieldError = (key: string) => {
    if (!errors[key]) return null;
    const label =
      [...TEXT_FIELDS, ...NUMERIC_FIELDS].find(item => item.key === key)?.[language === 'zh' ? 'zh' : 'en'] ?? key;
    return (
      <p role="alert" className="mt-1 text-[10px] font-bold text-rose-700">
        {errors[key] === 'json' || errors[key] === 'object'
          ? t('Enter a valid JSON object.', '请输入合法 JSON 对象。')
          : errors[key] === 'ISO3'
            ? t('Use a 3-letter ISO country code, e.g. CHN.', '请填写 3 位 ISO 国家代码，例如 CHN。')
            : t(`${label} must be a positive number.`, `${label} 必须为正数。`)}
      </p>
    );
  };

  const saveDefaults = async () => {
    if (!canWrite || busy) return;
    const { patch, errors: found } = parseDefaultsForm(defaults);
    setErrors(found);
    setFormError('');
    if (Object.keys(found).length) {
      setFormError(t('Fix the highlighted values before saving.', '请先修正标记的数值后再保存。'));
      return;
    }
    setBusy(true);
    try {
      await updateProductPackaging(product.id, patch);
      await onSaved(t('Product packaging & customs defaults saved.', '产品包装与报关默认值已保存。'));
    } catch (err) {
      setFormError(describeUiError(err, language).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section
      className="rounded-2xl border border-slate-200 bg-white p-3 sm:p-4"
      data-testid="product-packaging-panel"
      aria-labelledby={`packaging-title-${product.id}`}
    >
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <PackageCheck className="h-4 w-4 text-[var(--orange-deep)]" aria-hidden="true" />
        <h3 id={`packaging-title-${product.id}`} className="text-xs font-extrabold text-slate-800">
          {t('Packaging & customs defaults / SKU overrides', '包装与报关默认值 / SKU 覆盖')}
        </h3>
        {!canWrite && (
          <span className="rounded-full border border-slate-200 bg-slate-100 px-2 py-0.5 text-[10px] font-bold text-slate-600">
            {t('Read-only · catalog.write required', '只读 · 需要 catalog.write')}
          </span>
        )}
      </div>
      <p className="mb-3 text-[11px] leading-relaxed text-slate-500">
        {t(
          'Defaults apply to every SKU unless overridden. Actual packing, weight and customs values used for a shipment are snapshotted later and never written back to the product master.',
          '产品默认值适用于所有 SKU，除非 SKU 覆盖。实际出货的装箱、称重与报关数据会在后续环节快照，不会回写产品资料。'
        )}
      </p>

      <div className="rounded-xl border border-slate-200 bg-[#fcfcfb] p-3" data-testid="packaging-defaults">
        <div className="mb-2 text-[11px] font-extrabold text-slate-700">
          {t('Product defaults', '产品默认值')}
        </div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {TEXT_FIELDS.map(field => (
            <label key={field.key as string} className="text-[11px] font-bold text-slate-700">
              {language === 'zh' ? field.zh : field.en}
              <input
                value={defaults[field.key as string] ?? ''}
                onChange={event => {
                  setDefaults(prev => ({ ...prev, [field.key as string]: event.target.value }));
                  setErrors(prev => {
                    if (!prev[field.key as string]) return prev;
                    const next = { ...prev };
                    delete next[field.key as string];
                    return next;
                  });
                }}
                disabled={!canWrite}
                placeholder={field.placeholder}
                maxLength={field.maxLength}
                className={`${inputClass} mt-1 ${field.mono ? 'font-mono text-[11px]' : ''}`}
                data-testid={`packaging-default-${field.key as string}`}
              />
              {fieldError(field.key as string)}
            </label>
          ))}
          {NUMERIC_FIELDS.map(field => (
            <label key={field.key as string} className="text-[11px] font-bold text-slate-700">
              {language === 'zh' ? field.zh : field.en}
              <input
                type="number"
                min="0"
                step={field.step}
                value={defaults[field.key as string] ?? ''}
                onChange={event => {
                  setDefaults(prev => ({ ...prev, [field.key as string]: event.target.value }));
                  setErrors(prev => {
                    if (!prev[field.key as string]) return prev;
                    const next = { ...prev };
                    delete next[field.key as string];
                    return next;
                  });
                }}
                disabled={!canWrite}
                className={`${numInputClass} mt-1`}
                data-testid={`packaging-default-${field.key as string}`}
              />
              {fieldError(field.key as string)}
            </label>
          ))}
          <div className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-[11px]">
            <div className="font-bold text-slate-700">{t('Carton CBM (derived)', '箱体积 CBM（自动计算）')}</div>
            <div className="mt-1 font-mono text-sm font-bold" data-testid="packaging-default-cbm">
              {formatCbm(computedCbm ?? product.packaging?.cartonCbm ?? null)}
            </div>
            <div className="text-[10px] text-slate-500">
              {t('Length × width × height ÷ 1,000,000; saved value is computed by the server.', '长 × 宽 × 高 ÷ 1,000,000；保存值由服务端生成列计算。')}
            </div>
          </div>
        </div>
        <div className="mt-3">
          <label className="text-[11px] font-bold text-slate-700">
            {t('Declaration elements (JSON object)', '申报要素（JSON 对象）')}
            <textarea
              value={defaults.declarationElements ?? ''}
              onChange={event => {
                setDefaults(prev => ({ ...prev, declarationElements: event.target.value }));
                setErrors(prev => {
                  if (!prev.declarationElements) return prev;
                  const next = { ...prev };
                  delete next.declarationElements;
                  return next;
                });
              }}
              disabled={!canWrite}
              rows={3}
              placeholder='{"material": "nylon", "use": "travel"}'
              className="fo-input mt-1 min-h-[72px] font-mono text-[11px]"
              data-testid="packaging-default-declarationElements"
            />
          </label>
          {fieldError('declarationElements')}
        </div>
        {formError && (
          <div role="alert" className="mt-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-[11px] text-rose-800">
            {formError}
          </div>
        )}
        {canWrite && (
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void saveDefaults()}
              disabled={busy}
              data-testid="packaging-defaults-save"
              className="fo-btn-primary min-h-[38px] rounded-[10px] px-4 text-xs font-bold disabled:opacity-50"
            >
              {busy ? t('Saving…', '保存中…') : t('Save defaults', '保存默认值')}
            </button>
            <button
              type="button"
              onClick={() => {
                setDefaults(defaultsFromDto(product.packaging));
                setErrors({});
                setFormError('');
              }}
              disabled={busy}
              className="inline-flex min-h-[38px] items-center gap-1 rounded-[10px] border border-slate-300 bg-white px-3 text-xs font-semibold"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              {t('Reset changes', '重置修改')}
            </button>
          </div>
        )}
      </div>

      <div className="mt-4 space-y-2" data-testid="packaging-sku-overrides">
        <div className="text-[11px] font-extrabold text-slate-700">
          {t('SKU overrides', 'SKU 包装/报关覆盖')}
        </div>
        {!product.skus.length && (
          <InlineAlert tone="info">
            {t('Create at least one SKU first; overrides are attached to SKUs.', '请先创建至少一个 SKU；覆盖值按 SKU 维护。')}
          </InlineAlert>
        )}
        {product.skus.map(sku => (
          <SkuOverrideEditor key={sku.id} sku={sku} language={language} t={t} onSaved={onSaved} />
        ))}
      </div>
    </section>
  );
};
