#!/usr/bin/env node
/**
 * P35 · 365-day audit archive (dry-run by default; explicit apply required).
 *
 * Encrypts audit_logs older than `--days` (default 365) into an
 * AES-256-GCM archive file + manifest. It NEVER deletes audit rows:
 * critical finance/order/inventory evidence stays recoverable.
 *
 * Two steps, both opt-in:
 *   1) `--apply --confirm=ARCHIVE-AUDIT` writes the encrypted archive + manifest
 *      (read-only SELECT on DATABASE_URL is enough).
 *   2) `--record-run` (requires `--apply` and an `ARCHIVE_DATABASE_URL` with
 *      maintenance/owner privileges) writes back the archive bookkeeping in
 *      one transaction: inserts/updates `audit_archive_runs` (completed,
 *      storage key, sha256, manifest, row_count), inserts `audit_archive_items`
 *      and sets `audit_logs.archived_at` / `archive_run_id`. It does NOT delete
 *      or modify audit content. The runtime API role intentionally cannot
 *      UPDATE audit_logs, so this step must use the maintenance role.
 *      Pass `--run-id=<uuid>` to complete a pending run created via
 *      `POST /api/admin/ops/audit-archives`; otherwise a completed run is
 *      created.
 *
 * Usage:
 *   node scripts/v1/archive-audit.mjs [--days=365] [--out=./backups/audit]
 *        [--apply --confirm=ARCHIVE-AUDIT]
 *        [--record-run --archive-database-url=... [--run-id=<uuid>] [--category=STANDARD]]
 *        [--database-url=postgres://...]
 * Env: DATABASE_URL (read-only SELECT is enough), SECURITY_ENCRYPTION_KEY
 *      (required for --apply; never printed/logged), ARCHIVE_DATABASE_URL
 *      (maintenance role; only for --record-run).
 * Exit codes: 0 ok/dry-run, 1 failure, 2 unsafe/incomplete invocation.
 */

import { createCipheriv, createHash, hkdfSync, randomBytes, randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import pg from 'pg';

const CONFIRMATION = 'ARCHIVE-AUDIT';
const KEY_PURPOSE = 'aoking:audit-archive:v1';
const PAGE_SIZE = 500;

function usage() {
  console.log(
    'Usage: node scripts/v1/archive-audit.mjs [--days=365] [--out=./backups/audit] ' +
      '[--apply --confirm=ARCHIVE-AUDIT] [--record-run --archive-database-url=...] ' +
      '[--run-id=<uuid>] [--category=STANDARD] [--database-url=...]'
  );
}

function parseArgs(argv) {
  const options = {
    days: 365,
    out: './backups/audit',
    apply: false,
    confirm: null,
    databaseUrl: null,
    recordRun: false,
    runId: null,
    category: 'STANDARD',
    archiveDatabaseUrl: null,
  };
  for (const arg of argv) {
    if (arg === '--apply') options.apply = true;
    else if (arg === '--record-run') options.recordRun = true;
    else if (arg.startsWith('--days=')) options.days = Number(arg.slice(7));
    else if (arg.startsWith('--out=')) options.out = arg.slice(6);
    else if (arg.startsWith('--confirm=')) options.confirm = arg.slice(10);
    else if (arg.startsWith('--database-url=')) options.databaseUrl = arg.slice(15);
    else if (arg.startsWith('--archive-database-url=')) options.archiveDatabaseUrl = arg.slice(23);
    else if (arg.startsWith('--run-id=')) options.runId = arg.slice(9);
    else if (arg.startsWith('--category=')) options.category = arg.slice(11);
    else if (arg === '--help' || arg === '-h') {
      usage();
      process.exit(0);
    } else {
      console.error(`Unknown argument: ${arg}`);
      process.exit(2);
    }
  }
  if (!Number.isInteger(options.days) || options.days < 30 || options.days > 3650) {
    console.error('--days must be an integer between 30 and 3650.');
    process.exit(2);
  }
  if (options.runId !== null && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(options.runId)) {
    console.error('--run-id must be a UUID.');
    process.exit(2);
  }
  if (options.recordRun && !options.apply) {
    console.error('--record-run requires --apply --confirm=ARCHIVE-AUDIT (no archive exists otherwise).');
    process.exit(2);
  }
  return options;
}

function resolveKey() {
  const raw = (process.env.SECURITY_ENCRYPTION_KEY ?? '').trim();
  if (!raw) throw new Error('SECURITY_ENCRYPTION_KEY is required for --apply; no default key exists.');
  let master;
  if (/^[0-9a-fA-F]{64}$/.test(raw)) master = Buffer.from(raw, 'hex');
  else {
    const normalized = raw.replace(/-/g, '+').replace(/_/g, '/');
    const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
    master = Buffer.from(padded, 'base64');
    if (master.toString('base64') !== padded) throw new Error('SECURITY_ENCRYPTION_KEY is not valid base64/hex.');
  }
  if (master.length !== 32) throw new Error('SECURITY_ENCRYPTION_KEY must decode to 32 bytes.');
  return Buffer.from(hkdfSync('sha256', master, Buffer.from('aoking-direct:security-key:v1'), Buffer.from(KEY_PURPOSE), 32));
}

async function loadAuditRows(client, cutoff) {
  const rows = [];
  let cursor = null;
  for (;;) {
    const params = [cutoff, PAGE_SIZE];
    let cursorSql = '';
    if (cursor) {
      params.push(cursor.createdAt, cursor.id);
      cursorSql = 'AND (created_at, id) > ($3::timestamptz, $4::uuid)';
    }
    const result = await client.query(
      `SELECT id, actor_type, actor_id, actor_label, actor_role, action, target_type, target_id,
              details, reason, session_id, request_id, ip_hash, user_agent_hash, on_behalf_of_user_id,
              step_up_challenge_id, privileged, source, before_data, after_data, created_at
       FROM audit_logs
       WHERE created_at < $1::timestamptz AND archived_at IS NULL ${cursorSql}
       ORDER BY created_at ASC, id ASC LIMIT $2`,
      params
    );
    if (result.rows.length === 0) break;
    for (const row of result.rows) {
      rows.push(row);
      cursor = { createdAt: row.created_at.toISOString(), id: row.id };
    }
    if (result.rows.length < PAGE_SIZE) break;
  }
  return rows;
}

/**
 * Write back archive bookkeeping using the maintenance/owner database role.
 * Never deletes or edits audit content; only sets archived_at/archive_run_id.
 */
async function recordArchiveRun(options, rows, manifest) {
  const maintenanceUrl = options.archiveDatabaseUrl ?? process.env.ARCHIVE_DATABASE_URL;
  if (!maintenanceUrl) {
    throw new Error(
      '--record-run requires --archive-database-url or ARCHIVE_DATABASE_URL with maintenance/owner privileges (runtime role cannot update audit_logs).'
    );
  }
  const client = new pg.Client({ connectionString: maintenanceUrl, connectionTimeoutMillis: 5000 });
  await client.connect();
  try {
    await client.query('BEGIN');
    let runId;
    let triggeredBy = null;
    if (options.runId) {
      runId = options.runId.toLowerCase();
      const existing = await client.query(
        `SELECT id, status, triggered_by_user_id, period_start, period_end FROM audit_archive_runs WHERE id = $1 FOR UPDATE`,
        [runId]
      );
      if (!existing.rows[0]) throw new Error(`archive run ${runId} does not exist`);
      if (!['pending', 'running', 'failed'].includes(existing.rows[0].status)) {
        throw new Error(`archive run ${runId} is ${existing.rows[0].status}; only pending/running/failed runs can be completed`);
      }
      triggeredBy = existing.rows[0].triggered_by_user_id;
    } else {
      runId = randomUUID();
      const policy = await client.query('SELECT category FROM audit_retention_policies WHERE category = $1', [options.category]);
      if (!policy.rows[0]) throw new Error(`unknown audit retention category: ${options.category}`);
    }
    const now = new Date();
    const periodStart = manifest.periodStart ? new Date(manifest.periodStart) : new Date(manifest.cutoff);
    const periodEnd = manifest.periodEnd ? new Date(manifest.periodEnd) : new Date(manifest.cutoff);
    const safePeriodStart = periodStart.getTime() < periodEnd.getTime() ? periodStart : new Date(periodEnd.getTime() - 1000);
    const manifestJson = JSON.stringify(manifest);
    if (options.runId) {
      await client.query(
        `UPDATE audit_archive_runs
         SET status = 'completed', row_count = $2, archive_storage_key = $3, archive_sha256 = $4,
             encryption_key_ref = $5, manifest = $6::jsonb, started_at = COALESCE(started_at, $7),
             completed_at = $7, error_code = NULL, period_start = $8, period_end = $9
         WHERE id = $1`,
        [runId, rows.length, manifest.archiveFile, manifest.plaintextSha256, manifest.keyRef, manifestJson, now, safePeriodStart, periodEnd]
      );
    } else {
      await client.query(
        `INSERT INTO audit_archive_runs
          (id, category, period_start, period_end, status, row_count, archive_storage_key, archive_sha256,
           encryption_key_ref, manifest, started_at, completed_at, triggered_by_user_id)
         VALUES ($1, $2, $3, $4, 'completed', $5, $6, $7, $8, $9::jsonb, $10, $10, $11)`,
        [runId, options.category, safePeriodStart, periodEnd, rows.length, manifest.archiveFile, manifest.plaintextSha256, manifest.keyRef, manifestJson, now, triggeredBy]
      );
    }
    for (const row of rows) {
      await client.query(
        `INSERT INTO audit_archive_items (archive_run_id, audit_log_id, audit_created_at)
         VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
        [runId, row.id, row.created_at]
      );
      await client.query(
        `UPDATE audit_logs SET archived_at = $2, archive_run_id = $3
         WHERE id = $1 AND archived_at IS NULL AND archive_run_id IS NULL`,
        [row.id, now, runId]
      );
    }
    await client.query(
      `INSERT INTO audit_logs (id, actor_type, actor_label, action, target_type, target_id, details)
       VALUES (gen_random_uuid(), 'system', 'archive-audit', 'AUDIT_ARCHIVE_COMPLETED', 'audit_archive_run', $1, $2::jsonb)`,
      [runId, JSON.stringify({ rowCount: rows.length, archiveSha256: manifest.plaintextSha256, archiveBytes: manifest.archiveBytes })]
    );
    await client.query('COMMIT');
    return runId;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    await client.end().catch(() => {});
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const databaseUrl = options.databaseUrl ?? process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error('DATABASE_URL (or --database-url) is required.');
    process.exit(2);
  }
  if (options.apply && options.confirm !== CONFIRMATION) {
    console.error(`--apply requires --confirm=${CONFIRMATION}.`);
    process.exit(2);
  }
  if (options.recordRun && !(options.archiveDatabaseUrl ?? process.env.ARCHIVE_DATABASE_URL)) {
    console.error('--record-run requires --archive-database-url or ARCHIVE_DATABASE_URL.');
    process.exit(2);
  }
  const cutoff = new Date(Date.now() - options.days * 86_400_000);
  const client = new pg.Client({ connectionString: databaseUrl, connectionTimeoutMillis: 5000 });
  await client.connect();
  let rows;
  try {
    rows = await loadAuditRows(client, cutoff.toISOString());
  } finally {
    await client.end().catch(() => {});
  }
  const summary = {
    component: 'archive-audit',
    mode: options.apply ? 'apply' : 'dry-run',
    retentionDays: options.days,
    cutoff: cutoff.toISOString(),
    eligibleRows: rows.length,
    deletesAuditRows: false,
    recordRun: options.recordRun,
    note: 'Audit rows are never deleted by this script; record-run only sets archived_at/archive_run_id via the maintenance role.',
  };
  if (!options.apply) {
    console.log(JSON.stringify({ ...summary, applied: false, hint: 'Re-run with --apply --confirm=ARCHIVE-AUDIT' }, null, 2));
    return;
  }
  const key = resolveKey();
  const payload = JSON.stringify({
    schema: 'aoking-audit-archive:v1',
    cutoff: cutoff.toISOString(),
    generatedAt: new Date().toISOString(),
    rowCount: rows.length,
    rows,
  });
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
  const ciphertext = Buffer.concat([cipher.update(payload, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  const sha256 = createHash('sha256').update(payload, 'utf8').digest('hex');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const outDir = path.resolve(options.out);
  await mkdir(outDir, { recursive: true });
  const archivePath = path.join(outDir, `audit-archive-${stamp}.json.enc`);
  const manifestPath = path.join(outDir, `audit-archive-${stamp}.manifest.json`);
  const envelope = JSON.stringify({
    version: 'v1',
    algorithm: 'aes-256-gcm',
    keyRef: `hkdf:${KEY_PURPOSE}`,
    iv: iv.toString('base64url'),
    tag: tag.toString('base64url'),
    ciphertext: ciphertext.toString('base64url'),
  });
  await writeFile(archivePath, envelope, { mode: 0o600 });
  const manifest = {
    schema: 'aoking-audit-archive-manifest:v1',
    archiveFile: path.basename(archivePath),
    archiveBytes: Buffer.byteLength(envelope, 'utf8'),
    plaintextSha256: sha256,
    rowCount: rows.length,
    cutoff: cutoff.toISOString(),
    periodStart: rows.length > 0 ? rows[0].created_at.toISOString() : null,
    periodEnd: rows.length > 0 ? rows[rows.length - 1].created_at.toISOString() : null,
    createdAt: new Date().toISOString(),
    keyRef: `hkdf:${KEY_PURPOSE}`,
    deletionPerformed: false,
  };
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2), { mode: 0o600 });
  let archiveRunId = null;
  if (options.recordRun) {
    archiveRunId = await recordArchiveRun(options, rows, manifest);
  }
  console.log(
    JSON.stringify(
      {
        ...summary,
        applied: true,
        archivePath,
        manifestPath,
        plaintextSha256: sha256,
        archiveBytes: manifest.archiveBytes,
        archiveRunId,
      },
      null,
      2
    )
  );
}

main().catch(error => {
  console.error(`archive-audit failed: ${error instanceof Error ? error.message : 'unknown error'}`);
  process.exit(1);
});
