import { AuthApiError } from '../auth/api';
import {
  customerMessage,
  customerText,
  hasCustomerMessage,
  type CustomerLocale,
} from './customerMessages';

/**
 * Customer-facing error and cart-issue localization (task-15 / P02.2).
 *
 * Rules:
 * - Prefer the stable API error code, then known message patterns, then an
 *   English safety fallback. Never echo arbitrary server messages/stack traces
 *   or internal enum codes to customers.
 * - Parameterized business errors (stock, MOQ, SKU) keep their server values
 *   (counts/SKU codes are never translated).
 * - User free text and unknown business content stay untouched; only errors
 *   are mapped here.
 */

const GENERIC_ERROR_KEY = 'The action could not be completed. Please try again.';
const NETWORK_ERROR_KEY = 'Network error. Please check your connection and try again.';
const FIELD_FALLBACK_KEY = 'Please check the information you entered and try again.';

type ErrorRecord = Record<string, unknown>;

function asRecord(value: unknown): ErrorRecord | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as ErrorRecord)
    : null;
}

/** Stable API error code (`AuthApiError.code` or a duck-typed `code`). */
export function customerErrorCode(error: unknown): string | undefined {
  if (error instanceof AuthApiError) return error.code;
  const record = asRecord(error);
  return record && typeof record.code === 'string' ? record.code : undefined;
}

/** HTTP status when available. */
export function customerErrorStatus(error: unknown): number | undefined {
  if (error instanceof AuthApiError) return error.status;
  const record = asRecord(error);
  return record && typeof record.status === 'number' ? record.status : undefined;
}

/** True for expired/changed sessions that require the customer to sign in again. */
export function customerErrorIsSession(error: unknown): boolean {
  const code = customerErrorCode(error);
  return (
    customerErrorStatus(error) === 401 ||
    code === 'session_expired' ||
    code === 'session_changed'
  );
}

function rawMessage(error: unknown): string {
  if (typeof error === 'string') return error;
  if (error instanceof AuthApiError) return error.message;
  if (error instanceof Error) return error.message;
  const record = asRecord(error);
  return record && typeof record.message === 'string' ? record.message : '';
}

function errorDetails(error: unknown): ErrorRecord {
  if (error instanceof AuthApiError) return (error.details ?? {}) as ErrorRecord;
  const record = asRecord(error);
  return asRecord(record?.details) ?? {};
}

type PatternResolution = { key: string; params?: Record<string, string | number> };

const MESSAGE_PATTERNS: Array<{
  pattern: RegExp;
  resolve: (match: RegExpExecArray) => PatternResolution | null;
}> = [
  {
    pattern: /^Only (\d+) PCS are currently available for this line\.$/,
    resolve: match => ({
      key: 'Only {count} PCS are currently available for this line.',
      params: { count: match[1] },
    }),
  },
  {
    pattern: /^Only (\d+) PCS are currently available for (.+)\.$/,
    resolve: match => ({
      key: 'Only {count} PCS are currently available for {sku}.',
      params: { count: match[1], sku: match[2] },
    }),
  },
  {
    pattern: /^Only (\d+) PCS are available for (.+)\.$/,
    resolve: match => ({
      key: 'Only {count} PCS are available for {sku}.',
      params: { count: match[1], sku: match[2] },
    }),
  },
  {
    pattern: /^SKU (.+) only has (\d+) PCS available; (\d+) PCS cannot be ordered\.$/,
    resolve: match => ({
      key: 'SKU {sku} only has {available} PCS available; {quantity} PCS cannot be ordered.',
      params: { sku: match[1], available: match[2], quantity: match[3] },
    }),
  },
  {
    pattern: /^SKU (.+) only has (\d+) PCS sellable at warehouse .+; (\d+) requested\.$/,
    resolve: () => ({ key: 'Some items do not have enough stock. Please review the quantities.' }),
  },
  {
    pattern: /^SKU (.+) requires at least 10 PCS\.$/,
    resolve: match => ({
      key: 'SKU {sku} requires at least 10 PCS.',
      params: { sku: match[1] },
    }),
  },
  {
    pattern: /^SKU (.+) is discontinued\.$/,
    resolve: match => ({ key: 'SKU {sku} is discontinued.', params: { sku: match[1] } }),
  },
  {
    pattern: /^SKU (.+) is no longer available\.$/,
    resolve: match => ({ key: 'SKU {sku} is no longer available.', params: { sku: match[1] } }),
  },
  {
    pattern: /^Product for (.+) is no longer published\.$/,
    resolve: match => ({ key: 'Product for {sku} is no longer published.', params: { sku: match[1] } }),
  },
  {
    pattern: /^Your company is no longer authorized for the brand of (.+)\.$/,
    resolve: match => ({
      key: 'Your company is no longer authorized for the brand of {sku}.',
      params: { sku: match[1] },
    }),
  },
  {
    pattern: /^SKU (.+) is not part of this order\.$/,
    resolve: () => ({ key: 'This item is not part of the order. Please refresh.' }),
  },
  {
    pattern: /^Password must be at least (\d+) characters\.$/,
    resolve: match => ({
      key: Number(match[1]) >= 15
        ? 'Password must be at least 15 characters.'
        : 'Password must be at least 12 characters.',
    }),
  },
  {
    pattern: /^Password must be at most (\d+) characters\.$/,
    resolve: () => ({ key: 'Password must be at most 128 characters.' }),
  },
  {
    pattern: /^The company cart changed in another session\.[\s\S]*$/,
    resolve: () => ({
      key: 'The company cart changed in another session. Review the latest cart and submit again.',
    }),
  },
  {
    pattern: /^Only an order pending confirmation can be changed\.$/,
    resolve: () => ({ key: 'Only an order pending confirmation can be changed.' }),
  },
  {
    pattern: /^Only an order pending confirmation can be cancelled here\.$/,
    resolve: () => ({ key: 'Only an order pending confirmation can be cancelled here.' }),
  },
];

/** Translate an exact known message key or a known parameterized server message. */
function translateKnownMessage(locale: CustomerLocale, raw: string): string | null {
  const message = raw.trim();
  if (!message) return null;
  if (hasCustomerMessage(message)) return customerText(locale, message);
  for (const rule of MESSAGE_PATTERNS) {
    const match = rule.pattern.exec(message);
    if (!match) continue;
    const resolved = rule.resolve(match);
    if (!resolved) continue;
    if (!hasCustomerMessage(resolved.key)) continue;
    return customerMessage(locale, resolved.key, resolved.params ?? {});
  }
  return null;
}

/** Safe fallback key for a code when the server message cannot be mapped. */
const CODE_FALLBACK_KEYS: Record<string, string> = {
  invalid_credentials: 'Invalid username or password.',
  rate_limited: 'Too many failed sign-in attempts. Try again later.',
  weak_password: 'Password is not strong enough.',
  same_password: 'The new password must differ from the current password.',
  invalid_current_password: 'Current password is incorrect.',
  session_expired: 'Your session has expired. Please sign in again.',
  session_changed: 'Please refresh this page.',
  invalid_locale: 'Unsupported language.',
  invalid_request: 'Please check the information you entered and try again.',
  forbidden: 'You do not have permission to perform this action.',
  account_inactive: 'The customer company or account is no longer active.',
  company_inactive: 'The customer company is not active.',
  customer_inactive: 'The customer account is not active.',
  brand_not_authorized: 'Your company is no longer authorized for this brand.',
  product_unavailable: 'This product is no longer published.',
  sku_unavailable: 'This SKU is discontinued.',
  insufficient_stock: 'Some items do not have enough stock. Please review the quantities.',
  moq_not_met: 'Some items do not meet the minimum order quantity.',
  cart_empty: 'The company cart is empty.',
  cart_version_conflict: 'The company cart changed in another session. Review the latest cart and submit again.',
  sku_not_found: 'SKU not found.',
  cart_item_not_found: 'That SKU is not in the company cart.',
  order_not_found: 'Order not found.',
  order_status_conflict: 'This order is no longer pending confirmation.',
  order_version_conflict: 'The order changed in another session. Reload and retry.',
  active_plan_exists: 'A sales plan is active for this order. Reject the plan or wait for the salesperson to replace it before changing quantities.',
  reservation_released: 'This reservation was already released.',
  plan_not_acceptable: 'The current plan is not awaiting acceptance.',
  plan_version_conflict: 'A newer plan version exists. Reload before deciding.',
  plan_digest_conflict: 'The plan changed. Reload and review the latest version.',
  price_approval_pending: 'The price change on this plan is still awaiting business approval.',
  price_approval_rejected: 'The price change on this plan was declined. Sales must submit a new plan.',
  floor_price_reapproval_required: 'The price of one or more items changed and needs to be reviewed again. Please refresh the order or contact your sales representative.',
  price_changed: 'The price of one or more items changed and needs to be reviewed again. Please refresh the order or contact your sales representative.',
  price_changed_since_quote: 'The price of one or more items changed and needs to be reviewed again. Please refresh the order or contact your sales representative.',
  already_accepted: 'This plan has already been accepted.',
  buyer_not_authorized: 'This account is not an active buyer confirmation account for the company.',
  privacy_violation: 'Privacy check failed.',
  no_change: 'The supplied quantities are unchanged.',
  invalid_lines: 'Please check the quantities and try again.',
  invalid_order_line: 'This item is not part of the order. Please refresh.',
  order_sequence_exhausted: 'The daily order-number sequence is exhausted. Please try again tomorrow.',
  order_create_failed: 'The order could not be submitted.',
  order_load_failed: 'The order could not be loaded.',
  order_number_failed: 'The order could not be submitted.',
  idempotency_conflict: 'This request conflicted with an earlier submission. Please refresh and try again.',
};

function isNetworkError(error: unknown, message: string): boolean {
  if (error instanceof TypeError) return true;
  return /failed to fetch|networkerror|network request failed|load failed|fetch failed|network error/i.test(message);
}

/**
 * Localize any customer-facing error. Accepts `AuthApiError`, `Error`, a raw
 * message string or an unknown value. Unknown errors fall back to a safe
 * localized message and never expose the raw server text.
 */
export function customerErrorMessage(
  error: unknown,
  locale: CustomerLocale,
  fallbackKey?: string
): string {
  const code = customerErrorCode(error);
  const status = customerErrorStatus(error);
  const message = rawMessage(error);

  const known = message ? translateKnownMessage(locale, message) : null;
  if (known) return known;

  if (code && hasCustomerMessage(CODE_FALLBACK_KEYS[code] ?? '')) {
    return customerText(locale, CODE_FALLBACK_KEYS[code]);
  }

  if (status === 401) return customerText(locale, 'Your session has expired. Please sign in again.');
  if (status === 403) return customerText(locale, 'You do not have permission to perform this action.');
  if (isNetworkError(error, message)) return customerText(locale, NETWORK_ERROR_KEY);

  const fallback = fallbackKey && hasCustomerMessage(fallbackKey) ? fallbackKey : GENERIC_ERROR_KEY;
  return customerText(locale, fallback);
}

/** Map structured field errors (when the API provides them) to localized text. */
export function customerFieldErrors(error: unknown, locale: CustomerLocale): Record<string, string> {
  const details = errorDetails(error);
  const out: Record<string, string> = {};
  const add = (field: unknown, value: unknown) => {
    if (typeof field !== 'string' || !field) return;
    const first = Array.isArray(value)
      ? value.find((item): item is string => typeof item === 'string')
      : typeof value === 'string'
        ? value
        : undefined;
    if (!first) return;
    out[field] = translateKnownMessage(locale, first) ?? customerText(locale, FIELD_FALLBACK_KEY);
  };
  for (const key of ['fieldErrors', 'fields', 'errors']) {
    const container = details[key];
    if (Array.isArray(container)) {
      for (const item of container) {
        const record = asRecord(item);
        if (!record) continue;
        add(record.field ?? record.path ?? record.name, record.message ?? record.error);
      }
      continue;
    }
    const record = asRecord(container);
    if (record) {
      for (const [field, value] of Object.entries(record)) add(field, value);
    }
  }
  return out;
}

const ISSUE_RULES: Array<{
  pattern: RegExp;
  key: string;
  params?: (match: RegExpExecArray) => Record<string, string | number>;
}> = [
  {
    pattern: /^This product is no longer published\.?$/,
    key: 'This product is no longer published.',
  },
  {
    pattern: /^This SKU is discontinued\.?$/,
    key: 'This SKU is discontinued.',
  },
  {
    pattern: /^Your company is no longer authorized for this brand\.?$/,
    key: 'Your company is no longer authorized for this brand.',
  },
  {
    pattern: /^Only (\d+) PCS are currently available for this line\.?$/,
    key: 'Only {count} PCS are currently available for this line.',
    params: match => ({ count: match[1] }),
  },
  {
    pattern: /^Only (\d+) PCS are currently available for (.+)\.$/,
    key: 'Only {count} PCS are currently available for {sku}.',
    params: match => ({ count: match[1], sku: match[2] }),
  },
];

/**
 * Localize a cart item issue produced by the cart API. Known issues are mapped
 * with controlled params; unknown issues fall back to a safe generic message
 * instead of exposing raw English server text.
 */
export function customerIssueText(locale: CustomerLocale, issue: string | null | undefined): string {
  const raw = (issue ?? '').trim();
  if (!raw) return '';
  for (const rule of ISSUE_RULES) {
    const match = rule.pattern.exec(raw);
    if (match && hasCustomerMessage(rule.key)) {
      return customerMessage(locale, rule.key, rule.params ? rule.params(match) : {});
    }
  }
  const known = translateKnownMessage(locale, raw);
  if (known) return known;
  return customerText(locale, 'This item is currently unavailable.');
}
