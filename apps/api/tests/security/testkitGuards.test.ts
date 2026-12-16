import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const CLI = join(REPO_ROOT, 'test-kit/v2/bin/testkit.mjs');
const OWNER_PASS = 'TkOwnerSecret_Review_9f3a2c1e';
const RUNTIME_PASS = 'TkRuntimeSecret_Review_4b8d7e6a';
const TOTP_SECRET = 'JBSWY3DPEHPK3PXP';
const PATH = process.env.PATH;

let dir = '';

function writeEnvFile(overrides: Record<string, string> = {}, mode = 0o600): string {
  const base: Record<string, string> = {
    COMPOSE_PROJECT_NAME: 'akdv1-testkit-review',
    TESTKIT_INSTANCE: 'review',
    WEB_PORT: '18099',
    TESTKIT_PG_PORT: '55499',
    POSTGRES_DB: 'akdv1_testkit_review',
    POSTGRES_USER: 'tk_review_owner',
    POSTGRES_PASSWORD: OWNER_PASS,
    RUNTIME_DB_USER: 'tk_review_runtime',
    RUNTIME_DB_PASSWORD: RUNTIME_PASS,
    ...overrides,
  };
  const file = join(dir, `env-${Math.random().toString(36).slice(2)}`);
  writeFileSync(file, Object.entries(base).map(([k, v]) => `${k}=${v}`).join('\n') + '\n', { mode });
  chmodSync(file, mode);
  return file;
}

function runKit(args: string[], extraEnv: Record<string, string> = {}) {
  return spawnSync(process.execPath, [CLI, ...args], {
    cwd: REPO_ROOT,
    env: { PATH, HOME: process.env.HOME, NODE_ENV: 'test', ...extraEnv },
    encoding: 'utf8',
    timeout: 20_000,
  });
}

function output(res: { stdout: string; stderr: string }): string {
  return `${res.stdout}\n${res.stderr}`;
}

function expectNoSecrets(res: { stdout: string; stderr: string }): void {
  const text = output(res);
  for (const secret of [OWNER_PASS, RUNTIME_PASS, TOTP_SECRET]) {
    expect(text).not.toContain(secret);
  }
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'aoking-testkit-guard-'));
});

afterAll(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe('Test Kit v2 production disable and ownership/credential guards', () => {
  it('prints help without secrets', () => {
    const res = runKit(['--help']);
    expect(res.status).toBe(0);
    expect(res.stdout).toContain('Test Kit v2');
    expect(res.stdout).toContain('production');
    expectNoSecrets(res);
  });

  it('refuses writes when process NODE_ENV=production', () => {
    const env = writeEnvFile();
    const res = runKit(['--env-file', env, '--install'], { NODE_ENV: 'production' });
    expect(res.status).toBe(3);
    expect(output(res)).toMatch(/production/);
    expect(output(res)).toMatch(/Refusing to modify target|guard/i);
    expectNoSecrets(res);
  });

  it('refuses writes when the env file declares NODE_ENV/API_NODE_ENV=production or a prod-looking project', () => {
    for (const overrides of [
      { NODE_ENV: 'production' },
      { API_NODE_ENV: 'production' },
      { COMPOSE_PROJECT_NAME: 'akdv1-testkit-prod' },
    ]) {
      const res = runKit(['--env-file', writeEnvFile(overrides), '--install']);
      expect(res.status, JSON.stringify(overrides)).toBe(3);
      expect(output(res)).toMatch(/production/i);
      expectNoSecrets(res);
    }
  });

  it('always refuses protected real/UAT/QA projects and protected ports (even with --allow-project)', () => {
    for (const project of ['akdv1-p022-qa', 'akdv1-devtest', 'akd-v1-uat', 'akd-main-8087']) {
      const res = runKit(['--env-file', writeEnvFile({ COMPOSE_PROJECT_NAME: project }), '--install', '--allow-project', project]);
      expect(res.status, project).toBe(3);
      expect(output(res), project).toMatch(/protected/);
      expectNoSecrets(res);
    }
    for (const overrides of [{ WEB_PORT: '55490' }, { TESTKIT_PG_PORT: '55490' }, { WEB_PORT: '8087' }]) {
      const res = runKit(['--env-file', writeEnvFile(overrides), '--install']);
      expect(res.status, JSON.stringify(overrides)).toBe(3);
      expect(output(res)).toMatch(/protected/);
      expectNoSecrets(res);
    }
  });

  it('refuses unowned or external QA/RC projects unless ownership is explicit; production override flag is ignored', () => {
    const unowned = runKit(['--env-file', writeEnvFile({ COMPOSE_PROJECT_NAME: 'unowned-neutral-stack' }), '--install']);
    expect(unowned.status).toBe(3);
    expect(output(unowned)).toMatch(/not a recognised Test Kit\/QA\/RC stack/);
    expectNoSecrets(unowned);

    const external = runKit(['--env-file', writeEnvFile({ COMPOSE_PROJECT_NAME: 'akdv1-v1-rc' }), '--install']);
    expect(external.status).toBe(3);
    expect(output(external)).toMatch(/requires explicit --allow-project/);
    expectNoSecrets(external);

    const override = runKit(['--env-file', writeEnvFile(), '--install'], { AOKING_TESTKIT_ALLOW_PRODUCTION: '1' });
    expect(override.status).toBe(3);
    expect(output(override)).toMatch(/production override is not supported/);
    expectNoSecrets(override);
  });

  it('requires the target env file to be a 0600 regular file', () => {
    const loose = writeEnvFile({}, 0o644);
    const res = runKit(['--env-file', loose, '--install']);
    expect(res.status).toBe(2);
    expect(output(res)).toMatch(/0600/);
    expectNoSecrets(res);
  });
});
