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
 * Optional `--record-incident` records the probe outcome into `alert_incidents`
 * through `MONITOR_DATABASE_URL` (or `DATABASE_URL`): an unhealthy result
 * raises/keeps one open `external:probe` incident, a healthy result
 * auto-resolves it (never reopening a resolved incident; recurrences get a
 * timestamped key). An audit row is appended for each transition. This is the
 * P34 "external probe → alert_incidents" producer; it runs outside the
 * monitored service and does not enqueue notifications (the worker only reads
 * incidents/outbox; external probe incidents are visible in the security
 * summary/alerts list). No alert is sent by default.
 *
 * Usage:
 *   node scripts/v1/monitor-health.mjs [--health-url=URL] [--ready-url=URL]
 *        [--timeout-ms=5000] [--retries=1] [--alert-command="..."] [--allow-alert-command]
 *        [--record-incident]
 * Env: MONITOR_HEALTH_URL, MONITOR_READY_URL, MONITOR_TIMEOUT_MS,
 *      MONITOR_ALLOW_ALERT_COMMAND=yes, MONITOR_DATABASE_URL
 * Exit: 0 healthy, 1 unhealthy, 2 invalid invocation.
 */

import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import process from 'node:process';
import pg from 'pg';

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

const EXTERNAL_PROBE_INCIDENT_KEY = 'external:probe';

/**
 * Write the probe outcome to alert_incidents (+ append-only audit row).
 * Returns { recorded: true, incidentId, action } or throws on DB error.
 */
async function recordProbeIncident(healthy, checks) {
  const databaseUrl = process.env.MONITOR_DATABASE_URL ?? process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('--record-incident requires MONITOR_DATABASE_URL or DATABASE_URL.');
  const client = new pg.Client({ connectionString: databaseUrl, connectionTimeoutMillis: 5000 });
  await client.connect();
  try {
    await client.query('BEGIN');
    const now = new Date();
    const active = await client.query(
      `SELECT id, incident_key FROM alert_incidents
       WHERE (incident_key = $1 OR incident_key LIKE $1 || ':%') AND status IN ('open', 'acknowledged')
       ORDER BY detected_at DESC LIMIT 1 FOR UPDATE`,
      [EXTERNAL_PROBE_INCIDENT_KEY]
    );
    let action;
    let incidentId = null;
    if (!healthy) {
      const summary = `External health probe failed: ${checks
        .map(c => `${c.url} (${c.detail})`)
        .join('; ')}`.slice(0, 1500);
      if (active.rows[0]) {
        incidentId = active.rows[0].id;
        await client.query(
          `UPDATE alert_incidents SET summary = $2, details = $3::jsonb, updated_at = $4 WHERE id = $1`,
          [incidentId, summary, JSON.stringify({ checks, source: 'monitor-health' }), now]
        );
        action = 'updated';
      } else {
        const used = await client.query(`SELECT 1 FROM alert_incidents WHERE incident_key LIKE $1 || '%'`, [EXTERNAL_PROBE_INCIDENT_KEY]);
        const key = used.rowCount > 0 ? `${EXTERNAL_PROBE_INCIDENT_KEY}:${now.toISOString()}` : EXTERNAL_PROBE_INCIDENT_KEY;
        incidentId = randomUUID();
        await client.query(
          `INSERT INTO alert_incidents
            (id, incident_key, category, severity, title, summary, status, source, details, detected_at, first_notified_at)
           VALUES ($1, $2, 'external', 'critical', 'External health probe failed', $3, 'open', 'monitor-health', $4::jsonb, $5, $5)`,
          [incidentId, key, summary, JSON.stringify({ checks, source: 'monitor-health' }), now]
        );
        action = 'raised';
        await client.query(
          `INSERT INTO audit_logs (id, actor_type, actor_label, action, target_type, target_id, details)
           VALUES (gen_random_uuid(), 'system', 'monitor-health', 'ALERT_INCIDENT_RAISED', 'alert_incident', $1, $2::jsonb)`,
          [incidentId, JSON.stringify({ incidentKey: key, category: 'external', source: 'monitor-health' })]
        );
      }
    } else if (active.rows[0]) {
      incidentId = active.rows[0].id;
      await client.query(
        `UPDATE alert_incidents SET status = 'resolved', resolved_at = $2, resolution_note = $3, updated_at = $2 WHERE id = $1`,
        [incidentId, now, 'Auto-resolved: external health probe recovered.']
      );
      action = 'auto_resolved';
      await client.query(
        `INSERT INTO audit_logs (id, actor_type, actor_label, action, target_type, target_id, details)
         VALUES (gen_random_uuid(), 'system', 'monitor-health', 'ALERT_INCIDENT_AUTO_RESOLVED', 'alert_incident', $1, $2::jsonb)`,
        [incidentId, JSON.stringify({ incidentKey: active.rows[0].incident_key, source: 'monitor-health' })]
      );
    } else {
      action = 'no_change';
    }
    await client.query('COMMIT');
    return { recorded: true, action, incidentId };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    await client.end().catch(() => {});
  }
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log('Usage: node scripts/v1/monitor-health.mjs [--health-url=URL] [--ready-url=URL] [--timeout-ms=5000] [--retries=1] [--alert-command="..."] [--allow-alert-command] [--record-incident]');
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
  let incidentRecord = null;
  if (argv.includes('--record-incident')) {
    try {
      const flatChecks = checks.flatMap(entry => entry.checks);
      incidentRecord = await recordProbeIncident(healthy, flatChecks);
    } catch (error) {
      incidentRecord = { recorded: false, error: error instanceof Error ? error.message : 'unknown error' };
    }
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
        incidentRecord,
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
