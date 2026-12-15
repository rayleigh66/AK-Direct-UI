#!/usr/bin/env node
/**
 * Create a reproducible release manifest for Owner review.
 * Contains no secrets: only commit identity, migration checksums, source
 * archive hash (if provided), image references/digests supplied by the
 * release operator, and build flags.
 *
 *   node scripts/v1/release-manifest.mjs > release-manifest.json
 *   node scripts/v1/release-manifest.mjs --out build/release-manifest.json
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '../..');
const args = process.argv.slice(2);
const outIndex = args.indexOf('--out');
const outFile = outIndex >= 0 ? args[outIndex + 1] : null;
const git = (...gitArgs) => {
  try {
    return execFileSync('git', gitArgs, { cwd: root, encoding: 'utf8' }).trim();
  } catch {
    return null;
  }
};
const sha256 = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const migrationsDir = join(root, 'apps/api/migrations');
const migrations = readdirSync(migrationsDir)
  .filter(name => /^\d{3}_.*\.sql$/.test(name))
  .sort()
  .map(name => ({ version: name, sha256: sha256(join(migrationsDir, name)) }));
const packageJson = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const manifest = {
  schema: 'aoking-direct-release-manifest/v1',
  generatedAt: new Date().toISOString(),
  project: 'AOKING Direct V1.0',
  version: process.env.RELEASE_VERSION || packageJson.version || '1.0.0-rc.1',
  git: {
    branch: git('rev-parse', '--abbrev-ref', 'HEAD'),
    head: git('rev-parse', 'HEAD'),
    dirty: Boolean(git('status', '--porcelain')),
  },
  build: {
    node: process.version,
    realAuth: process.env.VITE_REAL_AUTH ?? null,
    deploymentEnv: process.env.VITE_DEPLOYMENT_ENV ?? null,
    webImage: process.env.WEB_IMAGE ?? null,
    apiImage: process.env.API_IMAGE ?? null,
    migrateImage: process.env.MIGRATE_IMAGE ?? null,
    webDigest: process.env.WEB_IMAGE_DIGEST ?? null,
    apiDigest: process.env.API_IMAGE_DIGEST ?? null,
  },
  migrations: {
    count: migrations.length,
    latest: migrations.at(-1)?.version ?? null,
    files: migrations,
  },
  artifacts: {
    sourceZipSha256: process.env.SOURCE_ZIP_SHA256 ?? null,
    testKitSha256: process.env.TEST_KIT_SHA256 ?? null,
  },
  approvals: {
    ownerUat: process.env.OWNER_UAT_APPROVED === 'yes' ? 'approved' : 'pending',
    productionDeployment: process.env.PRODUCTION_DEPLOYMENT_APPROVED === 'yes' ? 'approved' : 'not-approved',
    trialRun: process.env.TRIAL_RUN_APPROVED === 'yes' ? 'approved' : 'not-approved',
  },
};
const json = `${JSON.stringify(manifest, null, 2)}\n`;
if (outFile) {
  mkdirSync(dirname(resolve(outFile)), { recursive: true });
  writeFileSync(resolve(outFile), json);
  console.error(`Release manifest written: ${resolve(outFile)}`);
} else {
  process.stdout.write(json);
}
