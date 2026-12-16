/**
 * P05 product-import client parsing helpers.
 *
 * The server re-parses/validates everything; this module only turns the
 * operator's CSV/XLSX file(s) into the `sheets` object accepted by
 * `POST /api/admin/catalog/product-imports/preview`. It never evaluates
 * formulas or macros: CSV cells are treated as plain text and XLSX is read as
 * data (the server rejects formula-like text rows and forbidden columns).
 */
import type { ImportSheetName, ProductImportMode } from '../../typesV1Admin';
import { IMPORT_SHEET_NAMES } from '../../typesV1Admin';

export const MAX_IMPORT_FILES = 5;
export const MAX_IMPORT_FILE_BYTES = 5 * 1024 * 1024;
export const MAX_IMPORT_ROWS = 2000;

/** RFC 4180-style CSV parser (quoted cells, escaped quotes, CRLF/LF, BOM). */
export function parseCsvTable(input: string): string[][] {
  const text = input.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  let index = 0;
  const pushCell = () => {
    row.push(cell);
    cell = '';
  };
  const pushRow = () => {
    pushCell();
    rows.push(row);
    row = [];
  };
  while (index < text.length) {
    const char = text[index];
    if (inQuotes) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          cell += '"';
          index += 2;
          continue;
        }
        inQuotes = false;
        index += 1;
        continue;
      }
      cell += char;
      index += 1;
      continue;
    }
    if (char === '"' && cell === '') {
      inQuotes = true;
      index += 1;
      continue;
    }
    if (char === ',') {
      pushCell();
      index += 1;
      continue;
    }
    if (char === '\r') {
      if (text[index + 1] === '\n') index += 2;
      else index += 1;
      pushRow();
      continue;
    }
    if (char === '\n') {
      pushRow();
      index += 1;
      continue;
    }
    cell += char;
    index += 1;
  }
  // Flush the last row unless the file ended with a newline (empty trailing row).
  if (cell !== '' || row.length > 0) {
    pushRow();
  } else if (text.endsWith('\n') || text.endsWith('\r')) {
    // trailing newline: last row was already pushed on newline handling
  }
  // Drop purely empty trailing rows produced by blank lines.
  while (rows.length && rows[rows.length - 1].every(value => value.trim() === '')) {
    rows.pop();
  }
  return rows;
}

function normaliseCell(value: unknown): unknown {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

/** Convert a header + data table into records. Purely empty rows are skipped. */
export function tableToRecords(table: unknown[][]): {
  records: Array<Record<string, unknown>>;
  headers: string[];
  skippedEmptyRows: number;
} {
  const cleaned = table.filter(row => Array.isArray(row) && row.some(cell => String(cell ?? '').trim() !== ''));
  if (!cleaned.length) return { records: [], headers: [], skippedEmptyRows: 0 };
  const headerRow = cleaned[0];
  const headers = headerRow.map(cell => String(cell ?? '').trim());
  const records: Array<Record<string, unknown>> = [];
  let skippedEmptyRows = 0;
  for (const raw of cleaned.slice(1)) {
    const record: Record<string, unknown> = {};
    let hasValue = false;
    headers.forEach((header, columnIndex) => {
      if (!header) return;
      const value = normaliseCell(raw[columnIndex]);
      record[header] = value;
      if (typeof value === 'string' ? value !== '' : value !== null && value !== undefined) {
        hasValue = true;
      }
    });
    if (hasValue) records.push(record);
    else skippedEmptyRows += 1;
  }
  return { records, headers, skippedEmptyRows };
}

export function inferSheetFromFilename(filename: string): ImportSheetName | null {
  const stem = filename.toLowerCase().replace(/\.[a-z0-9]+$/, '');
  if (/product|商品|产品|款号/.test(stem)) return 'Products';
  if (/sku|规格|颜色/.test(stem)) return 'SKUs';
  if (/packag|包装|报关|customs/.test(stem)) return 'Packaging';
  if (/instruct|说明|指引/.test(stem)) return 'Instructions';
  return null;
}

export function normaliseSheetName(name: string): ImportSheetName | null {
  const key = name.trim().toLowerCase().replace(/[\s_-]+/g, '');
  if (key === 'products' || key === 'product') return 'Products';
  if (key === 'skus' || key === 'sku') return 'SKUs';
  if (key === 'packaging' || key === 'package') return 'Packaging';
  if (key === 'instructions' || key === 'instruction') return 'Instructions';
  return null;
}

export type ParsedImportFile =
  | {
      kind: 'csv';
      id: string;
      name: string;
      size: number;
      sheet: ImportSheetName;
      inferred: ImportSheetName | null;
      records: Array<Record<string, unknown>>;
      headers: string[];
      skippedEmptyRows: number;
      error?: string;
    }
  | {
      kind: 'xlsx';
      id: string;
      name: string;
      size: number;
      sheets: Partial<Record<ImportSheetName, Array<Record<string, unknown>>>>;
      sheetRowCounts: Partial<Record<ImportSheetName, number>>;
      error?: string;
    };

export interface ParsedTables {
  sheets: Partial<Record<ImportSheetName, Array<Record<string, unknown>>>>;
  totalRows: number;
  rowCounts: Partial<Record<ImportSheetName, number>>;
}

export function parsedFilesToSheets(files: ParsedImportFile[]): ParsedTables {
  const sheets: Partial<Record<ImportSheetName, Array<Record<string, unknown>>>> = {};
  const rowCounts: Partial<Record<ImportSheetName, number>> = {};
  for (const file of files) {
    if (file.error) continue;
    if (file.kind === 'csv') {
      if (!file.records.length) continue;
      sheets[file.sheet] = [...(sheets[file.sheet] ?? []), ...file.records];
    } else {
      for (const name of IMPORT_SHEET_NAMES) {
        const rows = file.sheets[name];
        if (rows && rows.length) sheets[name] = [...(sheets[name] ?? []), ...rows];
      }
    }
  }
  let totalRows = 0;
  for (const name of IMPORT_SHEET_NAMES) {
    if (sheets[name]) {
      rowCounts[name] = sheets[name]!.length;
      totalRows += sheets[name]!.length;
    }
  }
  return { sheets, totalRows, rowCounts };
}

export function validateImportFiles(files: File[]): { accepted: File[]; errors: string[] } {
  const errors: string[] = [];
  const accepted: File[] = [];
  for (const file of files) {
    const lower = file.name.toLowerCase();
    if (!/\.(csv|xlsx)$/i.test(lower)) {
      errors.push(`${file.name}: only .csv and .xlsx files are accepted.`);
      continue;
    }
    if (file.size > MAX_IMPORT_FILE_BYTES) {
      errors.push(`${file.name}: larger than the 5 MB import limit.`);
      continue;
    }
    if (file.size === 0) {
      errors.push(`${file.name}: the file is empty.`);
      continue;
    }
    accepted.push(file);
  }
  if (accepted.length > MAX_IMPORT_FILES) {
    for (const file of accepted.slice(MAX_IMPORT_FILES)) {
      errors.push(`${file.name}: over the limit of ${MAX_IMPORT_FILES} files per import.`);
    }
    return { accepted: accepted.slice(0, MAX_IMPORT_FILES), errors };
  }
  return { accepted, errors };
}

export interface BuildPreviewInput {
  files: ParsedImportFile[];
  mode: ProductImportMode;
  idempotencyKey: string;
}

export function buildPreviewPayload(input: BuildPreviewInput): {
  ok: boolean;
  error?: string;
  payload?: {
    sourceName: string;
    format: 'CSV' | 'XLSX';
    mode: ProductImportMode;
    sheets: Partial<Record<ImportSheetName, Array<Record<string, unknown>>>>;
    idempotencyKey: string;
  };
} {
  const files = input.files.filter(file => !file.error);
  if (!files.length) {
    return { ok: false, error: 'No valid file is ready for preview. Choose a CSV or XLSX file first.' };
  }
  const kinds = new Set(files.map(file => file.kind));
  if (kinds.size > 1) {
    return { ok: false, error: 'Mix of CSV and XLSX is not supported in one batch; upload them separately.' };
  }
  const { sheets, totalRows } = parsedFilesToSheets(files);
  if (!totalRows) {
    return { ok: false, error: 'No data rows were found. Check that the file has a header row and at least one data row.' };
  }
  if (totalRows > MAX_IMPORT_ROWS) {
    return {
      ok: false,
      error: `The file contains ${totalRows} data rows; the server limit is ${MAX_IMPORT_ROWS} rows per import.`,
    };
  }
  const sourceName = files
    .map(file => file.name)
    .join(', ')
    .slice(0, 255);
  return {
    ok: true,
    payload: {
      sourceName,
      format: kinds.has('xlsx') ? 'XLSX' : 'CSV',
      mode: input.mode,
      sheets,
      idempotencyKey: input.idempotencyKey,
    },
  };
}

/* ------------------------------------------------------------------ */
/* CSV error report (formula-injection safe)                           */
/* ------------------------------------------------------------------ */

const FORMULA_PREFIX = /^[=+\-@\t\r]/;

/** Quote a CSV cell and neutralise spreadsheet formula injection. */
export function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? '' : String(value);
  if (FORMULA_PREFIX.test(text)) text = `'${text}`;
  if (/[",\r\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

export function buildImportErrorReport(
  rows: Array<{
    rowNumber: number;
    sheetName: string;
    entityType: string;
    productCode: string | null;
    skuCode: string | null;
    errorCode: string | null;
    errorMessage: string | null;
    rawData?: Record<string, unknown>;
  }>
): string {
  const header = ['rowNumber', 'sheetName', 'entityType', 'productCode', 'skuCode', 'errorCode', 'errorMessage', 'rawData'];
  const lines = [header.join(',')];
  for (const row of rows) {
    lines.push(
      [
        row.rowNumber,
        row.sheetName,
        row.entityType,
        row.productCode ?? '',
        row.skuCode ?? '',
        row.errorCode ?? '',
        row.errorMessage ?? '',
        row.rawData ? JSON.stringify(row.rawData) : '',
      ]
        .map(csvCell)
        .join(',')
    );
  }
  // UTF-8 BOM so Excel opens the report with correct encoding.
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}
