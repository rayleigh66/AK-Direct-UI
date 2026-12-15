import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  Download,
  FileSpreadsheet,
  RefreshCw,
  Sheet,
  Upload,
  X,
} from 'lucide-react';
import { useInternalLanguage } from '../../internalLanguage';
import type {
  ImportSheetName,
  ProductImportMode,
  ProductImportPreview,
  ProductImportRow,
  ProductImportTemplate,
} from '../../typesV1Admin';
import { IMPORT_SHEET_NAMES } from '../../typesV1Admin';
import {
  commitProductImport,
  downloadProductImportTemplateCsv,
  getProductImportTemplate,
  previewProductImport,
} from '../../api/v1Admin';
import { describeUiError, errorRowsFromError } from '../../components/v1/errors';
import {
  ConfirmDialog,
  DiffTable,
  FileDropZone,
  InlineAlert,
  PageHeader,
  PermissionNotice,
  SectionCard,
  StatusBadge,
  type FileRejection,
} from '../../components/v1';
import { formatEnglishDateTime } from '../../../utils/dateDisplay';
import {
  MAX_IMPORT_FILE_BYTES,
  MAX_IMPORT_FILES,
  MAX_IMPORT_ROWS,
  buildImportErrorReport,
  buildPreviewPayload,
  inferSheetFromFilename,
  normaliseSheetName,
  parseCsvTable,
  parsedFilesToSheets,
  tableToRecords,
  validateImportFiles,
  type ParsedImportFile,
} from './productImportParsing';

const MODE_OPTIONS: Array<{
  value: ProductImportMode;
  en: string;
  zh: string;
  descEn: string;
  descZh: string;
}> = [
  {
    value: 'UPSERT',
    en: 'Create + update',
    zh: '新增 + 更新（推荐）',
    descEn: 'Create missing products/SKUs as drafts and update existing rows by product/SKU code.',
    descZh: '按款号/SKU 新建（草稿）或更新已有记录。',
  },
  {
    value: 'CREATE',
    en: 'Create only',
    zh: '仅新增',
    descEn: 'Only create rows that do not exist yet; existing codes are reported as errors.',
    descZh: '仅新建不存在的款号/SKU；已存在的编码将报错。',
  },
  {
    value: 'UPDATE',
    en: 'Update only',
    zh: '仅更新',
    descEn: 'Only update existing rows; unknown codes are reported as errors.',
    descZh: '仅更新已有记录；未知编码将报错。',
  },
];

let keyCounter = 0;
function makeIdempotencyKey(prefix: string): string {
  keyCounter += 1;
  return `${prefix}-${Date.now().toString(36)}-${keyCounter.toString(36)}-${Math.random()
    .toString(36)
    .slice(2, 10)}`;
}

function triggerDownload(content: string, filename: string, mime = 'text/csv;charset=utf-8') {
  if (typeof document === 'undefined' || typeof URL === 'undefined' || !URL.createObjectURL) return;
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function summaryValue(
  summary: ProductImportPreview['summary'] | undefined,
  key: 'create' | 'update' | 'noChange' | 'error' | 'skip' | 'priceChanges'
): number {
  if (!summary) return 0;
  const raw = summary as unknown as Record<string, unknown>;
  const alias: Record<string, string[]> = {
    create: ['create', 'created'],
    update: ['update', 'updated'],
    noChange: ['noChange', 'no_change', 'unchanged'],
    error: ['error', 'errors'],
    skip: ['skip', 'skipped'],
    priceChanges: ['priceChanges', 'price_changes'],
  };
  for (const name of alias[key]) {
    const value = raw[name];
    if (typeof value === 'number') return value;
  }
  return 0;
}

export interface ProductImportViewProps {
  /** catalog.write: upload preview + commit. */
  canWrite?: boolean;
  /** pricing.base.write: non-empty price columns require this on the server. */
  canPriceWrite?: boolean;
  /** catalog.read: template download. */
  canRead?: boolean;
  /** Navigate to a created/updated product (optional). */
  onOpenProduct?: (productId: string) => void;
}

/**
 * P05 product import workbench: versioned template download, explicit
 * create/update mode, CSV/XLSX parsing (client) + server diff preview, error
 * rows, atomic commit with idempotent retry and result/conflict handling.
 */
export const ProductImportView: React.FC<ProductImportViewProps> = ({
  canWrite = true,
  canPriceWrite = true,
  canRead = true,
  onOpenProduct,
}) => {
  const { t, language } = useInternalLanguage();
  const [template, setTemplate] = useState<ProductImportTemplate | null>(null);
  const [templateError, setTemplateError] = useState('');
  const [templateSheet, setTemplateSheet] = useState<ImportSheetName>('Products');
  const [templateBusy, setTemplateBusy] = useState(false);
  const [mode, setMode] = useState<ProductImportMode>('UPSERT');
  const [files, setFiles] = useState<ParsedImportFile[]>([]);
  const [uploadErrors, setUploadErrors] = useState<string[]>([]);
  const [parseBusy, setParseBusy] = useState(false);
  const [error, setError] = useState<{ message: string; technical?: string; code?: string } | null>(null);
  const [preview, setPreview] = useState<ProductImportPreview | null>(null);
  const [previewError, setPreviewError] = useState<{ message: string; needsRefresh: boolean } | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [onlyErrors, setOnlyErrors] = useState(false);
  const [serverErrorRows, setServerErrorRows] = useState<number[]>([]);
  const [commitOpen, setCommitOpen] = useState(false);
  const [commitBusy, setCommitBusy] = useState(false);
  const [commitError, setCommitError] = useState('');
  const [result, setResult] = useState<Awaited<ReturnType<typeof commitProductImport>> | null>(null);
  const keyRef = useRef('');

  useEffect(() => {
    if (!canRead) return;
    getProductImportTemplate()
      .then(data => setTemplate(data))
      .catch(err => setTemplateError(describeUiError(err, language).message));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canRead]);

  const resetPreviewState = () => {
    setPreview(null);
    setPreviewError(null);
    setOnlyErrors(false);
    setServerErrorRows([]);
    setCommitError('');
    setResult(null);
    keyRef.current = '';
  };

  const handleRejected = (items: FileRejection[]) => {
    setUploadErrors(
      items.map(item => {
        const name = item.file?.name || t('file', '文件');
        if (item.reason === 'size') {
          return t(`${name}: larger than the 5 MB limit.`, `${name}：超过 5 MB 上限。`);
        }
        if (item.reason === 'type') {
          return t(`${name}: choose a .csv or .xlsx file.`, `${name}：请选择 .csv 或 .xlsx 文件。`);
        }
        if (item.reason === 'count') {
          return t(
            `${name}: over the limit of ${MAX_IMPORT_FILES} files.`,
            `${name}：超过单次 ${MAX_IMPORT_FILES} 个文件上限。`
          );
        }
        return t(`${name}: the file is empty.`, `${name}：文件为空。`);
      })
    );
  };

  const parseXlsx = async (
    file: File
  ): Promise<{ sheets: Partial<Record<ImportSheetName, Array<Record<string, unknown>>>>; counts: Partial<Record<ImportSheetName, number>> }> => {
    const module = await import('read-excel-file/browser');
    const raw = (await module.default(file)) as Array<{ sheet: string; data: unknown[][] }>;
    const sheets: Partial<Record<ImportSheetName, Array<Record<string, unknown>>>> = {};
    const counts: Partial<Record<ImportSheetName, number>> = {};
    for (const entry of raw) {
      const name = normaliseSheetName(entry.sheet);
      if (!name) continue;
      const { records } = tableToRecords(entry.data ?? []);
      if (records.length) {
        sheets[name] = [...(sheets[name] ?? []), ...records];
        counts[name] = (counts[name] ?? 0) + records.length;
      }
    }
    if (!Object.keys(sheets).length) {
      throw new Error(
        language === 'zh'
          ? '工作簿中没有找到 Products / SKUs / Packaging / Instructions 工作表或数据行。'
          : 'No Products / SKUs / Packaging / Instructions sheet with data rows was found in the workbook.'
      );
    }
    return { sheets, counts };
  };

  const handleFiles = async (incoming: File[]) => {
    setUploadErrors([]);
    setError(null);
    resetPreviewState();
    const { accepted, errors } = validateImportFiles(incoming);
    const allErrors = [...errors];
    if (files.length + accepted.length > MAX_IMPORT_FILES) {
      allErrors.push(
        language === 'zh'
          ? `单次最多导入 ${MAX_IMPORT_FILES} 个文件。`
          : `At most ${MAX_IMPORT_FILES} files can be imported at once.`
      );
    }
    setUploadErrors(allErrors);
    const nextFiles: ParsedImportFile[] = [];
    setParseBusy(true);
    for (const file of accepted) {
      const id = `${file.name}-${file.size}-${file.lastModified}-${Math.random().toString(36).slice(2, 7)}`;
      try {
        if (/\.csv$/i.test(file.name)) {
          const text = await file.text();
          const table = parseCsvTable(text);
          const { records, headers, skippedEmptyRows } = tableToRecords(table);
          const inferred = inferSheetFromFilename(file.name);
          const sheet = inferred ?? 'Products';
          nextFiles.push({
            kind: 'csv',
            id,
            name: file.name,
            size: file.size,
            sheet,
            inferred,
            records,
            headers,
            skippedEmptyRows,
            error: records.length
              ? undefined
              : language === 'zh'
                ? '文件中没有数据行（需要表头 + 至少一行数据）。'
                : 'No data rows found (a header row plus at least one data row is required).',
          });
        } else {
          const parsed = await parseXlsx(file);
          nextFiles.push({
            kind: 'xlsx',
            id,
            name: file.name,
            size: file.size,
            sheets: parsed.sheets,
            sheetRowCounts: parsed.counts,
          });
        }
      } catch (err) {
        nextFiles.push({
          kind: /\.csv$/i.test(file.name) ? 'csv' : 'xlsx',
          id,
          name: file.name,
          size: file.size,
          ...( /\.csv$/i.test(file.name)
            ? {
                sheet: 'Products' as ImportSheetName,
                inferred: inferSheetFromFilename(file.name),
                records: [],
                headers: [],
                skippedEmptyRows: 0,
                error: err instanceof Error ? err.message : 'CSV parsing failed.',
              }
            : {
                sheets: {},
                sheetRowCounts: {},
                error: err instanceof Error ? err.message : 'XLSX parsing failed.',
              }),
        } as ParsedImportFile);
      }
    }
    setParseBusy(false);
    if (nextFiles.length) setFiles(current => [...current, ...nextFiles].slice(0, MAX_IMPORT_FILES));
  };

  const removeFile = (id: string) => {
    setFiles(current => current.filter(file => file.id !== id));
    resetPreviewState();
    setUploadErrors([]);
    setError(null);
  };

  const changeCsvSheet = (id: string, sheet: ImportSheetName) => {
    setFiles(current =>
      current.map(file => (file.id === id && file.kind === 'csv' ? { ...file, sheet } : file))
    );
    resetPreviewState();
  };

  const parsed = useMemo(() => parsedFilesToSheets(files), [files]);
  const validFiles = files.filter(file => !file.error);
  const hasErrorsInFiles = files.some(file => !!file.error);

  const runPreview = async (freshKey: boolean) => {
    if (!canWrite || previewBusy) return;
    setPreviewError(null);
    setError(null);
    setServerErrorRows([]);
    if (freshKey) keyRef.current = '';
    const payload = buildPreviewPayload({
      files,
      mode,
      idempotencyKey: keyRef.current || makeIdempotencyKey('product-import'),
    });
    if (!payload.ok || !payload.payload) {
      setError({
        message:
          payload.error ??
          t('The file could not be prepared for preview.', '无法生成预览，请检查文件。'),
      });
      return;
    }
    keyRef.current = payload.payload.idempotencyKey;
    setPreviewBusy(true);
    try {
      const response = await previewProductImport(payload.payload);
      setPreview(response);
      setOnlyErrors(false);
      setCommitError('');
      const errorRows = (response.rows ?? [])
        .filter(row => row.action === 'ERROR')
        .map(row => row.rowNumber);
      setServerErrorRows(errorRows);
    } catch (err) {
      const ui = describeUiError(err, language);
      setError({ message: ui.message, technical: ui.technical, code: ui.code });
      setPreview(null);
    } finally {
      setPreviewBusy(false);
    }
  };

  const previewRows: ProductImportRow[] = preview?.rows ?? [];
  const summary = preview?.summary;
  const counts = {
    create: summaryValue(summary, 'create'),
    update: summaryValue(summary, 'update'),
    noChange: summaryValue(summary, 'noChange'),
    error: summaryValue(summary, 'error'),
    skip: summaryValue(summary, 'skip'),
    priceChanges: summaryValue(summary, 'priceChanges'),
  };
  const errorRowCount = Math.max(
    counts.error,
    previewRows.filter(row => row.action === 'ERROR').length,
    serverErrorRows.length
  );
  const canCommit =
    !!preview &&
    preview.batch.status === 'PREVIEWED' &&
    errorRowCount === 0 &&
    !hasErrorsInFiles &&
    counts.create + counts.update > 0;

  const downloadErrorReport = () => {
    if (!preview) return;
    const rows = previewRows.filter(row => row.action === 'ERROR' || serverErrorRows.includes(row.rowNumber));
    triggerDownload(
      buildImportErrorReport(rows),
      `aoking-product-import-errors-${preview.batch.id.slice(0, 8)}.csv`
    );
  };

  const downloadTemplateCsv = async () => {
    if (templateBusy) return;
    setTemplateBusy(true);
    setTemplateError('');
    try {
      const text = await downloadProductImportTemplateCsv(templateSheet);
      triggerDownload(text, `aoking-product-import-v1-${templateSheet}.csv`);
    } catch (err) {
      setTemplateError(describeUiError(err, language).message);
    } finally {
      setTemplateBusy(false);
    }
  };

  const openCommit = () => {
    if (!canCommit || !preview) return;
    setCommitError('');
    setCommitOpen(true);
  };

  const commit = async () => {
    if (!preview || commitBusy) return;
    setCommitBusy(true);
    setCommitError('');
    try {
      const committed = await commitProductImport(preview.batch.id);
      setResult(committed);
      setCommitOpen(false);
      setPreviewError(null);
    } catch (err) {
      const ui = describeUiError(err, language);
      const rows = errorRowsFromError(err);
      if (rows.length) {
        setServerErrorRows(rows);
        setOnlyErrors(true);
      }
      if (
        ui.code === 'preview_stale' ||
        ui.code === 'preview_expired' ||
        ui.code === 'publish_condition_violation' ||
        ui.code === 'import_has_errors'
      ) {
        setCommitOpen(false);
        setPreviewError({
          message: ui.message,
          needsRefresh: ui.code !== 'import_has_errors',
        });
      } else {
        setCommitError(ui.message);
      }
    } finally {
      setCommitBusy(false);
    }
  };

  const resetAll = () => {
    setFiles([]);
    setUploadErrors([]);
    setError(null);
    setCommitError('');
    setCommitOpen(false);
    resetPreviewState();
  };

  const step = result ? 5 : preview ? (commitOpen || commitBusy ? 4 : 3) : validFiles.length ? 2 : 1;
  const steps: Array<{ id: number; en: string; zh: string }> = [
    { id: 1, en: 'Template & mode', zh: '模板与模式' },
    { id: 2, en: 'Upload file', zh: '上传文件' },
    { id: 3, en: 'Diff preview', zh: '差异预览' },
    { id: 4, en: 'Confirm import', zh: '确认导入' },
    { id: 5, en: 'Result', zh: '结果' },
  ];

  const resultCreated =
    result && Array.isArray(result.createdProductIds) ? result.createdProductIds : [];
  const resultUpdated =
    result && Array.isArray(result.updatedProductIds) ? result.updatedProductIds : [];

  return (
    <div className="space-y-4" data-testid="product-import-view">
      <PageHeader
        title={t('Product import', '产品导入')}
        eyebrow={t('Catalogue', '商品目录')}
        description={t(
          'Import products, SKUs, packaging/customs and instructions from the versioned CSV/XLSX template. Preview the server-side diff first, then commit the whole batch atomically. Imports never publish, delete, change floor prices or touch reserved stock.',
          '通过版本化 CSV/XLSX 模板导入产品、SKU、包装报关与说明。先在服务端生成差异预览，再整批原子提交。导入不会发布、删除、修改底价或改动预占库存。'
        )}
        meta={
          <>
            <StatusBadge tone="info" label={t('Template v1', '模板 v1')} language={language} />
            <span>
              {t(
                `Up to ${MAX_IMPORT_ROWS} rows · ${MAX_IMPORT_FILES} files · 5 MB/file`,
                `最多 ${MAX_IMPORT_ROWS} 行 · ${MAX_IMPORT_FILES} 个文件 · 单文件 5 MB`
              )}
            </span>
          </>
        }
        testId="product-import-header"
      />

      {!canWrite && (
        <PermissionNotice
          required="catalog.write"
          title={t('Read-only import page', '导入页只读')}
          message={t(
            'Uploading and committing a product import requires catalog.write. You can still download the templates if you have catalog.read.',
            '上传并提交产品导入需要 catalog.write 权限；拥有 catalog.read 时仍可下载模板。'
          )}
          testId="product-import-permission"
        />
      )}
      {canWrite && !canPriceWrite && (
        <InlineAlert tone="warning" testId="product-import-price-warning">
          {t(
            'Your account does not have pricing.base.write. Files containing non-empty price columns will be rejected by the server (zero writes); remove price columns or ask an administrator for the permission.',
            '当前账户没有 pricing.base.write 权限。包含非空价格列的文件将被服务端整体拒绝（零写入）；请移除价格列或联系管理员授权。'
          )}
        </InlineAlert>
      )}

      {error && (
        <div role="alert" data-testid="product-import-error">
          <InlineAlert tone="danger" title={t('Import request failed', '导入请求失败')}>
            {error.message}
            {error.code && (
              <div className="mt-1 font-mono text-[10px] opacity-80">
                {error.code}
                {error.technical && error.technical !== error.message ? ` · ${error.technical}` : ''}
              </div>
            )}
          </InlineAlert>
        </div>
      )}

      <ol
        className="flex flex-wrap items-center gap-1.5 rounded-2xl border border-[var(--line)] bg-white p-2 text-[10px] font-bold"
        aria-label={t('Import steps', '导入步骤')}
        data-testid="product-import-steps"
      >
        {steps.map((item, index) => {
          const state = item.id < step ? 'done' : item.id === step ? 'current' : 'todo';
          return (
            <li key={item.id} className="flex items-center gap-1.5">
              <span
                aria-current={state === 'current' ? 'step' : undefined}
                className={`inline-flex min-h-[30px] items-center gap-1 rounded-lg px-2 ${
                  state === 'current'
                    ? 'bg-[var(--ink)] text-white'
                    : state === 'done'
                      ? 'bg-emerald-50 text-emerald-800'
                      : 'text-[var(--muted)]'
                }`}
              >
                <span className="font-mono">{state === 'done' ? '✓' : item.id}</span>
                {language === 'zh' ? item.zh : item.en}
              </span>
              {index < steps.length - 1 && <span aria-hidden="true" className="text-slate-300">→</span>}
            </li>
          );
        })}
      </ol>

      {/* Step 1: template + mode */}
      <SectionCard
        title={t('1 · Template and import mode', '1 · 模板与导入模式')}
        description={t(
          'Download the template matching the server schema. Blank cells do not overwrite existing values; use __CLEAR__ to explicitly clear a value or reset an SKU override to inherit. Forbidden columns (published, floorPrice*) are rejected per row.',
          '请下载与服务端字段一致的模板。空白单元格不会覆盖已有值；需要显式清空或把 SKU 覆盖恢复为继承时使用 __CLEAR__。published、floorPrice* 等禁止列将按行报错。'
        )}
        testId="product-import-template-card"
      >
        <div className="grid gap-3 lg:grid-cols-2">
          <div className="rounded-xl border border-slate-200 bg-[#fcfcfb] p-3">
            <div className="flex flex-wrap items-center gap-2">
              <FileSpreadsheet className="h-4 w-4 text-[var(--orange-deep)]" aria-hidden="true" />
              <span className="text-xs font-extrabold text-slate-800">
                {t('Template files', '模板文件')}
              </span>
              <span className="rounded-full border border-slate-200 bg-white px-2 py-0.5 font-mono text-[10px] text-slate-600">
                {template?.templateVersion ?? 'v1'}
              </span>
            </div>
            <div className="mt-2 flex flex-wrap items-end gap-2">
              <label className="text-[11px] font-bold text-slate-600">
                {t('Sheet', '工作表')}
                <select
                  value={templateSheet}
                  onChange={event => setTemplateSheet(event.target.value as ImportSheetName)}
                  className="fo-input mt-1 w-44"
                  data-testid="product-import-template-sheet"
                >
                  {IMPORT_SHEET_NAMES.map(name => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                onClick={() => void downloadTemplateCsv()}
                disabled={templateBusy}
                data-testid="product-import-template-csv"
                className="fo-btn inline-flex min-h-[40px] items-center gap-1.5"
              >
                <Download className="h-4 w-4" aria-hidden="true" />
                {templateBusy ? t('Downloading…', '下载中…') : t('Download CSV template', '下载 CSV 模板')}
              </button>
              <a
                href="/templates/product-import-v1.xlsx"
                download
                data-testid="product-import-template-xlsx"
                className="fo-btn inline-flex min-h-[40px] items-center gap-1.5"
              >
                <Download className="h-4 w-4" aria-hidden="true" />
                {t('Download XLSX template', '下载 XLSX 模板')}
              </a>
            </div>
            <p className="mt-2 text-[10px] leading-relaxed text-slate-500">
              {t(
                'CSV templates contain one sheet; upload one CSV per sheet (file name is used to suggest the sheet, and you can change it before preview). The XLSX workbook maps sheets by name: Products, SKUs, Packaging, Instructions.',
                'CSV 模板每次一个工作表；每个 CSV 对应一个工作表（按文件名自动推断，可在预览前手动修改）。XLSX 工作簿按工作表名识别：Products、SKUs、Packaging、Instructions。'
              )}
            </p>
            {templateError && (
              <p role="alert" className="mt-2 text-[11px] font-semibold text-amber-800">
                {templateError}
              </p>
            )}
            {template && (
              <details className="mt-2 text-[11px]" data-testid="product-import-template-guide">
                <summary className="cursor-pointer font-bold text-slate-700">
                  {t('Template columns & notes', '模板列与说明')}
                </summary>
                <div className="mt-2 space-y-2">
                  {Object.entries(template.sheets ?? {}).map(([name, sheet]) => (
                    <div key={name} className="rounded-lg border border-slate-200 bg-white p-2">
                      <div className="text-[11px] font-bold">{name}</div>
                      <div className="mt-0.5 flex flex-wrap gap-1">
                        {(sheet.columns ?? []).map(column => (
                          <code key={column} className="rounded bg-slate-100 px-1 py-0.5 font-mono text-[10px] text-slate-700">
                            {column}
                          </code>
                        ))}
                      </div>
                      {Array.isArray(sheet.notes) && sheet.notes.length > 0 && (
                        <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[10px] text-slate-600">
                          {sheet.notes.map((note, index) => (
                            <li key={index}>{String(note)}</li>
                          ))}
                        </ul>
                      )}
                      {sheet.notes && !Array.isArray(sheet.notes) && typeof sheet.notes === 'object' && (
                        <dl className="mt-1 grid gap-1 text-[10px] text-slate-600 sm:grid-cols-2">
                          {Object.entries(sheet.notes).map(([key, value]) => (
                            <div key={key}>
                              <dt className="inline font-mono font-bold">{key}</dt>{' '}
                              <dd className="inline">{String(value)}</dd>
                            </div>
                          ))}
                        </dl>
                      )}
                    </div>
                  ))}
                </div>
              </details>
            )}
          </div>

          <fieldset className="rounded-xl border border-slate-200 bg-[#fcfcfb] p-3">
            <legend className="px-1 text-xs font-extrabold text-slate-800">
              {t('Import mode', '导入模式')}
            </legend>
            <div className="mt-1 space-y-1.5" role="radiogroup" aria-label={t('Import mode', '导入模式')}>
              {MODE_OPTIONS.map(option => (
                <label
                  key={option.value}
                  className={`flex cursor-pointer items-start gap-2 rounded-xl border p-2.5 text-[11px] ${
                    mode === option.value
                      ? 'border-[var(--orange-strong)] bg-[var(--orange-pale)]'
                      : 'border-slate-200 bg-white'
                  }`}
                >
                  <input
                    type="radio"
                    name="product-import-mode"
                    value={option.value}
                    checked={mode === option.value}
                    onChange={() => {
                      setMode(option.value);
                      resetPreviewState();
                    }}
                    className="mt-0.5"
                    data-testid={`product-import-mode-${option.value}`}
                  />
                  <span>
                    <span className="block font-bold text-slate-800">
                      {language === 'zh' ? option.zh : option.en}
                    </span>
                    <span className="block text-[10px] text-slate-500">
                      {language === 'zh' ? option.descZh : option.descEn}
                    </span>
                  </span>
                </label>
              ))}
            </div>
            <ul className="mt-2 list-disc space-y-1 pl-4 text-[10px] leading-relaxed text-slate-600">
              <li>
                {t(
                  'New products are always drafts. Published products keep their published state only when the full post-update catalogue still meets the publish conditions; otherwise the whole batch is rejected.',
                  '新导入的产品始终为草稿。已发布产品仅在更新后仍满足发布条件时保持发布；否则整批拒绝。'
                )}
              </li>
              <li>
                {t(
                  'Price columns require pricing.base.write; publish state, floor prices and reserved stock can never be changed through import.',
                  '价格列需要 pricing.base.write；不可通过导入修改发布状态、底价或预占库存。'
                )}
              </li>
              <li>
                {t(
                  'Preview is stored server-side and expires after 30 minutes. If data or permissions change after preview, commit is rejected with zero writes.',
                  '预览保存在服务端，30 分钟后过期。若预览后数据或权限发生变化，提交将被拒绝且零写入。'
                )}
              </li>
            </ul>
          </fieldset>
        </div>
      </SectionCard>

      {/* Step 2: upload */}
      <SectionCard
        title={t('2 · Upload CSV / XLSX', '2 · 上传 CSV / XLSX')}
        description={t(
          'The server parses and validates every row; anything it flags appears in the diff preview. No business data is written by preview.',
          '服务端会逐行解析与校验，所有问题都会出现在差异预览中。预览不会写入任何业务数据。'
        )}
        testId="product-import-upload-card"
      >
        {canWrite && (
          <FileDropZone
            label={parseBusy ? t('Parsing…', '解析中…') : t('Choose CSV/XLSX', '选择 CSV/XLSX 文件')}
            dropLabel={t('Drag files here', '拖拽文件到此处')}
            accept=".csv,.xlsx"
            multiple
            maxSizeBytes={MAX_IMPORT_FILE_BYTES}
            maxCount={MAX_IMPORT_FILES}
            helperText={t(
              'CSV (one sheet per file, inferred from file name) or XLSX with Products/SKUs/Packaging/Instructions sheets. Up to 5 files, 5 MB each, 2000 data rows total. Formulas are never executed; macro-enabled files are not accepted.',
              'CSV（每文件一个工作表，按文件名推断）或 XLSX（含 Products/SKUs/Packaging/Instructions 工作表）。最多 5 个文件、单文件 5 MB、合计 2000 行数据。不会执行公式；不接受启用宏的文件。'
            )}
            busy={parseBusy}
            disabled={!canWrite}
            onFiles={fileList => void handleFiles(fileList)}
            onRejected={handleRejected}
            testId="product-import-dropzone"
            inputTestId="product-import-file"
          />
        )}
        {uploadErrors.length > 0 && (
          <div role="alert" className="mt-2" data-testid="product-import-upload-errors">
            <InlineAlert tone="danger" title={t('Some files were rejected', '部分文件被拒绝')}>
              <ul className="list-disc space-y-0.5 pl-4">
                {uploadErrors.map((message, index) => (
                  <li key={index}>{message}</li>
                ))}
              </ul>
            </InlineAlert>
          </div>
        )}

        {files.length > 0 && (
          <ul className="mt-3 space-y-2" data-testid="product-import-file-list">
            {files.map(file => (
              <li
                key={file.id}
                className={`rounded-xl border p-3 text-[11px] ${
                  file.error ? 'border-rose-200 bg-rose-50/60' : 'border-slate-200 bg-white'
                }`}
                data-testid="product-import-file"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <Sheet className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
                  <span className="font-mono font-bold">{file.name}</span>
                  <span className="text-[10px] text-slate-500">{(file.size / 1024).toFixed(0)} KB</span>
                  <span className="rounded-full border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[9px] font-bold text-slate-600">
                    {file.kind.toUpperCase()}
                  </span>
                  {file.kind === 'csv' && !file.error && (
                    <label className="ml-auto flex items-center gap-1.5 text-[10px] font-bold text-slate-600">
                      {t('Sheet', '工作表')}
                      <select
                        value={file.sheet}
                        onChange={event => changeCsvSheet(file.id, event.target.value as ImportSheetName)}
                        className="h-8 rounded-lg border border-slate-300 bg-white px-1.5 text-[10px]"
                        data-testid={`product-import-csv-sheet-${file.name}`}
                      >
                        {IMPORT_SHEET_NAMES.map(name => (
                          <option key={name} value={name}>
                            {name}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  <button
                    type="button"
                    onClick={() => removeFile(file.id)}
                    aria-label={t(`Remove ${file.name}`, `移除 ${file.name}`)}
                    className={`grid h-8 w-8 place-items-center rounded-lg border border-slate-300 bg-white ${file.kind === 'csv' && !file.error ? '' : 'ml-auto'}`}
                    data-testid={`product-import-remove-${file.name}`}
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
                <div className="mt-1.5 text-[10px] text-slate-600">
                  {file.error ? (
                    <span className="font-semibold text-rose-800">{file.error}</span>
                  ) : file.kind === 'csv' ? (
                    <>
                      {t(
                        `${file.records.length} data row(s) → ${file.sheet}`,
                        `${file.records.length} 行数据 → ${file.sheet}`
                      )}
                      {file.inferred === null && (
                        <span className="ml-1 text-amber-800">
                          {t('(sheet not inferred from file name; please confirm)', '（文件名未能推断工作表，请确认）')}
                        </span>
                      )}
                      {file.skippedEmptyRows > 0 && (
                        <span className="ml-1 text-slate-500">
                          {t(`${file.skippedEmptyRows} empty row(s) ignored`, `已忽略 ${file.skippedEmptyRows} 个空行`)}
                        </span>
                      )}
                    </>
                  ) : (
                    <>
                      {IMPORT_SHEET_NAMES.filter(name => file.sheetRowCounts[name]).map(name => (
                        <span key={name} className="mr-2 inline-block">
                          {name}: {file.sheetRowCounts[name]} {t('row(s)', '行')}
                        </span>
                      ))}
                    </>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}

        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void runPreview(true)}
            disabled={!canWrite || previewBusy || parseBusy || !validFiles.length || hasErrorsInFiles}
            data-testid="product-import-preview"
            className="fo-btn-primary inline-flex min-h-[42px] items-center gap-1.5 rounded-[10px] px-4 text-xs font-bold disabled:opacity-50"
          >
            {previewBusy ? (
              <RefreshCw className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <Upload className="h-4 w-4" aria-hidden="true" />
            )}
            {previewBusy
              ? t('Building preview…', '正在生成预览…')
              : t('Upload & build server preview', '上传并生成服务端预览')}
          </button>
          {validFiles.length > 0 && (
            <span className="text-[11px] text-slate-500">
              {t(
                `${parsed.totalRows} data row(s) ready: ${IMPORT_SHEET_NAMES.filter(name => parsed.rowCounts[name])
                  .map(name => `${name} ${parsed.rowCounts[name]}`)
                  .join(' · ')}`,
                `共 ${parsed.totalRows} 行待预览：${IMPORT_SHEET_NAMES.filter(name => parsed.rowCounts[name])
                  .map(name => `${name} ${parsed.rowCounts[name]}`)
                  .join(' · ')}`
              )}
            </span>
          )}
          {files.length > 0 && (
            <button
              type="button"
              onClick={resetAll}
              className="min-h-[40px] rounded-[10px] border border-slate-300 bg-white px-3 text-xs font-semibold"
            >
              {t('Clear all', '清空全部')}
            </button>
          )}
        </div>
        {!canWrite && (
          <p className="mt-2 text-[11px] text-slate-500">
            {t('Upload/preview requires catalog.write.', '上传与预览需要 catalog.write 权限。')}
          </p>
        )}
      </SectionCard>

      {/* Step 3: preview */}
      {preview && !result && (
        <SectionCard
          title={t('3 · Server diff preview', '3 · 服务端差异预览')}
          description={t(
            'Review every row before committing. Rows marked Error block the batch: fix the source file and upload again. Nothing has been written yet.',
            '提交前请核对每一行。标记为“错误”的行会阻止整批提交：请修正源文件后重新上传。当前尚未写入任何数据。'
          )}
          actions={
            <>
              <StatusBadge kind="importBatch" value={preview.batch.status} language={language} />
              <span className="font-mono text-[10px] text-slate-500">
                #{preview.batch.id.slice(0, 8)}
              </span>
            </>
          }
          testId="product-import-preview-card"
        >
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6" data-testid="product-import-summary">
            {(
              [
                ['create', t('Create', '新增'), 'emerald'],
                ['update', t('Update', '更新'), 'sky'],
                ['noChange', t('Unchanged', '无变化'), 'slate'],
                ['skip', t('Skip', '跳过'), 'slate'],
                ['error', t('Error', '错误'), 'rose'],
                ['priceChanges', t('Price changes', '价格变更'), 'orange'],
              ] as Array<[keyof typeof counts, string, string]>
            ).map(([key, label, tone]) => (
              <div
                key={key}
                data-testid={`import-summary-${key}`}
                className={`rounded-xl border px-3 py-2 ${
                  tone === 'emerald'
                    ? 'border-emerald-200 bg-emerald-50'
                    : tone === 'sky'
                      ? 'border-sky-200 bg-sky-50'
                      : tone === 'rose'
                        ? 'border-rose-200 bg-rose-50'
                        : tone === 'orange'
                          ? 'border-orange-200 bg-orange-50'
                          : 'border-slate-200 bg-slate-50'
                }`}
              >
                <div className="text-[10px] font-bold text-slate-600">{label}</div>
                <div className="mt-0.5 text-lg font-extrabold text-slate-900">{counts[key]}</div>
              </div>
            ))}
          </div>

          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-slate-500">
            <span>
              {t('Source', '来源')}: {preview.batch.sourceName ?? '—'} ({preview.batch.sourceFormat})
            </span>
            <span>
              {t('Rows', '行数')}: {preview.batch.rowCount}
            </span>
            <span>
              {t('Preview expires', '预览过期')}:{' '}
              {preview.batch.previewExpiresAt ? formatEnglishDateTime(preview.batch.previewExpiresAt) : '—'}
            </span>
            {preview.batch.committedAt && (
              <span>
                {t('Committed', '已提交')}: {formatEnglishDateTime(preview.batch.committedAt)}
              </span>
            )}
          </div>

          {previewError && (
            <div role="alert" className="mt-3" data-testid="product-import-preview-error">
              <InlineAlert
                tone="danger"
                title={t('Commit was rejected — zero writes', '提交被拒绝 — 零写入')}
                action={
                  previewError.needsRefresh ? (
                    <button
                      type="button"
                      onClick={() => void runPreview(true)}
                      disabled={previewBusy}
                      data-testid="product-import-refresh-preview"
                      className="min-h-[34px] rounded-lg border border-rose-300 bg-white px-2.5 text-[11px] font-bold text-rose-900"
                    >
                      {t('Rebuild preview', '重新生成预览')}
                    </button>
                  ) : undefined
                }
              >
                {previewError.message}
              </InlineAlert>
            </div>
          )}

          {errorRowCount > 0 ? (
            <div className="mt-3">
              <InlineAlert
                tone="warning"
                title={t(
                  `${errorRowCount} error row(s) block this batch`,
                  `${errorRowCount} 行错误将阻止整批提交`
                )}
              >
                {t(
                  'Fix the listed rows in the source file and upload it again. The batch cannot be committed while errors remain; no partial import is performed.',
                  '请修正源文件中的错误行后重新上传。存在错误行时不可提交；系统不会执行部分导入。'
                )}
              </InlineAlert>
            </div>
          ) : (
            <div className="mt-3">
              <InlineAlert tone="success" testId="product-import-ready">
                {t(
                  'No error rows. Review the differences, then confirm the atomic commit.',
                  '没有错误行。请核对差异后确认整批原子提交。'
                )}
              </InlineAlert>
            </div>
          )}

          <div className="mt-3 flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1.5 text-[11px] font-bold text-slate-700">
              <input
                type="checkbox"
                checked={onlyErrors}
                onChange={event => setOnlyErrors(event.target.checked)}
                data-testid="product-import-only-errors"
              />
              {t('Show only error rows', '仅看错误行')}
            </label>
            <button
              type="button"
              onClick={downloadErrorReport}
              disabled={errorRowCount === 0}
              data-testid="product-import-error-report"
              className="fo-btn inline-flex min-h-[36px] items-center gap-1.5 disabled:opacity-50"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              {t('Download error report', '下载错误报告')}
            </button>
            <button
              type="button"
              onClick={() => void runPreview(true)}
              disabled={previewBusy}
              data-testid="product-import-repreview"
              className="fo-btn inline-flex min-h-[36px] items-center gap-1.5 disabled:opacity-50"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              {t('Re-run preview', '重新生成预览')}
            </button>
            <button
              type="button"
              onClick={openCommit}
              disabled={!canCommit || commitBusy}
              data-testid="product-import-commit"
              title={
                !canCommit
                  ? errorRowCount > 0
                    ? t('Fix error rows before committing.', '请先修正错误行再提交。')
                    : counts.create + counts.update === 0
                      ? t('There is nothing to apply in this preview.', '本次预览没有可应用的新增/更新。')
                      : t('Commit is not available for this batch.', '当前批次不可提交。')
                  : undefined
              }
              className="fo-btn-primary ml-auto inline-flex min-h-[40px] items-center gap-1.5 rounded-[10px] px-4 text-xs font-bold disabled:opacity-50"
            >
              <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
              {t('Confirm import…', '确认导入…')}
            </button>
          </div>
          {!canCommit && (
            <p className="mt-1.5 text-[10px] text-slate-500" data-testid="product-import-commit-hint">
              {errorRowCount > 0
                ? t(
                    'Commit is disabled while error rows exist. Fix the source file and rebuild the preview.',
                    '存在错误行时不可提交；请修正源文件并重新生成预览。'
                  )
                : counts.create + counts.update === 0
                  ? t(
                      'No rows would change (all unchanged or skipped). Adjust the file if you expected updates.',
                      '没有需要应用的变更（全部无变化或跳过）。如需更新请调整文件。'
                    )
                  : t('Commit is not available for this batch.', '当前批次不可提交。')}
            </p>
          )}

          <div className="mt-3">
            <DiffTable
              rows={previewRows}
              language={language}
              onlyErrors={onlyErrors}
              errorRows={serverErrorRows}
              testId="product-import-diff"
            />
          </div>
        </SectionCard>
      )}

      {/* Step 5: result */}
      {result && (
        <SectionCard
          title={t('5 · Import result', '5 · 导入结果')}
          testId="product-import-result"
          tone={result.alreadyCommitted ? 'default' : 'default'}
        >
          <div data-testid="product-import-result-banner">
            <InlineAlert
              tone="success"
              title={
                result.alreadyCommitted
                  ? t('Already committed — idempotent replay', '该批次此前已提交 — 幂等重放')
                  : t('Import committed atomically', '导入已原子提交')
              }
            >
              <div className="space-y-1">
                <div>
                  {result.alreadyCommitted
                    ? t(
                        'The same batch was committed earlier; no additional changes were applied.',
                        '同一批次此前已提交；本次未重复生效。'
                      )
                    : t(
                        'The whole batch was applied in one transaction. Any failure would have written nothing.',
                        '整批已在同一事务中应用；任一行失败都会零写入。'
                      )}
                </div>
                <div>
                  {t('Committed at', '提交时间')}:{' '}
                  {result.committedAt ? formatEnglishDateTime(result.committedAt) : '—'} ·{' '}
                  {t('Batch', '批次')} <code className="font-mono">{result.batchId?.slice(0, 8)}</code>
                </div>
                {result.summary && (
                  <div>
                    {t('Applied', '应用')}: {t('create', '新增')} {summaryValue(result.summary, 'create')} ·{' '}
                    {t('update', '更新')} {summaryValue(result.summary, 'update')} ·{' '}
                    {t('unchanged', '无变化')} {summaryValue(result.summary, 'noChange')} ·{' '}
                    {t('skipped', '跳过')} {summaryValue(result.summary, 'skip')}
                  </div>
                )}
                <div className="text-[10px] text-emerald-900/80">
                  {t(
                    'New products are drafts. Published products keep their published state only where the post-update publish conditions still hold.',
                    '新导入产品为草稿；已发布产品仅在更新后仍满足发布条件时保持发布。'
                  )}
                </div>
              </div>
            </InlineAlert>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            {onOpenProduct && (resultCreated[0] || resultUpdated[0]) && (
              <button
                type="button"
                onClick={() => onOpenProduct(resultCreated[0] ?? resultUpdated[0])}
                data-testid="product-import-open-product"
                className="fo-btn-primary min-h-[40px] rounded-[10px] px-4 text-xs font-bold"
              >
                {t('Open imported product', '查看导入的产品')}
              </button>
            )}
            <button
              type="button"
              onClick={resetAll}
              data-testid="product-import-again"
              className="min-h-[40px] rounded-[10px] border border-slate-300 bg-white px-4 text-xs font-bold"
            >
              {t('Import another file', '再导入一个文件')}
            </button>
          </div>
        </SectionCard>
      )}

      <ConfirmDialog
        open={commitOpen}
        title={t('Confirm atomic product import', '确认原子导入产品')}
        description={t(
          'The whole batch is committed in one transaction. If any row fails, nothing is written. Repeating the same batch does not apply changes twice.',
          '整批将在同一事务中提交；任一行失败都不会写入。重复提交同一批次不会重复生效。'
        )}
        confirmLabel={
          commitBusy
            ? t('Committing…', '提交中…')
            : t(
                `Confirm import ${counts.create + counts.update} changing row(s)`,
                `确认导入 ${counts.create + counts.update} 行变更`
              )
        }
        cancelLabel={t('Review again', '返回核对')}
        busy={commitBusy}
        error={commitError}
        onCancel={() => {
          if (commitBusy) return;
          setCommitOpen(false);
          setCommitError('');
        }}
        onConfirm={() => void commit()}
        testId="product-import-commit-dialog"
        initialFocus="cancel"
      >
        {preview && (
          <div className="space-y-2 text-[11px] text-slate-700">
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
              <div>
                {t('Batch', '批次')}: <code className="font-mono">{preview.batch.id.slice(0, 8)}</code> ·{' '}
                {t('Template', '模板')} {preview.batch.templateVersion} · {preview.batch.sourceFormat}
              </div>
              <div className="mt-1">
                {t('Create', '新增')} <strong>{counts.create}</strong> · {t('Update', '更新')}{' '}
                <strong>{counts.update}</strong> · {t('Unchanged', '无变化')} <strong>{counts.noChange}</strong> ·{' '}
                {t('Skip', '跳过')} <strong>{counts.skip}</strong>
                {counts.priceChanges > 0 && (
                  <>
                    {' '}
                    · {t('Price changes', '价格变更')} <strong>{counts.priceChanges}</strong>
                  </>
                )}
              </div>
            </div>
            <ul className="list-disc space-y-1 pl-4 text-[10px] leading-relaxed text-slate-600">
              <li>
                {t(
                  'New products/SKUs are created as drafts; no publish permission is granted or used by import.',
                  '新增的产品/SKU 以草稿创建；导入不会授予或使用发布权限。'
                )}
              </li>
              <li>
                {t(
                  'Published products stay published only if their full post-update data still satisfies publish conditions (main image + an image for every active SKU); otherwise the whole batch is rejected.',
                  '已发布产品仅在更新后全量满足发布条件（主图 + 每个启用 SKU 有图）时保持发布；否则整批拒绝。'
                )}
              </li>
              <li>
                {t(
                  'Cannot publish, delete, change floor prices, or alter locked/reserved stock through import.',
                  '不可通过导入发布、删除、修改底价或改动锁定/预占库存。'
                )}
              </li>
            </ul>
          </div>
        )}
      </ConfirmDialog>
    </div>
  );
};
