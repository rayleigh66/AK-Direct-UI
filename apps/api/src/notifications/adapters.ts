/**
 * P33/P34 provider adapters.
 *
 * Scope of this build (honest gates):
 *  - WeCom group webhook: a real HTTP adapter is implemented with SSRF/allowlist
 *    validation, DNS all-address check, redirect refusal, timeout and
 *    response/errcode classification (`sendWeComGroupWebhook`). It is only
 *    exercised with injected `fetch`/`lookup` in tests — the delivery worker
 *    uses `transport: 'stub'` (non-production) and never performs a real
 *    network call. Real tenant webhook URLs/keys remain an Owner gate.
 *  - SMTP: message builder + stub transport only; real SMTP delivery is
 *    Owner/Environment gate pending and fails closed with `config_error`.
 *    No email is ever sent by this build.
 *  - WeCom WebSocket alert connection: no live connection is implemented.
 *    Without credentials the state is explicitly `disabled`; with credentials
 *    it remains `disabled` (`owner_gate_pending` / `ws_transport_not_implemented`)
 *    so the service never pretends an alert channel is connected. Heartbeat /
 *    reconnect delay helpers are provided for the future transport.
 */

import { randomUUID } from 'node:crypto';
import type { DeliveryAttemptResult } from './outboxPolicy.js';
import {
  classifyTransportFailure,
  classifyWeComGroupResponse,
} from './outboxPolicy.js';
import { buildWeComGroupSummary, type WeComGroupEvent } from './messages.js';
import {
  WebhookSecurityError,
  validateWebhookUrl,
  type WebhookDnsLookup,
} from './security.js';

export interface WeComGroupTextMessage {
  msgtype: 'text';
  text: { content: string; mentioned_list: string[] };
}

export interface WeComSendInput {
  webhookUrl: string;
  message: WeComGroupTextMessage;
  allowedHosts: readonly string[];
  allowedPorts?: readonly number[];
  /** Injected for tests; defaults to global fetch. */
  fetchImpl?: typeof fetch;
  /** Injected for tests; defaults to dns.promises.lookup. */
  lookup?: WebhookDnsLookup;
  timeoutMs?: number;
}

export interface WeComSendOutcome {
  result: DeliveryAttemptResult;
  responseCode: number | null;
  providerMessageId: string | null;
  redirectBlocked: boolean;
}

const MAX_PROVIDER_BODY_BYTES = 4096;

function permanent(
  errorClass: 'config_error' | 'provider_rejected' | 'auth_error',
  detailCode: string,
  errorSummary: string,
  httpStatus: number | null = null
): DeliveryAttemptResult {
  return {
    outcome: 'permanent',
    errorClass,
    detailCode,
    errorSummary,
    httpStatus,
    providerCode: null,
    retryAfterSeconds: null,
  };
}

/**
 * Real WeCom group robot send (never called by the stub-mode worker).
 * Validates the URL through the P33 SSRF policy before any network access,
 * refuses redirects, and maps the WeCom `errcode` via `classifyWeComGroupResponse`.
 * Provider bodies are never copied into error summaries (secret-free).
 */
export async function sendWeComGroupWebhook(input: WeComSendInput): Promise<WeComSendOutcome> {
  let target;
  try {
    target = await validateWebhookUrl(input.webhookUrl, {
      allowedHosts: input.allowedHosts,
      allowedPorts: input.allowedPorts ?? [443],
      lookup: input.lookup,
    });
  } catch (error) {
    if (error instanceof WebhookSecurityError) {
      return {
        result: permanent('config_error', 'WEBHOOK_URL_BLOCKED', 'Webhook URL failed SSRF/allowlist validation.'),
        responseCode: null,
        providerMessageId: null,
        redirectBlocked: false,
      };
    }
    throw error;
  }
  const fetchImpl = input.fetchImpl ?? fetch;
  const timeoutMs = Math.max(500, Math.min(15_000, input.timeoutMs ?? 5_000));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response: Response;
  try {
    response = await fetchImpl(target.url, {
      method: 'POST',
      redirect: 'manual',
      signal: controller.signal,
      headers: { 'content-type': 'application/json; charset=utf-8', accept: 'application/json' },
      body: JSON.stringify(input.message),
    });
  } catch (error) {
    const name = (error as { name?: string })?.name;
    const result =
      name === 'AbortError' || name === 'TimeoutError'
        ? classifyTransportFailure('timeout_ambiguous')
        : classifyTransportFailure('network_before_send');
    return { result, responseCode: null, providerMessageId: null, redirectBlocked: false };
  } finally {
    clearTimeout(timer);
  }
  if (response.status >= 300 && response.status < 400) {
    return {
      result: permanent('config_error', 'REDIRECT_BLOCKED', 'Provider attempted a redirect; redirects are never followed.'),
      responseCode: response.status,
      providerMessageId: null,
      redirectBlocked: true,
    };
  }
  let errcode: number | string | null = null;
  let errmsg = '';
  try {
    const raw = (await response.text()).slice(0, MAX_PROVIDER_BODY_BYTES);
    const parsed = JSON.parse(raw) as { errcode?: number | string; errmsg?: string };
    if (parsed && typeof parsed === 'object') {
      errcode = parsed.errcode ?? null;
      errmsg = typeof parsed.errmsg === 'string' ? parsed.errmsg : '';
    }
  } catch {
    // Non-JSON body: classification falls back to the HTTP status.
  }
  const retryAfterHeader = response.headers.get('retry-after');
  const retryAfterSeconds = retryAfterHeader && /^\d+$/.test(retryAfterHeader.trim())
    ? Number(retryAfterHeader.trim())
    : null;
  const result = classifyWeComGroupResponse({
    httpStatus: response.status,
    errcode,
    retryAfterSeconds,
  });
  const numericCode = typeof errcode === 'number' && Number.isInteger(errcode)
    ? errcode
    : result.httpStatus;
  return {
    result,
    responseCode: numericCode,
    providerMessageId: null,
    redirectBlocked: false,
  };
}

// ---------------------------------------------------------------------------
// SMTP adapter (stub / dedicated test target only)
// ---------------------------------------------------------------------------

export interface SmtpMessage {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

export interface SmtpSendOutcome {
  result: DeliveryAttemptResult;
  providerMessageId: string | null;
  externalSent: false;
}

const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

/** Validate + normalise a customer email message; rejects header injection. */
export function buildSmtpMessage(input: {
  to: string;
  subject: string;
  text: string;
  html?: string;
}): SmtpMessage {
  const to = typeof input.to === 'string' ? input.to.trim() : '';
  if (!EMAIL_RE.test(to) || to.length > 320) throw new TypeError('Invalid email recipient.');
  const subject = typeof input.subject === 'string' ? input.subject.replace(/[\r\n]+/g, ' ').trim() : '';
  if (subject.length === 0 || subject.length > 300) throw new TypeError('Invalid email subject.');
  const text = typeof input.text === 'string' ? input.text : '';
  if (text.length === 0 || text.length > 20_000) throw new TypeError('Invalid email text body.');
  const html = typeof input.html === 'string' && input.html.length > 0 ? input.html.slice(0, 100_000) : undefined;
  return { to, subject, text, ...(html ? { html } : {}) };
}

/**
 * Stub SMTP send: records a clear stub outcome and never opens a network
 * connection. Any non-stub transport fails closed with `config_error` until the
 * Owner/Environment SMTP gate is approved and a real transport is implemented.
 */
export function sendSmtpStub(input: SmtpMessage & { transport?: string }): SmtpSendOutcome {
  if ((input.transport ?? 'stub') !== 'stub') {
    return {
      result: permanent(
        'config_error',
        'SMTP_TRANSPORT_GATE_PENDING',
        'Real SMTP delivery is Owner/Environment gate pending; no email was sent.'
      ),
      providerMessageId: null,
      externalSent: false,
    };
  }
  const message = buildSmtpMessage(input);
  return {
    result: {
      outcome: 'delivered',
      errorClass: null,
      detailCode: 'SMTP_STUB',
      errorSummary: null,
      httpStatus: null,
      providerCode: 'STUB',
      retryAfterSeconds: null,
    },
    providerMessageId: `stub-smtp:${randomUUID()}`,
    externalSent: false,
  };
}

// ---------------------------------------------------------------------------
// WeCom WebSocket alert connection state (P34)
// ---------------------------------------------------------------------------

export type WeComWsAlertState =
  | { state: 'disabled'; reason: 'missing_credentials' | 'owner_gate_pending' | 'ws_transport_not_implemented'; externalSent: false };

/**
 * Honest WS alert state: no live WebSocket connection is implemented in this
 * build. Without credentials (default) it is safely disabled; with credentials
 * it still reports disabled with the gate reason so no one assumes connection.
 */
export function describeWeComWsAlertState(input: {
  hasCredentials: boolean;
  nodeEnv?: string;
}): WeComWsAlertState {
  if (!input.hasCredentials) return { state: 'disabled', reason: 'missing_credentials', externalSent: false };
  if ((input.nodeEnv ?? process.env.NODE_ENV ?? 'development') === 'production') {
    return { state: 'disabled', reason: 'owner_gate_pending', externalSent: false };
  }
  return { state: 'disabled', reason: 'ws_transport_not_implemented', externalSent: false };
}

/** Reconnect backoff for a future WS transport (capped exponential with full jitter). */
export function computeWsReconnectDelayMs(attempt: number, random: () => number = Math.random): number {
  const safeAttempt = Number.isFinite(attempt) ? Math.max(1, Math.floor(attempt)) : 1;
  const base = Math.min(60_000, 1_000 * 2 ** Math.min(safeAttempt - 1, 6));
  const jitter = Math.floor(random() * base * 0.25);
  return Math.min(60_000, base + jitter);
}

/** Heartbeat liveness check for a future WS transport (pure). */
export function isWsHeartbeatStale(input: {
  lastPongAt: Date | string | null;
  now: Date;
  heartbeatIntervalMs: number;
}): boolean {
  if (!input.lastPongAt) return true;
  const last = input.lastPongAt instanceof Date ? input.lastPongAt : new Date(input.lastPongAt);
  if (Number.isNaN(last.getTime())) return true;
  return input.now.getTime() - last.getTime() > input.heartbeatIntervalMs * 2.5;
}

/**
 * Stub group test send used by `/channels/:id/test`: builds the minimal summary
 * for the event and returns the payload without performing any network call.
 */
export function buildStubGroupTestSend(input: {
  event: WeComGroupEvent | string;
  wecomUserId: string;
  appBaseUrl: string;
}):
  | { ready: true; message: WeComGroupTextMessage; summary: string }
  | { ready: false; reason: string } {
  const built = buildWeComGroupSummary({
    event: input.event,
    wecomUserId: input.wecomUserId,
    appBaseUrl: input.appBaseUrl,
  });
  if (built.kind === 'blocked') return { ready: false, reason: built.reason };
  return { ready: true, message: built.message, summary: built.content };
}
