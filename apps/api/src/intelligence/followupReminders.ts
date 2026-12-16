/**
 * P31 customer follow-up due reminders.
 *
 * A worker tick scans OPEN follow-ups whose `next_contact_at` is due and
 * enqueues a `CUSTOMER_FOLLOWUP_DUE` outbox event for the customer's CURRENT
 * salesperson (resolved again at delivery time, so a reassignment before
 * delivery routes the reminder to the new owner; the old owner never receives
 * it). Dedupe seed = `followup:<id>:<next_contact_at ISO>`, so each scheduled
 * reminder is enqueued once; editing `nextContactAt` to a new time yields a
 * new reminder. Missing/unassigned salespersons are skipped (non-mandatory
 * event; no dead-letter noise).
 */

import type { DbPool } from '../db/pool.js';
import { withTransaction } from '../db/transaction.js';
import {
  buildOutboxEventDedupeKey,
  deriveOutboxEventId,
  enqueueOutbox,
} from '../notifications/outbox.js';
import { redactErrorForLog } from '../notifications/security.js';

export interface FollowupReminderSummary {
  scanned: number;
  enqueued: number;
  skipped: number;
  failed: number;
}

export interface FollowupReminderOptions {
  now?: Date;
  batchSize?: number;
  logger?: { info(message: string): void; error(message: string): void };
}

interface DueFollowupRow {
  id: string;
  company_id: string;
  next_contact_at: Date;
  short_name: string;
}

function clampBatch(value: number | undefined): number {
  if (value === undefined) return 100;
  if (!Number.isFinite(value)) return 100;
  return Math.min(500, Math.max(1, Math.floor(value)));
}

/** Enqueue due follow-up reminders. Safe to call on every worker tick. */
export async function runFollowupReminderScan(
  pool: DbPool,
  options: FollowupReminderOptions = {}
): Promise<FollowupReminderSummary> {
  const now = options.now ?? new Date();
  const batchSize = clampBatch(options.batchSize);
  const due = await pool.query<DueFollowupRow>(
    `SELECT f.id, f.company_id, f.next_contact_at, c.short_name
     FROM customer_followups f
     JOIN customer_companies c ON c.id = f.company_id
     WHERE f.status = 'OPEN'
       AND f.next_contact_at IS NOT NULL
       AND f.next_contact_at <= $1
       AND c.status = 'active'
       AND c.assigned_sales_user_id IS NOT NULL
     ORDER BY f.next_contact_at ASC, f.id ASC
     LIMIT $2`,
    [now, batchSize]
  );
  const summary: FollowupReminderSummary = { scanned: due.rows.length, enqueued: 0, skipped: 0, failed: 0 };
  for (const row of due.rows) {
    const seed = `followup:${row.id}:${row.next_contact_at.toISOString()}`;
    const eventId = deriveOutboxEventId(`CUSTOMER_FOLLOWUP_DUE|${seed}`);
    const dedupeKey = buildOutboxEventDedupeKey(eventId);
    try {
      const existing = await pool.query('SELECT 1 FROM domain_outbox WHERE dedupe_key = $1', [dedupeKey]);
      if (existing.rowCount && existing.rowCount > 0) {
        summary.skipped += 1;
        continue;
      }
      const name = row.short_name.length > 120 ? `${row.short_name.slice(0, 119)}…` : row.short_name;
      let inserted = false;
      await withTransaction(pool, async client => {
        const result = await enqueueOutbox(client, {
          eventType: 'CUSTOMER_FOLLOWUP_DUE',
          aggregateType: 'customer_followup',
          aggregateId: row.id,
          companyId: row.company_id,
          data: { customerName: name },
          dedupeSeed: seed,
          recipients: { currentSales: true },
          category: 'system',
        });
        inserted = result.inserted;
      });
      if (inserted) summary.enqueued += 1;
      else summary.skipped += 1;
    } catch (error) {
      summary.failed += 1;
      options.logger?.error(
        `[outbox-worker] follow-up reminder enqueue failed: ${redactErrorForLog(error, { includeStack: false }).message}`
      );
    }
  }
  return summary;
}
