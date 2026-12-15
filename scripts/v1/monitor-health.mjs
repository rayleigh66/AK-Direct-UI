#!/usr/bin/env node
/**
 * P34/P36 independent external health probe (does not import app internals).
 *
 * Probes the public /api/health and /api/ready endpoints over HTTP(S) from
 * outside the monitored service and reports a JSON result. It sends NO alert by
 * default: the external monitoring platform triggers on the exit code/JSON.
 * `--alert-command` is printed as skipped unless BOTH `--allow-alert-command`
 * and `MONITOR_ALLOW_ALERT_COMMAND=yes` are supplied by the operator.
 *
 * Usage:
 *   node scripts/v1/monitor-health.mjs [--health-url=URL] [--ready-url=URL]
 *        [--timeout-ms=5000] [--retries=1] [--alert-command="..."] [--allow-alert-command]
 * Env: MONITOR_HEALTH_URL, MONITOR_READY_URL, MONITOR_TIMEOUT_MS,
 *      MONITOR_ALLOW_ALERT_COMMAND=yes
 * Exit: 0 healthy, 1 unhealthy, 2 invalid invocation.
 */

import { spawn } from 'node:child_process';
import process from 'node:process';

function argValue(argv, name) {
  const prefix = `--${name}=`;
  const hit = argv.find(arg => arg.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : undefined;
}

function parsePositiveInt(raw, fallback, max) {
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > max) throw new Error(`Invalid numeric option: ${raw}`);
  return value;
}

async function probe(url, timeoutMs, expectReady) {
  const startedAt = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { signal: controller.signal, headers: { accept: 'application/json' } });
    let body = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    const ok =
      response.status === 200 &&
      body !== null &&
      (expectReady ? body.status === 'ready' : body.status === 'ok');
    return {
      url,
      ok,
      httpStatus: response.status,
      latencyMs: Date.now() - startedAt,
      detail: ok ? 'ok' : 'unexpected status or payload',
    };
  } catch (error) {
    return {
      url,
      ok: false,
      httpStatus: null,
      latencyMs: Date.now() - startedAt,
      detail: error instanceof Error && error.name === 'AbortError' ? 'timeout' : 'network_error',
    };
  } finally {
    clearTimeout(timer);
  }
}

function runAlertCommand(command) {
  return new Promise(resolve => {
    const child = spawn('/bin/sh', ['-c', command], { stdio: 'ignore', env: process.env });
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      resolve({ executed: true, ok: false, detail: 'timeout' });
    }, 10_000);
    child.on('error', () => {
      clearTimeout(timer);
      resolve({ executed: true, ok: false, detail: 'spawn_error' });
    });
    child.on('exit', code => {
      clearTimeout(timer);
      resolve({ executed: true, ok: code === 0, detail: `exit_${code}` });
    });
  });
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log('Usage: node scripts/v1/monitor-health.mjs [--health-url=URL] [--ready-url=URL] [--timeout-ms=5000] [--retries=1] [--alert-command="..."] [--allow-alert-command]');
    process.exit(0);
  }
  const allowAlert = argv.includes('--allow-alert-command');
  let timeoutMs;
  let retries;
  try {
    timeoutMs = parsePositiveInt(argValue(argv, 'timeout-ms') ?? process.env.MONITOR_TIMEOUT_MS, 5000, 60_000);
    retries = parsePositiveInt(argValue(argv, 'retries') ?? process.env.MONITOR_RETRIES, 1, 10);
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'invalid options');
    process.exit(2);
  }
  const healthUrl = argValue(argv, 'health-url') ?? process.env.MONITOR_HEALTH_URL;
  const readyUrl = argValue(argv, 'ready-url') ?? process.env.MONITOR_READY_URL;
  if (!healthUrl && !readyUrl) {
    console.error('At least one of --health-url / --ready-url (or MONITOR_HEALTH_URL / MONITOR_READY_URL) is required.');
    process.exit(2);
  }
  const checks = [];
  let healthy = false;
  for (let attempt = 1; attempt <= retries; attempt += 1) {
    const attemptChecks = [];
    if (healthUrl) attemptChecks.push(await probe(healthUrl, timeoutMs, false));
    if (readyUrl) attemptChecks.push(await probe(readyUrl, timeoutMs, true));
    checks.push({ attempt, checks: attemptChecks });
    healthy = attemptChecks.every(check => check.ok);
    if (healthy) break;
  }
  const alertCommand = argValue(argv, 'alert-command');
  let alert = { configured: Boolean(alertCommand), executed: false, detail: 'not_configured' };
  if (!healthy && alertCommand) {
    const permitted = allowAlert && process.env.MONITOR_ALLOW_ALERT_COMMAND === 'yes';
    if (permitted) alert = await runAlertCommand(alertCommand);
    else alert = { configured: true, executed: false, detail: 'skipped_requires_--allow-alert-command_and_MONITOR_ALLOW_ALERT_COMMAND=yes' };
  }
  console.log(
    JSON.stringify(
      {
        component: 'monitor-health',
        healthy,
        checkedAt: new Date().toISOString(),
        checks,
        alert,
      },
      null,
      2
    )
  );
  process.exit(healthy ? 0 : 1);
}

main().catch(error => {
  console.error(`monitor-health failed: ${error instanceof Error ? error.message : 'unknown error'}`);
  process.exit(1);
});
