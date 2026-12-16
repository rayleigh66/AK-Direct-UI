/**
 * P23 · Finance detail / reconciliation exports.
 *
 * Security controls:
 *  - `finance.export` permission re-checked in the service; export data scope
 *    is derived server-side (admin ALL, manager TEAM, sales SELF = currently
 *    assigned companies only) and never trusted from the client;
 *  - explicit out-of-scope company/order filters → 404;
 *  - column whitelist per report type; unknown columns → 400;
 *  - CSV cells are formula-injection guarded (text cells starting with
 *    = + - @ tab CR get a leading apostrophe); numbers are written raw; XLSX
 *    uses inline strings (never formula cells);
 *  - idempotency key + params digest persisted in `report_exports`
 *    (same key + params returns the original job; different params → 409);
 *  - files are written to the private finance namespace and downloaded only
 *    through the authenticated endpoint, which re-checks permission, ownership,
 *    current scope and expiry and writes a download audit row.
 */
import { createHash, randomUUID } from 'node:crypto';
import { deflateRawSync } from 'node:zlib';
import type { Request } from 'express';
import type { DbPool } from '../db/pool.js';
import { HttpError } from '../http/errors.js';
import type { AuthContext } from '../auth/types.js';
import { auditActor, auditRequestMeta, writeSecurityAudit } from '../security/audit.js';
import {
  actorLabel,
  assertAnyCurrentPermission,
  assertCompanyScope,
  auditFinance,
  conflict,
  exportScopeFor,
  hasAllOrderScope,
  invalid,
  isAdminAuth,
  loadFinanceOrderForRead,
  notFound,
  optionalDateRange,
  parseLimitOffset,
  requireUuid,
  toIso,
  usd,
  type AuthConfig,
} from './shared.js';
import { listReconciliation } from './queries.js';
import {
  attachmentDisposition,
  readExportFile,
  writeExportFile,
} from './vouchers.js';

// ---------------------------------------------------------------------------
// Column whitelists
// ---------------------------------------------------------------------------

export type ExportReportType = 'FINANCE_DETAIL' | 'FINANCE_RECONCILIATION';
export type ExportFormat = 'CSV' | 'XLSX';

interface ColumnDef {
  key: string;
  kind: 'text' | 'number';
}

const FINANCE_DETAIL_COLUMNS: ColumnDef[] = [
  { key: 'recordType', kind: 'text' },
  { key: 'recordId', kind: 'text' },
  { key: 'orderNo', kind: 'text' },
  { key: 'customerCode', kind: 'text' },
  { key: 'customerName', kind: 'text' },
  { key: 'orderTotalCents', kind: 'number' },
  { key: 'amountCents', kind: 'number' },
  { key: 'currency', kind: 'text' },
  { key: 'status', kind: 'text' },
  { key: 'refundKind', kind: 'text' },
  { key: 'bankAccount', kind: 'text' },
  { key: 'bankReference', kind: 'text' },
  { key: 'eventAt', kind: 'text' },
  { key: 'financialState', kind: 'text' },
  { key: 'riskState', kind: 'text' },
  { key: 'invoiceNo', kind: 'text' },
  { key: 'note', kind: 'text' },
];

const FINANCE_RECONCILIATION_COLUMNS: ColumnDef[] = [
  { key: 'orderId', kind: 'text' },
  { key: 'orderNo', kind: 'text' },
  { key: 'customerCode', kind: 'text' },
  { key: 'customerName', kind: 'text' },
  { key: 'orderStatus', kind: 'text' },
  { key: 'financialState', kind: 'text' },
  { key: 'riskState', kind: 'text' },
  { key: 'orderTotalCents', kind: 'number' },
  { key: 'effectiveGoodsCashCents', kind: 'number' },
  { key: 'approvedUnappliedFeesCents', kind: 'number' },
  { key: 'coverageCents', kind: 'number' },
  { key: 'outstandingCents', kind: 'number' },
  { key: 'pendingOverpaymentCents', kind: 'number' },
  { key: 'refundedGoodsCents', kind: 'number' },
  { key: 'refundedOverpaymentCents', kind: 'number' },
  { key: 'activeSettlementId', kind: 'text' },
  { key: 'settledAt', kind: 'text' },
  { key: 'receiptsCount', kind: 'number' },
  { key: 'lastReceiptAt', kind: 'text' },
];

const ALLOWED_COLUMNS: Record<ExportReportType, ColumnDef[]> = {
  FINANCE_DETAIL: FINANCE_DETAIL_COLUMNS,
  FINANCE_RECONCILIATION: FINANCE_RECONCILIATION_COLUMNS,
};

const REPORT_TYPES: ExportReportType[] = ['FINANCE_DETAIL', 'FINANCE_RECONCILIATION'];
const FORMATS: ExportFormat[] = ['CSV', 'XLSX'];
const EXPORT_TTL_HOURS = 24;

// ---------------------------------------------------------------------------
// CSV / XLSX serialisation
// ---------------------------------------------------------------------------

/** Prefixes a leading apostrophe when a text cell could be read as a formula. */
export function sanitizeCsvText(value: string): string {
  if (/^[=+\-@\t\r]/.test(value) || /^[\s]+[=+\-@]/.test(value)) {
    return `'${value}`;
  }
  return value;
}

function csvEscape(text: string): string {
  if (/[",\r\n]/.test(text) || /^\s|\s$/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

export function buildCsv(columns: ColumnDef[], rows: Record<string, unknown>[]): Buffer {
  const lines: string[] = [];
  lines.push(columns.map(column => csvEscape(column.key)).join(','));
  for (const row of rows) {
    const cells = columns.map(column => {
      const value = row[column.key];
      if (value === null || value === undefined) return '';
      if (column.kind === 'number') {
        const numeric = Number(value);
        return Number.isFinite(numeric) ? String(numeric) : '';
      }
      return csvEscape(sanitizeCsvText(String(value)));
    });
    lines.push(cells.join(','));
  }
  // UTF-8 BOM keeps non-ASCII customer names readable in spreadsheet apps.
  return Buffer.from(`\uFEFF${lines.join('\r\n')}\r\n`, 'utf8');
}

function xmlEscape(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
}

function columnLetter(index: number): string {
  let n = index + 1;
  let result = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    result = String.fromCharCode(65 + rem) + result;
    n = Math.floor((n - 1) / 26);
  }
  return result;
}

function cellXml(ref: string, kind: ColumnDef['kind'], value: unknown): string {
  if (value === null || value === undefined || value === '') {
    return `<c r="${ref}"/>`;
  }
  if (kind === 'number') {
    const numeric = Number(value);
    if (Number.isFinite(numeric)) {
      return `<c r="${ref}"><v>${numeric}</v></c>`;
    }
  }
  // Inline strings are never evaluated as formulas by spreadsheet software.
  const text = xmlEscape(String(value));
  return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${text}</t></is></c>`;
}

/** Minimal valid OOXML workbook (single sheet) packaged as a ZIP. */
export function buildXlsx(columns: ColumnDef[], rows: Record<string, unknown>[]): Buffer {
  const sheetRows: string[] = [];
  sheetRows.push(
    `<row r="1">${columns
      .map((column, index) => cellXml(`${columnLetter(index)}1`, 'text', column.key))
      .join('')}</row>`
  );
  rows.forEach((row, rowIndex) => {
    const r = rowIndex + 2;
    sheetRows.push(
      `<row r="${r}">${columns
        .map((column, index) => cellXml(`${columnLetter(index)}${r}`, column.kind, row[column.key]))
        .join('')}</row>`
    );
  });
  const sheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${sheetRows.join('')}</sheetData></worksheet>`;
  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Finance" sheetId="1" r:id="rId1"/></sheets></workbook>`;
  const workbookRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`;
  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`;
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`;
  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="1"><fill><patternFill patternType="none"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs></styleSheet>`;
  return buildZip([
    { name: '[Content_Types].xml', data: Buffer.from(contentTypes, 'utf8') },
    { name: '_rels/.rels', data: Buffer.from(rootRels, 'utf8') },
    { name: 'xl/workbook.xml', data: Buffer.from(workbookXml, 'utf8') },
    { name: 'xl/_rels/workbook.xml.rels', data: Buffer.from(workbookRels, 'utf8') },
    { name: 'xl/styles.xml', data: Buffer.from(stylesXml, 'utf8') },
    { name: 'xl/worksheets/sheet1.xml', data: Buffer.from(sheetXml, 'utf8') },
  ]);
}

// --- Minimal ZIP writer (deflate) ------------------------------------------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buffer: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function buildZip(entries: { name: string; data: Buffer }[]): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;
  // Fixed DOS timestamp (2026-01-01 00:00) keeps output deterministic.
  const dosTime = 0x0000;
  const dosDate = ((2026 - 1980) << 9) | (1 << 5) | 1;
  for (const entry of entries) {
    const nameBuffer = Buffer.from(entry.name, 'utf8');
    const compressed = deflateRawSync(entry.data);
    const checksum = crc32(entry.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(8, 8); // deflate
    local.writeUInt16LE(dosTime, 10);
    local.writeUInt16LE(dosDate, 12);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(entry.data.length, 22);
    local.writeUInt16LE(nameBuffer.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, nameBuffer, compressed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(dosTime, 12);
    central.writeUInt16LE(dosDate, 14);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(entry.data.length, 24);
    central.writeUInt16LE(nameBuffer.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, nameBuffer);
    offset += local.length + nameBuffer.length + compressed.length;
  }
  const centralDirectory = Buffer.concat(centralParts);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralDirectory.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([...localParts, centralDirectory, end]);
}

// ---------------------------------------------------------------------------
// Export DTOs and row builders
// ---------------------------------------------------------------------------

export interface ExportDto {
  id: string;
  reportType: ExportReportType;
  format: ExportFormat;
  scope: 'SELF' | 'TEAM' | 'ALL';
  status: 'pending' | 'running' | 'completed' | 'failed' | 'expired';
  rowCount: number | null;
  fileByteSize: number | null;
  fileSha256: string | null;
  fileName: string | null;
  expiresAt: string | null;
  completedAt: string | null;
  createdAt: string;
  downloadPath: string;
  filters: Record<string, unknown>;
  columns: string[];
}

interface ExportRow {
  id: string;
  report_type: ExportReportType;
  format: ExportFormat;
  scope: 'SELF' | 'TEAM' | 'ALL';
  status: ExportDto['status'];
  params: Record<string, unknown>;
  row_count: number | null;
  file_storage_key: string | null;
  file_mime_type: string | null;
  file_sha256: string | null;
  file_byte_size: number | null;
  expires_at: Date | null;
  completed_at: Date | null;
  created_at: Date;
  requested_by_user_id: string;
}

/**
 * Deterministic download filename. The runtime role is intentionally not
 * allowed to UPDATE report_exports.params (only completion metadata), so new
 * exports derive the name from report_type/format/id instead of mutating
 * params during completion; legacy rows that already stored params.fileName
 * keep using it.
 */
function exportFileName(row: Pick<ExportRow, 'id' | 'report_type' | 'format'> & { params?: Record<string, unknown> }): string {
  const stored = row.params?.fileName;
  if (typeof stored === 'string' && stored.length > 0) return stored;
  return `finance-${row.report_type.toLowerCase().replace(/_/g, '-')}-${row.id.slice(0, 8)}.${row.format === 'CSV' ? 'csv' : 'xlsx'}`;
}

function mapExportRow(row: ExportRow): ExportDto {
  const params = row.params ?? {};
  return {
    id: row.id,
    reportType: row.report_type,
    format: row.format,
    scope: row.scope,
    status: row.status,
    rowCount: row.row_count === null ? null : Number(row.row_count),
    fileByteSize: row.file_byte_size === null ? null : Number(row.file_byte_size),
    fileSha256: row.file_sha256,
    fileName: exportFileName(row),
    expiresAt: toIso(row.expires_at),
    completedAt: toIso(row.completed_at),
    createdAt: toIso(row.created_at) ?? '',
    downloadPath: `/api/admin/finance/exports/${row.id}/download`,
    filters: (params.filters as Record<string, unknown>) ?? {},
    columns: Array.isArray(params.columns) ? (params.columns as string[]) : [],
  };
}

interface ExportFilters {
  orderId: string | null;
  companyId: string | null;
  from: Date | null;
  toExclusive: Date | null;
  financialState: string | null;
  fromRaw: string | null;
  toRaw: string | null;
}

function parseFilters(raw: unknown, reportType: ExportReportType): ExportFilters {
  if (raw !== undefined && raw !== null && (typeof raw !== 'object' || Array.isArray(raw))) {
    throw invalid('filters must be an object.');
  }
  const source = (raw ?? {}) as Record<string, unknown>;
  const orderId =
    source.orderId === undefined || source.orderId === null || source.orderId === ''
      ? null
      : requireUuid(source.orderId, 'filters.orderId');
  const companyId =
    source.companyId === undefined || source.companyId === null || source.companyId === ''
      ? null
      : requireUuid(source.companyId, 'filters.companyId');
  const range = optionalDateRange(
    typeof source.from === 'string' ? source.from : undefined,
    typeof source.to === 'string' ? source.to : undefined
  );
  let financialState: string | null = null;
  if (source.financialState !== undefined && source.financialState !== null && source.financialState !== '') {
    if (reportType !== 'FINANCE_RECONCILIATION') {
      throw invalid('filters.financialState is only supported for FINANCE_RECONCILIATION.');
    }
    if (typeof source.financialState !== 'string') throw invalid('filters.financialState must be a string.');
    financialState = source.financialState.trim().toUpperCase();
  }
  return {
    orderId,
    companyId,
    from: range.from,
    toExclusive: range.toExclusive,
    financialState,
    fromRaw: range.from ? range.from.toISOString().slice(0, 10) : null,
    toRaw: range.toExclusive
      ? new Date(range.toExclusive.getTime() - 24 * 3600 * 1000).toISOString().slice(0, 10)
      : null,
  };
}

function parseColumns(raw: unknown, reportType: ExportReportType): string[] {
  const allowed = ALLOWED_COLUMNS[reportType];
  const allowedKeys = allowed.map(column => column.key);
  if (raw === undefined || raw === null) return allowedKeys;
  if (!Array.isArray(raw) || raw.length === 0) {
    throw invalid('columns must be a non-empty array of allowed column keys.', 'invalid_export_column');
  }
  const seen = new Set<string>();
  const result: string[] = [];
  for (const entry of raw) {
    if (typeof entry !== 'string') {
      throw invalid('columns must contain strings.', 'invalid_export_column');
    }
    const key = entry.trim();
    if (!allowedKeys.includes(key)) {
      throw invalid(`Unknown or disallowed export column: ${key}.`, 'invalid_export_column');
    }
    if (!seen.has(key)) {
      seen.add(key);
      result.push(key);
    }
  }
  if (result.length === 0) {
    throw invalid('columns must be a non-empty array of allowed column keys.', 'invalid_export_column');
  }
  return result;
}

function resolveExportScope(auth: AuthContext): { scope: 'SELF' | 'TEAM' | 'ALL'; resolvedCompanyIds: string[] | null } {
  const scope = exportScopeFor(auth);
  return { scope, resolvedCompanyIds: null };
}

/** Builds the flat finance-detail rows for the given filters/scope. */
async function buildFinanceDetailRows(
  pool: DbPool,
  auth: AuthContext,
  filters: ExportFilters,
  resolvedCompanyIds: string[] | null
): Promise<Record<string, unknown>[]> {
  if (filters.orderId) {
    // Explicit order filter: verify current scope (throws 404 when out of scope).
    await loadFinanceOrderForRead(pool, auth, filters.orderId);
  }
  if (filters.companyId) {
    await assertCompanyScope(pool, auth, filters.companyId);
  }
  const params: unknown[] = [];
  const companyPredicate = (column: string): string => {
    if (filters.companyId) {
      params.push(filters.companyId);
      return `${column} = $${params.length}`;
    }
    if (resolvedCompanyIds) {
      params.push(resolvedCompanyIds);
      return `${column} = ANY($${params.length}::uuid[])`;
    }
    return 'TRUE';
  };

  const parts: string[] = [];
  // Receipts
  {
    const orderPred = filters.orderId ? `o.id = $${params.push(filters.orderId)}` : 'TRUE';
    const companyPred = companyPredicate('r.company_id');
    parts.push(`SELECT 'RECEIPT' AS record_type, r.id AS record_id, o.order_no,
                       c.customer_code, c.short_name AS customer_name,
                       o.final_total_cents AS order_total_cents, r.amount_cents,
                       'USD' AS currency, r.status AS status, NULL::text AS refund_kind,
                       (b.code || ' •••• ' || b.account_last4) AS bank_account,
                       r.bank_reference, r.received_at AS event_at,
                       o.financial_state, o.risk_state, NULL::text AS invoice_no, r.note
                  FROM receipts r
                  JOIN orders o ON o.id = r.order_id
                  JOIN customer_companies c ON c.id = r.company_id
                  JOIN finance_bank_accounts b ON b.id = r.bank_account_id
                 WHERE ${orderPred} AND ${companyPred}`);
  }
  // Fee approvals
  {
    const orderPred = filters.orderId ? `o.id = $${params.push(filters.orderId)}` : 'TRUE';
    const companyPred = companyPredicate('f.company_id');
    parts.push(`SELECT 'FEE_APPROVAL' AS record_type, f.id AS record_id, o.order_no,
                       c.customer_code, c.short_name AS customer_name,
                       o.final_total_cents AS order_total_cents, f.amount_cents,
                       'USD' AS currency, f.status AS status, NULL::text AS refund_kind,
                       NULL::text AS bank_account, f.bank_reference, f.requested_at AS event_at,
                       o.financial_state, o.risk_state, NULL::text AS invoice_no, f.reason AS note
                  FROM fee_approvals f
                  JOIN orders o ON o.id = f.order_id
                  JOIN customer_companies c ON c.id = f.company_id
                 WHERE ${orderPred} AND ${companyPred}`);
  }
  // Settlements
  {
    const orderPred = filters.orderId ? `o.id = $${params.push(filters.orderId)}` : 'TRUE';
    const companyPred = companyPredicate('s.company_id');
    parts.push(`SELECT 'SETTLEMENT' AS record_type, s.id AS record_id, o.order_no,
                       c.customer_code, c.short_name AS customer_name,
                       o.final_total_cents AS order_total_cents, s.order_total_cents AS amount_cents,
                       'USD' AS currency, s.status AS status, NULL::text AS refund_kind,
                       NULL::text AS bank_account, NULL::text AS bank_reference, s.settled_at AS event_at,
                       o.financial_state, o.risk_state, NULL::text AS invoice_no,
                       ('goods_cash=' || s.goods_cash_cents || '; approved_fee=' || s.approved_fee_cents) AS note
                  FROM order_settlements s
                  JOIN orders o ON o.id = s.order_id
                  JOIN customer_companies c ON c.id = s.company_id
                 WHERE ${orderPred} AND ${companyPred}`);
  }
  // Refund executions
  {
    const orderPred = filters.orderId ? `o.id = $${params.push(filters.orderId)}` : 'TRUE';
    const companyPred = companyPredicate('re.company_id');
    parts.push(`SELECT 'REFUND_EXECUTION' AS record_type, re.id AS record_id, o.order_no,
                       c.customer_code, c.short_name AS customer_name,
                       o.final_total_cents AS order_total_cents, re.amount_cents,
                       'USD' AS currency, 'EXECUTED'::text AS status, re.refund_kind,
                       (b.code || ' •••• ' || b.account_last4) AS bank_account,
                       re.bank_reference, re.paid_at AS event_at,
                       o.financial_state, o.risk_state, NULL::text AS invoice_no, re.note
                  FROM refund_executions re
                  JOIN refund_requests rr ON rr.id = re.refund_request_id
                  JOIN orders o ON o.id = re.order_id
                  JOIN customer_companies c ON c.id = re.company_id
                  JOIN finance_bank_accounts b ON b.id = re.bank_account_id
                 WHERE ${orderPred} AND ${companyPred}`);
  }
  // Reversals
  {
    const orderPred = filters.orderId ? `o.id = $${params.push(filters.orderId)}` : 'TRUE';
    const companyPred = companyPredicate('rv.company_id');
    parts.push(`SELECT 'REVERSAL' AS record_type, rv.id AS record_id, o.order_no,
                       c.customer_code, c.short_name AS customer_name,
                       o.final_total_cents AS order_total_cents,
                       COALESCE(s.order_total_cents, r.amount_cents) AS amount_cents,
                       'USD' AS currency, rv.status AS status, NULL::text AS refund_kind,
                       NULL::text AS bank_account, NULL::text AS bank_reference, rv.requested_at AS event_at,
                       o.financial_state, o.risk_state, NULL::text AS invoice_no, rv.reason AS note
                  FROM finance_reversals rv
                  JOIN orders o ON o.id = rv.order_id
                  JOIN customer_companies c ON c.id = rv.company_id
                  LEFT JOIN order_settlements s ON rv.target_type = 'SETTLEMENT' AND s.id = rv.target_id
                  LEFT JOIN receipts r ON rv.target_type = 'RECEIPT' AND r.id = rv.target_id
                 WHERE ${orderPred} AND ${companyPred}`);
  }
  // Offline purchases
  {
    const companyPred = companyPredicate('op.company_id');
    const orderPred = filters.orderId ? 'FALSE' : 'TRUE';
    parts.push(`SELECT 'OFFLINE_PURCHASE' AS record_type, op.id AS record_id, NULL::text AS order_no,
                       c.customer_code, c.short_name AS customer_name,
                       NULL::bigint AS order_total_cents, op.amount_cents,
                       'USD' AS currency, op.status AS status, NULL::text AS refund_kind,
                       NULL::text AS bank_account, NULL::text AS bank_reference,
                       (op.purchase_date::timestamp AT TIME ZONE 'UTC') AS event_at,
                       NULL::text AS financial_state, NULL::text AS risk_state,
                       op.invoice_no, op.description AS note
                  FROM offline_purchase_requests op
                  JOIN customer_companies c ON c.id = op.company_id
                 WHERE ${orderPred} AND ${companyPred}`);
  }
  const union = parts.join(' UNION ALL ');
  const paramsOuter: unknown[] = [...params];
  const dateWhere: string[] = [];
  if (filters.from) {
    paramsOuter.push(filters.from);
    dateWhere.push(`event_at >= $${paramsOuter.length}`);
  }
  if (filters.toExclusive) {
    paramsOuter.push(filters.toExclusive);
    dateWhere.push(`event_at < $${paramsOuter.length}`);
  }
  const sql = `SELECT * FROM (${union}) AS detail ${dateWhere.length ? `WHERE ${dateWhere.join(' AND ')}` : ''} ORDER BY event_at DESC, record_type ASC, record_id ASC`;
  // Rebuild params in the order they appear: union placeholders were pushed
  // while constructing each part; date predicates appended after.
  const result = await pool.query<Record<string, unknown>>(sql, paramsOuter);
  return result.rows.map(row => ({
    recordType: row.record_type,
    recordId: row.record_id,
    orderNo: row.order_no ?? '',
    customerCode: row.customer_code,
    customerName: row.customer_name,
    orderTotalCents: row.order_total_cents === null || row.order_total_cents === undefined ? '' : Number(row.order_total_cents),
    amountCents: Number(row.amount_cents),
    currency: 'USD',
    status: row.status ?? '',
    refundKind: row.refund_kind ?? '',
    bankAccount: row.bank_account ?? '',
    bankReference: row.bank_reference ?? '',
    eventAt: toIso(row.event_at as Date | string) ?? '',
    financialState: row.financial_state ?? '',
    riskState: row.risk_state ?? '',
    invoiceNo: row.invoice_no ?? '',
    note: row.note ?? '',
  }));
}

async function buildReconciliationRows(
  pool: DbPool,
  auth: AuthContext,
  filters: ExportFilters
): Promise<Record<string, unknown>[]> {
  const result = await listReconciliation(pool, auth, {
    orderId: filters.orderId ?? undefined,
    companyId: filters.companyId ?? undefined,
    financialState: filters.financialState ?? undefined,
    from: filters.fromRaw ?? undefined,
    to: filters.toRaw ?? undefined,
    limit: '500',
    offset: '0',
  });
  if (result.total > result.rows.length) {
    throw new HttpError(
      400,
      'export_too_large',
      'More than 500 reconciliation rows match; narrow the filters before exporting.'
    );
  }
  return result.rows.map(row => ({ ...row }));
}

// ---------------------------------------------------------------------------
// Export endpoints
// ---------------------------------------------------------------------------

function parseReportType(value: unknown): ExportReportType {
  if (typeof value !== 'string' || !REPORT_TYPES.includes(value.trim().toUpperCase() as ExportReportType)) {
    throw invalid(`reportType must be one of: ${REPORT_TYPES.join(', ')}.`, 'invalid_export_report_type');
  }
  return value.trim().toUpperCase() as ExportReportType;
}

function parseFormat(value: unknown): ExportFormat {
  if (value === undefined || value === null || value === '') return 'CSV';
  if (typeof value !== 'string' || !FORMATS.includes(value.trim().toUpperCase() as ExportFormat)) {
    throw invalid(`format must be one of: ${FORMATS.join(', ')}.`, 'invalid_export_format');
  }
  return value.trim().toUpperCase() as ExportFormat;
}

export interface CreateExportInput {
  reportType?: unknown;
  format?: unknown;
  filters?: unknown;
  columns?: unknown;
  idempotencyKey?: unknown;
}

const EXPORT_SELECT = `SELECT id, report_type, format, scope, status, params, row_count,
  file_storage_key, file_mime_type, file_sha256, file_byte_size, expires_at,
  completed_at, created_at, requested_by_user_id FROM report_exports`;

export async function createExport(
  pool: DbPool,
  config: AuthConfig,
  req: Request,
  input: CreateExportInput,
  mediaRoot: string
): Promise<{ export: ExportDto; idempotentReplay?: boolean }> {
  const auth = req.auth!;
  if (typeof input.idempotencyKey !== 'string' || input.idempotencyKey.trim().length < 8 || input.idempotencyKey.trim().length > 128) {
    throw new HttpError(400, 'invalid_idempotency_key', 'idempotencyKey is required for exports (8–128 characters).');
  }
  const key = input.idempotencyKey.trim();
  const reportType = parseReportType(input.reportType);
  const format = parseFormat(input.format);
  const filters = parseFilters(input.filters, reportType);
  const columns = parseColumns(input.columns, reportType);
  const digest = createHash('sha256')
    .update(
      JSON.stringify({
        reportType,
        format,
        orderId: filters.orderId,
        companyId: filters.companyId,
        from: filters.fromRaw,
        to: filters.toRaw,
        financialState: filters.financialState,
        columns,
      }),
      'utf8'
    )
    .digest('hex');

  await assertAnyCurrentPermission(pool, auth, ['finance.export']);
  // Resolve the data scope server-side; explicit out-of-scope filters 404.
  if (filters.orderId) await loadFinanceOrderForRead(pool, auth, filters.orderId);
  if (filters.companyId) await assertCompanyScope(pool, auth, filters.companyId);
  let scopeInfo = resolveExportScope(auth);
  if (scopeInfo.scope === 'SELF') {
    const companies = await pool.query<{ id: string }>(
      'SELECT id FROM customer_companies WHERE assigned_sales_user_id = $1',
      [auth.user.id]
    );
    scopeInfo = { scope: 'SELF', resolvedCompanyIds: companies.rows.map(row => row.id) };
  }
  if (scopeInfo.scope === 'SELF' && filters.companyId && !(scopeInfo.resolvedCompanyIds ?? []).includes(filters.companyId)) {
    throw notFound();
  }

  // Idempotent creation keyed by (requester, idempotency_key) in report_exports.
  const existing = await pool.query<ExportRow>(
    `${EXPORT_SELECT} WHERE requested_by_user_id = $1 AND idempotency_key = $2`,
    [auth.user.id, key]
  );
  if (existing.rows[0]) {
    const row = existing.rows[0];
    const storedDigest = String((row.params as Record<string, unknown>).paramsDigest ?? '');
    if (storedDigest !== digest) {
      throw conflict('idempotency_conflict', 'This idempotency key was already used for a different export request.');
    }
    if (row.status === 'failed') {
      throw conflict('export_failed', 'The original export job failed; retry with a new idempotency key.');
    }
    return { export: mapExportRow(row), idempotentReplay: true };
  }

  const exportId = randomUUID();
  const label = actorLabel(auth);
  const filtersForParams = {
    orderId: filters.orderId,
    companyId: filters.companyId,
    from: filters.fromRaw,
    to: filters.toRaw,
    financialState: filters.financialState,
  };
  const params = {
    filters: filtersForParams,
    columns,
    paramsDigest: digest,
    resolvedCompanyIds: scopeInfo.resolvedCompanyIds,
  };
  const expiresAt = new Date(Date.now() + EXPORT_TTL_HOURS * 3600 * 1000);
  try {
    await pool.query(
      `INSERT INTO report_exports
        (id, report_type, format, scope, requested_by_user_id, requested_by_label,
         idempotency_key, params, params_digest, status, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, 'pending', $10)`,
      [exportId, reportType, format, scopeInfo.scope, auth.user.id, label, key, JSON.stringify(params), digest, expiresAt]
    );
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && (error as { code?: unknown }).code === '23505') {
      const raced = await pool.query<ExportRow>(
        `${EXPORT_SELECT} WHERE requested_by_user_id = $1 AND idempotency_key = $2`,
        [auth.user.id, key]
      );
      if (raced.rows[0]) {
        const storedDigest = String((raced.rows[0].params as Record<string, unknown>).paramsDigest ?? '');
        if (storedDigest !== digest) {
          throw conflict('idempotency_conflict', 'This idempotency key was already used for a different export request.');
        }
        return { export: mapExportRow(raced.rows[0]), idempotentReplay: true };
      }
    }
    throw error;
  }

  await auditFinance(pool, req, {
    action: 'FINANCE_EXPORT_CREATED',
    targetType: 'report_export',
    targetId: exportId,
    details: {
      reportType,
      format,
      scope: scopeInfo.scope,
      filters: filtersForParams,
      columns,
    },
  });

  try {
    const rows =
      reportType === 'FINANCE_DETAIL'
        ? await buildFinanceDetailRows(pool, auth, filters, scopeInfo.resolvedCompanyIds)
        : await buildReconciliationRows(pool, auth, filters);
    const columnDefs = columns
      .map(key => ALLOWED_COLUMNS[reportType].find(column => column.key === key))
      .filter((column): column is ColumnDef => Boolean(column));
    const content = format === 'CSV' ? buildCsv(columnDefs, rows) : buildXlsx(columnDefs, rows);
    const stored = await writeExportFile(mediaRoot, format === 'CSV' ? 'csv' : 'xlsx', content);
    const mimeType =
      format === 'CSV'
        ? 'text/csv'
        : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    const completed = await pool.query<ExportRow>(
      `UPDATE report_exports
          SET status = 'completed', file_storage_key = $2, file_mime_type = $3,
              file_sha256 = $4, file_byte_size = $5, row_count = $6,
              completed_at = now(), updated_at = now()
        WHERE id = $1
        RETURNING id, report_type, format, scope, status, params, row_count,
                  file_storage_key, file_mime_type, file_sha256, file_byte_size,
                  expires_at, completed_at, created_at, requested_by_user_id`,
      [
        exportId,
        stored.storageKey,
        mimeType,
        stored.sha256,
        stored.byteSize,
        rows.length,
      ]
    );
    await auditFinance(pool, req, {
      action: 'FINANCE_EXPORT_COMPLETED',
      targetType: 'report_export',
      targetId: exportId,
      details: {
        reportType,
        format,
        scope: scopeInfo.scope,
        rowCount: rows.length,
        fileByteSize: stored.byteSize,
        fileSha256: stored.sha256,
      },
    });
    return { export: mapExportRow(completed.rows[0]), idempotentReplay: false };
  } catch (error) {
    const code =
      error instanceof HttpError ? error.code : 'export_generation_failed';
    await pool
      .query(
        `UPDATE report_exports SET status = 'failed', error_code = $2, updated_at = now()
          WHERE id = $1 AND status = 'pending'`,
        [exportId, code.slice(0, 64)]
      )
      .catch(() => {});
    await auditFinance(pool, req, {
      action: 'FINANCE_EXPORT_FAILED',
      targetType: 'report_export',
      targetId: exportId,
      details: { reportType, format, errorCode: code },
    }).catch(() => {});
    throw error;
  }
}

export async function listExports(
  pool: DbPool,
  auth: AuthContext
): Promise<{ exports: ExportDto[] }> {
  const result = await pool.query<ExportRow>(
    `${EXPORT_SELECT} WHERE requested_by_user_id = $1 ORDER BY created_at DESC LIMIT 100`,
    [auth.user.id]
  );
  return { exports: result.rows.map(mapExportRow) };
}

export async function getExport(
  pool: DbPool,
  auth: AuthContext,
  idRaw: unknown
): Promise<{ export: ExportDto }> {
  const id = requireUuid(idRaw, 'exportId');
  const result = await pool.query<ExportRow>(
    `${EXPORT_SELECT} WHERE id = $1 AND requested_by_user_id = $2`,
    [id, auth.user.id]
  );
  const row = result.rows[0];
  if (!row) throw notFound('Export not found.');
  return { export: mapExportRow(row) };
}

export async function downloadExport(
  pool: DbPool,
  req: Request,
  idRaw: unknown,
  mediaRoot: string
): Promise<{ buffer: Buffer; mimeType: string; fileName: string }> {
  const auth = req.auth!;
  const id = requireUuid(idRaw, 'exportId');
  await assertAnyCurrentPermission(pool, auth, ['finance.export']);
  const result = await pool.query<ExportRow & { idempotency_key: string }>(
    `${EXPORT_SELECT} WHERE id = $1 AND requested_by_user_id = $2`,
    [id, auth.user.id]
  );
  const row = result.rows[0];
  if (!row) throw notFound('Export not found.');
  if (row.status === 'expired' || (row.expires_at && new Date(row.expires_at).getTime() <= Date.now())) {
    await pool.query(
      `UPDATE report_exports SET status = 'expired', updated_at = now()
        WHERE id = $1 AND status = 'completed'`,
      [id]
    );
    throw new HttpError(410, 'export_expired', 'This export has expired; create a new export.');
  }
  if (row.status !== 'completed' || !row.file_storage_key) {
    throw conflict('export_not_ready', 'This export is not available for download.');
  }
  // Re-check the caller's CURRENT scope/ownership before serving the file.
  const params = row.params as Record<string, unknown>;
  const resolvedCompanyIds = Array.isArray(params.resolvedCompanyIds)
    ? (params.resolvedCompanyIds as string[])
    : [];
  if (row.scope === 'ALL') {
    if (!isAdminAuth(auth)) throw new HttpError(403, 'export_scope_changed', 'Your export scope changed; create a new export.');
  } else if (row.scope === 'TEAM') {
    if (!hasAllOrderScope(auth)) throw new HttpError(403, 'export_scope_changed', 'Your export scope changed; create a new export.');
  } else {
    const assigned = await pool.query<{ id: string }>(
      'SELECT id FROM customer_companies WHERE assigned_sales_user_id = $1',
      [auth.user.id]
    );
    const assignedIds = new Set(assigned.rows.map(company => company.id));
    if (resolvedCompanyIds.some(companyId => !assignedIds.has(companyId))) {
      throw new HttpError(403, 'export_scope_changed', 'Your customer assignment changed; create a new export.');
    }
  }
  const file = await readExportFile(mediaRoot, row.file_storage_key);
  const fileName = exportFileName(row);
  await auditFinance(pool, req, {
    action: 'FINANCE_EXPORT_DOWNLOADED',
    targetType: 'report_export',
    targetId: id,
    details: { reportType: row.report_type, format: row.format, scope: row.scope, rowCount: row.row_count },
  });
  return {
    buffer: file,
    mimeType:
      row.format === 'CSV'
        ? 'text/csv'
        : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    fileName,
  };
}

export { attachmentDisposition, auditActor, auditRequestMeta, parseLimitOffset, usd, writeSecurityAudit };
