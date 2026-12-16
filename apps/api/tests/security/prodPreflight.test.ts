import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const MIGRATIONS_DIR = join(REPO_ROOT, 'apps/api/migrations');
const SECRET = 'SuperSecretValueThatMustNeverBePrinted_42';
const OWNER_PASS = 'ProdOwnerPass_7f3a9c2e41';
const RUNTIME_PASS = 'ProdRuntimePass_2b8d6e1a93';

let tempDir = '';

function digest(): string {
  return randomBytes(32).toString('hex');
}

function migrationsFiles() {
  return readdirSync(MIGRATIONS_DIR)
    .filter(name => /^\d{3}_.*\.sql$/.test(name))
    .sort()
    .map(version => ({
      version,
      sha256: createHash('sha256').update(readFileSync(join(MIGRATIONS_DIR, version))).digest('hex'),
    }));
}

function baseVars(overrides: Record<string, string | null> = {}): Record<string, string> {
  const apiDigest = digest();
  const webDigest = digest();
  const migrateDigest = digest();
  const vars: Record<string, string> = {
    DOMAIN: 'rc.aoking.com',
    NODE_ENV: 'production',
    COOKIE_SECURE: 'true',
    VITE_REAL_AUTH: 'true',
    VITE_DEPLOYMENT_ENV: 'production',
    POSTGRES_DB: 'aoking_direct',
    POSTGRES_USER: 'aoking_owner_prod',
    POSTGRES_PASSWORD: OWNER_PASS,
    RUNTIME_DB_USER: 'aoking_runtime_prod',
    RUNTIME_DB_PASSWORD: RUNTIME_PASS,
    MIGRATION_DATABASE_URL: `postgres://aoking_owner_prod:${OWNER_PASS}@db:5432/aoking_direct`,
    DATABASE_URL: `postgres://aoking_runtime_prod:${RUNTIME_PASS}@db:5432/aoking_direct`,
    INTERNAL_SESSION_IDLE_HOURS: '0.5',
    INTERNAL_SESSION_ABSOLUTE_HOURS: '12',
    CUSTOMER_SESSION_IDLE_HOURS: '24',
    CUSTOMER_SESSION_ABSOLUTE_DAYS: '30',
    TRUST_PROXY: '1',
    SECURITY_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
    BACKUP_HOST_DIR: '/var/lib/aoking-backups',
    BACKUP_RETENTION_DAYS: '30',
    OFFSITE_BACKUP_TARGET: 'owner-approved-offsite',
    BACKUP_ENCRYPTION_KEY_FILE: '/run/secrets/aoking_backup_key',
    API_IMAGE: `aoking-direct-api@sha256:${apiDigest}`,
    WEB_IMAGE: `aoking-direct-web@sha256:${webDigest}`,
    MIGRATE_IMAGE: `aoking-direct-migrate@sha256:${migrateDigest}`,
    API_IMAGE_DIGEST: apiDigest,
    WEB_IMAGE_DIGEST: webDigest,
  };
  for (const [key, value] of Object.entries(overrides)) {
    if (value === null) delete vars[key];
    else vars[key] = value;
  }
  return vars;
}

function writeEnvFile(vars: Record<string, string>): string {
  const file = join(tempDir, `env-${randomBytes(6).toString('hex')}`);
  writeFileSync(file, Object.entries(vars).map(([k, v]) => `${k}=${v}`).join('\n') + '\n', 'utf8');
  return file;
}

function manifestFor(vars: Record<string, string>, opts: { dirty?: boolean; latest?: string; breakChecksum?: boolean } = {}) {
  const files = migrationsFiles();
  if (opts.breakChecksum) files[0].sha256 = '0'.repeat(64);
  return {
    schema: 'aoking-direct-release-manifest/v1',
    generatedAt: new Date().toISOString(),
    project: 'AOKING Direct V1.0',
    version: '1.0.0-rc.1',
    git: { branch: 'feat/aoking-direct-v1-complete', head: 'a'.repeat(40), dirty: opts.dirty ?? false },
    build: {
      node: process.version,
      realAuth: 'true',
      deploymentEnv: 'production',
      webImage: vars.WEB_IMAGE,
      apiImage: vars.API_IMAGE,
      migrateImage: vars.MIGRATE_IMAGE,
      webDigest: vars.WEB_IMAGE_DIGEST,
      apiDigest: vars.API_IMAGE_DIGEST,
    },
    migrations: {
      count: files.length,
      latest: opts.latest ?? files.at(-1)?.version ?? null,
      files,
    },
    artifacts: { sourceZipSha256: null, testKitSha256: null },
    approvals: { ownerUat: 'pending', productionDeployment: 'not-approved', trialRun: 'not-approved' },
  };
}

function writeManifest(manifest: unknown): string {
  const file = join(tempDir, `manifest-${randomBytes(6).toString('hex')}.json`);
  writeFileSync(file, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  return file;
}

function runPreflight(envFile: string, extraEnv: Record<string, string> = {}) {
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: process.env.HOME, ...extraEnv };
  return spawnSync(process.execPath, ['scripts/v1/prod-preflight.mjs', envFile], {
    cwd: REPO_ROOT,
    env,
    encoding: 'utf8',
    timeout: 20_000,
  });
}

function expectNoSecrets(output: string): void {
  for (const raw of [OWNER_PASS, RUNTIME_PASS, SECRET]) {
    expect(output).not.toContain(raw);
  }
}

beforeAll(() => {
  tempDir = mkdtempSync(join(tmpdir(), 'aoking-preflight-test-'));
});

afterAll(() => {
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
});

describe('production preflight (RC hardening)', () => {
  it('passes a digest-pinned production env and never prints secrets', () => {
    const vars = baseVars();
    const res = runPreflight(writeEnvFile(vars));
    expect(res.status, res.stderr).toBe(0);
    expect(res.stdout).toContain('Production preflight passed');
    expectNoSecrets(`${res.stdout}\n${res.stderr}`);
  });

  it('passes with a RELEASE_MANIFEST that matches the working tree and env images', () => {
    const vars = baseVars();
    const manifestFile = writeManifest(manifestFor(vars));
    const res = runPreflight(writeEnvFile({ ...vars, RELEASE_MANIFEST: manifestFile }));
    expect(res.status, res.stderr).toBe(0);
    expect(res.stdout).toContain('Production preflight passed');
    expectNoSecrets(`${res.stdout}\n${res.stderr}`);
  });

  it('accepts the real release-manifest.mjs output shape (simulated clean checkout)', () => {
    const vars = baseVars();
    const generated = spawnSync(process.execPath, ['scripts/v1/release-manifest.mjs'], {
      cwd: REPO_ROOT,
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        VITE_REAL_AUTH: 'true',
        VITE_DEPLOYMENT_ENV: 'production',
        API_IMAGE: vars.API_IMAGE,
        WEB_IMAGE: vars.WEB_IMAGE,
        MIGRATE_IMAGE: vars.MIGRATE_IMAGE,
        API_IMAGE_DIGEST: vars.API_IMAGE_DIGEST,
        WEB_IMAGE_DIGEST: vars.WEB_IMAGE_DIGEST,
      },
      encoding: 'utf8',
    });
    expect(generated.status, generated.stderr).toBe(0);
    const manifest = JSON.parse(generated.stdout) as Record<string, unknown>;
    // In a dirty working tree the generator correctly marks dirty=true; the
    // preflight test simulates the clean CI checkout where it is false.
    (manifest.git as Record<string, unknown>).dirty = false;
    const res = runPreflight(writeEnvFile({ ...vars, RELEASE_MANIFEST: writeManifest(manifest) }));
    expect(res.status, res.stderr).toBe(0);
    expect(res.stdout).toContain('Production preflight passed');
  });

  it('rejects unsafe TRUST_PROXY values but allows omission when the overlay pins 1', () => {
    const vars = baseVars();
    expect(runPreflight(writeEnvFile({ ...vars, TRUST_PROXY: '0' })).status).toBe(1);
    expect(runPreflight(writeEnvFile({ ...vars, TRUST_PROXY: 'true' })).status).toBe(1);
    expect(runPreflight(writeEnvFile({ ...vars, TRUST_PROXY: '2' })).status).toBe(1);
    const omitted = runPreflight(writeEnvFile(baseVars({ TRUST_PROXY: null })));
    expect(omitted.status, omitted.stderr).toBe(0);
  });

  it('rejects weak, placeholder or malformed security keys and accepts random 32-byte keys', () => {
    const zeroBase64 = Buffer.alloc(32).toString('base64');
    const repeatedHex = 'a'.repeat(64);
    for (const key of [zeroBase64, repeatedHex, 'change-me-32-byte-base64-or-64-hex-key', 'not-a-32-byte-key']) {
      const res = runPreflight(writeEnvFile(baseVars({ SECURITY_ENCRYPTION_KEY: key })));
      expect(res.status, `key should be rejected: ${key.slice(0, 12)}`).toBe(1);
      expect(res.stderr).toMatch(/SECURITY_ENCRYPTION_KEY/);
      expectNoSecrets(`${res.stdout}\n${res.stderr}`);
    }
    // 32 distinct-ish bytes encoded as 64 hex and as base64 both pass.
    expect(runPreflight(writeEnvFile(baseVars({ SECURITY_ENCRYPTION_KEY: randomBytes(32).toString('hex') }))).status).toBe(0);
    expect(runPreflight(writeEnvFile(baseVars({ SECURITY_ENCRYPTION_KEY: randomBytes(32).toString('base64') }))).status).toBe(0);
  });

  it('requires digest-pinned images or a manifest and rejects tag/placeholder digests', () => {
    const noImages = baseVars({
      API_IMAGE: null, WEB_IMAGE: null, MIGRATE_IMAGE: null, API_IMAGE_DIGEST: null, WEB_IMAGE_DIGEST: null,
    });
    const missing = runPreflight(writeEnvFile(noImages));
    expect(missing.status).toBe(1);
    expect(missing.stderr).toMatch(/API_IMAGE is required/);

    const tagged = baseVars({ API_IMAGE: 'aoking-direct-api:v1-dev', WEB_IMAGE: 'aoking-direct-web:v1-dev', MIGRATE_IMAGE: 'aoking-direct-migrate:v1-dev' });
    const tagRes = runPreflight(writeEnvFile(tagged));
    expect(tagRes.status).toBe(1);
    expect(tagRes.stderr).toMatch(/digest-pinned/);

    const zeroDigest = '0'.repeat(64);
    const placeholder = baseVars({
      API_IMAGE: `aoking-direct-api@sha256:${zeroDigest}`,
      WEB_IMAGE: `aoking-direct-web@sha256:${zeroDigest}`,
      MIGRATE_IMAGE: `aoking-direct-migrate@sha256:${zeroDigest}`,
      API_IMAGE_DIGEST: zeroDigest,
      WEB_IMAGE_DIGEST: zeroDigest,
    });
    const placeholderRes = runPreflight(writeEnvFile(placeholder));
    expect(placeholderRes.status).toBe(1);
    expect(placeholderRes.stderr).toMatch(/placeholder digest/);

    const mismatch = runPreflight(writeEnvFile(baseVars({ API_IMAGE_DIGEST: digest() })));
    expect(mismatch.status).toBe(1);
    expect(mismatch.stderr).toMatch(/does not match the digest/);
  });

  it('validates manifest cleanliness, migrations, digests and env agreement', () => {
    const vars = baseVars();
    const cases: Array<{ manifest: unknown; pattern: RegExp; label: string }> = [
      { manifest: manifestFor(vars, { dirty: true }), pattern: /git\.dirty=false/, label: 'dirty' },
      { manifest: manifestFor(vars, { latest: '014_v1_intelligence_ops.sql' }), pattern: /migrations\.latest/, label: 'latest' },
      { manifest: manifestFor(vars, { breakChecksum: true }), pattern: /checksum mismatch/, label: 'checksum' },
      {
        manifest: { ...manifestFor(vars), build: { ...manifestFor(vars).build, realAuth: 'false' } },
        pattern: /build\.realAuth/,
        label: 'realAuth',
      },
    ];
    for (const testCase of cases) {
      const res = runPreflight(writeEnvFile({ ...vars, RELEASE_MANIFEST: writeManifest(testCase.manifest) }));
      expect(res.status, testCase.label).toBe(1);
      expect(res.stderr, testCase.label).toMatch(testCase.pattern);
    }
    // Env image that disagrees with the manifest.
    const manifestFile = writeManifest(manifestFor(vars));
    const mismatch = runPreflight(writeEnvFile({ ...vars, API_IMAGE: `aoking-direct-api@sha256:${digest()}`, RELEASE_MANIFEST: manifestFile }));
    expect(mismatch.status).toBe(1);
    expect(mismatch.stderr).toMatch(/does not match RELEASE_MANIFEST/);
    // Missing manifest file.
    const missing = runPreflight(writeEnvFile({ ...vars, RELEASE_MANIFEST: join(tempDir, 'does-not-exist.json') }));
    expect(missing.status).toBe(1);
    expect(missing.stderr).toMatch(/RELEASE_MANIFEST file not found/);
  });

  it('keeps printing owner-gate warnings without leaking secrets', () => {
    const vars = baseVars({ OFFSITE_BACKUP_TARGET: null, BACKUP_ENCRYPTION_KEY_FILE: null, WECOM_BOT_SECRET: null });
    const res = runPreflight(writeEnvFile(vars));
    expect(res.status, res.stderr).toBe(0);
    expect(res.stderr).toContain('OFFSITE_BACKUP_TARGET is not set');
    expect(res.stderr).toContain('BACKUP_ENCRYPTION_KEY_FILE is not set');
    expect(res.stderr).toContain('WECOM_BOT_SECRET is not configured');
    expectNoSecrets(`${res.stdout}\n${res.stderr}`);
  });

  it('rejects the shipped example env (placeholders) and the deprecated production example files are marked', () => {
    const res = runPreflight(join(REPO_ROOT, '.env.production.example'));
    expect(res.status).toBe(1);
    expect(res.stderr).toMatch(/placeholder/);
    expectNoSecrets(`${res.stdout}\n${res.stderr}`);

    const caddyExample = readFileSync(join(REPO_ROOT, 'deploy/Caddyfile.production.example'), 'utf8');
    const composeExample = readFileSync(join(REPO_ROOT, 'deploy/docker-compose.production.example.yml'), 'utf8');
    expect(caddyExample).toContain('DEPRECATED');
    expect(composeExample).toContain('DEPRECATED');
    expect(caddyExample).toContain('deploy/Caddyfile.production');
    expect(composeExample).toContain('deploy/docker-compose.production.yml');
  });
});
