/**
 * Private analytics/audit export file builders (P30/P35).
 *
 * Pure functions with no DB or network access:
 *  - `sanitizeSpreadsheetText` neutralises CSV/Excel formula injection
 *    (leading `=`, `+`, `-`, `@`, tab, CR, also after leading whitespace) and
 *    strips control characters;
 *  - `buildCsv` writes RFC 4180-style UTF-8 CSV (BOM included so Excel opens
 *    non-ASCII text correctly) with every cell quoted when needed;
 *  - `buildXlsx` writes a minimal standards-compliant Office Open XML workbook
 *    (single sheet, inline strings, numeric cells, frozen header row) using a
 *    tiny STORE-only ZIP writer — no third-party dependency.
 *
 * Because text cells are written as inline strings (never formulas) and are
 * additionally prefixed with `'` when they could be interpreted as a formula,
 * a malicious value cannot execute in Excel/LibreOffice or corrupt CSV parsing.
 */

export const EXPORT_MAX_CELL_LENGTH = 32_000;

export type ExportCell = string | number | null;
export type ExportColumnKind = 'text' | 'number';

export interface ExportColumn {
  key: string;
  header: string;
  kind?: ExportColumnKind;
}

export type ExportRow = Record<string, ExportCell>;

export class ExportFileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ExportFileError';
  }
}

const FORMULA_PREFIX = /^[\s]*[=+\-@\t\r]/;

/**
 * Make a text value safe for CSV/Excel. String values that could be treated as
 * formulas get a leading apostrophe; control characters are removed and the
 * value is capped at Excel's cell limit.
 */
export function sanitizeSpreadsheetText(value: unknown): string {
  if (value === null || value === undefined) return '';
  let text = String(value);
  text = text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
  if (text.length > EXPORT_MAX_CELL_LENGTH) text = `${text.slice(0, EXPORT_MAX_CELL_LENGTH - 1)}…`;
  if (FORMULA_PREFIX.test(text)) text = `'${text}`;
  return text;
}

function csvCell(value: ExportCell, kind: ExportColumnKind): string {
  if (value === null || value === undefined) return '';
  if (kind === 'number') {
    const number = typeof value === 'number' ? value : Number(value);
    if (Number.isFinite(number)) return String(number);
    return csvQuote(sanitizeSpreadsheetText(value));
  }
  const text = sanitizeSpreadsheetText(value);
  return csvQuote(text);
}

function csvQuote(text: string): string {
  if (/[",\r\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

/** RFC 4180 CSV with UTF-8 BOM; header row + sanitised data rows. */
export function buildCsv(
  columns: readonly ExportColumn[],
  rows: readonly ExportRow[]
): Buffer {
  if (columns.length === 0) throw new ExportFileError('CSV export requires at least one column.');
  const lines: string[] = [];
  lines.push(columns.map(column => csvQuote(sanitizeSpreadsheetText(column.header))).join(','));
  for (const row of rows) {
    lines.push(
      columns
        .map(column => csvCell(row[column.key] ?? null, column.kind === 'number' ? 'number' : 'text'))
        .join(',')
    );
  }
  return Buffer.from(`\uFEFF${lines.join('\r\n')}\r\n`, 'utf8');
}

function xmlEscape(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function columnLetters(index: number): string {
  let n = index + 1;
  let letters = '';
  while (n > 0) {
    const remainder = (n - 1) % 26;
    letters = String.fromCharCode(65 + remainder) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters;
}

function sheetXml(columns: readonly ExportColumn[], rows: readonly ExportRow[]): string {
  const parts: string[] = [];
  parts.push('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>');
  parts.push(
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
  );
  parts.push(
    `<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>`
  );
  parts.push('<sheetData>');
  const headerCells = columns
    .map((column, index) => {
      const ref = `${columnLetters(index)}1`;
      return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${xmlEscape(
        sanitizeSpreadsheetText(column.header)
      )}</t></is></c>`;
    })
    .join('');
  parts.push(`<row r="1">${headerCells}</row>`);
  rows.forEach((row, rowIndex) => {
    const rowNumber = rowIndex + 2;
    const cells = columns
      .map((column, columnIndex) => {
        const ref = `${columnLetters(columnIndex)}${rowNumber}`;
        const value = row[column.key] ?? null;
        if (value === null || value === undefined) return '';
        if (column.kind === 'number') {
          const number = typeof value === 'number' ? value : Number(value);
          if (Number.isFinite(number)) return `<c r="${ref}"><v>${number}</v></c>`;
        }
        const text = sanitizeSpreadsheetText(value);
        return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${xmlEscape(text)}</t></is></c>`;
      })
      .join('');
    parts.push(`<row r="${rowNumber}">${cells}</row>`);
  });
  parts.push('</sheetData></worksheet>');
  return parts.join('');
}

function contentTypesXml(): string {
  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
    '<Default Extension="xml" ContentType="application/xml"/>',
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>',
    '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>',
    '</Types>',
  ].join('');
}

function rootRelsXml(): string {
  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>',
    '</Relationships>',
  ].join('');
}

function workbookXml(sheetName: string): string {
  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">',
    `<sheets><sheet name="${xmlEscape(sheetName)}" sheetId="1" r:id="rId1"/></sheets>`,
    '</workbook>',
  ].join('');
}

function workbookRelsXml(): string {
  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>',
    '</Relationships>',
  ].join('');
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value >>> 0;
  }
  return table;
})();

function crc32(buffer: Buffer): number {
  let crc = 0xffffffff;
  for (let index = 0; index < buffer.length; index += 1) {
    crc = CRC_TABLE[(crc ^ buffer[index]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

interface ZipEntry {
  name: string;
  data: Buffer;
}

/** Minimal deterministic ZIP (STORE method, fixed DOS timestamp). */
function buildZip(entries: readonly ZipEntry[]): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;
  const dosTime = 0;
  const dosDate = (2026 - 1980) << 9 | (1 << 5) | 1;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const crc = crc32(entry.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(0, 8); // STORE
    local.writeUInt16LE(dosTime, 10);
    local.writeUInt16LE(dosDate, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(entry.data.length, 18);
    local.writeUInt32LE(entry.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, name, entry.data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(dosTime, 12);
    central.writeUInt16LE(dosDate, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(entry.data.length, 20);
    central.writeUInt32LE(entry.data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, name);
    offset += local.length + name.length + entry.data.length;
  }
  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([...localParts, ...centralParts, end]);
}

/** Build a single-sheet XLSX workbook with sanitised text and numeric cells. */
export function buildXlsx(
  columns: readonly ExportColumn[],
  rows: readonly ExportRow[],
  options: { sheetName?: string } = {}
): Buffer {
  if (columns.length === 0) throw new ExportFileError('XLSX export requires at least one column.');
  const sheetName = (options.sheetName ?? 'Export').replace(/[\\/?*[\]:]/g, ' ').slice(0, 31) || 'Export';
  return buildZip([
    { name: '[Content_Types].xml', data: Buffer.from(contentTypesXml(), 'utf8') },
    { name: '_rels/.rels', data: Buffer.from(rootRelsXml(), 'utf8') },
    { name: 'xl/workbook.xml', data: Buffer.from(workbookXml(sheetName), 'utf8') },
    { name: 'xl/_rels/workbook.xml.rels', data: Buffer.from(workbookRelsXml(), 'utf8') },
    { name: 'xl/worksheets/sheet1.xml', data: Buffer.from(sheetXml(columns, rows), 'utf8') },
  ]);
}

export const EXPORT_MIME_TYPES = {
  CSV: 'text/csv; charset=utf-8',
  XLSX: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
} as const;

export function exportExtension(format: 'CSV' | 'XLSX'): 'csv' | 'xlsx' {
  return format === 'XLSX' ? 'xlsx' : 'csv';
}
