import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';

/**
 * Thin transactional-outbox wrapper used by P09–P11 security/account/order
 * events. Event names, payload shape and recipient hints follow the P16
 * contract agreed with backend-intel (`notifications/outbox.ts`); rows are
 * written in the SAME transaction as the business change and are delivered by
 * the P16 worker (current-state revalidation, in-app + external fan-out).
 *
 * Until `notifications/outbox.ts` lands, this module writes the same
 * `domain_outbox` row shape (`payload = { data, recipients, customer,
 * wecomGroupEvent }`, deterministic dedupe key) so switching to `enqueueOutbox`
 * is a drop-in replacement. Unknown event names are rejected here.
 */

export type SecurityOutboxEventType =
  | 'SECURITY_2FA_RESET'
  | 'PERMISSION_CHANGED'
  | 'CUSTOMER_ACCOUNT_REQUESTED'
  | 'CUSTOMER_ACCOUNT_APPROVED'
  | 'CUSTOMER_ACCOUNT_REJECTED'
  | 'CUSTOMER_TRANSFERRED_IN'
  | 'CUSTOMER_TRANSFERRED_OUT'
  | 'ORDER_DELETION_REQUESTED'
  | 'ORDER_DELETION_APPROVED'
  | 'ORDER_DELETION_REJECTED'
  | 'ORDER_SOFT_DELETED'
  | 'ORDER_ARCHIVED';

const EVENT_CATEGORY: Record<SecurityOutboxEventType, string> = {
  SECURITY_2FA_RESET: 'security',
  PERMISSION_CHANGED: 'security',
  CUSTOMER_ACCOUNT_REQUESTED: 'approval',
  CUSTOMER_ACCOUNT_APPROVED: 'approval',
  CUSTOMER_ACCOUNT_REJECTED: 'approval',
  CUSTOMER_TRANSFERRED_IN: 'order',
  CUSTOMER_TRANSFERRED_OUT: 'order',
  ORDER_DELETION_REQUESTED: 'approval',
  ORDER_DELETION_APPROVED: 'approval',
  ORDER_DELETION_REJECTED: 'approval',
  ORDER_SOFT_DELETED: 'order',
  ORDER_ARCHIVED: 'order',
};

const MANDATORY_EVENTS = new Set<SecurityOutboxEventType>([
  'SECURITY_2FA_RESET',
  'PERMISSION_CHANGED',
  'CUSTOMER_ACCOUNT_REQUESTED',
  'ORDER_DELETION_REQUESTED',
  'ORDER_DELETION_APPROVED',
  'ORDER_DELETION_REJECTED',
  'ORDER_SOFT_DELETED',
  'ORDER_ARCHIVED',
]);

export interface SecurityOutboxRecipients {
  internalUserIds?: string[];
  permissionKeys?: string[];
  currentSales?: boolean;
  admins?: boolean;
  customerUserIds?: string[];
  customerCompany?: boolean;
}

export interface SecurityOutboxEvent {
  eventType: SecurityOutboxEventType;
  aggregateType: string;
  aggregateId: string;
  orderId?: string | null;
  companyId?: string | null;
  dedupeSeed: string;
  data: Record<string, unknown>;
  recipients?: SecurityOutboxRecipients;
  mandatory?: boolean;
}

export async function enqueueSecurityOutbox(
  client: PoolClient,
  event: SecurityOutboxEvent
): Promise<{ id: string; dedupeKey: string; inserted: boolean }> {
  const categoryId = EVENT_CATEGORY[event.eventType];
  if (!categoryId) {
    throw new Error(`Unsupported security outbox event: ${String(event.eventType)}`);
  }
  if (!/^[A-Za-z0-9_.:-]{1,64}$/.test(event.aggregateType)) {
    throw new Error('Invalid outbox aggregateType.');
  }
  if (!event.aggregateId || event.aggregateId.length > 128) {
    throw new Error('Invalid outbox aggregateId.');
  }
  if (!event.dedupeSeed || event.dedupeSeed.length > 200) {
    throw new Error('Invalid outbox dedupeSeed.');
  }
  const id = randomUUID();
  const dedupeKey = `outbox:v1:${event.eventType}:${event.dedupeSeed}`;
  const mandatory = event.mandatory ?? MANDATORY_EVENTS.has(event.eventType);
  const payload = {
    data: event.data,
    recipients: event.recipients ?? {},
    customer: {},
    wecomGroupEvent: null,
  };
  const result = await client.query(
    `INSERT INTO domain_outbox
       (id, event_type, category_id, aggregate_type, aggregate_id, order_id, company_id,
        payload, dedupe_key, mandatory, status, attempts, max_attempts, next_attempt_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, 'pending', 0, 8, now())
     ON CONFLICT (dedupe_key) DO NOTHING
     RETURNING id`,
    [
      id,
      event.eventType,
      categoryId,
      event.aggregateType,
      event.aggregateId,
      event.orderId ?? null,
      event.companyId ?? null,
      JSON.stringify(payload),
      dedupeKey,
      mandatory,
    ]
  );
  if (result.rowCount === 1) {
    return { id, dedupeKey, inserted: true };
  }
  const existing = await client.query<{ id: string }>(
    'SELECT id FROM domain_outbox WHERE dedupe_key = $1',
    [dedupeKey]
  );
  return { id: existing.rows[0]?.id ?? id, dedupeKey, inserted: false };
}
