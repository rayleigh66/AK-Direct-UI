/**
 * Notification outbox worker entrypoint (P16).
 *
 * Usage:
 *   tsx apps/api/src/workers/outboxWorker.ts --once
 *   tsx apps/api/src/workers/outboxWorker.ts            # persistent loop
 *   node apps/api/dist/workers/outboxWorker.js --once
 *
 * Options: --once, --interval-ms=<ms> (or OUTBOX_WORKER_INTERVAL_MS, default
 * 5000), --batch=<n> (outbox rows per tick, default 25), --legacy-batch=<n>
 * (legacy order_notifications rows per tick, default 50).
 *
 * The worker only touches PostgreSQL (in-app notifications + legacy queue
 * drain). It sends NO email, WeCom or WebSocket messages; those are P33/P34.
 * Logs contain counts and redacted error summaries only.
 */

import 'dotenv/config';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadMigrationDatabaseUrl } from '../config/env.js';
import { createPool } from '../db/pool.js';
import { runExternalWorkerOnce } from '../notifications/externalWorker.js';
import {
  runNotificationWorkerLoop,
  runNotificationWorkerOnce,
  type NotificationWorkerLogger,
  type WorkerRunSummary,
} from '../notifications/worker.js';

export interface OutboxWorkerCliOptions {
  once: boolean;
  intervalMs: number;
  batchSize?: number;
  legacyBatchSize?: number;
}

function parsePositiveInt(raw: string | undefined, fallback: number, max: number): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > max) {
    throw new Error(`Worker numeric option must be an integer between 1 and ${max}.`);
  }
  return value;
}

export function parseOutboxWorkerArgs(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env
): OutboxWorkerCliOptions {
  let once = false;
  let intervalRaw: string | undefined = env.OUTBOX_WORKER_INTERVAL_MS;
  let batchRaw: string | undefined = env.OUTBOX_WORKER_BATCH_SIZE;
  let legacyBatchRaw: string | undefined = env.OUTBOX_WORKER_LEGACY_BATCH_SIZE;
  const valueOf = (arg: string, name: string): string | undefined => {
    if (arg === `--${name}`) return undefined;
    if (arg.startsWith(`--${name}=`)) return arg.slice(name.length + 3);
    return undefined;
  };
  for (const arg of argv) {
    if (arg === '--once') {
      once = true;
      continue;
    }
    for (const [name, assign] of [
      ['interval-ms', (value: string) => (intervalRaw = value)],
      ['interval', (value: string) => (intervalRaw = value)],
      ['batch', (value: string) => (batchRaw = value)],
      ['legacy-batch', (value: string) => (legacyBatchRaw = value)],
    ] as const) {
      const value = valueOf(arg, name);
      if (value !== undefined) {
        assign(value);
        break;
      }
      if (arg === `--${name}`) {
        throw new Error(`Option --${name} requires a value (--${name}=<n>).`);
      }
    }
  }
  return {
    once,
    intervalMs: parsePositiveInt(intervalRaw, 5_000, 3_600_000),
    batchSize: batchRaw === undefined ? undefined : parsePositiveInt(batchRaw, 25, 200),
    legacyBatchSize:
      legacyBatchRaw === undefined ? undefined : parsePositiveInt(legacyBatchRaw, 50, 500),
  };
}

const consoleLogger: NotificationWorkerLogger = {
  info: message => console.log(message),
  warn: message => console.warn(message),
  error: message => console.error(message),
};

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<void> {
  const cli = parseOutboxWorkerArgs(argv);
  // The worker only needs the runtime database URL; it does not decrypt
  // credentials and must not require SECURITY_ENCRYPTION_KEY. WORKER_DATABASE_URL
  // optionally overrides DATABASE_URL for a dedicated worker role.
  const databaseUrl = loadMigrationDatabaseUrl({
    ...process.env,
    MIGRATION_DATABASE_URL: process.env.WORKER_DATABASE_URL ?? process.env.DATABASE_URL,
  });
  const pool = createPool(databaseUrl);

  if (cli.once) {
    try {
      const summary = await runNotificationWorkerOnce(pool, {
        batchSize: cli.batchSize,
        legacyBatchSize: cli.legacyBatchSize,
        logger: consoleLogger,
      });
      // P33 external (WeCom group webhook) fan-out + stub dispatch. Stub only:
      // real external delivery is Owner/Environment gate pending.
      const external = await runExternalWorkerOnce(pool, { logger: consoleLogger });
      console.log(
        JSON.stringify({
          component: 'outbox-worker',
          mode: 'once',
          ...summary,
          external,
        })
      );
    } finally {
      await pool.end().catch(() => {});
    }
    return;
  }

  const controller = new AbortController();
  const shutdown = (signal: string) => {
    console.log(JSON.stringify({ component: 'outbox-worker', event: 'shutdown', signal }));
    controller.abort();
  };
  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.once('SIGINT', () => shutdown('SIGINT'));
  console.log(
    JSON.stringify({
      component: 'outbox-worker',
      event: 'started',
      intervalMs: cli.intervalMs,
      batchSize: cli.batchSize ?? 25,
      legacyBatchSize: cli.legacyBatchSize ?? 50,
    })
  );
  try {
    await runNotificationWorkerLoop(pool, {
      intervalMs: cli.intervalMs,
      batchSize: cli.batchSize,
      legacyBatchSize: cli.legacyBatchSize,
      logger: consoleLogger,
      signal: controller.signal,
      onTick: summary => {
        if (
          summary.outbox.scanned > 0 ||
          summary.legacy.scanned > 0 ||
          summary.followups.scanned > 0 ||
          summary.alerts.raised > 0 ||
          summary.alerts.resolved > 0
        ) {
          console.log(JSON.stringify({ component: 'outbox-worker', event: 'tick', ...summary }));
        }
        void runExternalWorkerOnce(pool, { logger: consoleLogger })
          .then(external => {
            if (external.fanOut.created > 0 || external.scanned > 0) {
              console.log(JSON.stringify({ component: 'outbox-worker', event: 'external', external }));
            }
          })
          .catch(error => {
            consoleLogger.error(
              `[outbox-worker] external worker failed: ${String((error as Error)?.message ?? error).slice(0, 200)}`
            );
          });
      },
    });
  } finally {
    await pool.end().catch(() => {});
  }
}

function isEntrypoint(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return pathToFileURL(path.resolve(entry)).href === import.meta.url;
  } catch {
    return false;
  }
}

if (isEntrypoint()) {
  main().catch(error => {
    console.error(
      'Outbox worker failed:',
      error instanceof Error ? error.message : 'unknown error'
    );
    process.exit(1);
  });
}

export type { WorkerRunSummary };
