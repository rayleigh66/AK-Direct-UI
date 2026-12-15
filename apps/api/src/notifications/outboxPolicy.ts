/**
 * Transactional outbox / delivery policy primitives (P16, P33, P34).
 *
 * Pure, DB-free functions shared by the outbox dispatcher, delivery workers
 * and the alert probe. Names and vocabularies match the V1 schema
 * (`apps/api/migrations/011_v1_commercial.sql` + `014_v1_intelligence_ops.sql`):
 *
 *  - statuses: pending | in_flight | retry | delivered | dead_letter |
 *    uncertain | cancelled (same vocabulary for domain_outbox and
 *    notification_deliveries);
 *  - channels: in_app | email | wecom_group_webhook | wecom_ws_alert;
 *  - error classes (stored in `error_code` / `last_error_code`):
 *    network_before_send | timeout_ambiguous | rate_limited |
 *    provider_unavailable | provider_rejected | config_error | auth_error |
 *    cancelled;
 *  - dedupe key: `outbox:v1:<eventId>:<recipientType>:<recipientId>:<channel>`.
 *
 * Delivery contract:
 *  - network failures before the request is sent and explicit retryable
 *    responses are retried with capped exponential backoff + jitter, honouring
 *    Retry-After up to the policy cap;
 *  - a request that may have reached the provider but whose result is unknown
 *    (client timeout after send, malformed 2xx provider body, worker lease
 *    expiry during send) becomes `uncertain` and is NEVER auto-resent — it
 *    requires manual verification / explicit replay;
 *  - permanent rejections and exhausted retries become `dead_letter`;
 *  - external failures never roll back the business transaction: the worker
 *    only updates outbox/delivery rows after the business commit.
 */

import { isRedirectStatus } from './security.js';

export const OUTBOX_CHANNELS = [
  'in_app',
  'email',
  'wecom_group_webhook',
  'wecom_ws_alert',
] as const;
export type OutboxChannel = (typeof OUTBOX_CHANNELS)[number];

export const OUTBOX_RECIPIENT_TYPES = ['internal', 'customer'] as const;
export type OutboxRecipientType = (typeof OUTBOX_RECIPIENT_TYPES)[number];

export const OUTBOX_STATUSES = [
  'pending',
  'in_flight',
  'retry',
  'delivered',
  'dead_letter',
  'uncertain',
  'cancelled',
] as const;
export type OutboxStatus = (typeof OUTBOX_STATUSES)[number];

export const DELIVERY_ERROR_CLASSES = [
  'network_before_send',
  'timeout_ambiguous',
  'rate_limited',
  'provider_unavailable',
  'provider_rejected',
  'config_error',
  'auth_error',
  'cancelled',
] as const;
export type DeliveryErrorClass = (typeof DELIVERY_ERROR_CLASSES)[number];

export const OUTBOX_DEDUPE_VERSION = 'v1';
export const MAX_DEDUPE_KEY_LENGTH = 255;
export const MAX_ERROR_SUMMARY_LENGTH = 300;
/**
 * Fallback alert threshold when a due outbox row has waited this long without
 * being dispatched. Matches 014's seeded `outbox_lag_alert_minutes = 15`;
 * workers should prefer the configurable threshold setting when present.
 */
export const OUTBOX_LAG_ALERT_THRESHOLD_MS = 15 * 60_000;

export function isOutboxChannel(value: unknown): value is OutboxChannel {
  return typeof value === 'string' && (OUTBOX_CHANNELS as readonly string[]).includes(value);
}

export function isOutboxRecipientType(value: unknown): value is OutboxRecipientType {
  return (
    typeof value === 'string' && (OUTBOX_RECIPIENT_TYPES as readonly string[]).includes(value)
  );
}

export function isOutboxStatus(value: unknown): value is OutboxStatus {
  return typeof value === 'string' && (OUTBOX_STATUSES as readonly string[]).includes(value);
}

export function isDeliveryErrorClass(value: unknown): value is DeliveryErrorClass {
  return (
    typeof value === 'string' && (DELIVERY_ERROR_CLASSES as readonly string[]).includes(value)
  );
}

// ---------------------------------------------------------------------------
// Retry policy and backoff
// ---------------------------------------------------------------------------

export interface RetryPolicy {
  /** Total attempts allowed (1..20, aligned with the DB CHECK). */
  maxAttempts: number;
  /** Delay before the second attempt (the first retry). */
  baseDelayMs: number;
  /** Exponential multiplier per attempt. */
  factor: number;
  /** Hard cap for any single delay, including Retry-After. */
  maxDelayMs: number;
  /** Symmetric jitter ratio (0..1): 0.2 means ±20% around the base delay. */
  jitterRatio: number;
}

export type RetryPolicyOverrides = Partial<RetryPolicy>;

export const DEFAULT_RETRY_POLICY: RetryPolicy = Object.freeze({
  maxAttempts: 8,
  baseDelayMs: 30_000,
  factor: 2,
  maxDelayMs: 60 * 60_000,
  jitterRatio: 0.2,
});

function isValidDate(value: unknown): value is Date {
  return value instanceof Date && Number.isFinite(value.getTime());
}

function assertValidNow(now: Date, label = 'now'): void {
  if (!isValidDate(now)) {
    throw new TypeError(`${label} must be a valid Date.`);
  }
}

function assertNonNegativeInteger(value: number, label: string): void {
  if (!Number.isInteger(value) || value < 0) {
    throw new RangeError(`${label} must be a non-negative integer.`);
  }
}

/** Merge overrides onto defaults and validate every field. */
export function resolveRetryPolicy(overrides: RetryPolicyOverrides = {}): RetryPolicy {
  const policy: RetryPolicy = { ...DEFAULT_RETRY_POLICY, ...overrides };
  if (!Number.isInteger(policy.maxAttempts) || policy.maxAttempts < 1 || policy.maxAttempts > 20) {
    throw new RangeError('RetryPolicy.maxAttempts must be an integer between 1 and 20.');
  }
  if (!Number.isFinite(policy.baseDelayMs) || policy.baseDelayMs < 0) {
    throw new RangeError('RetryPolicy.baseDelayMs must be a non-negative finite number.');
  }
  if (!Number.isFinite(policy.factor) || policy.factor < 1) {
    throw new RangeError('RetryPolicy.factor must be a finite number >= 1.');
  }
  if (!Number.isFinite(policy.maxDelayMs) || policy.maxDelayMs < 0) {
    throw new RangeError('RetryPolicy.maxDelayMs must be a non-negative finite number.');
  }
  if (
    !Number.isFinite(policy.jitterRatio) ||
    policy.jitterRatio < 0 ||
    policy.jitterRatio > 1
  ) {
    throw new RangeError('RetryPolicy.jitterRatio must be a finite number between 0 and 1.');
  }
  return policy;
}

/**
 * Delay before the attempt AFTER `attempt` failed, where `attempt` is the
 * 1-based number of the attempt that just failed. Capped at `maxDelayMs` and
 * jittered symmetrically. Inject `random = () => 0.5` for a deterministic,
 * jitter-free delay.
 */
export function computeBackoffDelayMs(
  attempt: number,
  overrides: RetryPolicyOverrides = {},
  random: () => number = Math.random
): number {
  if (!Number.isInteger(attempt) || attempt < 1) {
    throw new RangeError('attempt must be a positive integer.');
  }
  const policy = resolveRetryPolicy(overrides);
  const raw = policy.baseDelayMs * policy.factor ** (attempt - 1);
  const capped = Math.min(policy.maxDelayMs, Number.isFinite(raw) ? raw : policy.maxDelayMs);
  if (policy.jitterRatio === 0) return Math.round(capped);

  const sample = random();
  if (!Number.isFinite(sample)) {
    throw new RangeError('random must return a finite number between 0 and 1.');
  }
  const clamped = Math.min(1, Math.max(0, sample));
  const jittered = capped * (1 + policy.jitterRatio * (2 * clamped - 1));
  return Math.round(Math.min(policy.maxDelayMs, Math.max(0, jittered)));
}

export function computeNextAttemptAt(
  now: Date,
  attempt: number,
  overrides: RetryPolicyOverrides = {},
  random: () => number = Math.random
): Date {
  assertValidNow(now);
  return new Date(now.getTime() + computeBackoffDelayMs(attempt, overrides, random));
}

/** Parse an HTTP Retry-After header (delta-seconds or HTTP-date) into seconds. */
export function parseRetryAfterSeconds(
  value: string | number | null | undefined,
  now: Date = new Date()
): number | null {
  assertValidNow(now, 'now');
  if (value === null || value === undefined) return null;
  const MAX_RETRY_AFTER_SECONDS = 86_400;
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value < 0) return null;
    return Math.min(MAX_RETRY_AFTER_SECONDS, Math.ceil(value));
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const seconds = Number(trimmed);
    if (!Number.isFinite(seconds) || seconds < 0) return null;
    return Math.min(MAX_RETRY_AFTER_SECONDS, Math.ceil(seconds));
  }
  const date = new Date(trimmed);
  if (!Number.isFinite(date.getTime())) return null;
  const seconds = Math.ceil((date.getTime() - now.getTime()) / 1000);
  return Math.min(MAX_RETRY_AFTER_SECONDS, Math.max(0, seconds));
}

// ---------------------------------------------------------------------------
// Deterministic dedupe keys
// ---------------------------------------------------------------------------

const OUTBOX_KEY_ID_REGEX = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

export interface OutboxDedupeInput {
  /** Stable identifier of the logical event (usually a UUID). */
  eventId: string;
  recipientType: OutboxRecipientType;
  recipientId: string;
  channel: OutboxChannel;
}

/**
 * `outbox:v1:<eventId>:<recipientType>:<recipientId>:<channel>`.
 *
 * One key per (event, recipient, channel): a replayed business transaction or
 * a duplicated enqueue attempt collides on the UNIQUE index, while different
 * channels for the same recipient stay independent. IDs containing `:` are
 * percent-encoded so the key stays unambiguous. Template version is stored on
 * the delivery row and intentionally NOT part of the key (upgrading a template
 * must not resend already-delivered notifications).
 */
export function buildOutboxDedupeKey(input: OutboxDedupeInput): string {
  if (typeof input?.eventId !== 'string' || !OUTBOX_KEY_ID_REGEX.test(input.eventId.trim())) {
    throw new TypeError('eventId must be a non-empty identifier (1..128 chars: letters, digits, . _ : -).');
  }
  if (typeof input.recipientId !== 'string' || !OUTBOX_KEY_ID_REGEX.test(input.recipientId.trim())) {
    throw new TypeError('recipientId must be a non-empty identifier (1..128 chars: letters, digits, . _ : -).');
  }
  if (!isOutboxRecipientType(input.recipientType)) {
    throw new TypeError(`recipientType must be one of: ${OUTBOX_RECIPIENT_TYPES.join(', ')}.`);
  }
  if (!isOutboxChannel(input.channel)) {
    throw new TypeError(`channel must be one of: ${OUTBOX_CHANNELS.join(', ')}.`);
  }
  const key = [
    'outbox',
    OUTBOX_DEDUPE_VERSION,
    encodeURIComponent(input.eventId.trim()),
    input.recipientType,
    encodeURIComponent(input.recipientId.trim()),
    input.channel,
  ].join(':');
  if (key.length > MAX_DEDUPE_KEY_LENGTH) {
    throw new RangeError(`Outbox dedupe key exceeds ${MAX_DEDUPE_KEY_LENGTH} characters.`);
  }
  return key;
}

/** Convenience wrapper for the in-app notification row's dedupe key. */
export function buildInAppNotificationDedupeKey(
  eventId: string,
  recipientType: OutboxRecipientType,
  recipientId: string
): string {
  return buildOutboxDedupeKey({ eventId, recipientType, recipientId, channel: 'in_app' });
}

// ---------------------------------------------------------------------------
// Delivery attempt classification
// ---------------------------------------------------------------------------

export type DeliveryAttemptOutcome = 'delivered' | 'retryable' | 'permanent' | 'uncertain';

/**
 * Normalised result of one delivery attempt. `errorClass` matches the DB
 * `error_code` vocabulary; `detailCode` is a stable diagnostic code for logs
 * (e.g. `HTTP_429`, `WECOM_45009`, `REDIRECT_BLOCKED`); summaries are static
 * and secret-free (provider bodies are never copied).
 */
export interface DeliveryAttemptResult {
  outcome: DeliveryAttemptOutcome;
  errorClass: DeliveryErrorClass | null;
  detailCode: string | null;
  errorSummary: string | null;
  httpStatus: number | null;
  providerCode: string | null;
  retryAfterSeconds: number | null;
}

function delivered(
  httpStatus: number | null,
  providerCode: string | null = null
): DeliveryAttemptResult {
  return {
    outcome: 'delivered',
    errorClass: null,
    detailCode: null,
    errorSummary: null,
    httpStatus,
    providerCode,
    retryAfterSeconds: null,
  };
}

function failed(
  outcome: Exclude<DeliveryAttemptOutcome, 'delivered'>,
  errorClass: DeliveryErrorClass,
  detailCode: string,
  errorSummary: string,
  options: {
    httpStatus?: number | null;
    providerCode?: string | null;
    retryAfterSeconds?: number | null;
  } = {}
): DeliveryAttemptResult {
  return {
    outcome,
    errorClass,
    detailCode,
    errorSummary: errorSummary.slice(0, MAX_ERROR_SUMMARY_LENGTH),
    httpStatus: options.httpStatus ?? null,
    providerCode: options.providerCode ?? null,
    retryAfterSeconds:
      options.retryAfterSeconds !== undefined && options.retryAfterSeconds !== null && options.retryAfterSeconds >= 0
        ? options.retryAfterSeconds
        : null,
  };
}

export type TransportFailureKind = 'network_before_send' | 'timeout_ambiguous';

/**
 * Classify a client-side transport failure.
 *  - `network_before_send`: connection refused / DNS / TLS handshake failure —
 *    the request never reached the provider, so retrying is safe;
 *  - `timeout_ambiguous`: the request may have been accepted — mark uncertain
 *    and verify instead of auto-resending (no absolute exactly-once guarantee).
 */
export function classifyTransportFailure(kind: TransportFailureKind): DeliveryAttemptResult {
  if (kind === 'network_before_send') {
    return failed(
      'retryable',
      'network_before_send',
      'NETWORK_BEFORE_SEND',
      'Connection failed before the request could be sent; safe to retry.'
    );
  }
  if (kind === 'timeout_ambiguous') {
    return failed(
      'uncertain',
      'timeout_ambiguous',
      'TIMEOUT_AMBIGUOUS',
      'Request timed out after it may have been sent; verify delivery before replay.'
    );
  }
  throw new TypeError('Transport failure kind must be network_before_send or timeout_ambiguous.');
}

/**
 * Classify an HTTP response for a generic outbound channel (webhook / email
 * provider). Redirects are blocked and treated as a permanent configuration
 * error; 429 and 5xx (plus 408) are retryable; other 4xx are permanent.
 */
export function classifyHttpResponse(input: {
  status: number;
  retryAfterSeconds?: number | null;
}): DeliveryAttemptResult {
  const status = input?.status;
  if (!Number.isInteger(status) || status < 100 || status > 599) {
    throw new RangeError('HTTP status must be an integer between 100 and 599.');
  }
  const retryAfter = normalizeRetryAfter(input?.retryAfterSeconds);

  if (status >= 200 && status <= 299) return delivered(status);
  if (isRedirectStatus(status)) {
    return failed(
      'permanent',
      'config_error',
      'REDIRECT_BLOCKED',
      'Provider returned a redirect; webhook redirects are never followed.',
      { httpStatus: status }
    );
  }
  if (status >= 300 && status <= 399) {
    return failed(
      'permanent',
      'provider_rejected',
      `HTTP_${status}`,
      `Provider returned an unexpected HTTP ${status} response.`,
      { httpStatus: status }
    );
  }
  if (status === 408) {
    return failed(
      'retryable',
      'provider_unavailable',
      'HTTP_408',
      'Provider timed out waiting for the request (HTTP 408).',
      { httpStatus: status }
    );
  }
  if (status === 429) {
    return failed(
      'retryable',
      'rate_limited',
      'HTTP_429',
      'Provider rate limit reached (HTTP 429).',
      { httpStatus: status, retryAfterSeconds: retryAfter }
    );
  }
  if (status === 401 || status === 403) {
    return failed(
      'permanent',
      'auth_error',
      `HTTP_${status}`,
      `Provider rejected the credential (HTTP ${status}).`,
      { httpStatus: status }
    );
  }
  if (status === 404 || status === 410) {
    return failed(
      'permanent',
      'config_error',
      `HTTP_${status}`,
      `Provider endpoint was not found (HTTP ${status}).`,
      { httpStatus: status }
    );
  }
  if (status >= 400 && status <= 499) {
    return failed(
      'permanent',
      'provider_rejected',
      `HTTP_${status}`,
      `Provider rejected the request (HTTP ${status}).`,
      { httpStatus: status }
    );
  }
  if (status >= 500 && status <= 599) {
    return failed(
      'retryable',
      'provider_unavailable',
      `HTTP_${status}`,
      `Provider is temporarily unavailable (HTTP ${status}).`,
      { httpStatus: status, retryAfterSeconds: retryAfter }
    );
  }
  return failed(
    'permanent',
    'config_error',
    `HTTP_${status}`,
    `Provider returned an unexpected HTTP ${status} response.`,
    { httpStatus: status }
  );
}

function normalizeRetryAfter(value: number | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  if (!Number.isFinite(value) || value < 0) return null;
  return Math.ceil(value);
}

const WECOM_CONFIG_ERRCODES = new Set([93000, 93001, 93004, 93006, 93008]);
const WECOM_AUTH_ERRCODES = new Set([40001, 40014, 42001, 48001]);

/**
 * Classify an Enterprise WeChat (WeCom) group-robot webhook response. WeCom
 * returns HTTP 200 with a JSON body `{errcode, errmsg}`; only `errcode === 0`
 * is success. `errmsg` is deliberately not accepted/stored (provider text can
 * echo request data and is never needed for diagnostics).
 *
 *  - 0            → delivered;
 *  - -1 / 45009   → retryable (busy / rate limit, 20 messages/minute/robot);
 *  - 93000 etc.   → permanent config_error (invalid webhook, bot removed,
 *                   group push disabled — admin must fix the channel);
 *  - 40001/40014/42001/48001 → permanent auth_error;
 *  - other codes  → permanent provider_rejected;
 *  - HTTP 2xx without a parseable errcode → `uncertain` (the message may have
 *    been accepted; verify before replaying).
 */
export function classifyWeComGroupResponse(input: {
  httpStatus: number;
  errcode?: number | string | null;
  retryAfterSeconds?: number | null;
}): DeliveryAttemptResult {
  const httpStatus = input?.httpStatus;
  if (!Number.isInteger(httpStatus) || httpStatus < 100 || httpStatus > 599) {
    throw new RangeError('HTTP status must be an integer between 100 and 599.');
  }
  if (httpStatus < 200 || httpStatus > 299) {
    return classifyHttpResponse({ status: httpStatus, retryAfterSeconds: input?.retryAfterSeconds });
  }

  const rawCode = input?.errcode;
  let errcode: number | null = null;
  if (typeof rawCode === 'number' && Number.isInteger(rawCode)) {
    errcode = rawCode;
  } else if (typeof rawCode === 'string' && /^-?\d+$/.test(rawCode.trim())) {
    errcode = Number(rawCode.trim());
  }
  if (errcode === null) {
    return failed(
      'uncertain',
      'timeout_ambiguous',
      'UNCONFIRMED_PROVIDER_RESPONSE',
      'WeCom returned HTTP 2xx without a parseable provider result; delivery cannot be confirmed.',
      { httpStatus }
    );
  }

  const providerCode = String(errcode);
  if (errcode === 0) return delivered(httpStatus, providerCode);
  if (errcode === -1) {
    return failed(
      'retryable',
      'provider_unavailable',
      'WECOM_-1',
      'WeCom is temporarily busy (errcode -1).',
      { httpStatus, providerCode }
    );
  }
  if (errcode === 45009) {
    return failed(
      'retryable',
      'rate_limited',
      'WECOM_45009',
      'WeCom rate limit reached (errcode 45009).',
      { httpStatus, providerCode, retryAfterSeconds: normalizeRetryAfter(input?.retryAfterSeconds) }
    );
  }
  if (WECOM_CONFIG_ERRCODES.has(errcode)) {
    return failed(
      'permanent',
      'config_error',
      `WECOM_${errcode}`,
      `WeCom rejected the webhook configuration (errcode ${errcode}).`,
      { httpStatus, providerCode }
    );
  }
  if (WECOM_AUTH_ERRCODES.has(errcode)) {
    return failed(
      'permanent',
      'auth_error',
      `WECOM_${errcode}`,
      `WeCom rejected the credential (errcode ${errcode}).`,
      { httpStatus, providerCode }
    );
  }
  return failed(
    'permanent',
    'provider_rejected',
    `WECOM_${errcode}`,
    `WeCom rejected the group message (errcode ${errcode}).`,
    { httpStatus, providerCode }
  );
}

// ---------------------------------------------------------------------------
// Attempt planning
// ---------------------------------------------------------------------------

export interface DeliveryAttemptPlan {
  status: Exclude<OutboxStatus, 'pending' | 'in_flight' | 'cancelled'>;
  /** Total attempts recorded after this outcome (equals the 1-based attempt). */
  attempts: number;
  nextAttemptAt: Date | null;
  lastAttemptAt: Date;
  deliveredAt: Date | null;
  completedAt: Date | null;
  cancelledAt: null;
  /** DB `error_code` / `last_error_code` (one of the 8 classes), null when delivered. */
  lastErrorCode: DeliveryErrorClass | null;
  lastErrorSummary: string | null;
  /**
   * DB `response_code` (integer): numeric provider code when present (e.g.
   * WeCom errcode), else the HTTP status, else null. `detailCode` keeps the
   * diagnostic string (e.g. `WECOM_45009`).
   */
  responseCode: number | null;
  /** Diagnostic code for logs (e.g. HTTP_429, WECOM_45009); not a secret. */
  detailCode: string | null;
  retryAfterSeconds: number | null;
}

export interface PlanDeliveryAttemptInput {
  /** 1-based number of the attempt that just finished (previous attempts + 1). */
  attempt: number;
  result: DeliveryAttemptResult;
  now: Date;
  policy?: RetryPolicyOverrides;
  random?: () => number;
}

const ERROR_CLASSES_BY_OUTCOME: Record<
  Exclude<DeliveryAttemptOutcome, 'delivered'>,
  readonly DeliveryErrorClass[]
> = {
  retryable: ['network_before_send', 'rate_limited', 'provider_unavailable'],
  permanent: ['provider_rejected', 'config_error', 'auth_error'],
  uncertain: ['timeout_ambiguous'],
};

function assertAttemptResult(result: DeliveryAttemptResult): void {
  if (!result || typeof result !== 'object') {
    throw new TypeError('result must be a DeliveryAttemptResult.');
  }
  const outcomes: DeliveryAttemptOutcome[] = ['delivered', 'retryable', 'permanent', 'uncertain'];
  if (!outcomes.includes(result.outcome)) {
    throw new TypeError('result.outcome must be delivered, retryable, permanent or uncertain.');
  }
  if (result.outcome === 'delivered') {
    if (result.errorClass !== null) {
      throw new TypeError('A delivered result must not carry an errorClass.');
    }
    return;
  }
  if (result.errorClass === null || !isDeliveryErrorClass(result.errorClass)) {
    throw new TypeError('A failed result must carry one of the delivery error classes.');
  }
  if (!ERROR_CLASSES_BY_OUTCOME[result.outcome].includes(result.errorClass)) {
    // `cancelled` is a pre-send decision (see planDeliveryCancellation);
    // `timeout_ambiguous` must never be auto-retried; provider rejections are
    // never retryable.
    throw new TypeError('Result errorClass is inconsistent with its outcome.');
  }
  if (typeof result.errorSummary !== 'string' || result.errorSummary.trim().length === 0) {
    throw new TypeError('A failed result must carry a non-empty errorSummary.');
  }
}

function buildPlan(
  status: DeliveryAttemptPlan['status'],
  attempt: number,
  now: Date,
  result: DeliveryAttemptResult,
  extra: Partial<Pick<DeliveryAttemptPlan, 'nextAttemptAt' | 'deliveredAt' | 'completedAt'>> = {}
): DeliveryAttemptPlan {
  const responseCode =
    result.providerCode !== null && /^-?\d+$/.test(result.providerCode)
      ? Number(result.providerCode)
      : result.httpStatus;
  return {
    status,
    attempts: attempt,
    nextAttemptAt: extra.nextAttemptAt ?? null,
    lastAttemptAt: now,
    deliveredAt: extra.deliveredAt ?? null,
    completedAt: extra.completedAt ?? null,
    cancelledAt: null,
    lastErrorCode: result.errorClass,
    lastErrorSummary: result.errorSummary
      ? result.errorSummary.slice(0, MAX_ERROR_SUMMARY_LENGTH)
      : null,
    responseCode,
    detailCode: result.detailCode,
    retryAfterSeconds: result.retryAfterSeconds,
  };
}

/**
 * Plan the outbox/delivery state after one attempt.
 *
 * `attempt` is 1-based: the first attempt passes `attempt: 1` (which equals
 * `previousAttempts + 1`). Retryable failures retry while `attempt <
 * maxAttempts`; the attempt that reaches `maxAttempts` becomes `dead_letter`.
 * Permanent failures dead-letter immediately. Ambiguous outcomes become
 * `uncertain` and are not auto-retried. Retry-After is honoured up to the
 * policy's `maxDelayMs` cap.
 */
export function planDeliveryAttempt(input: PlanDeliveryAttemptInput): DeliveryAttemptPlan {
  if (!Number.isInteger(input?.attempt) || input.attempt < 1) {
    throw new RangeError('attempt must be a positive integer (1-based).');
  }
  if (!isValidDate(input?.now)) {
    throw new TypeError('now must be a valid Date.');
  }
  const policy = resolveRetryPolicy(input.policy);
  const result = input.result;
  assertAttemptResult(result);
  const random = input.random ?? Math.random;
  const now = input.now;
  const attempt = input.attempt;

  if (result.outcome === 'delivered') {
    return buildPlan('delivered', attempt, now, result, {
      deliveredAt: now,
      completedAt: now,
    });
  }
  if (result.outcome === 'permanent') {
    return buildPlan('dead_letter', attempt, now, result, { completedAt: now });
  }
  if (result.outcome === 'uncertain') {
    return buildPlan('uncertain', attempt, now, result);
  }

  // retryable
  if (attempt >= policy.maxAttempts) {
    return buildPlan('dead_letter', attempt, now, result, { completedAt: now });
  }
  const backoff = computeBackoffDelayMs(attempt, policy, random);
  const retryAfterMs =
    result.retryAfterSeconds !== null && result.retryAfterSeconds > 0
      ? Math.min(result.retryAfterSeconds * 1000, policy.maxDelayMs)
      : 0;
  const delay = Math.min(policy.maxDelayMs, Math.max(backoff, retryAfterMs));
  return buildPlan('retry', attempt, now, result, {
    nextAttemptAt: new Date(now.getTime() + delay),
  });
}

export interface DeliveryCancellationPlan {
  status: 'cancelled';
  attempts: number;
  nextAttemptAt: null;
  lastAttemptAt: null;
  deliveredAt: null;
  completedAt: Date;
  cancelledAt: Date;
  lastErrorCode: 'cancelled';
  lastErrorSummary: string;
  responseCode: null;
  detailCode: 'CANCELLED';
  retryAfterSeconds: null;
}

/**
 * Plan a pre-send cancellation (recipient reassigned/disabled, mapping missing,
 * preference off, event unsupported). No outbound attempt is made, so the
 * attempt counter is unchanged. The summary is truncated and must not contain
 * secrets; callers pass a short static reason.
 */
export function planDeliveryCancellation(input: {
  attempts: number;
  now: Date;
  summary?: string;
}): DeliveryCancellationPlan {
  assertNonNegativeInteger(input?.attempts, 'attempts');
  if (!isValidDate(input?.now)) throw new TypeError('now must be a valid Date.');
  const raw = typeof input.summary === 'string' ? input.summary.trim() : '';
  const summary = (raw.length > 0
    ? raw
    : 'Delivery cancelled before sending: recipient is no longer eligible.'
  ).slice(0, MAX_ERROR_SUMMARY_LENGTH);
  return {
    status: 'cancelled',
    attempts: input.attempts,
    nextAttemptAt: null,
    lastAttemptAt: null,
    deliveredAt: null,
    completedAt: input.now,
    cancelledAt: input.now,
    lastErrorCode: 'cancelled',
    lastErrorSummary: summary,
    responseCode: null,
    detailCode: 'CANCELLED',
    retryAfterSeconds: null,
  };
}

// ---------------------------------------------------------------------------
// Crash recovery and manual replay
// ---------------------------------------------------------------------------

/** True when an in-flight lease has expired (optionally after a grace period). */
export function isLeaseExpired(
  leaseExpiresAt: Date | string | null | undefined,
  now: Date,
  graceMs = 0
): boolean {
  assertValidNow(now);
  if (!Number.isFinite(graceMs) || graceMs < 0) {
    throw new RangeError('graceMs must be a non-negative finite number.');
  }
  if (leaseExpiresAt === null || leaseExpiresAt === undefined) return true;
  const expiresAt = leaseExpiresAt instanceof Date ? leaseExpiresAt : new Date(leaseExpiresAt);
  if (!Number.isFinite(expiresAt.getTime())) return true;
  return now.getTime() > expiresAt.getTime() + graceMs;
}

export interface StaleLeaseRecoveryPlan {
  stale: boolean;
  status: OutboxStatus | null;
  attempts: number;
  nextAttemptAt: Date | null;
  lastErrorCode: DeliveryErrorClass | null;
  lastErrorSummary: string | null;
  completedAt: Date | null;
}

/**
 * Recover a delivery whose worker crashed while holding `in_flight`.
 *  - never attempted (attempts === 0): safe to reset to `pending` immediately;
 *  - attempted at least once: the request may have reached the provider, so
 *    the row becomes `uncertain` (error class `timeout_ambiguous`) and requires
 *    manual verification instead of an automatic resend.
 */
export function planStaleInFlightRecovery(input: {
  attempts: number;
  leaseExpiresAt: Date | string | null | undefined;
  now: Date;
  graceMs?: number;
}): StaleLeaseRecoveryPlan {
  assertNonNegativeInteger(input?.attempts, 'attempts');
  if (!isValidDate(input?.now)) throw new TypeError('now must be a valid Date.');
  const graceMs = input.graceMs ?? 0;
  if (!isLeaseExpired(input.leaseExpiresAt, input.now, graceMs)) {
    return {
      stale: false,
      status: null,
      attempts: input.attempts,
      nextAttemptAt: null,
      lastErrorCode: null,
      lastErrorSummary: null,
      completedAt: null,
    };
  }
  if (input.attempts === 0) {
    return {
      stale: true,
      status: 'pending',
      attempts: 0,
      nextAttemptAt: input.now,
      lastErrorCode: null,
      lastErrorSummary: null,
      completedAt: null,
    };
  }
  return {
    stale: true,
    status: 'uncertain',
    attempts: input.attempts,
    nextAttemptAt: null,
    lastErrorCode: 'timeout_ambiguous',
    lastErrorSummary:
      'Worker lease expired while a delivery attempt was in flight; verify delivery before replay.',
    completedAt: null,
  };
}

export type ReplayableStatus = Extract<OutboxStatus, 'dead_letter' | 'uncertain'>;

export function isReplayableStatus(status: OutboxStatus): status is ReplayableStatus {
  return status === 'dead_letter' || status === 'uncertain';
}

export type ReplayPlan =
  | {
      allowed: true;
      status: 'pending';
      attempts: 0;
      nextAttemptAt: Date;
      replayCount: number;
      lastErrorCode: null;
      lastErrorSummary: null;
      completedAt: null;
      cancelledAt: null;
    }
  | { allowed: false; reason: 'NOT_REPLAYABLE'; status: OutboxStatus };

/**
 * Manual replay (admin action after fixing a channel or verifying an uncertain
 * delivery). Only `dead_letter` and `uncertain` rows are replayable; replaying
 * resets attempts to 0, increments replay_count and makes the row due now.
 * Delivered/pending/in-flight/retry/cancelled rows are rejected so a replay can
 * never duplicate an in-progress or completed delivery. The caller must audit
 * the actor/reason and verify `uncertain` outcomes before replaying.
 */
export function planReplay(input: {
  status: OutboxStatus;
  replayCount?: number;
  now: Date;
}): ReplayPlan {
  if (!isOutboxStatus(input?.status)) {
    throw new TypeError(`status must be one of: ${OUTBOX_STATUSES.join(', ')}.`);
  }
  if (!isValidDate(input?.now)) throw new TypeError('now must be a valid Date.');
  const replayCount = input.replayCount ?? 0;
  assertNonNegativeInteger(replayCount, 'replayCount');
  if (!isReplayableStatus(input.status)) {
    return { allowed: false, reason: 'NOT_REPLAYABLE', status: input.status };
  }
  return {
    allowed: true,
    status: 'pending',
    attempts: 0,
    nextAttemptAt: input.now,
    replayCount: replayCount + 1,
    lastErrorCode: null,
    lastErrorSummary: null,
    completedAt: null,
    cancelledAt: null,
  };
}

// ---------------------------------------------------------------------------
// Outbox aggregation and lag monitoring
// ---------------------------------------------------------------------------

/**
 * Aggregate one outbox event's delivery rows into the domain_outbox status.
 * No `partial` state is introduced:
 *  - no deliveries → pending;
 *  - any dead_letter → dead_letter;
 *  - any uncertain → uncertain;
 *  - all non-cancelled deliveries delivered → delivered (all cancelled → cancelled);
 *  - any in_flight → in_flight;
 *  - any retry → retry;
 *  - otherwise pending.
 */
export function deriveOutboxStatus(deliveryStatuses: readonly OutboxStatus[]): OutboxStatus {
  if (!Array.isArray(deliveryStatuses)) {
    throw new TypeError('deliveryStatuses must be an array.');
  }
  for (const status of deliveryStatuses) {
    if (!isOutboxStatus(status)) {
      throw new RangeError(`Unknown delivery status: ${String(status)}.`);
    }
  }
  if (deliveryStatuses.length === 0) return 'pending';
  if (deliveryStatuses.includes('dead_letter')) return 'dead_letter';
  if (deliveryStatuses.includes('uncertain')) return 'uncertain';

  const active = deliveryStatuses.filter(status => status !== 'cancelled');
  if (active.length === 0) return 'cancelled';
  if (active.every(status => status === 'delivered')) return 'delivered';
  if (active.includes('in_flight')) return 'in_flight';
  if (active.includes('retry')) return 'retry';
  return 'pending';
}

/**
 * Age of the oldest outbox row that is due for dispatch but has not been
 * picked up. Pass the earliest row in `pending` status, or in `retry` status
 * with `next_attempt_at <= now` — rows that are deliberately waiting out a
 * backoff must not be counted as lag. Returns null when nothing is due.
 */
export function computeOutboxLagMs(input: {
  now: Date;
  oldestPendingAt: Date | string | null | undefined;
}): number | null {
  assertValidNow(input?.now);
  if (input.oldestPendingAt === null || input.oldestPendingAt === undefined) return null;
  const oldest =
    input.oldestPendingAt instanceof Date
      ? input.oldestPendingAt
      : new Date(input.oldestPendingAt);
  if (!Number.isFinite(oldest.getTime())) {
    throw new TypeError('oldestPendingAt must be a valid Date or null.');
  }
  return Math.max(0, input.now.getTime() - oldest.getTime());
}

export function isOutboxLagHigh(input: {
  now: Date;
  oldestPendingAt: Date | string | null | undefined;
  thresholdMs?: number;
}): boolean {
  const thresholdMs = input?.thresholdMs ?? OUTBOX_LAG_ALERT_THRESHOLD_MS;
  if (!Number.isFinite(thresholdMs) || thresholdMs < 0) {
    throw new RangeError('thresholdMs must be a non-negative finite number.');
  }
  const lag = computeOutboxLagMs(input);
  return lag !== null && lag > thresholdMs;
}
