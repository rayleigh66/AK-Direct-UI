import { describe, expect, it } from 'vitest';
import {
  DEFAULT_OUTBOX_RECIPIENTS,
  buildOutboxEventDedupeKey,
  deriveOutboxEventId,
  enqueueOutbox,
  type EnqueueOutboxInput,
} from '../../src/notifications/outbox.js';
import {
  INTERNAL_NOTIFICATION_EVENTS,
  NotificationTemplateError,
  isInternalNotificationEvent,
} from '../../src/notifications/messages.js';
import {
  decodeCursor,
  encodeCursor,
  isUuid,
  parseLimit,
  parseUuidParam,
  singleQueryValue,
} from '../../src/notifications/validation.js';
import {
  parseInternalLocale,
  parseNotificationCategory,
  parsePreferenceUpdates,
  parseUnreadFlag,
} from '../../src/notifications/service.js';
import {
  ADMIN_TODO_KINDS,
  SALES_TODO_KINDS,
  parseWorkbenchKinds,
} from '../../src/intelligence/workbench.js';
import { parseOutboxWorkerArgs } from '../../src/workers/outboxWorker.js';
import { HttpError } from '../../src/http/errors.js';

const EVENT_ID = '11111111-1111-4111-8111-111111111111';
const USER_ID = '22222222-2222-4222-8222-222222222222';
const ORDER_ID = '33333333-3333-4333-8333-333333333333';

function fakeClient() {
  const calls: unknown[][] = [];
  return {
    calls,
    client: {
      query: async (...args: unknown[]) => {
        calls.push(args);
        return { rows: [] };
      },
    } as never,
  };
}

function expectHttpError(fn: () => unknown, status: number, code: string): HttpError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(HttpError);
    const httpError = error as HttpError;
    expect(httpError.status).toBe(status);
    expect(httpError.code).toBe(code);
    return httpError;
  }
  throw new Error(`Expected HttpError(${status}, ${code}) but nothing was thrown.`);
}

describe('outbox event ids, dedupe keys and defaults', () => {
  it('derives deterministic, version-5-shaped event ids', () => {
    const first = deriveOutboxEventId('settle:OD2026121502:1');
    const second = deriveOutboxEventId('settle:OD2026121502:1');
    const other = deriveOutboxEventId('settle:OD2026121502:2');
    expect(first).toBe(second);
    expect(first).not.toBe(other);
    expect(first).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(() => deriveOutboxEventId('')).toThrow(TypeError);
  });

  it('builds event-level dedupe keys in the documented format', () => {
    expect(buildOutboxEventDedupeKey(EVENT_ID)).toBe(
      `outbox:v1:${EVENT_ID}:event:domain:outbox`
    );
    expect(buildOutboxEventDedupeKey(EVENT_ID).length).toBeLessThanOrEqual(255);
    expect(() => buildOutboxEventDedupeKey('not-a-uuid')).toThrow(TypeError);
  });

  it('defines recipient defaults for every event except CUSTOMER_TRANSFERRED_OUT', () => {
    for (const event of INTERNAL_NOTIFICATION_EVENTS) {
      if (event === 'CUSTOMER_TRANSFERRED_OUT') {
        expect(DEFAULT_OUTBOX_RECIPIENTS[event]).toBeUndefined();
      } else {
        expect(DEFAULT_OUTBOX_RECIPIENTS[event]).toBeTruthy();
      }
    }
    expect(DEFAULT_OUTBOX_RECIPIENTS.ORDER_SUBMITTED).toMatchObject({ currentSales: true });
    expect(DEFAULT_OUTBOX_RECIPIENTS.ORDER_SETTLED).toMatchObject({
      admins: true,
      currentSales: true,
    });
    expect(DEFAULT_OUTBOX_RECIPIENTS.PERMISSION_CHANGED).toMatchObject({
      permissionKeys: ['rbac.manage'],
      admins: true,
    });
    expect(DEFAULT_OUTBOX_RECIPIENTS.FEE_APPROVAL_REQUESTED).toMatchObject({
      permissionKeys: ['finance.fee.approve'],
      admins: true,
    });
    // P28 after-sales events default to current owner + liability approvers + admin oversight.
    for (const event of [
      'AFTER_SALES_REGISTERED',
      'AFTER_SALES_LIABILITY_CONFIRMED',
      'AFTER_SALES_STATUS_CHANGED',
      'AFTER_SALES_COMPLETED',
      'AFTER_SALES_OVERDUE',
    ] as const) {
      expect(DEFAULT_OUTBOX_RECIPIENTS[event]).toMatchObject({
        currentSales: true,
        permissionKeys: ['after_sales.liability.confirm'],
        admins: true,
      });
    }
    expect(DEFAULT_OUTBOX_RECIPIENTS.CUSTOMER_FOLLOWUP_DUE).toMatchObject({ currentSales: true });
    expect(DEFAULT_OUTBOX_RECIPIENTS.OFFLINE_PURCHASE_REQUESTED).toMatchObject({
      permissionKeys: ['offline_purchase.approve'],
      admins: true,
    });
    expect(DEFAULT_OUTBOX_RECIPIENTS.FINANCE_ANOMALY_OPENED).toMatchObject({ admins: true });
    expect(DEFAULT_OUTBOX_RECIPIENTS.CUSTOMER_ACCOUNT_REQUESTED).toMatchObject({
      permissionKeys: ['customers.approve'],
    });
    expect(DEFAULT_OUTBOX_RECIPIENTS.ORDER_DELETION_REQUESTED).toMatchObject({
      permissionKeys: ['orders.delete.approve'],
    });
  });

  it('validates input before touching the database', async () => {
    const { client, calls } = fakeClient();
    const base: EnqueueOutboxInput = {
      eventType: 'ORDER_SUBMITTED',
      aggregateType: 'order',
      aggregateId: ORDER_ID,
      orderId: ORDER_ID,
      data: { orderId: ORDER_ID, orderNo: 'OD2026121501' },
      dedupeSeed: 'test:1',
    };
    const unsupported = await enqueueOutbox(client, {
      ...base,
      eventType: 'NOT_A_REAL_EVENT' as never,
    }).catch(error => error);
    expect(unsupported).toBeInstanceOf(NotificationTemplateError);
    expect((unsupported as NotificationTemplateError).code).toBe('UNSUPPORTED_EVENT');

    await expect(
      enqueueOutbox(client, { ...base, aggregateType: '' })
    ).rejects.toThrow(TypeError);
    await expect(
      enqueueOutbox(client, { ...base, aggregateId: 'x'.repeat(129) })
    ).rejects.toThrow(TypeError);
    await expect(
      enqueueOutbox(client, { ...base, orderId: 'not-a-uuid' })
    ).rejects.toThrow(TypeError);
    await expect(
      enqueueOutbox(client, { ...base, eventId: EVENT_ID })
    ).rejects.toThrow(TypeError);
    await expect(
      enqueueOutbox(client, { ...base, maxAttempts: 21 })
    ).rejects.toThrow(RangeError);
    await expect(
      enqueueOutbox(client, { ...base, recipients: { permissionKeys: [] } })
    ).rejects.toThrow(TypeError);
    await expect(
      enqueueOutbox(client, {
        ...base,
        eventType: 'CUSTOMER_TRANSFERRED_OUT',
        recipients: undefined,
      })
    ).rejects.toThrow(TypeError);
    expect(calls).toHaveLength(0);
  });

  it('inserts pending events with the event dedupe key and replays idempotently', async () => {
    const insertedId = deriveOutboxEventId('ORDER_SUBMITTED|test:1');
    const inserted: unknown[][] = [];
    const insertingClient = {
      query: async (sql: string, params: unknown[]) => {
        inserted.push([sql, params]);
        if (sql.includes('INSERT INTO domain_outbox')) return { rows: [{ id: insertedId }] };
        return { rows: [] };
      },
    } as never;
    const result = await enqueueOutbox(insertingClient, {
      eventType: 'ORDER_SUBMITTED',
      aggregateType: 'order',
      aggregateId: ORDER_ID,
      orderId: ORDER_ID,
      companyId: USER_ID,
      data: { orderId: ORDER_ID, orderNo: 'OD2026121501' },
      dedupeSeed: 'test:1',
    });
    expect(result).toEqual({
      id: insertedId,
      dedupeKey: `outbox:v1:${insertedId}:event:domain:outbox`,
      inserted: true,
    });
    const [sql, params] = inserted[0] as [string, unknown[]];
    expect(sql).toContain('ON CONFLICT (dedupe_key) DO NOTHING');
    expect(params[0]).toBe(insertedId);
    expect(params[1]).toBe('ORDER_SUBMITTED');
    expect(params[2]).toBe('order');
    expect(params[8]).toBe(result.dedupeKey);
    expect(params[9]).toBe(false); // mandatory flag from registry
    expect(JSON.parse(String(params[7]))).toMatchObject({
      data: { orderId: ORDER_ID, orderNo: 'OD2026121501' },
      recipients: { currentSales: true },
    });

    // Mandatory registry events cannot be downgraded by callers.
    const mandatoryCalls: unknown[][] = [];
    await enqueueOutbox(
      {
        query: async (sql: string, params: unknown[]) => {
          mandatoryCalls.push([sql, params]);
          return { rows: [{ id: EVENT_ID }] };
        },
      } as never,
      {
        eventType: 'ORDER_SETTLED',
        aggregateType: 'order',
        aggregateId: ORDER_ID,
        orderId: ORDER_ID,
        data: { orderId: ORDER_ID, orderNo: 'OD2026121501' },
        mandatory: false,
        eventId: EVENT_ID,
      }
    );
    expect((mandatoryCalls[0] as [string, unknown[]])[1][9]).toBe(true);

    // Conflict path returns the existing row id with inserted:false.
    const conflictClient = {
      query: async (sql: string) => {
        if (sql.includes('INSERT INTO domain_outbox')) return { rows: [] };
        return { rows: [{ id: insertedId }] };
      },
    } as never;
    const replay = await enqueueOutbox(conflictClient, {
      eventType: 'ORDER_SUBMITTED',
      aggregateType: 'order',
      aggregateId: ORDER_ID,
      orderId: ORDER_ID,
      data: { orderId: ORDER_ID, orderNo: 'OD2026121501' },
      dedupeSeed: 'test:1',
    });
    expect(replay).toEqual({
      id: insertedId,
      dedupeKey: `outbox:v1:${insertedId}:event:domain:outbox`,
      inserted: false,
    });
  });
});

describe('notification validation helpers', () => {
  it('validates UUIDs and pagination limits', () => {
    expect(isUuid(ORDER_ID)).toBe(true);
    expect(isUuid(ORDER_ID.toUpperCase())).toBe(true);
    expect(isUuid('not-a-uuid')).toBe(false);
    expect(isUuid(null)).toBe(false);
    expect(parseUuidParam(ORDER_ID, 'id')).toBe(ORDER_ID);
    expectHttpError(() => parseUuidParam('nope', 'id'), 404, 'notification_not_found');

    expect(parseLimit(undefined, { fallback: 20, max: 50 })).toBe(20);
    expect(parseLimit('25', { fallback: 20, max: 50 })).toBe(25);
    expectHttpError(() => parseLimit('0', { fallback: 20, max: 50 }), 400, 'invalid_limit');
    expectHttpError(() => parseLimit('51', { fallback: 20, max: 50 }), 400, 'invalid_limit');
    expectHttpError(() => parseLimit('1.5', { fallback: 20, max: 50 }), 400, 'invalid_limit');
    expectHttpError(() => parseLimit('abc', { fallback: 20, max: 50 }), 400, 'invalid_limit');
    expect(singleQueryValue('  x ')).toBe('x');
    expect(singleQueryValue(['a', 'b'])).toBe('a');
    expect(singleQueryValue('')).toBeUndefined();
  });

  it('round-trips keyset cursors including microsecond precision', () => {
    const cursor = { createdAt: '2026-12-15T10:00:00.123456Z', id: ORDER_ID };
    const encoded = encodeCursor(cursor);
    expect(encoded).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decodeCursor(encoded)).toEqual(cursor);
    expect(decodeCursor(undefined)).toBeNull();
    expect(decodeCursor('')).toBeNull();
    for (const bad of ['not-base64!', Buffer.from('{}').toString('base64url'), 'a'.repeat(600)]) {
      expectHttpError(() => decodeCursor(bad), 400, 'invalid_cursor');
    }
  });

  it('parses query flags, locales, categories and preferences', () => {
    expect(parseInternalLocale(undefined)).toBe('en');
    expect(parseInternalLocale('zh')).toBe('zh-CN');
    expect(parseInternalLocale('zh-CN')).toBe('zh-CN');
    expect(parseInternalLocale('en-US')).toBe('en');
    expectHttpError(() => parseInternalLocale('fr'), 400, 'invalid_locale');

    expect(parseNotificationCategory(undefined)).toBeUndefined();
    expect(parseNotificationCategory('Order')).toBe('order');
    expectHttpError(() => parseNotificationCategory('after_sales'), 400, 'invalid_category');

    expect(parseUnreadFlag(undefined)).toBe(false);
    expect(parseUnreadFlag('1')).toBe(true);
    expect(parseUnreadFlag('true')).toBe(true);
    expect(parseUnreadFlag('0')).toBe(false);

    expect(
      parsePreferenceUpdates({
        preferences: [
          { category: 'order', inAppEnabled: false },
          { category: 'finance', emailEnabled: true },
        ],
      })
    ).toEqual([
      { category: 'order', inAppEnabled: false },
      { category: 'finance', emailEnabled: true },
    ]);
    expectHttpError(() => parsePreferenceUpdates(null), 400, 'invalid_preferences');
    expectHttpError(() => parsePreferenceUpdates({ preferences: 'x' }), 400, 'invalid_preferences');
    expectHttpError(
      () => parsePreferenceUpdates({ preferences: [{ category: 'order' }] }),
      400,
      'invalid_preferences'
    );
    expectHttpError(
      () => parsePreferenceUpdates({ preferences: [{ category: 'order', inAppEnabled: 'no' }] }),
      400,
      'invalid_preferences'
    );
    expectHttpError(
      () => parsePreferenceUpdates({ preferences: [{ category: 'bogus', inAppEnabled: true }] }),
      400,
      'invalid_category'
    );
    expectHttpError(
      () => parsePreferenceUpdates({ preferences: [{ category: 'security', inAppEnabled: false }] }),
      400,
      'mandatory_category_locked'
    );
    expectHttpError(
      () =>
        parsePreferenceUpdates({
          preferences: [
            { category: 'order', inAppEnabled: true },
            { category: 'order', inAppEnabled: false },
          ],
        }),
      400,
      'invalid_preferences'
    );
  });

  it('validates workbench kind filters', () => {
    expect(parseWorkbenchKinds(undefined, SALES_TODO_KINDS)).toBeUndefined();
    expect(parseWorkbenchKinds('pending_confirmation,reservation_overdue', SALES_TODO_KINDS)).toEqual([
      'pending_confirmation',
      'reservation_overdue',
    ]);
    expect(parseWorkbenchKinds('pending_confirmation,pending_confirmation', SALES_TODO_KINDS)).toEqual([
      'pending_confirmation',
    ]);
    expectHttpError(
      () => parseWorkbenchKinds('order_delete_approval', SALES_TODO_KINDS),
      400,
      'invalid_kind'
    );
    expect(parseWorkbenchKinds('order_delete_approval', ADMIN_TODO_KINDS)).toEqual([
      'order_delete_approval',
    ]);
    for (const kind of ADMIN_TODO_KINDS) {
      expect(parseWorkbenchKinds(kind, ADMIN_TODO_KINDS)).toEqual([kind]);
    }
  });

  it('parses outbox worker CLI options and rejects unsafe values', () => {
    expect(parseOutboxWorkerArgs([], {})).toEqual({
      once: false,
      intervalMs: 5_000,
      batchSize: undefined,
      legacyBatchSize: undefined,
    });
    expect(
      parseOutboxWorkerArgs(
        ['--once', '--interval-ms=1000', '--batch=10', '--legacy-batch=5'],
        {}
      )
    ).toEqual({ once: true, intervalMs: 1000, batchSize: 10, legacyBatchSize: 5 });
    expect(parseOutboxWorkerArgs([], { OUTBOX_WORKER_INTERVAL_MS: '2500' })).toMatchObject({
      intervalMs: 2500,
    });
    expect(() => parseOutboxWorkerArgs(['--interval=0'], {})).toThrow();
    expect(() => parseOutboxWorkerArgs(['--batch=201'], {})).toThrow();
    expect(() => parseOutboxWorkerArgs(['--batch'], {})).toThrow();
  });

  it('keeps the event registry and mandatory override coherent for finance events', () => {
    for (const event of [
      'FEE_APPROVAL_REQUESTED',
      'OFFLINE_PURCHASE_REQUESTED',
      'FINANCE_ANOMALY_OPENED',
      'FINANCE_ANOMALY_RESOLVED',
    ] as const) {
      expect(isInternalNotificationEvent(event)).toBe(true);
      expect(DEFAULT_OUTBOX_RECIPIENTS[event]).toBeTruthy();
    }
    // Customer transfer-out has no safe default: the caller names the former owner.
    expect(DEFAULT_OUTBOX_RECIPIENTS.CUSTOMER_TRANSFERRED_OUT).toBeUndefined();
  });
});
