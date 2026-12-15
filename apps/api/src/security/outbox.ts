import type { PoolClient } from 'pg';
import {
  enqueueOutbox,
  type InternalNotificationEvent,
} from '../notifications/outbox.js';

/**
 * Thin transactional-outbox wrapper for P09–P11 security/account/order events.
 *
 * Delegates to backend-intel's P16 `enqueueOutbox` helper so event-registry
 * validation, deterministic dedupe keys, recipient hints and payload shape
 * stay in one place. Events are written in the SAME transaction as the
 * business change; the P16 worker resolves recipients against CURRENT state
 * at delivery time and fans out to in-app + external channels.
 *
 * Event names and data keys follow the P16 registry:
 *  SECURITY_2FA_RESET, PERMISSION_CHANGED, CUSTOMER_ACCOUNT_REQUESTED,
 *  CUSTOMER_ACCOUNT_APPROVED, CUSTOMER_ACCOUNT_REJECTED,
 *  CUSTOMER_TRANSFERRED_IN/OUT, ORDER_DELETION_REQUESTED/APPROVED/REJECTED,
 *  ORDER_SOFT_DELETED, ORDER_ARCHIVED.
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
  /** Deterministic idempotency seed; same seed → same outbox row. */
  dedupeSeed: string;
  data: Record<string, unknown>;
  recipients?: SecurityOutboxRecipients;
  mandatory?: boolean;
}

export interface SecurityOutboxResult {
  id: string;
  dedupeKey: string;
  inserted: boolean;
}

export async function enqueueSecurityOutbox(
  client: PoolClient,
  event: SecurityOutboxEvent
): Promise<SecurityOutboxResult> {
  return enqueueOutbox(client, {
    eventType: event.eventType as InternalNotificationEvent,
    aggregateType: event.aggregateType,
    aggregateId: event.aggregateId,
    orderId: event.orderId ?? null,
    companyId: event.companyId ?? null,
    dedupeSeed: event.dedupeSeed,
    data: event.data as never,
    recipients: event.recipients as never,
    ...(event.mandatory !== undefined ? { mandatory: event.mandatory } : {}),
  });
}
