#!/usr/bin/env node
/**
 * Production configuration preflight (P37 / R08).
 *
 * This script validates a proposed production deployment file without printing
 * any secret values and without contacting a database or deploying anything.
 * Real deployment and DNS/TLS/backup/notification credentials remain an Owner
 * gate. Usage:
 *
 *   node scripts/v1/prod-preflight.mjs .env.production
 *   node scripts/v1/prod-preflight.mjs --env-file .env.production
 *
 * Defaults to .env.production when no file is supplied. Process environment
 * variables override values from the file so CI can validate a rendered env.
 */
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

const args = process.argv.slice(2);
const explicitFile = args.find(arg => !arg.startsWith('--'));
const envFile = explicitFile ?? (args.includes('--env-file') ? args[args.indexOf('--env-file') + 1] : '.env.production');

function parseEnvFile(path) {
  if (!existsSync(path)) return {};
  const values = {};
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const match = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(trimmed);
    if (!match) continue;
    let value = match[2];
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    values[match[1]] = value;
  }
  return values;
}

const fileValues = parseEnvFile(envFile);
const env = { ...fileValues, ...process.env };
const failures = [];
const warnings = [];
const fail = message => failures.push(message);
const warn = message => warnings.push(message);
const value = key => (env[key] ?? '').trim();

function requireValue(key) {
  const current = value(key);
  if (!current) fail(`${key} is required.`);
  return current;
}

function requireStrongSecret(key, minimum = 20) {
  const current = requireValue(key);
  if (!current) return current;
  if (current.length < minimum) fail(`${key} must be at least ${minimum} characters.`);
  if (/^(change-me|changeme|password|secret|admin|aoking|example|test|placeholder|default)/i.test(current)) {
    fail(`${key} still looks like a placeholder.`);
  }
  return current;
}

function decodeDatabaseUrl(key) {
  const raw = requireValue(key);
  if (!raw) return null;
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    fail(`${key} must be a valid postgres URL.`);
    return null;
  }
  if (!['postgres:', 'postgresql:'].includes(parsed.protocol)) fail(`${key} must use postgres://.`);
  if (!parsed.hostname || parsed.pathname.replace(/^\//, '') === '') fail(`${key} must include host and database.`);
  if (['localhost', '127.0.0.1', '::1', '[::1]'].includes(parsed.hostname)) {
    fail(`${key} must not point at a loopback address in production.`);
  }
  if (!parsed.password || parsed.password.length < 16) fail(`${key} must contain a strong password (16+ chars).`);
  if (/change-me|changeme|example|placeholder|default/i.test(parsed.password ?? '')) {
    fail(`${key} still contains a placeholder password.`);
  }
  return parsed;
}

const domain = requireValue('DOMAIN');
if (domain) {
  if (domain === ':80' || /^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(:\d+)?$/.test(domain)) {
    fail('DOMAIN must be the Owner-approved public hostname, not loopback.');
  }
  if (/example\.(com|test|invalid)$|\.local$/i.test(domain)) fail('DOMAIN still looks like an example/local hostname.');
  if (!/^[A-Za-z0-9.-]+$/.test(domain)) fail('DOMAIN must be a bare hostname (no scheme, path or port).');
}

if (value('NODE_ENV') !== 'production') fail('NODE_ENV must be production.');
if (value('COOKIE_SECURE') !== 'true') fail('COOKIE_SECURE must be true in production.');
if (value('VITE_REAL_AUTH') !== 'true') fail('VITE_REAL_AUTH must be true; production must not serve the Mock workspace.');
if (value('VITE_DEPLOYMENT_ENV') !== 'production') fail('VITE_DEPLOYMENT_ENV must be production.');

for (const key of ['POSTGRES_DB', 'POSTGRES_USER', 'RUNTIME_DB_USER']) {
  const current = requireValue(key);
  if (current && !/^[a-z_][a-z0-9_]{0,62}$/.test(current)) {
    fail(`${key} must be a lowercase PostgreSQL identifier.`);
  }
  if (current && /^(change-me|postgres|admin|root|test|example)$/i.test(current)) {
    fail(`${key} still uses a placeholder/default name.`);
  }
}
if (value('RUNTIME_DB_USER') && value('RUNTIME_DB_USER') === value('POSTGRES_USER')) {
  fail('RUNTIME_DB_USER must differ from POSTGRES_USER.');
}
const ownerPassword = requireStrongSecret('POSTGRES_PASSWORD', 24);
const runtimePassword = requireStrongSecret('RUNTIME_DB_PASSWORD', 24);
if (ownerPassword && runtimePassword && ownerPassword === runtimePassword) {
  fail('RUNTIME_DB_PASSWORD must differ from POSTGRES_PASSWORD.');
}
const ownerUrl = decodeDatabaseUrl('MIGRATION_DATABASE_URL');
const runtimeUrl = decodeDatabaseUrl('DATABASE_URL');
if (ownerUrl && runtimeUrl) {
  if (decodeURIComponent(ownerUrl.username) === decodeURIComponent(runtimeUrl.username)) {
    fail('DATABASE_URL must use a different database role than MIGRATION_DATABASE_URL.');
  }
  if (ownerUrl.pathname !== runtimeUrl.pathname || ownerUrl.hostname !== runtimeUrl.hostname) {
    fail('DATABASE_URL and MIGRATION_DATABASE_URL must target the same database/host.');
  }
}

const sessions = [
  ['INTERNAL_SESSION_IDLE_HOURS', '0.5'],
  ['INTERNAL_SESSION_ABSOLUTE_HOURS', '12'],
  ['CUSTOMER_SESSION_IDLE_HOURS', '24'],
  ['CUSTOMER_SESSION_ABSOLUTE_DAYS', '30'],
];
for (const [key, expected] of sessions) {
  const current = requireValue(key);
  if (current && Number(current) !== Number(expected)) {
    fail(`${key} must be ${expected} for the frozen R08-Q03 policy (got ${current}).`);
  }
}

const securityKey = requireValue('SECURITY_ENCRYPTION_KEY');
if (securityKey) {
  const decoded = Buffer.from(securityKey, 'base64');
  const isHex = /^[0-9a-fA-F]{64}$/.test(securityKey);
  if (!isHex && decoded.length !== 32) {
    fail('SECURITY_ENCRYPTION_KEY must be 32 random bytes encoded as base64 or 64 hex characters.');
  }
  if (/change-me|example|test|secret/i.test(securityKey)) fail('SECURITY_ENCRYPTION_KEY still looks like a placeholder.');
}

const backupDir = value('BACKUP_HOST_DIR') || './backups';
if (resolve(backupDir).startsWith(resolve(process.cwd()))) {
  warn(`BACKUP_HOST_DIR (${backupDir}) is inside the repository; production should use a dedicated host path and an Owner-approved encrypted offsite destination.`);
}
if (!value('OFFSITE_BACKUP_TARGET')) {
  warn('OFFSITE_BACKUP_TARGET is not set; encrypted offsite backup remains an Owner gate.');
}

for (const key of ['WECOM_WEBHOOK_URL', 'WECOM_BOT_ID', 'WECOM_BOT_SECRET', 'SMTP_HOST', 'SMTP_PASSWORD', 'AUDIT_ARCHIVE_KEY', 'MONITOR_ALERT_URL']) {
  if (!value(key)) warn(`${key} is not configured; the corresponding external channel stays safely disabled and is an Owner/environment gate.`);
}

const productionOverlay = 'deploy/docker-compose.production.yml';
if (!existsSync(productionOverlay)) fail(`${productionOverlay} is missing.`);
else {
  const overlay = readFileSync(productionOverlay, 'utf8');
  if (!/VITE_REAL_AUTH:\s*["']?true/.test(overlay)) fail('Production overlay must build with VITE_REAL_AUTH=true.');
  if (!/VITE_DEPLOYMENT_ENV:\s*["']?production/.test(overlay)) fail('Production overlay must build with VITE_DEPLOYMENT_ENV=production.');
}
if (!existsSync('deploy/Caddyfile.production')) fail('deploy/Caddyfile.production is missing.');

if (warnings.length) {
  console.warn('Warnings (non-blocking, external/owner gates):');
  for (const message of warnings) console.warn(`  - ${message}`);
}
if (failures.length) {
  console.error(`Production preflight FAILED with ${failures.length} issue(s):`);
  for (const message of failures) console.error(`  - ${message}`);
  process.exit(1);
}
console.log('Production preflight passed (no secrets printed, no deployment performed).');
console.log(`Environment file: ${envFile}${existsSync(envFile) ? '' : ' (not found; process environment used)'}`);
