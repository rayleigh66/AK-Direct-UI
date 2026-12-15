#!/usr/bin/env node
/**
 * P35 · 365-day audit archive (dry-run by default; explicit apply required).
 *
 * Encrypts audit_logs older than `--days` (default 365) into an
 * AES-256-GCM archive file + manifest. It NEVER deletes or updates audit rows:
 * retention requires archived evidence to stay recoverable and critical
 * finance/order/inventory evidence is never deleted by this script. Marking
 * `audit_logs.archived_at` / `audit_archive_runs` rows is a maintenance-role
 * step (not performed here; runtime roles cannot update audit_logs).
 *
 * Usage:
 *   node scripts/v1/archive-audit.mjs [--days=365] [--out=./backups/audit]
 *                                     [--apply --confirm=ARCHIVE-AUDIT]
 *                                     [--database-url=postgres://...]
 * Env: DATABASE_URL (read-only SELECT is enough), SECURITY_ENCRYPTION_KEY
 *      (required for --apply; never printed/logged).
 * Exit codes: 0 ok/dry-run, 1 failure, 2 unsafe/incomplete invocation.
 */

import { createCipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import pg from 'pg';

const CONFIRMATION = 'ARCHIVE-AUDIT';
const KEY_PURPOSE = 'aoking:audit-archive:v1';
const PAGE_SIZE = 500;

function parseArgs(argv) {
  const options = { days: 365, out: './backups/audit', apply: false, confirm: null, databaseUrl: null };
  for (const arg of argv) {
    if (arg === '--apply') options.apply = true;
    else if (arg.startsWith('--days=')) options.days = Number(arg.slice(7));
    else if (arg.startsWith('--out=')) options.out = arg.slice(6);
    else if (arg.startsWith('--confirm=')) options.confirm = arg.slice(10);
    else if (arg.startsWith('--database-url=')) options.databaseUrl = arg.slice(15);
    else if (arg === '--help' || arg === '-h') {
      console.log('Usage: node scripts/v1/archive-audit.mjs [--days=365] [--out=./backups/audit] [--apply --confirm=ARCHIVE-AUDIT] [--database-url=...]');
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

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const databaseUrl = options.databaseUrl ?? process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error('DATABASE_URL (or --database-url) is required.');
    process.exit(2);
  }
  if (options.apply) {
    if (options.confirm !== CONFIRMATION) {
      console.error(`--apply requires --confirm=${CONFIRMATION}.`);
      process.exit(2);
    }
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
    note: 'Audit rows are never deleted or updated by this script; archive marking is a maintenance-role step.',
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
    ciphertext: Buffer.concat([ciphertext]).toString('base64url'),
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
  console.log(JSON.stringify({ ...summary, applied: true, archivePath, manifestPath, plaintextSha256: sha256, archiveBytes: manifest.archiveBytes }, null, 2));
}

main().catch(error => {
  console.error(`archive-audit failed: ${error instanceof Error ? error.message : 'unknown error'}`);
  process.exit(1);
});
