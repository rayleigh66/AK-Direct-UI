import React, { useMemo } from 'react';
import type { ProductImportRow } from '../../typesV1Admin';
import { DataTable, type DataTableColumn } from './DataTable';
import { StatusBadge } from './StatusBadge';

type Lang = 'en' | 'zh';

const tr = (lang: Lang, en: string, zh: string) => (lang === 'zh' ? zh : en);

const IMPORT_ERROR_LABELS: Record<string, { en: string; zh: string }> = {
  missing_required_field: { en: 'Required field is missing', zh: '必填字段缺失' },
  duplicate_product_code: { en: 'Duplicate product code', zh: '款号重复' },
  duplicate_sku_code: { en: 'Duplicate SKU code', zh: 'SKU 编码重复' },
  unknown_brand: { en: 'Unknown brand', zh: '未知品牌' },
  unknown_series: { en: 'Unknown series', zh: '未知系列' },
  unknown_tag: { en: 'Unknown tag', zh: '未知标签' },
  unknown_sku: { en: 'Unknown SKU', zh: '未知 SKU' },
  unknown_product: { en: 'Unknown product', zh: '未知产品' },
  sku_product_mismatch: { en: 'SKU does not belong to the product', zh: 'SKU 不属于该产品' },
  invalid_number: { en: 'Invalid number', zh: '数值格式不合法' },
  invalid_enum: { en: 'Invalid value', zh: '枚举值不合法' },
  invalid_clear: { en: 'Invalid clear protocol', zh: '清空协议不合法' },
  formula_injection: { en: 'Formula-like text was rejected', zh: '疑似公式文本被拒绝' },
  forbidden_column: { en: 'Column not allowed in import', zh: '导入不允许的列' },
  price_permission_required: { en: 'Price permission is required', zh: '需要价格修改权限' },
  publish_condition_violation: { en: 'Publish conditions would fail', zh: '导入后发布条件不满足' },
  invalid_declaration_elements: { en: 'Invalid declaration elements JSON', zh: '申报要素 JSON 不合法' },
  unsupported_sheet: { en: 'Unsupported sheet', zh: '不支持的工作表' },
  empty_sheet: { en: 'Empty sheet', zh: '空工作表' },
};

export function importErrorLabel(
  code: string | null | undefined,
  fallback: string | null | undefined,
  language: Lang
): string {
  if (code && IMPORT_ERROR_LABELS[code]) {
    return language === 'zh' ? IMPORT_ERROR_LABELS[code].zh : IMPORT_ERROR_LABELS[code].en;
  }
  return fallback || code || tr(language, 'Row error', '行错误');
}

interface DiffEntry {
  field: string;
  before: unknown;
  after: unknown;
}

function normaliseDiff(row: ProductImportRow): DiffEntry[] {
  const raw = row.diff as unknown;
  const entries: DiffEntry[] = [];
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const [field, value] of Object.entries(raw as Record<string, unknown>)) {
      if (value && typeof value === 'object' && ('before' in (value as object) || 'after' in (value as object))) {
        const pair = value as { before?: unknown; after?: unknown };
        entries.push({ field, before: pair.before, after: pair.after });
      } else {
        entries.push({ field, before: row.beforeData?.[field], after: value });
      }
    }
    return entries;
  }
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (item && typeof item === 'object') {
        const cast = item as { field?: string; before?: unknown; after?: unknown };
        if (cast.field) entries.push({ field: cast.field, before: cast.before, after: cast.after });
      }
    }
    return entries;
  }
  // Fallback: shallow diff between beforeData and normalizedData.
  const before = row.beforeData ?? {};
  const after = row.normalizedData ?? {};
  for (const field of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const b = before[field];
    const a = after[field];
    if (JSON.stringify(b) !== JSON.stringify(a)) entries.push({ field, before: b, after: a });
  }
  return entries;
}

function displayValue(value: unknown): string {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export interface DiffTableProps {
  rows: ProductImportRow[];
  language: Lang;
  onlyErrors?: boolean;
  errorRows?: number[];
  testId?: string;
}

/**
 * Preview difference table for P05 product import: row number, sheet, target,
 * action, field-level before → after changes and error details. Mobile renders
 * as cards (via DataTable) so long values never force horizontal page scroll.
 */
export const DiffTable: React.FC<DiffTableProps> = ({
  rows,
  language,
  onlyErrors = false,
  errorRows = [],
  testId = 'import-diff',
}) => {
  const visible = useMemo(
    () =>
      onlyErrors
        ? rows.filter(row => row.action === 'ERROR' || errorRows.includes(row.rowNumber))
        : rows,
    [errorRows, onlyErrors, rows]
  );

  const columns: DataTableColumn<ProductImportRow>[] = [
    {
      key: 'row',
      header: tr(language, 'Row', '行'),
      width: '56px',
      render: row => <span className="font-mono text-[11px] text-[var(--muted)]">{row.rowNumber}</span>,
    },
    {
      key: 'sheet',
      header: tr(language, 'Sheet', '工作表'),
      hideOnMobile: true,
      render: row => <span className="text-[11px]">{row.sheetName}</span>,
    },
    {
      key: 'target',
      header: tr(language, 'Product / SKU', '款号 / SKU'),
      render: row => (
        <div className="min-w-0 space-y-0.5">
          {row.productCode && <div className="font-mono text-[11px] font-bold">{row.productCode}</div>}
          {row.skuCode && <div className="font-mono text-[10px] text-[var(--muted)]">{row.skuCode}</div>}
          {!row.productCode && !row.skuCode && (
            <span className="text-[11px] text-[var(--muted)]">
              {tr(language, 'Instruction row (not persisted)', '说明行（不落库）')}
            </span>
          )}
        </div>
      ),
    },
    {
      key: 'action',
      header: tr(language, 'Action', '变化'),
      render: row => (
        <div className="flex flex-col items-start gap-1">
          <StatusBadge kind="import" value={row.action} language={language} />
          {row.priceChange && (
            <span className="rounded-full border border-orange-200 bg-orange-50 px-1.5 py-0.5 text-[9px] font-bold text-orange-900">
              {tr(language, 'Price change', '价格变更')}
            </span>
          )}
        </div>
      ),
    },
    {
      key: 'changes',
      header: tr(language, 'Before → after', '旧值 → 新值'),
      render: row => {
        if (row.action === 'ERROR') {
          return (
            <div className="min-w-0 space-y-1" data-testid={`import-row-error-${row.rowNumber}`}>
              <div className="text-[11px] font-bold text-rose-800">
                {importErrorLabel(row.errorCode, row.errorMessage, language)}
              </div>
              {row.errorMessage && row.errorCode && (
                <div className="break-words font-mono text-[10px] text-rose-700/80">{row.errorMessage}</div>
              )}
              {row.rawData && Object.keys(row.rawData).length > 0 && (
                <details className="text-[10px] text-[var(--muted)]">
                  <summary className="cursor-pointer">{tr(language, 'Raw row', '原始行数据')}</summary>
                  <code className="mt-1 block break-all font-mono">{JSON.stringify(row.rawData)}</code>
                </details>
              )}
            </div>
          );
        }
        const entries = normaliseDiff(row);
        if (!entries.length) {
          return (
            <span className="text-[11px] text-[var(--muted)]">
              {row.action === 'NO_CHANGE'
                ? tr(language, 'No changes', '无变化')
                : row.action === 'SKIP'
                  ? tr(language, 'Skipped by design', '按设计跳过')
                  : tr(language, 'New row', '新增行')}
            </span>
          );
        }
        return (
          <ul className="min-w-0 space-y-1">
            {entries.map(entry => (
              <li key={entry.field} className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 text-[11px]">
                <span className="font-mono text-[10px] font-bold text-[var(--ink-soft)]">{entry.field}</span>
                <span className="break-all rounded bg-rose-50 px-1 text-rose-900">{displayValue(entry.before)}</span>
                <span aria-hidden="true" className="text-[var(--muted)]">→</span>
                <span className="break-all rounded bg-emerald-50 px-1 text-emerald-900">{displayValue(entry.after)}</span>
              </li>
            ))}
          </ul>
        );
      },
    },
  ];

  return (
    <DataTable
      columns={columns}
      rows={visible}
      rowKey={row => String(row.rowNumber)}
      caption={tr(language, 'Product import preview differences', '产品导入预览差异')}
      rowTestId={row => `import-preview-row-${row.rowNumber}`}
      rowClassName={row =>
        row.action === 'ERROR' || errorRows.includes(row.rowNumber) ? 'bg-rose-50/60' : ''
      }
      mobile="cards"
      renderMobileCard={row => (
        <div
          className={`rounded-xl border p-3 text-xs ${
            row.action === 'ERROR' ? 'border-rose-200 bg-rose-50/60' : 'border-[var(--line)] bg-white'
          }`}
        >
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-[10px] text-[var(--muted)]">#{row.rowNumber}</span>
            <span className="font-mono text-[11px] font-bold">{row.productCode ?? '—'}</span>
            {row.skuCode && <span className="font-mono text-[10px] text-[var(--muted)]">{row.skuCode}</span>}
            <span className="ml-auto">
              <StatusBadge kind="import" value={row.action} language={language} />
            </span>
          </div>
          <div className="mt-2">
            {row.action === 'ERROR' ? (
              <div className="space-y-1">
                <div className="text-[11px] font-bold text-rose-800">
                  {importErrorLabel(row.errorCode, row.errorMessage, language)}
                </div>
                {row.errorMessage && row.errorCode && (
                  <div className="break-words font-mono text-[10px] text-rose-700/80">{row.errorMessage}</div>
                )}
              </div>
            ) : (
              <ul className="space-y-1">
                {normaliseDiff(row).map(entry => (
                  <li key={entry.field} className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 text-[11px]">
                    <span className="font-mono text-[10px] font-bold text-[var(--ink-soft)]">{entry.field}</span>
                    <span className="break-all rounded bg-rose-50 px-1 text-rose-900">{displayValue(entry.before)}</span>
                    <span aria-hidden="true" className="text-[var(--muted)]">→</span>
                    <span className="break-all rounded bg-emerald-50 px-1 text-emerald-900">{displayValue(entry.after)}</span>
                  </li>
                ))}
                {!normaliseDiff(row).length && (
                  <span className="text-[11px] text-[var(--muted)]">
                    {row.action === 'NO_CHANGE'
                      ? tr(language, 'No changes', '无变化')
                      : row.action === 'SKIP'
                        ? tr(language, 'Skipped by design', '按设计跳过')
                        : tr(language, 'New row', '新增行')}
                  </span>
                )}
              </ul>
            )}
          </div>
        </div>
      )}
      testId={testId}
    />
  );
};
