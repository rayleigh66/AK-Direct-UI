import { describe, expect, it } from 'vitest';
import {
  DEFAULT_RETRY_POLICY,
  DELIVERY_ERROR_CLASSES,
  MAX_ERROR_SUMMARY_LENGTH,
  OUTBOX_CHANNELS,
  OUTBOX_LAG_ALERT_THRESHOLD_MS,
  OUTBOX_RECIPIENT_TYPES,
  OUTBOX_STATUSES,
  buildInAppNotificationDedupeKey,
  buildOutboxDedupeKey,
  classifyHttpResponse,
  classifyTransportFailure,
  classifyWeComGroupResponse,
  computeBackoffDelayMs,
  computeNextAttemptAt,
  computeOutboxLagMs,
  deriveOutboxStatus,
  isDeliveryErrorClass,
  isLeaseExpired,
  isOutboxChannel,
  isOutboxLagHigh,
  isOutboxRecipientType,
  isOutboxStatus,
  isReplayableStatus,
  parseRetryAfterSeconds,
  planDeliveryAttempt,
  planDeliveryCancellation,
  planReplay,
  planStaleInFlightRecovery,
  resolveRetryPolicy,
  type DeliveryAttemptResult,
  type OutboxStatus,
} from '../../src/notifications/outboxPolicy.js';

const NOW = new Date('2026-12-15T10:00:00.000Z');
const EVENT_ID = '11111111-1111-4111-8111-111111111111';
const USER_ID = '22222222-2222-4222-8222-222222222222';
const fixedRandom = (value: number) => () => value;

function retryable(overrides: Partial<DeliveryAttemptResult> = {}): DeliveryAttemptResult {
  return {
    outcome: 'retryable',
    errorClass: 'provider_unavailable',
    detailCode: 'HTTP_503',
    errorSummary: 'Provider is temporarily unavailable (HTTP 503).',
    httpStatus: 503,
    providerCode: null,
    retryAfterSeconds: null,
    ...overrides,
  };
}

function uncertain(overrides: Partial<DeliveryAttemptResult> = {}): DeliveryAttemptResult {
  return {
    outcome: 'uncertain',
    errorClass: 'timeout_ambiguous',
    detailCode: 'TIMEOUT_AMBIGUOUS',
    errorSummary: 'Request timed out after it may have been sent; verify delivery before replay.',
    httpStatus: null,
    providerCode: null,
    retryAfterSeconds: null,
    ...overrides,
  };
}

function delivered(overrides: Partial<DeliveryAttemptResult> = {}): DeliveryAttemptResult {
  return {
    outcome: 'delivered',
    errorClass: null,
    detailCode: null,
    errorSummary: null,
    httpStatus: 200,
    providerCode: null,
    retryAfterSeconds: null,
    ...overrides,
  };
}

function permanent(overrides: Partial<DeliveryAttemptResult> = {}): DeliveryAttemptResult {
  return {
    outcome: 'permanent',
    errorClass: 'provider_rejected',
    detailCode: 'HTTP_400',
    errorSummary: 'Provider rejected the request (HTTP 400).',
    httpStatus: 400,
    providerCode: null,
    retryAfterSeconds: null,
    ...overrides,
  };
}

describe('outbox vocabularies (aligned with 011/014)', () => {
  it('exposes the schema channels, recipient types, statuses and error classes', () => {
    expect([...OUTBOX_CHANNELS]).toEqual([
      'in_app',
      'email',
      'wecom_group_webhook',
      'wecom_ws_alert',
    ]);
    expect([...OUTBOX_RECIPIENT_TYPES]).toEqual(['internal', 'customer']);
    expect([...OUTBOX_STATUSES]).toEqual([
      'pending',
      'in_flight',
      'retry',
      'delivered',
      'dead_letter',
      'uncertain',
      'cancelled',
    ]);
    expect([...DELIVERY_ERROR_CLASSES]).toEqual([
      'network_before_send',
      'timeout_ambiguous',
      'rate_limited',
      'provider_unavailable',
      'provider_rejected',
      'config_error',
      'auth_error',
      'cancelled',
    ]);
    expect(DEFAULT_RETRY_POLICY.maxAttempts).toBe(8);
    expect(DEFAULT_RETRY_POLICY.maxAttempts).toBeLessThanOrEqual(20); // DB CHECK
  });

  it('guards untrusted database values', () => {
    for (const channel of OUTBOX_CHANNELS) expect(isOutboxChannel(channel)).toBe(true);
    expect(isOutboxChannel('sms')).toBe(false);
    expect(isOutboxChannel(null)).toBe(false);
    for (const status of OUTBOX_STATUSES) expect(isOutboxStatus(status)).toBe(true);
    expect(isOutboxStatus('partial')).toBe(false);
    expect(isOutboxRecipientType('internal')).toBe(true);
    expect(isOutboxRecipientType('internal_user')).toBe(false);
    for (const errorClass of DELIVERY_ERROR_CLASSES) expect(isDeliveryErrorClass(errorClass)).toBe(true);
    expect(isDeliveryErrorClass('none')).toBe(false);
  });
});

describe('deterministic outbox dedupe keys', () => {
  it('builds the documented outbox:v1 key', () => {
    expect(
      buildOutboxDedupeKey({
        eventId: EVENT_ID,
        recipientType: 'internal',
        recipientId: USER_ID,
        channel: 'wecom_group_webhook',
      })
    ).toBe(`outbox:v1:${EVENT_ID}:internal:${USER_ID}:wecom_group_webhook`);
    expect(buildInAppNotificationDedupeKey(EVENT_ID, 'internal', USER_ID)).toBe(
      `outbox:v1:${EVENT_ID}:internal:${USER_ID}:in_app`
    );
  });

  it('is stable, channel-specific and recipient-specific', () => {
    const base = {
      eventId: EVENT_ID,
      recipientType: 'internal' as const,
      recipientId: USER_ID,
      channel: 'in_app' as const,
    };
    const keys = new Set([
      buildOutboxDedupeKey(base),
      buildOutboxDedupeKey({ ...base, channel: 'email' }),
      buildOutboxDedupeKey({ ...base, recipientType: 'customer' }),
      buildOutboxDedupeKey({ ...base, recipientId: '33333333-3333-4333-8333-333333333333' }),
      buildOutboxDedupeKey({ ...base, eventId: '44444444-4444-4444-8444-444444444444' }),
    ]);
    expect(keys.size).toBe(5);
    expect(buildOutboxDedupeKey(base)).toBe(buildOutboxDedupeKey({ ...base }));
  });

  it('percent-encodes delimiter characters and enforces identifier and length limits', () => {
    const key = buildOutboxDedupeKey({
      eventId: 'evt:2026:1',
      recipientType: 'customer',
      recipientId: 'user:42',
      channel: 'email',
    });
    expect(key).toBe('outbox:v1:evt%3A2026%3A1:customer:user%3A42:email');
    expect(key.split(':')).toHaveLength(6);

    expect(() =>
      buildOutboxDedupeKey({
        eventId: '',
        recipientType: 'internal',
        recipientId: USER_ID,
        channel: 'in_app',
      })
    ).toThrow(TypeError);
    expect(() =>
      buildOutboxDedupeKey({
        eventId: EVENT_ID,
        recipientType: 'internal',
        recipientId: 'bad id',
        channel: 'in_app',
      })
    ).toThrow(TypeError);
    expect(() =>
      buildOutboxDedupeKey({
        eventId: EVENT_ID,
        recipientType: 'internal',
        recipientId: USER_ID,
        channel: 'sms' as never,
      })
    ).toThrow(TypeError);
    expect(() =>
      buildOutboxDedupeKey({
        eventId: 'x'.repeat(129),
        recipientType: 'internal',
        recipientId: USER_ID,
        channel: 'in_app',
      })
    ).toThrow(TypeError);
    // Long-but-valid IDs hit the 255-char key limit.
    expect(() =>
      buildOutboxDedupeKey({
        eventId: 'e'.repeat(128),
        recipientType: 'internal',
        recipientId: 'r'.repeat(128),
        channel: 'wecom_group_webhook',
      })
    ).toThrow(RangeError);
  });
});

describe('retry policy and backoff', () => {
  it('validates policy overrides and defaults to maxAttempts 8', () => {
    expect(resolveRetryPolicy()).toEqual(DEFAULT_RETRY_POLICY);
    expect(resolveRetryPolicy({ maxAttempts: 3 }).maxAttempts).toBe(3);
    expect(() => resolveRetryPolicy({ maxAttempts: 0 })).toThrow(RangeError);
    expect(() => resolveRetryPolicy({ maxAttempts: 21 })).toThrow(RangeError);
    expect(() => resolveRetryPolicy({ maxAttempts: 1.5 })).toThrow(RangeError);
    expect(() => resolveRetryPolicy({ baseDelayMs: -1 })).toThrow(RangeError);
    expect(() => resolveRetryPolicy({ factor: 0.5 })).toThrow(RangeError);
    expect(() => resolveRetryPolicy({ maxDelayMs: Number.NaN })).toThrow(RangeError);
    expect(() => resolveRetryPolicy({ jitterRatio: 1.5 })).toThrow(RangeError);
  });

  it('grows exponentially, caps at maxDelayMs and is jitter-free at random=0.5', () => {
    const delays = [1, 2, 3, 4, 5, 6, 7, 8, 20].map(attempt =>
      computeBackoffDelayMs(attempt, {}, fixedRandom(0.5))
    );
    expect(delays).toEqual([
      30_000,
      60_000,
      120_000,
      240_000,
      480_000,
      960_000,
      1_920_000,
      3_600_000,
      3_600_000,
    ]);
  });

  it('applies bounded symmetric jitter and never exceeds the cap', () => {
    expect(computeBackoffDelayMs(1, {}, fixedRandom(0))).toBe(24_000);
    expect(computeBackoffDelayMs(1, {}, fixedRandom(1))).toBe(36_000);
    expect(computeBackoffDelayMs(2, { jitterRatio: 0.5 }, fixedRandom(0))).toBe(30_000);
    expect(computeBackoffDelayMs(2, { jitterRatio: 0.5 }, fixedRandom(1))).toBe(90_000);
    for (const sample of [0, 0.1, 0.25, 0.75, 0.99, 1]) {
      const delay = computeBackoffDelayMs(8, {}, fixedRandom(sample));
      expect(delay).toBeLessThanOrEqual(DEFAULT_RETRY_POLICY.maxDelayMs);
      expect(delay).toBeGreaterThanOrEqual(0);
    }
    expect(computeBackoffDelayMs(1, { jitterRatio: 0 }, fixedRandom(0))).toBe(30_000);
  });

  it('rejects invalid attempts and random sources', () => {
    expect(() => computeBackoffDelayMs(0)).toThrow(RangeError);
    expect(() => computeBackoffDelayMs(1.5)).toThrow(RangeError);
    expect(() => computeBackoffDelayMs(1, {}, () => Number.NaN)).toThrow(RangeError);
    expect(() => computeNextAttemptAt(new Date('invalid'), 1)).toThrow(TypeError);
  });

  it('computes the next attempt time from now', () => {
    expect(computeNextAttemptAt(NOW, 1, {}, fixedRandom(0.5)).toISOString()).toBe(
      '2026-12-15T10:00:30.000Z'
    );
    expect(computeNextAttemptAt(NOW, 2, {}, fixedRandom(0.5)).toISOString()).toBe(
      '2026-12-15T10:01:00.000Z'
    );
  });

  it('parses Retry-After seconds and HTTP-dates safely', () => {
    expect(parseRetryAfterSeconds(120)).toBe(120);
    expect(parseRetryAfterSeconds('45')).toBe(45);
    expect(parseRetryAfterSeconds(' 0 ')).toBe(0);
    expect(parseRetryAfterSeconds('1.2')).toBe(2);
    expect(parseRetryAfterSeconds('Tue, 15 Dec 2026 10:02:00 GMT', NOW)).toBe(120);
    expect(parseRetryAfterSeconds('Tue, 15 Dec 2026 09:59:00 GMT', NOW)).toBe(0);
    expect(parseRetryAfterSeconds('not-a-date')).toBeNull();
    expect(parseRetryAfterSeconds(-5)).toBeNull();
    expect(parseRetryAfterSeconds(null)).toBeNull();
    expect(parseRetryAfterSeconds(undefined)).toBeNull();
    expect(parseRetryAfterSeconds(999_999)).toBe(86_400);
  });
});

describe('transport and HTTP response classification', () => {
  it('classifies transport failures: retry only when the request never reached the provider', () => {
    const beforeSend = classifyTransportFailure('network_before_send');
    expect(beforeSend).toMatchObject({
      outcome: 'retryable',
      errorClass: 'network_before_send',
      detailCode: 'NETWORK_BEFORE_SEND',
    });
    const ambiguous = classifyTransportFailure('timeout_ambiguous');
    expect(ambiguous).toMatchObject({
      outcome: 'uncertain',
      errorClass: 'timeout_ambiguous',
      detailCode: 'TIMEOUT_AMBIGUOUS',
    });
    expect(ambiguous.errorSummary).toMatch(/verify delivery/i);
    expect(() => classifyTransportFailure('other' as never)).toThrow(TypeError);
  });

  it('classifies HTTP statuses for generic webhook/email providers', () => {
    for (const status of [200, 201, 202, 204]) {
      expect(classifyHttpResponse({ status })).toEqual({
        outcome: 'delivered',
        errorClass: null,
        detailCode: null,
        errorSummary: null,
        httpStatus: status,
        providerCode: null,
        retryAfterSeconds: null,
      });
    }

    for (const status of [301, 302, 303, 307, 308]) {
      expect(classifyHttpResponse({ status })).toMatchObject({
        outcome: 'permanent',
        errorClass: 'config_error',
        detailCode: 'REDIRECT_BLOCKED',
        httpStatus: status,
      });
    }
    expect(classifyHttpResponse({ status: 304 })).toMatchObject({
      outcome: 'permanent',
      errorClass: 'provider_rejected',
      detailCode: 'HTTP_304',
    });

    expect(classifyHttpResponse({ status: 408 })).toMatchObject({
      outcome: 'retryable',
      errorClass: 'provider_unavailable',
      detailCode: 'HTTP_408',
    });
    expect(classifyHttpResponse({ status: 429, retryAfterSeconds: 120 })).toMatchObject({
      outcome: 'retryable',
      errorClass: 'rate_limited',
      detailCode: 'HTTP_429',
      retryAfterSeconds: 120,
      httpStatus: 429,
    });
    for (const status of [401, 403]) {
      expect(classifyHttpResponse({ status })).toMatchObject({
        outcome: 'permanent',
        errorClass: 'auth_error',
        detailCode: `HTTP_${status}`,
      });
    }
    for (const status of [404, 410]) {
      expect(classifyHttpResponse({ status })).toMatchObject({
        outcome: 'permanent',
        errorClass: 'config_error',
        detailCode: `HTTP_${status}`,
      });
    }
    for (const status of [400, 409, 413, 422]) {
      expect(classifyHttpResponse({ status })).toMatchObject({
        outcome: 'permanent',
        errorClass: 'provider_rejected',
        detailCode: `HTTP_${status}`,
      });
    }
    for (const status of [500, 502, 503, 504]) {
      expect(classifyHttpResponse({ status, retryAfterSeconds: 30 })).toMatchObject({
        outcome: 'retryable',
        errorClass: 'provider_unavailable',
        detailCode: `HTTP_${status}`,
        retryAfterSeconds: 30,
      });
    }
    expect(classifyHttpResponse({ status: 100 })).toMatchObject({
      outcome: 'permanent',
      errorClass: 'config_error',
      detailCode: 'HTTP_100',
    });
    expect(() => classifyHttpResponse({ status: 99 })).toThrow(RangeError);
    expect(() => classifyHttpResponse({ status: 600 })).toThrow(RangeError);
    expect(() => classifyHttpResponse({ status: 200.5 })).toThrow(RangeError);
  });
});

describe('WeCom group-robot response classification', () => {
  it('treats only errcode 0 as delivered', () => {
    expect(classifyWeComGroupResponse({ httpStatus: 200, errcode: 0 })).toEqual({
      outcome: 'delivered',
      errorClass: null,
      detailCode: null,
      errorSummary: null,
      httpStatus: 200,
      providerCode: '0',
      retryAfterSeconds: null,
    });
    expect(classifyWeComGroupResponse({ httpStatus: 200, errcode: '0' })).toMatchObject({
      outcome: 'delivered',
      providerCode: '0',
    });
    expect(classifyWeComGroupResponse({ httpStatus: 200, errcode: '0' })).toEqual(
      classifyWeComGroupResponse({ httpStatus: 200, errcode: 0 })
    );
  });

  it('retries only busy and rate-limit codes', () => {
    expect(classifyWeComGroupResponse({ httpStatus: 200, errcode: -1 })).toMatchObject({
      outcome: 'retryable',
      errorClass: 'provider_unavailable',
      detailCode: 'WECOM_-1',
      providerCode: '-1',
    });
    expect(
      classifyWeComGroupResponse({ httpStatus: 200, errcode: 45009, retryAfterSeconds: 90 })
    ).toMatchObject({
      outcome: 'retryable',
      errorClass: 'rate_limited',
      detailCode: 'WECOM_45009',
      retryAfterSeconds: 90,
    });
  });

  it('dead-letters configuration and auth errors with stable codes', () => {
    for (const errcode of [93000, 93001, 93004, 93006, 93008]) {
      expect(classifyWeComGroupResponse({ httpStatus: 200, errcode })).toMatchObject({
        outcome: 'permanent',
        errorClass: 'config_error',
        detailCode: `WECOM_${errcode}`,
      });
    }
    for (const errcode of [40001, 40014, 42001, 48001]) {
      expect(classifyWeComGroupResponse({ httpStatus: 200, errcode })).toMatchObject({
        outcome: 'permanent',
        errorClass: 'auth_error',
        detailCode: `WECOM_${errcode}`,
      });
    }
    expect(classifyWeComGroupResponse({ httpStatus: 200, errcode: 86001 })).toMatchObject({
      outcome: 'permanent',
      errorClass: 'provider_rejected',
      detailCode: 'WECOM_86001',
      providerCode: '86001',
    });
  });

  it('marks an unparseable HTTP 2xx body as uncertain instead of resending', () => {
    for (const errcode of [undefined, null, '', 'abc', 1.5]) {
      expect(classifyWeComGroupResponse({ httpStatus: 200, errcode: errcode as never })).toMatchObject({
        outcome: 'uncertain',
        errorClass: 'timeout_ambiguous',
        detailCode: 'UNCONFIRMED_PROVIDER_RESPONSE',
      });
    }
  });

  it('delegates non-2xx responses to the HTTP classifier', () => {
    expect(classifyWeComGroupResponse({ httpStatus: 429, retryAfterSeconds: 30 })).toMatchObject({
      outcome: 'retryable',
      errorClass: 'rate_limited',
      detailCode: 'HTTP_429',
      retryAfterSeconds: 30,
    });
    expect(classifyWeComGroupResponse({ httpStatus: 503 })).toMatchObject({
      outcome: 'retryable',
      errorClass: 'provider_unavailable',
      detailCode: 'HTTP_503',
    });
    expect(classifyWeComGroupResponse({ httpStatus: 302 })).toMatchObject({
      outcome: 'permanent',
      errorClass: 'config_error',
      detailCode: 'REDIRECT_BLOCKED',
    });
    expect(classifyWeComGroupResponse({ httpStatus: 401 })).toMatchObject({
      outcome: 'permanent',
      errorClass: 'auth_error',
    });
    expect(() => classifyWeComGroupResponse({ httpStatus: 99, errcode: 0 })).toThrow(RangeError);
  });
});

describe('planDeliveryAttempt', () => {
  it('delivers on the first attempt and records completion', () => {
    const plan = planDeliveryAttempt({
      attempt: 1,
      result: classifyHttpResponse({ status: 200 }),
      now: NOW,
    });
    expect(plan).toEqual({
      status: 'delivered',
      attempts: 1,
      nextAttemptAt: null,
      lastAttemptAt: NOW,
      deliveredAt: NOW,
      completedAt: NOW,
      cancelledAt: null,
      lastErrorCode: null,
      lastErrorSummary: null,
      responseCode: 200,
      detailCode: null,
      retryAfterSeconds: null,
    });
  });

  it('schedules a retry with backoff and the error class for later attempts', () => {
    const plan = planDeliveryAttempt({
      attempt: 1,
      result: classifyHttpResponse({ status: 503 }),
      now: NOW,
      random: fixedRandom(0.5),
    });
    expect(plan).toMatchObject({
      status: 'retry',
      attempts: 1,
      lastAttemptAt: NOW,
      nextAttemptAt: new Date('2026-12-15T10:00:30.000Z'),
      deliveredAt: null,
      completedAt: null,
      cancelledAt: null,
      lastErrorCode: 'provider_unavailable',
      lastErrorSummary: 'Provider is temporarily unavailable (HTTP 503).',
      responseCode: 503,
      detailCode: 'HTTP_503',
      retryAfterSeconds: null,
    });

    const second = planDeliveryAttempt({
      attempt: 2,
      result: classifyTransportFailure('network_before_send'),
      now: NOW,
      random: fixedRandom(0.5),
    });
    expect(second).toMatchObject({
      status: 'retry',
      attempts: 2,
      nextAttemptAt: new Date('2026-12-15T10:01:00.000Z'),
      lastErrorCode: 'network_before_send',
    });
  });

  it('honours Retry-After, capped by maxDelayMs', () => {
    const slowBackoff = planDeliveryAttempt({
      attempt: 1,
      result: classifyHttpResponse({ status: 429, retryAfterSeconds: 120 }),
      now: NOW,
      random: fixedRandom(0.5),
    });
    expect(slowBackoff.nextAttemptAt).toEqual(new Date('2026-12-15T10:02:00.000Z'));

    const shorterThanBackoff = planDeliveryAttempt({
      attempt: 2,
      result: classifyHttpResponse({ status: 429, retryAfterSeconds: 10 }),
      now: NOW,
      random: fixedRandom(0.5),
    });
    expect(shorterThanBackoff.nextAttemptAt).toEqual(new Date('2026-12-15T10:01:00.000Z'));

    const capped = planDeliveryAttempt({
      attempt: 1,
      result: classifyHttpResponse({ status: 429, retryAfterSeconds: 86_400 }),
      now: NOW,
      random: fixedRandom(0.5),
      policy: { maxDelayMs: 300_000 },
    });
    expect(capped.nextAttemptAt).toEqual(new Date('2026-12-15T10:05:00.000Z'));
  });

  it('dead-letters when the final allowed attempt is retryable', () => {
    const last = planDeliveryAttempt({
      attempt: 8,
      result: retryable(),
      now: NOW,
      random: fixedRandom(0.5),
    });
    expect(last).toMatchObject({
      status: 'dead_letter',
      attempts: 8,
      nextAttemptAt: null,
      completedAt: NOW,
      deliveredAt: null,
      lastErrorCode: 'provider_unavailable',
    });

    const custom = planDeliveryAttempt({
      attempt: 2,
      result: retryable(),
      now: NOW,
      policy: { maxAttempts: 2 },
      random: fixedRandom(0.5),
    });
    expect(custom.status).toBe('dead_letter');
    expect(custom.completedAt).toEqual(NOW);
  });

  it('dead-letters permanent failures immediately', () => {
    const plan = planDeliveryAttempt({
      attempt: 1,
      result: classifyWeComGroupResponse({ httpStatus: 200, errcode: 93000 }),
      now: NOW,
    });
    expect(plan).toMatchObject({
      status: 'dead_letter',
      attempts: 1,
      nextAttemptAt: null,
      completedAt: NOW,
      lastErrorCode: 'config_error',
      detailCode: 'WECOM_93000',
      responseCode: 93000,
    });
  });

  it('marks ambiguous outcomes uncertain without scheduling a retry', () => {
    const plan = planDeliveryAttempt({
      attempt: 3,
      result: classifyTransportFailure('timeout_ambiguous'),
      now: NOW,
    });
    expect(plan).toEqual({
      status: 'uncertain',
      attempts: 3,
      nextAttemptAt: null,
      lastAttemptAt: NOW,
      deliveredAt: null,
      completedAt: null,
      cancelledAt: null,
      lastErrorCode: 'timeout_ambiguous',
      lastErrorSummary: 'Request timed out after it may have been sent; verify delivery before replay.',
      responseCode: null,
      detailCode: 'TIMEOUT_AMBIGUOUS',
      retryAfterSeconds: null,
    });

    const unconfirmed = planDeliveryAttempt({
      attempt: 1,
      result: classifyWeComGroupResponse({ httpStatus: 200 }),
      now: NOW,
    });
    expect(unconfirmed.status).toBe('uncertain');
    expect(unconfirmed.detailCode).toBe('UNCONFIRMED_PROVIDER_RESPONSE');
    expect(unconfirmed.nextAttemptAt).toBeNull();
  });

  it('keeps the error summary within the DB length and validates inputs', () => {
    const longSummary = planDeliveryAttempt({
      attempt: 1,
      result: retryable({ errorSummary: 'z'.repeat(1000) }),
      now: NOW,
    });
    expect(longSummary.lastErrorSummary).toHaveLength(MAX_ERROR_SUMMARY_LENGTH);

    expect(() => planDeliveryAttempt({ attempt: 0, result: delivered(), now: NOW })).toThrow(RangeError);
    expect(() => planDeliveryAttempt({ attempt: 1, result: delivered(), now: new Date('x') })).toThrow(TypeError);
    expect(() =>
      planDeliveryAttempt({
        attempt: 1,
        result: { ...delivered(), errorClass: 'provider_rejected' },
        now: NOW,
      })
    ).toThrow(TypeError);
    expect(() =>
      planDeliveryAttempt({
        attempt: 1,
        result: { ...retryable(), errorClass: 'timeout_ambiguous' },
        now: NOW,
      })
    ).toThrow(TypeError);
    expect(() =>
      planDeliveryAttempt({
        attempt: 1,
        result: { ...retryable(), errorClass: 'provider_rejected' },
        now: NOW,
      })
    ).toThrow(TypeError);
    expect(() =>
      planDeliveryAttempt({
        attempt: 1,
        result: { ...uncertain(), errorClass: 'provider_unavailable' },
        now: NOW,
      })
    ).toThrow(TypeError);
    expect(() =>
      planDeliveryAttempt({
        attempt: 1,
        result: { ...retryable(), errorClass: 'cancelled' },
        now: NOW,
      })
    ).toThrow(TypeError);
    expect(() =>
      planDeliveryAttempt({
        attempt: 1,
        result: { ...permanent(), errorSummary: '   ' },
        now: NOW,
      })
    ).toThrow(TypeError);
  });
});

describe('pre-send cancellation, stale leases and replay', () => {
  it('cancels without consuming an attempt', () => {
    const plan = planDeliveryCancellation({ attempts: 0, now: NOW });
    expect(plan).toEqual({
      status: 'cancelled',
      attempts: 0,
      nextAttemptAt: null,
      lastAttemptAt: null,
      deliveredAt: null,
      completedAt: NOW,
      cancelledAt: NOW,
      lastErrorCode: 'cancelled',
      lastErrorSummary: 'Delivery cancelled before sending: recipient is no longer eligible.',
      responseCode: null,
      detailCode: 'CANCELLED',
      retryAfterSeconds: null,
    });
    const withReason = planDeliveryCancellation({
      attempts: 2,
      now: NOW,
      summary: 'WeCom user mapping missing for the current assignee.',
    });
    expect(withReason.attempts).toBe(2);
    expect(withReason.lastErrorSummary).toBe('WeCom user mapping missing for the current assignee.');
    expect(() => planDeliveryCancellation({ attempts: -1, now: NOW })).toThrow(RangeError);
  });

  it('recovers stale in-flight leases without auto-resending attempted deliveries', () => {
    expect(isLeaseExpired(new Date('2026-12-15T10:01:00.000Z'), NOW)).toBe(false);
    expect(isLeaseExpired(new Date('2026-12-15T09:59:00.000Z'), NOW)).toBe(true);
    expect(isLeaseExpired(null, NOW)).toBe(true);
    expect(isLeaseExpired(new Date('2026-12-15T09:59:50.000Z'), NOW, 30_000)).toBe(false);
    expect(isLeaseExpired(new Date('2026-12-15T09:59:00.000Z'), NOW, 30_000)).toBe(true);

    const healthy = planStaleInFlightRecovery({
      attempts: 1,
      leaseExpiresAt: new Date('2026-12-15T10:01:00.000Z'),
      now: NOW,
    });
    expect(healthy).toEqual({
      stale: false,
      status: null,
      attempts: 1,
      nextAttemptAt: null,
      lastErrorCode: null,
      lastErrorSummary: null,
      completedAt: null,
    });

    const neverAttempted = planStaleInFlightRecovery({
      attempts: 0,
      leaseExpiresAt: new Date('2026-12-15T09:59:00.000Z'),
      now: NOW,
    });
    expect(neverAttempted).toEqual({
      stale: true,
      status: 'pending',
      attempts: 0,
      nextAttemptAt: NOW,
      lastErrorCode: null,
      lastErrorSummary: null,
      completedAt: null,
    });

    const attempted = planStaleInFlightRecovery({
      attempts: 3,
      leaseExpiresAt: new Date('2026-12-15T09:59:00.000Z'),
      now: NOW,
    });
    expect(attempted).toMatchObject({
      stale: true,
      status: 'uncertain',
      attempts: 3,
      nextAttemptAt: null,
      lastErrorCode: 'timeout_ambiguous',
      completedAt: null,
    });
    expect(attempted.lastErrorSummary).toMatch(/verify delivery/i);
  });

  it('allows replay only for dead_letter and uncertain deliveries', () => {
    expect(isReplayableStatus('dead_letter')).toBe(true);
    expect(isReplayableStatus('uncertain')).toBe(true);
    for (const status of ['pending', 'in_flight', 'retry', 'delivered', 'cancelled'] as OutboxStatus[]) {
      expect(isReplayableStatus(status)).toBe(false);
      expect(planReplay({ status, now: NOW })).toEqual({
        allowed: false,
        reason: 'NOT_REPLAYABLE',
        status,
      });
    }

    for (const status of ['dead_letter', 'uncertain'] as const) {
      expect(planReplay({ status, replayCount: 2, now: NOW })).toEqual({
        allowed: true,
        status: 'pending',
        attempts: 0,
        nextAttemptAt: NOW,
        replayCount: 3,
        lastErrorCode: null,
        lastErrorSummary: null,
        completedAt: null,
        cancelledAt: null,
      });
    }
    expect(planReplay({ status: 'dead_letter', now: NOW })).toMatchObject({ replayCount: 1 });
    expect(() => planReplay({ status: 'bogus' as never, now: NOW })).toThrow(TypeError);
    expect(() => planReplay({ status: 'dead_letter', replayCount: -1, now: NOW })).toThrow(RangeError);
  });
});

describe('outbox aggregation and lag monitoring', () => {
  it('derives the aggregate status without a partial state', () => {
    const cases: Array<[OutboxStatus[], OutboxStatus]> = [
      [[], 'pending'],
      [['delivered'], 'delivered'],
      [['delivered', 'delivered'], 'delivered'],
      [['delivered', 'cancelled'], 'delivered'],
      [['cancelled', 'cancelled'], 'cancelled'],
      [['pending', 'pending'], 'pending'],
      [['pending', 'cancelled'], 'pending'],
      [['retry', 'pending'], 'retry'],
      [['retry', 'delivered'], 'retry'],
      [['in_flight', 'pending'], 'in_flight'],
      [['in_flight', 'delivered'], 'in_flight'],
      [['dead_letter', 'delivered'], 'dead_letter'],
      [['dead_letter', 'uncertain'], 'dead_letter'],
      [['uncertain', 'delivered'], 'uncertain'],
      [['uncertain', 'retry'], 'uncertain'],
      [['cancelled', 'dead_letter'], 'dead_letter'],
      [['in_flight', 'delivered', 'delivered'], 'in_flight'],
    ];
    for (const [statuses, expected] of cases) {
      expect(deriveOutboxStatus(statuses)).toBe(expected);
    }
    expect(() => deriveOutboxStatus(['delivered', 'partial' as never])).toThrow(RangeError);
  });

  it('measures lag only for due-and-unprocessed rows and applies the threshold', () => {
    expect(computeOutboxLagMs({ now: NOW, oldestPendingAt: null })).toBeNull();
    expect(computeOutboxLagMs({ now: NOW, oldestPendingAt: undefined })).toBeNull();
    expect(
      computeOutboxLagMs({ now: NOW, oldestPendingAt: new Date('2026-12-15T09:58:00.000Z') })
    ).toBe(120_000);
    expect(
      computeOutboxLagMs({ now: NOW, oldestPendingAt: new Date('2026-12-15T10:05:00.000Z') })
    ).toBe(0);

    expect(
      isOutboxLagHigh({ now: NOW, oldestPendingAt: new Date('2026-12-15T09:58:00.000Z') })
    ).toBe(false);
    expect(
      isOutboxLagHigh({
        now: NOW,
        oldestPendingAt: new Date('2026-12-15T09:50:00.000Z'),
      })
    ).toBe(false); // 10 minutes < default 15-minute threshold (014 seed)
    expect(
      isOutboxLagHigh({
        now: NOW,
        oldestPendingAt: new Date('2026-12-15T09:40:00.000Z'),
      })
    ).toBe(true);
    expect(
      isOutboxLagHigh({
        now: NOW,
        oldestPendingAt: new Date('2026-12-15T09:58:00.000Z'),
        thresholdMs: 60_000,
      })
    ).toBe(true);
    expect(isOutboxLagHigh({ now: NOW, oldestPendingAt: null })).toBe(false);
    expect(OUTBOX_LAG_ALERT_THRESHOLD_MS).toBe(15 * 60_000);
    expect(() =>
      isOutboxLagHigh({ now: NOW, oldestPendingAt: null, thresholdMs: -1 })
    ).toThrow(RangeError);
  });
});
