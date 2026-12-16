/**
 * P30/P35 private export jobs (`report_exports`) + audit export builder.
 *
 * Security properties:
 *  - scope is derived from the authenticated caller (`ALL` for
 *    admin/manager with read-all, otherwise `SELF`); sales exports never
 *    include other salespeople's customer/order detail;
 *  - report types form a strict allowlist with fixed column sets (no
 *    caller-supplied columns/SQL);
 *  - files are written to a private directory (`EXPORT_ROOT`, default
 *    `./private-exports`, mode 0600) under a server-generated UUID name; only
 *    the owner can list/fetch/download via authenticated routes (no bearer
 *    token in query strings);
 *  - downloads re-check permission + ownership + scope + expiry (410 when
 *    expired);
 *  - creation is idempotent on (requester, idempotencyKey): same key + same
 *    params returns the original job; same key + different params → 409;
 *  - audit export sanitises details/before/after with `maskSensitiveFields`
 *    and excludes session/request/IP/UA hash columns.
 */

import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { AuthContext } from '../auth/types.js';
import { writeAudit } from '../audit/audit.js';
import type { DbPool } from '../db/pool.js';
import { withTransaction } from '../db/transaction.js';
import { HttpError } from '../http/errors.js';
import { maskSensitiveFields } from '../notifications/messages.js';
import { isUuid, parseLimit, toIso } from '../notifications/validation.js';
import {
  buildCsv,
  buildXlsx,
  exportExtension,
  type ExportColumn,
  type ExportRow,
} from './exportFiles.js';
import {
  ANALYTICS_REPORT_TYPES,
  EXPORT_MAX_ROWS,
  buildAnalyticsExport,
  type AnalyticsReportType,
} from './reports.js';
import { hasReadAll } from './service.js';

export const AUDIT_EXPORT_MAX_ROWS = 50_000;
export const EXPORT_TTL_DAYS = 7;
export const EXPORT_REPORT_TYPES = [...ANALYTICS_REPORT_TYPES, 'AUDIT_LOGS'] as const;
export type ExportReportType = (typeof EXPORT_REPORT_TYPES)[number];

const EXPORT_FORMATS = ['CSV', 'XLSX'] as const;
type ExportFormat = (typeof EXPORT_FORMATS)[number];

export function resolveExportRoot(): string {
  const configured = process.env.EXPORT_ROOT?.trim();
  return path.resolve(configured && configured.length > 0 ? configured : './private-exports');
}

function bad(code: string, message: string): HttpError {
  return new HttpError(400, code, message);
}

function conflict(code: string, message: string): HttpError {
  return new HttpError(409, code, message);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .filter(key => record[key] !== undefined)
    .map(key => `${JSON.stringify(key)}:${stableStringify(record[key])}`)
    .join(',')}}`;
}

function sha256Hex(input: string | Buffer): string {
  return createHash('sha256').update(input).digest('hex');
}

export function exportParamsDigest(input: {
  reportType: string;
  format: string;
  scope: string;
  params: Record<string, unknown>;
}): string {
  return sha256Hex(stableStringify(input));
}

export interface ExportDto {
  id: string;
  reportType: ExportReportType;
  format: ExportFormat;
  scope: 'SELF' | 'ALL';
  status: 'pending' | 'running' | 'completed' | 'failed' | 'expired';
  requestedByUserId: string;
  requestedByLabel: string;
  params: Record<string, unknown>;
  rowCount: number | null;
  byteSize: number | null;
  sha256: string | null;
  expiresAt: string | null;
  completedAt: string | null;
  createdAt: string | null;
  errorCode: string | null;
  downloadPath: string;
}

interface ExportRowDb {
  id: string;
  report_type: ExportReportType;
  format: ExportFormat;
  scope: 'SELF' | 'ALL';
  requested_by_user_id: string;
  requested_by_label: string;
  params: Record<string, unknown>;
  status: ExportDto['status'];
  file_storage_key: string | null;
  file_mime_type: string | null;
  file_sha256: string | null;
  file_byte_size: number | null;
  row_count: number | null;
  expires_at: Date | null;
  completed_at: Date | null;
  error_code: string | null;
  created_at: Date;
}

function toExportDto(row: ExportRowDb): ExportDto {
  return {
    id: row.id,
    reportType: row.report_type,
    format: row.format,
    scope: row.scope,
    status: row.status,
    requestedByUserId: row.requested_by_user_id,
    requestedByLabel: row.requested_by_label,
    params: row.params ?? {},
    rowCount: row.row_count === null ? null : Number(row.row_count),
    byteSize: row.file_byte_size === null ? null : Number(row.file_byte_size),
    sha256: row.file_sha256,
    expiresAt: toIso(row.expires_at),
    completedAt: toIso(row.completed_at),
    createdAt: toIso(row.created_at),
    errorCode: row.error_code,
    downloadPath: `/api/admin/exports/${row.id}/download`,
  };
}

function validateCreateInput(body: unknown, allowed: readonly string[]): {
  reportType: ExportReportType;
  format: ExportFormat;
  idempotencyKey: string;
  params: Record<string, unknown>;
} {
  const input = asRecord(body);
  if (!input) throw bad('invalid_request', 'Request body must be an object.');
  const reportType = typeof input.reportType === 'string' ? input.reportType : '';
  if (!allowed.includes(reportType)) {
    throw bad('invalid_report_type', `reportType must be one of: ${allowed.join(', ')}.`);
  }
  const format = typeof input.format === 'string' ? input.format.toUpperCase() : 'CSV';
  if (!(EXPORT_FORMATS as readonly string[]).includes(format)) {
    throw bad('invalid_format', 'format must be CSV or XLSX.');
  }
  const idempotencyKey = typeof input.idempotencyKey === 'string' ? input.idempotencyKey.trim() : '';
  if (idempotencyKey.length < 8 || idempotencyKey.length > 128) {
    throw bad('invalid_idempotency_key', 'idempotencyKey must be 8..128 characters.');
  }
  const params = asRecord(input.params ?? {}) ?? {};
  if (JSON.stringify(params).length > 4000) throw bad('invalid_params', 'params is too large.');
  return {
    reportType: reportType as ExportReportType,
    format: format as ExportFormat,
    idempotencyKey,
    params,
  };
}

interface ExportOptions {
  exportRoot?: string;
}

async function writeExportFile(
  root: string,
  exportId: string,
  format: ExportFormat,
  buffer: Buffer
): Promise<string> {
  await mkdir(root, { recursive: true, mode: 0o700 });
  const fileName = `${exportId}.${exportExtension(format)}`;
  await writeFile(path.join(root, fileName), buffer, { mode: 0o600 });
  return fileName;
}

async function removeExportFileQuietly(root: string, fileName: string): Promise<void> {
  await rm(path.join(root, fileName), { force: true }).catch(() => {});
}

export async function createAnalyticsExportJob(
  pool: DbPool,
  auth: AuthContext,
  body: unknown,
  options: ExportOptions = {}
): Promise<{ export: ExportDto; idempotentReplay: boolean }> {
  const input = validateCreateInput(body, ANALYTICS_REPORT_TYPES);
  return createExportJob(pool, auth, input, options, async () => {
    const spec = await buildAnalyticsExport(
      pool,
      auth,
      input.reportType as AnalyticsReportType,
      input.params
    );
    return { columns: spec.columns, rows: spec.rows, sheetName: spec.reportTitle };
  });
}

export async function createAuditExportJob(
  pool: DbPool,
  auth: AuthContext,
  body: unknown,
  options: ExportOptions = {}
): Promise<{ export: ExportDto; idempotentReplay: boolean }> {
  // `/api/admin/ops/audit-exports` is audit-only: reportType defaults to AUDIT_LOGS.
  const normalized =
    body && typeof body === 'object' && !Array.isArray(body)
      ? { ...(body as Record<string, unknown>), reportType: (body as Record<string, unknown>).reportType ?? 'AUDIT_LOGS' }
      : body;
  const input = validateCreateInput(normalized, ['AUDIT_LOGS']);
  return createExportJob(pool, auth, input, options, async () => buildAuditExportData(pool, input.params));
}

async function createExportJob(
  pool: DbPool,
  auth: AuthContext,
  input: {
    reportType: ExportReportType;
    format: ExportFormat;
    idempotencyKey: string;
    params: Record<string, unknown>;
  },
  options: ExportOptions,
  build: () => Promise<{ columns: ExportColumn[]; rows: ExportRow[]; sheetName: string }>
): Promise<{ export: ExportDto; idempotentReplay: boolean }> {
  const root = options.exportRoot ?? resolveExportRoot();
  const scope: 'SELF' | 'ALL' = hasReadAll(auth) ? 'ALL' : 'SELF';
  const digest = exportParamsDigest({ reportType: input.reportType, format: input.format, scope, params: input.params });
  const existing = await pool.query<ExportRowDb>(
    'SELECT * FROM report_exports WHERE requested_by_user_id = $1 AND idempotency_key = $2',
    [auth.user.id, input.idempotencyKey]
  );
  if (existing.rows[0]) {
    const existingDigest = exportParamsDigest({
      reportType: existing.rows[0].report_type,
      format: existing.rows[0].format,
      scope: existing.rows[0].scope,
      params: existing.rows[0].params ?? {},
    });
    if (existingDigest === digest) return { export: toExportDto(existing.rows[0]), idempotentReplay: true };
    throw conflict('idempotency_conflict', 'This idempotencyKey was already used with different export parameters.');
  }
  const built = await build();
  if (built.rows.length > EXPORT_MAX_ROWS) {
    throw bad('export_too_large', `Export would contain ${built.rows.length} rows (max ${EXPORT_MAX_ROWS}); narrow the filters.`);
  }
  const buffer =
    input.format === 'XLSX'
      ? buildXlsx(built.columns, built.rows, { sheetName: built.sheetName })
      : buildCsv(built.columns, built.rows);
  const id = randomUUID();
  const fileName = await writeExportFile(root, id, input.format, buffer);
  const fileSha = sha256Hex(buffer);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + EXPORT_TTL_DAYS * 86_400_000);
  const mimeType =
    input.format === 'XLSX'
      ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      : 'text/csv';
  try {
    return await withTransaction(pool, async client => {
      const inserted = await client.query<ExportRowDb>(
        `INSERT INTO report_exports
          (id, report_type, format, scope, requested_by_user_id, requested_by_label, idempotency_key,
           params, params_digest, status, file_storage_key, file_mime_type, file_sha256, file_byte_size,
           row_count, expires_at, completed_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, 'completed', $10, $11, $12, $13, $14, $15, $16)
         ON CONFLICT (requested_by_user_id, idempotency_key) DO NOTHING
         RETURNING *`,
        [
          id,
          input.reportType,
          input.format,
          scope,
          auth.user.id,
          auth.user.username,
          input.idempotencyKey,
          JSON.stringify(input.params),
          digest,
          fileName,
          mimeType,
          fileSha,
          buffer.length,
          built.rows.length,
          expiresAt,
          now,
        ]
      );
      if (!inserted.rows[0]) {
        // Concurrent replay: compare with the winning row and remove our orphan file.
        const winner = await client.query<ExportRowDb>(
          'SELECT * FROM report_exports WHERE requested_by_user_id = $1 AND idempotency_key = $2',
          [auth.user.id, input.idempotencyKey]
        );
        const winnerRow = winner.rows[0];
        const winnerDigest = winnerRow
          ? exportParamsDigest({
              reportType: winnerRow.report_type,
              format: winnerRow.format,
              scope: winnerRow.scope,
              params: winnerRow.params ?? {},
            })
          : null;
        if (winnerRow && winnerDigest === digest) return { export: toExportDto(winnerRow), idempotentReplay: true };
        throw conflict('idempotency_conflict', 'This idempotencyKey was already used with different export parameters.');
      }
      const row = inserted.rows[0];
      await writeAudit(client, {
        actorType: 'internal',
        actorId: auth.user.id,
        actorLabel: auth.user.username,
        action: input.reportType === 'AUDIT_LOGS' ? 'AUDIT_EXPORT_CREATED' : 'ANALYTICS_EXPORT_CREATED',
        targetType: 'report_export',
        targetId: id,
        details: {
          reportType: input.reportType,
          format: input.format,
          scope,
          rowCount: built.rows.length,
          fileSha256: fileSha,
          expiresAt: expiresAt.toISOString(),
        },
      });
      return { export: toExportDto(row), idempotentReplay: false };
    });
  } catch (error) {
    // On validation/conflict errors before a valid row exists, remove the orphan file.
    const still = await pool.query('SELECT 1 FROM report_exports WHERE id = $1', [id]).catch(() => ({ rowCount: 0 }));
    if (!still || still.rowCount === 0) await removeExportFileQuietly(root, fileName);
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Audit export builder
// ---------------------------------------------------------------------------

async function buildAuditExportData(
  pool: DbPool,
  rawParams: Record<string, unknown>
): Promise<{ columns: ExportColumn[]; rows: ExportRow[]; sheetName: string }> {
  const params = rawParams;
  const clauses: string[] = ['TRUE'];
  const values: unknown[] = [];
  const addDate = (key: string, field: string, op: '>=' | '<') => {
    const raw = params[key];
    if (raw === undefined || raw === null || raw === '') return;
    if (typeof raw !== 'string' || !/^\d{4}-\d{2}-\d{2}(T[0-9:.Z+-]+)?$/.test(raw)) {
      throw bad('invalid_params', `${field} must be YYYY-MM-DD or an ISO timestamp.`);
    }
    const date = new Date(raw);
    if (!Number.isFinite(date.getTime())) throw bad('invalid_params', `${field} is invalid.`);
    values.push(date.toISOString());
    clauses.push(`created_at ${op} $${values.length}::timestamptz`);
  };
  addDate('from', 'from', '>=');
  addDate('to', 'to', '<');
  for (const [key, column] of [
    ['action', 'action'],
    ['targetType', 'target_type'],
    ['targetId', 'target_id'],
    ['source', 'source'],
  ] as const) {
    const raw = params[key];
    if (raw === undefined || raw === null || raw === '') continue;
    if (typeof raw !== 'string' || raw.length > 160) throw bad('invalid_params', `${key} is invalid.`);
    values.push(raw);
    clauses.push(`${column} = $${values.length}`);
  }
  if (params.actor !== undefined && params.actor !== null && params.actor !== '') {
    if (typeof params.actor !== 'string' || params.actor.length > 160) throw bad('invalid_params', 'actor is invalid.');
    values.push(`%${params.actor.replace(/[\\%_]/g, m => `\\${m}`)}%`);
    clauses.push(`actor_label ILIKE $${values.length} ESCAPE '\\'`);
  }
  if (params.archived !== undefined && params.archived !== null && params.archived !== '') {
    const archived = String(params.archived);
    if (!['true', 'false'].includes(archived)) throw bad('invalid_params', 'archived must be true or false.');
    clauses.push(archived === 'true' ? 'archived_at IS NOT NULL' : 'archived_at IS NULL');
  }
  if (params.archiveRunId !== undefined && params.archiveRunId !== null && params.archiveRunId !== '') {
    if (typeof params.archiveRunId !== 'string' || !isUuid(params.archiveRunId)) {
      throw bad('invalid_params', 'archiveRunId must be a UUID.');
    }
    values.push(params.archiveRunId.toLowerCase());
    clauses.push(`archive_run_id = $${values.length}`);
  }
  if (params.privileged !== undefined && params.privileged !== null && params.privileged !== '') {
    const privileged = String(params.privileged);
    if (!['true', 'false'].includes(privileged)) throw bad('invalid_params', 'privileged must be true or false.');
    clauses.push(privileged === 'true' ? 'privileged = true' : 'privileged = false');
  }
  if (params.q !== undefined && params.q !== null && params.q !== '') {
    if (typeof params.q !== 'string' || params.q.length > 160) throw bad('invalid_params', 'q is invalid.');
    values.push(`%${params.q.replace(/[\\%_]/g, m => `\\${m}`)}%`);
    const idx = values.length;
    clauses.push(`(action ILIKE $${idx} ESCAPE '\\' OR actor_label ILIKE $${idx} ESCAPE '\\' OR COALESCE(target_id, '') ILIKE $${idx} ESCAPE '\\' OR COALESCE(target_type, '') ILIKE $${idx} ESCAPE '\\')`);
  }
  const countResult = await pool.query<{ total: number }>(
    `SELECT COUNT(*)::int AS total FROM audit_logs WHERE ${clauses.join(' AND ')}`,
    values
  );
  if ((countResult.rows[0]?.total ?? 0) > AUDIT_EXPORT_MAX_ROWS) {
    throw new HttpError(400, 'export_too_large', `Export would contain ${countResult.rows[0].total} rows (max ${AUDIT_EXPORT_MAX_ROWS}); narrow the filters.`);
  }
  const result = await pool.query<{
    id: string;
    created_at: Date;
    actor_type: string;
    actor_label: string;
    actor_role: string | null;
    action: string;
    target_type: string | null;
    target_id: string | null;
    reason: string | null;
    source: string | null;
    privileged: boolean | null;
    details: unknown;
    before_data: unknown;
    after_data: unknown;
    on_behalf_of_user_id: string | null;
    step_up_challenge_id: string | null;
  }>(
    `SELECT id, created_at, actor_type, actor_label, actor_role, action, target_type, target_id,
            reason, source, privileged, details, before_data, after_data, on_behalf_of_user_id,
            step_up_challenge_id
     FROM audit_logs WHERE ${clauses.join(' AND ')}
     ORDER BY created_at DESC, id DESC LIMIT ${AUDIT_EXPORT_MAX_ROWS}`,
    values
  );
  const columns: ExportColumn[] = [
    { key: 'auditId', header: 'audit_id' },
    { key: 'createdAt', header: 'created_at' },
    { key: 'actorType', header: 'actor_type' },
    { key: 'actorLabel', header: 'actor_label' },
    { key: 'actorRole', header: 'actor_role' },
    { key: 'action', header: 'action' },
    { key: 'targetType', header: 'target_type' },
    { key: 'targetId', header: 'target_id' },
    { key: 'reason', header: 'reason' },
    { key: 'source', header: 'source' },
    { key: 'privileged', header: 'privileged' },
    { key: 'details', header: 'details_masked' },
    { key: 'beforeData', header: 'before_data_masked' },
    { key: 'afterData', header: 'after_data_masked' },
    { key: 'onBehalfOfUserId', header: 'on_behalf_of_user_id' },
    { key: 'stepUpChallengeId', header: 'step_up_challenge_id' },
  ];
  const rows: ExportRow[] = result.rows.map(row => ({
    auditId: row.id,
    createdAt: row.created_at.toISOString(),
    actorType: row.actor_type,
    actorLabel: row.actor_label,
    actorRole: row.actor_role ?? '',
    action: row.action,
    targetType: row.target_type ?? '',
    targetId: row.target_id ?? '',
    reason: row.reason ?? '',
    source: row.source ?? '',
    privileged: row.privileged === null ? '' : row.privileged ? 'true' : 'false',
    details: JSON.stringify(maskSensitiveFields(row.details ?? {})),
    beforeData: JSON.stringify(maskSensitiveFields(row.before_data ?? {})),
    afterData: JSON.stringify(maskSensitiveFields(row.after_data ?? {})),
    onBehalfOfUserId: row.on_behalf_of_user_id ?? '',
    stepUpChallengeId: row.step_up_challenge_id ?? '',
  }));
  return { columns, rows, sheetName: 'Audit logs' };
}

// ---------------------------------------------------------------------------
// Listing / download
// ---------------------------------------------------------------------------

export async function listExportJobs(
  pool: DbPool,
  auth: AuthContext,
  query: { reportType?: unknown; limit?: unknown; offset?: unknown }
): Promise<{ exports: ExportDto[]; limit: number; offset: number }> {
  const limit = parseLimit(query.limit, { fallback: 50, max: 200, code: 'invalid_limit', field: 'limit' });
  let offset = 0;
  if (query.offset !== undefined && query.offset !== '') {
    offset = Number(query.offset);
    if (!Number.isInteger(offset) || offset < 0 || offset > 1_000_000) {
      throw bad('invalid_pagination', 'offset must be an integer >= 0.');
    }
  }
  const params: unknown[] = [auth.user.id];
  let typeSql = '';
  if (query.reportType !== undefined && query.reportType !== '') {
    if (typeof query.reportType !== 'string' || !(EXPORT_REPORT_TYPES as readonly string[]).includes(query.reportType)) {
      throw bad('invalid_report_type', 'reportType filter is invalid.');
    }
    params.push(query.reportType);
    typeSql = ` AND report_type = $${params.length}`;
  }
  params.push(limit, offset);
  const result = await pool.query<ExportRowDb>(
    `SELECT * FROM report_exports WHERE requested_by_user_id = $1${typeSql}
     ORDER BY created_at DESC, id DESC LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params
  );
  return { exports: result.rows.map(toExportDto), limit, offset };
}

async function loadOwnedExport(pool: DbPool, auth: AuthContext, rawId: string): Promise<ExportRowDb> {
  if (!isUuid(rawId)) throw new HttpError(404, 'export_not_found', 'Export not found.');
  const result = await pool.query<ExportRowDb>(
    'SELECT * FROM report_exports WHERE id = $1 AND requested_by_user_id = $2',
    [rawId.toLowerCase(), auth.user.id]
  );
  if (!result.rows[0]) throw new HttpError(404, 'export_not_found', 'Export not found.');
  return result.rows[0];
}

export async function getExportJob(pool: DbPool, auth: AuthContext, rawId: string): Promise<ExportDto> {
  return toExportDto(await loadOwnedExport(pool, auth, rawId));
}

export interface ExportDownload {
  export: ExportDto;
  fileName: string;
  mimeType: string;
  buffer: Buffer;
}

/**
 * Download an export: owner-only, permission re-checked by the route, scope and
 * expiry re-validated here. Expired exports are marked `expired` and return 410.
 */
export async function downloadExportJob(
  pool: DbPool,
  auth: AuthContext,
  rawId: string,
  options: ExportOptions = {}
): Promise<ExportDownload> {
  const root = options.exportRoot ?? resolveExportRoot();
  let row = await loadOwnedExport(pool, auth, rawId);
  if (row.status === 'completed' && row.expires_at && row.expires_at.getTime() <= Date.now()) {
    await pool.query(`UPDATE report_exports SET status = 'expired', updated_at = now() WHERE id = $1 AND status = 'completed'`, [row.id]);
    row = { ...row, status: 'expired' };
  }
  if (row.status === 'expired') {
    throw new HttpError(410, 'export_expired', 'This export has expired; create a new export.');
  }
  if (row.status !== 'completed' || !row.file_storage_key || !row.file_mime_type) {
    throw conflict('export_not_ready', 'The export file is not available.');
  }
  // Scope can only narrow over time (e.g. a manager's read-all grant revoked).
  if (row.scope === 'ALL' && !hasReadAll(auth)) {
    throw new HttpError(403, 'forbidden', 'Your current scope no longer covers this export.');
  }
  const storageKey = row.file_storage_key;
  if (storageKey.includes('/') || storageKey.includes('\\') || storageKey.includes('..')) {
    throw new HttpError(500, 'export_storage_invalid', 'Export storage reference is invalid.');
  }
  let buffer: Buffer;
  try {
    buffer = await readFile(path.join(root, storageKey));
  } catch {
    throw new HttpError(410, 'export_file_missing', 'The export file is no longer available; create a new export.');
  }
  const actualSha = sha256Hex(buffer);
  if (row.file_sha256 && actualSha !== row.file_sha256) {
    throw new HttpError(500, 'export_integrity_failed', 'The export file failed integrity verification.');
  }
  await writeAudit(pool, {
    actorType: 'internal',
    actorId: auth.user.id,
    actorLabel: auth.user.username,
    action: 'EXPORT_DOWNLOADED',
    targetType: 'report_export',
    targetId: row.id,
    details: { reportType: row.report_type, format: row.format, scope: row.scope, fileSha256: row.file_sha256 },
  });
  const extension = exportExtension(row.format);
  return {
    export: toExportDto(row),
    fileName: `aoking-${row.report_type.toLowerCase().replace(/_/g, '-')}-${row.id}.${extension}`,
    mimeType: row.file_mime_type,
    buffer,
  };
}

/** Route helper: accept the audit-export report only when caller holds audit.export. */
export function canDownloadReport(
  permissions: readonly string[],
  reportType: ExportReportType
): boolean {
  return reportType === 'AUDIT_LOGS'
    ? permissions.includes('audit.export')
    : permissions.includes('analytics.export');
}
