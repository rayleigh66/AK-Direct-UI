#!/usr/bin/env node
/**
 * Production configuration preflight (P37 / R08 / RC hardening).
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
 *
 * RC hardening (task-31/G):
 *  - TRUST_PROXY must be 1 (or omitted only when deploy/docker-compose.production.yml
 *    pins TRUST_PROXY: "1");
 *  - SECURITY_ENCRYPTION_KEY must decode to 32 bytes with >= 8 distinct byte
 *    values and must not look like a placeholder (mirrors security/keys.ts);
 *  - release provenance: RELEASE_MANIFEST (validated against the working tree
 *    migrations, git clean/head shape, Real-only build flags and image digests)
 *    or digest-pinned API_IMAGE/WEB_IMAGE/MIGRATE_IMAGE references
 *    (`name@sha256:<64 hex>`); when a manifest is supplied env images/digests
 *    must agree with it;
 *  - production overlay must pin COOKIE_SECURE, 0.5h/12h internal session
 *    ceilings, TRUST_PROXY=1, SECURITY_ENCRYPTION_KEY injection and Real-only
 *    build flags; deploy/Caddyfile.production must exist;
 *  - external channels / offsite backup / backup key remain explicit Owner
 *    warnings (no secrets printed, nothing sent).
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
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

const HEX64 = /^[0-9a-f]{64}$/;
const DIGEST_REF = /^[^\s@]+@sha256:[0-9a-f]{64}$/;

function decodeSecurityKey(raw) {
  const compact = raw.trim().replace(/\s+/g, '');
  if (!compact) return null;
  if (/^[0-9a-fA-F]{64}$/.test(compact)) return Buffer.from(compact, 'hex');
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(compact)) {
    fail('SECURITY_ENCRYPTION_KEY must be 32 random bytes encoded as base64 or 64 hex characters.');
    return null;
  }
  const normalized = compact.replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/, '');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  const decoded = Buffer.from(padded, 'base64');
  if (decoded.toString('base64') !== padded) {
    fail('SECURITY_ENCRYPTION_KEY is not valid base64.');
    return null;
  }
  return decoded;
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

// TRUST_PROXY: the production overlay pins 1 (single Caddy reverse proxy).
// An explicit non-1 value in the environment is rejected; omission is allowed
// only because the overlay pins it (checked below). Never "true" in production.
const trustProxy = value('TRUST_PROXY');
if (trustProxy && trustProxy !== '1') {
  fail(`TRUST_PROXY must be 1 behind the single Caddy reverse proxy in production (got ${trustProxy}).`);
}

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
  const decoded = decodeSecurityKey(securityKey);
  if (decoded) {
    if (decoded.length !== 32) {
      fail('SECURITY_ENCRYPTION_KEY must decode to exactly 32 bytes.');
    } else if (new Set(decoded).size < 8) {
      fail('SECURITY_ENCRYPTION_KEY has insufficient entropy (fewer than 8 distinct byte values).');
    }
  }
  if (/change-me|example|test|secret|password|aoking|placeholder|default/i.test(securityKey)) {
    fail('SECURITY_ENCRYPTION_KEY still looks like a placeholder.');
  }
}

/* -------------------------------------------------------------------------- */
/* Release provenance: manifest and/or digest-pinned images                    */
/* -------------------------------------------------------------------------- */

const migrationsDir = resolve(process.cwd(), 'apps/api/migrations');
const actualMigrations = existsSync(migrationsDir)
  ? readdirSync(migrationsDir)
      .filter(name => /^\d{3}_.*\.sql$/.test(name))
      .sort()
      .map(name => ({
        version: name,
        sha256: createHash('sha256').update(readFileSync(resolve(migrationsDir, name))).digest('hex'),
      }))
  : [];

const imageFields = [
  ['API_IMAGE', 'apiImage', 'API_IMAGE_DIGEST', 'apiDigest'],
  ['WEB_IMAGE', 'webImage', 'WEB_IMAGE_DIGEST', 'webDigest'],
  ['MIGRATE_IMAGE', 'migrateImage', null, null],
];

function digestFromRef(ref) {
  const match = /@sha256:([0-9a-f]{64})$/.exec(ref);
  return match ? match[1] : null;
}

function isPlaceholderDigest(digest) {
  // Reject all-zero/all-one/repeated-hex placeholders copied from examples.
  return typeof digest !== 'string' || new Set(digest).size < 8;
}

const manifestRaw = value('RELEASE_MANIFEST');
let manifest = null;
if (manifestRaw) {
  const manifestPath = resolve(manifestRaw);
  if (!existsSync(manifestPath)) {
    fail('RELEASE_MANIFEST file not found.');
  } else {
    try {
      manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    } catch {
      fail('RELEASE_MANIFEST is not valid JSON.');
    }
  }
  if (manifest) {
    if (manifest.schema !== 'aoking-direct-release-manifest/v1') {
      fail('RELEASE_MANIFEST schema must be aoking-direct-release-manifest/v1.');
    }
    const gitHead = manifest.git?.head;
    if (typeof gitHead !== 'string' || !/^[0-9a-f]{40}$/.test(gitHead)) {
      fail('RELEASE_MANIFEST git.head must be a 40-character commit SHA.');
    }
    if (manifest.git?.dirty !== false) {
      fail('RELEASE_MANIFEST must be generated from a clean working tree (git.dirty=false).');
    }
    const build = manifest.build ?? {};
    if (build.realAuth !== 'true') fail('RELEASE_MANIFEST build.realAuth must be "true".');
    if (build.deploymentEnv !== 'production') fail('RELEASE_MANIFEST build.deploymentEnv must be "production".');
    if (typeof build.webDigest !== 'string' || !HEX64.test(build.webDigest)) {
      fail('RELEASE_MANIFEST build.webDigest must be a 64-character hex sha256 digest.');
    } else if (isPlaceholderDigest(build.webDigest)) {
      fail('RELEASE_MANIFEST build.webDigest looks like a placeholder digest.');
    }
    if (typeof build.apiDigest !== 'string' || !HEX64.test(build.apiDigest)) {
      fail('RELEASE_MANIFEST build.apiDigest must be a 64-character hex sha256 digest.');
    } else if (isPlaceholderDigest(build.apiDigest)) {
      fail('RELEASE_MANIFEST build.apiDigest looks like a placeholder digest.');
    }
    if (typeof build.migrateImage !== 'string' || !DIGEST_REF.test(build.migrateImage)) {
      fail('RELEASE_MANIFEST build.migrateImage must be a digest-pinned image reference (name@sha256:<64 hex>).');
    } else if (isPlaceholderDigest(digestFromRef(build.migrateImage))) {
      fail('RELEASE_MANIFEST build.migrateImage looks like a placeholder digest.');
    }
    for (const field of ['webImage', 'apiImage']) {
      if (typeof build[field] !== 'string' || !build[field]) {
        fail(`RELEASE_MANIFEST build.${field} is required.`);
      }
    }
    const manifestMigrations = Array.isArray(manifest.migrations?.files) ? manifest.migrations.files : null;
    if (!manifestMigrations) {
      fail('RELEASE_MANIFEST migrations.files must list every migration with its sha256.');
    } else {
      if (manifest.migrations?.count !== actualMigrations.length) {
        fail(`RELEASE_MANIFEST migrations.count (${manifest.migrations?.count}) does not match the working tree (${actualMigrations.length}).`);
      }
      const expectedLatest = actualMigrations.at(-1)?.version ?? null;
      if (manifest.migrations?.latest !== expectedLatest) {
        fail(`RELEASE_MANIFEST migrations.latest must be ${expectedLatest}.`);
      }
      for (const actual of actualMigrations) {
        const listed = manifestMigrations.find(item => item?.version === actual.version);
        if (!listed) {
          fail(`RELEASE_MANIFEST is missing migration ${actual.version}.`);
        } else if (listed.sha256 !== actual.sha256) {
          fail(`RELEASE_MANIFEST checksum mismatch for migration ${actual.version}.`);
        }
      }
      if (manifestMigrations.length !== actualMigrations.length) {
        fail('RELEASE_MANIFEST migrations.files count does not match the working tree.');
      }
    }
  }
}

// Environment image references. When a manifest is present they must agree with
// it; otherwise all three images must be digest-pinned.
for (const [envKey, manifestField, digestEnvKey, manifestDigestField] of imageFields) {
  const image = value(envKey);
  if (manifest) {
    const expected = manifest.build?.[manifestField];
    if (!image) {
      fail(`${envKey} is required when RELEASE_MANIFEST is provided.`);
    } else if (typeof expected === 'string' && image !== expected) {
      fail(`${envKey} does not match RELEASE_MANIFEST build.${manifestField}.`);
    }
    if (digestEnvKey) {
      const digest = value(digestEnvKey);
      if (digest && manifestDigestField && manifest.build?.[manifestDigestField] && digest !== manifest.build[manifestDigestField]) {
        fail(`${digestEnvKey} does not match RELEASE_MANIFEST build.${manifestDigestField}.`);
      }
      if (digest && isPlaceholderDigest(digest)) {
        fail(`${digestEnvKey} looks like a placeholder digest.`);
      }
    }
  } else {
    if (!image) {
      fail(`${envKey} is required (digest-pinned name@sha256:<64 hex> or a RELEASE_MANIFEST).`);
    } else if (!DIGEST_REF.test(image)) {
      fail(`${envKey} must be digest-pinned as name@sha256:<64 hex> when RELEASE_MANIFEST is not provided.`);
    } else if (isPlaceholderDigest(digestFromRef(image))) {
      fail(`${envKey} looks like a placeholder digest.`);
    }
    if (digestEnvKey) {
      const digest = value(digestEnvKey);
      const refDigest = digestFromRef(image);
      if (digest && refDigest && digest !== refDigest) {
        fail(`${digestEnvKey} does not match the digest in ${envKey}.`);
      }
      if (digest && isPlaceholderDigest(digest)) {
        fail(`${digestEnvKey} looks like a placeholder digest.`);
      }
    }
  }
}
if (!manifestRaw) {
  warn('RELEASE_MANIFEST is not set; digest-pinned images were checked, but a release provenance manifest is recommended.');
}

/* -------------------------------------------------------------------------- */
/* Backup / external channel Owner gates (warnings only, no secrets printed)  */
/* -------------------------------------------------------------------------- */

const backupDir = value('BACKUP_HOST_DIR') || './backups';
if (resolve(backupDir).startsWith(resolve(process.cwd()))) {
  warn(`BACKUP_HOST_DIR (${backupDir}) is inside the repository; production should use a dedicated host path and an Owner-approved encrypted offsite destination.`);
}
if (!value('OFFSITE_BACKUP_TARGET')) {
  warn('OFFSITE_BACKUP_TARGET is not set; encrypted offsite backup remains an Owner gate.');
}
if (!value('BACKUP_ENCRYPTION_KEY_FILE')) {
  warn('BACKUP_ENCRYPTION_KEY_FILE is not set; encrypted backup key custody remains an Owner gate.');
}
for (const key of ['WECOM_WEBHOOK_URL', 'WECOM_BOT_ID', 'WECOM_BOT_SECRET', 'SMTP_HOST', 'SMTP_PASSWORD', 'AUDIT_ARCHIVE_KEY', 'MONITOR_ALERT_URL']) {
  if (!value(key)) warn(`${key} is not configured; the corresponding external channel stays safely disabled and is an Owner/environment gate.`);
}

/* -------------------------------------------------------------------------- */
/* Production overlay / Caddyfile static checks                                */
/* -------------------------------------------------------------------------- */

const productionOverlay = 'deploy/docker-compose.production.yml';
if (!existsSync(productionOverlay)) fail(`${productionOverlay} is missing.`);
else {
  const overlay = readFileSync(productionOverlay, 'utf8');
  if (!/VITE_REAL_AUTH:\s*["']?true/.test(overlay)) fail('Production overlay must build with VITE_REAL_AUTH=true.');
  if (!/VITE_DEPLOYMENT_ENV:\s*["']?production/.test(overlay)) fail('Production overlay must build with VITE_DEPLOYMENT_ENV=production.');
  if (!/COOKIE_SECURE:\s*["']?true/.test(overlay)) fail('Production overlay must pin COOKIE_SECURE: "true".');
  if (!/TRUST_PROXY:\s*["']?1["']?/.test(overlay)) fail('Production overlay must pin TRUST_PROXY: "1" (single trusted Caddy hop).');
  if (!/INTERNAL_SESSION_IDLE_HOURS:\s*["']?0\.5["']?/.test(overlay)) fail('Production overlay must pin INTERNAL_SESSION_IDLE_HOURS: "0.5".');
  if (!/INTERNAL_SESSION_ABSOLUTE_HOURS:\s*["']?12["']?/.test(overlay)) fail('Production overlay must pin INTERNAL_SESSION_ABSOLUTE_HOURS: "12".');
  if (!/SECURITY_ENCRYPTION_KEY:/.test(overlay)) fail('Production overlay must inject SECURITY_ENCRYPTION_KEY.');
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
