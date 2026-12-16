/**
 * Notification message templates and field masking (P16, P33, P34).
 *
 * Pure, DB-free module covering:
 *  - the internal in-app notification registry (6 fixed categories, mandatory
 *    whitelist that subscription switches cannot mute, bilingual en/zh-CN
 *    full messages, same-origin deep links);
 *  - Enterprise WeChat (WeCom) group-robot MINIMAL summaries: a fixed static
 *    task sentence per event, `mentioned_list` with exactly the current
 *    salesperson, and a login link to the authorised task list. No customer
 *    name, order number, amount, SKU, contact or free-form business text ever
 *    enters a group message; a missing/invalid WeCom mapping blocks the send
 *    (the caller keeps the in-app message and raises an admin config alert);
 *  - customer key-node messages in en / zh-CN / es / fr (in-app + email);
 *  - sensitive-field masking for audit/log payloads.
 *
 * Deep links follow the Lead contract: same-origin relative paths only —
 * `/?tab=<tab>&order=<uuid>` or `/?tab=notifications&notification=<id>` —
 * containing only allowlisted tab names and opaque business IDs. Tokens,
 * customer names, amounts and SKU details are never put in a URL. The link is
 * re-authorised when it is opened.
 *
 * All user-supplied values interpolated into a template are normalised,
 * length-capped, secret-redacted (wire keys never leak into messages) and, for
 * email, HTML-escaped. Rendering is pure and deterministic; template errors
 * are explicit and never include the offending data value.
 */

import {
  REDACTED,
  redactSensitiveText,
  redactWebhookUrl,
} from './security.js';

// ---------------------------------------------------------------------------
// Vocabularies and errors
// ---------------------------------------------------------------------------

export const NOTIFICATION_CATEGORIES = [
  'order',
  'finance',
  'approval',
  'inventory',
  'security',
  'system',
] as const;
export type NotificationCategory = (typeof NOTIFICATION_CATEGORIES)[number];

export const INTERNAL_NOTIFICATION_LOCALES = ['en', 'zh-CN'] as const;
export type InternalNotificationLocale = (typeof INTERNAL_NOTIFICATION_LOCALES)[number];

/** Customer-facing locales, matching `customer_users.preferred_locale`. */
export const CUSTOMER_LOCALES = ['en', 'zh-CN', 'es', 'fr'] as const;
export type CustomerLocale = (typeof CUSTOMER_LOCALES)[number];

// Template versions are integers aligned with `notification_templates.version`
// and `notification_deliveries.template_version`.
export const INTERNAL_TEMPLATE_VERSION = 1;
export const GROUP_TEMPLATE_VERSION = 1;
export const CUSTOMER_TEMPLATE_VERSION = 1;

/** Tab ids accepted in deep links; shared namespace for internal and customer. */
export const INTERNAL_TABS = [
  'workspace',
  'orders',
  'approvals',
  'finance',
  'inventory',
  'customers',
  'followups',
  'analytics',
  'notifications',
  'security',
  'system',
  'settings',
  'products',
  'pricing',
  'after-sales',
] as const;
export type InternalTab = (typeof INTERNAL_TABS)[number];

export const MAX_DEEP_LINK_LENGTH = 500;
export const MAX_TITLE_LENGTH = 200;
export const MAX_BODY_LENGTH = 2000;

export type NotificationTemplateErrorCode =
  | 'UNSUPPORTED_EVENT'
  | 'UNSUPPORTED_LOCALE'
  | 'MISSING_DATA'
  | 'INVALID_DATA'
  | 'INVALID_LINK'
  | 'INVALID_APP_BASE_URL';

/** Safe template error: names the event/field, never the offending value. */
export class NotificationTemplateError extends Error {
  readonly code: NotificationTemplateErrorCode;
  readonly event?: string;
  readonly field?: string;

  constructor(
    code: NotificationTemplateErrorCode,
    message: string,
    details: { event?: string; field?: string } = {}
  ) {
    super(message);
    this.name = 'NotificationTemplateError';
    this.code = code;
    this.event = details.event;
    this.field = details.field;
  }
}

export function isNotificationCategory(value: unknown): value is NotificationCategory {
  return (
    typeof value === 'string' && (NOTIFICATION_CATEGORIES as readonly string[]).includes(value)
  );
}

export function isInternalNotificationLocale(value: unknown): value is InternalNotificationLocale {
  return (
    typeof value === 'string' &&
    (INTERNAL_NOTIFICATION_LOCALES as readonly string[]).includes(value)
  );
}

export function isCustomerLocale(value: unknown): value is CustomerLocale {
  return typeof value === 'string' && (CUSTOMER_LOCALES as readonly string[]).includes(value);
}

/** Fallback to `en` for missing/unknown customer preferences. */
export function normalizeCustomerLocale(value: unknown): CustomerLocale {
  return isCustomerLocale(value) ? value : 'en';
}

// ---------------------------------------------------------------------------
// Deep links (Lead contract)
// ---------------------------------------------------------------------------

const LINK_ID_REGEX = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

function invalidLink(message: string): NotificationTemplateError {
  return new NotificationTemplateError('INVALID_LINK', message);
}

/**
 * Validate a stored/generated deep link against the DB CHECK plus stricter
 * application rules: relative path, ≤500 chars, no `://`, no `token`
 * substring, no whitespace/quotes/angle brackets/backslash.
 */
export function isSafeInternalDeepLink(link: unknown): link is string {
  if (typeof link !== 'string') return false;
  if (link.length === 0 || link.length > MAX_DEEP_LINK_LENGTH) return false;
  if (!link.startsWith('/')) return false;
  if (link.includes('://')) return false;
  if (/token/i.test(link)) return false;
  if (/[\s"'<>\\]/.test(link)) return false;
  return true;
}

export interface InternalDeepLinkOptions {
  /** Opaque order UUID / short id; allowed on any tab except `notifications`. */
  order?: string;
  /** Notification UUID / short id; only valid on the `notifications` tab. */
  notification?: string;
}

/**
 * Build a same-origin deep link: `/?tab=<tab>`, optionally with exactly one
 * of `order` (business id) or `notification` (only with `tab=notifications`).
 * Only allowlisted tabs and `[A-Za-z0-9_-]` ids are accepted; tokens, names,
 * amounts and SKU values are structurally impossible.
 */
export function buildInternalDeepLink(
  tab: InternalTab,
  options: InternalDeepLinkOptions = {}
): string {
  if (!(INTERNAL_TABS as readonly string[]).includes(tab)) {
    throw invalidLink('Unknown internal tab for deep link.');
  }
  const keys = Object.keys(options ?? {});
  for (const key of keys) {
    if (key !== 'order' && key !== 'notification') {
      throw invalidLink('Deep links only accept the order and notification parameters.');
    }
  }
  const { order, notification } = options ?? {};
  if (order !== undefined && notification !== undefined) {
    throw invalidLink('Deep links accept at most one of order or notification.');
  }

  let link = `/?tab=${tab}`;
  if (order !== undefined) {
    if (tab === 'notifications') {
      throw invalidLink('Order links cannot target the notifications tab.');
    }
    link += `&order=${validateLinkId(order)}`;
  } else if (notification !== undefined) {
    if (tab !== 'notifications') {
      throw invalidLink('Notification links must target the notifications tab.');
    }
    link += `&notification=${validateLinkId(notification)}`;
  }
  if (!isSafeInternalDeepLink(link)) {
    throw invalidLink('Deep link failed safety validation.');
  }
  return link;
}

function validateLinkId(value: unknown): string {
  if (typeof value !== 'string') {
    throw invalidLink('Deep link id must be a string.');
  }
  const trimmed = value.trim();
  if (!LINK_ID_REGEX.test(trimmed) || /token/i.test(trimmed)) {
    throw invalidLink('Deep link id must be an opaque business id (letters, digits, _ or -).');
  }
  return trimmed;
}

/** `/?tab=notifications&notification=<id>` for the message centre. */
export function buildNotificationDeepLink(notificationId: string): string {
  return buildInternalDeepLink('notifications', { notification: notificationId });
}

/** `/?tab=orders&order=<id>` — shared by internal and customer order links. */
export function buildOrderDeepLink(orderId: string, tab: InternalTab = 'orders'): string {
  return buildInternalDeepLink(tab, { order: orderId });
}

/**
 * Validate and normalise the public application base URL used in absolute
 * links (WeCom group summaries and customer emails). HTTPS only, no userinfo,
 * query, fragment or unsafe characters; a path prefix is allowed and trailing
 * slashes are stripped. Returns `https://host[:port][/prefix]`.
 */
export function normalizeAppBaseUrl(raw: string): string {
  if (typeof raw !== 'string') {
    throw new NotificationTemplateError('INVALID_APP_BASE_URL', 'App base URL is required.');
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 2048 || /[\u0000-\u001f\u007f\s]/.test(trimmed)) {
    throw new NotificationTemplateError('INVALID_APP_BASE_URL', 'App base URL is invalid.');
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new NotificationTemplateError('INVALID_APP_BASE_URL', 'App base URL is invalid.');
  }
  if (parsed.protocol !== 'https:') {
    throw new NotificationTemplateError('INVALID_APP_BASE_URL', 'App base URL must use https.');
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw new NotificationTemplateError(
      'INVALID_APP_BASE_URL',
      'App base URL must not contain userinfo.'
    );
  }
  if (
    parsed.search !== '' ||
    parsed.hash !== '' ||
    trimmed.includes('?') ||
    trimmed.includes('#')
  ) {
    throw new NotificationTemplateError(
      'INVALID_APP_BASE_URL',
      'App base URL must not contain a query or fragment.'
    );
  }
  let pathname = parsed.pathname.replace(/\/+$/, '');
  if (pathname === '/') pathname = '';
  if (pathname.includes('..') || pathname.includes('//')) {
    throw new NotificationTemplateError('INVALID_APP_BASE_URL', 'App base URL path is invalid.');
  }
  const port = parsed.port ? `:${parsed.port}` : '';
  return `https://${parsed.hostname}${port}${pathname}`;
}

function buildAbsoluteAppLink(appBaseUrl: string, relativeLink: string): string {
  if (!isSafeInternalDeepLink(relativeLink)) {
    throw invalidLink('Deep link failed safety validation.');
  }
  return `${normalizeAppBaseUrl(appBaseUrl)}${relativeLink}`;
}

// ---------------------------------------------------------------------------
// Formatting helpers for template data
// ---------------------------------------------------------------------------

/** Format integer USD cents as a localized USD amount; business values stay USD. */
export function formatUsdCents(cents: number, locale: string = 'en'): string {
  if (typeof cents !== 'number' || !Number.isInteger(cents)) {
    throw new TypeError('formatUsdCents requires integer USD cents.');
  }
  try {
    return new Intl.NumberFormat(locale, {
      style: 'currency',
      currency: 'USD',
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(cents / 100);
  } catch {
    throw new TypeError('formatUsdCents received an invalid locale.');
  }
}

/**
 * Format an ISO timestamp/short date for display in a notification, using the
 * business time zone (default UTC, aligned with order-number time zone).
 */
export function formatBusinessDateTime(
  value: string | Date,
  options: { locale?: string; timeZone?: string } = {}
): string {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) {
    throw new TypeError('formatBusinessDateTime requires a valid date.');
  }
  const locale = options.locale ?? 'en';
  const timeZone = options.timeZone ?? 'UTC';
  try {
    return new Intl.DateTimeFormat(locale, {
      year: 'numeric',
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      timeZone,
      timeZoneName: 'short',
    }).format(date);
  } catch {
    throw new TypeError('formatBusinessDateTime received an invalid locale or time zone.');
  }
}

// ---------------------------------------------------------------------------
// Sensitive-field masking
// ---------------------------------------------------------------------------

function maskText(value: string): string {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * `buyer@example.com` → `b***@example.com`; single-character local parts keep
 * only the mask; values without `@` keep the first character only.
 */
export function maskEmail(value: string): string {
  const text = maskText(value);
  if (text.length === 0) return '';
  const at = text.lastIndexOf('@');
  if (at <= 0 || at === text.length - 1) {
    return text.length <= 1 ? '*' : `${text[0]}***`;
  }
  const local = text.slice(0, at);
  const domain = text.slice(at + 1);
  return `${local.length <= 1 ? '*' : `${local[0]}***`}@${domain}`;
}

/** Keep only the last four digits of a phone number. */
export function maskPhone(value: string): string {
  const text = maskText(value);
  if (text.length === 0) return '';
  const digits = text.replace(/\D/g, '');
  if (digits.length <= 4) return '***';
  return `***${digits.slice(-4)}`;
}

/** Keep only the last four characters of a bank account / IBAN / card number. */
export function maskBankAccount(value: string): string {
  const text = maskText(value).replace(/[\s-]/g, '');
  if (text.length === 0) return '';
  if (text.length <= 4) return '****';
  return `****${text.slice(-4)}`;
}

/** Keep only the last four characters of a tax id, passport or national id. */
export function maskIdentifier(value: string): string {
  const text = maskText(value).replace(/\s/g, '');
  if (text.length === 0) return '';
  if (text.length <= 4) return '***';
  return `***${text.slice(-4)}`;
}

/** Keep only the first character of a contact/person name. */
export function maskPersonName(value: string): string {
  const text = maskText(value);
  if (text.length === 0) return '';
  if (text.length === 1) return '*';
  return `${text[0]}**`;
}

/** Addresses are fully masked (no street/city fragments retained). */
export function maskAddress(value: string): string {
  return maskText(value).length === 0 ? '' : '***';
}

const SECRET_FIELD_KEY =
  /(?:^key$|^secret$|pass(?:word|wd)?|secret|token|authorization|cookie|session|credential|api[-_]?key|apikey|private[-_]?key|encryption[-_]?key|recovery[-_]?code|webhook[-_]?key|totp|otp)/i;
const URL_FIELD_KEY = /(?:webhook|url|uri|endpoint|destination)/i;
const EMAIL_FIELD_KEY = /e-?mail/i;
const PHONE_FIELD_KEY = /phone|mobile|tel(?!l)|contact[_-]?number/i;
const BANK_FIELD_KEY = /bank[_-]?account|account[_-]?(?:number|no|num)|iban|card[_-]?number|bank[_-]?acct/i;
const ID_FIELD_KEY = /tax[_-]?id|vat|ein|ssn|passport|id[_-]?(?:card|number)|national[_-]?id/i;
const ADDRESS_FIELD_KEY = /address/i;
const PERSON_NAME_FIELD_KEY =
  /contact[_-]?name|recipient[_-]?name|buyer[_-]?name|holder[_-]?name|full[_-]?name|person[_-]?name/i;

export interface MaskSensitiveFieldsOptions {
  /** Additional key patterns treated as secret (redacted entirely). */
  extraSensitiveKeys?: readonly RegExp[];
  maxDepth?: number;
}

function maskStringByKey(key: string, value: string): string | null {
  if (SECRET_FIELD_KEY.test(key)) return REDACTED;
  if (URL_FIELD_KEY.test(key)) {
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value.trim())) return redactWebhookUrl(value);
    if (value.includes('@') && !value.includes('://')) return maskEmail(value);
    return redactSensitiveText(value);
  }
  if (EMAIL_FIELD_KEY.test(key)) return maskEmail(value);
  if (PHONE_FIELD_KEY.test(key)) return maskPhone(value);
  if (BANK_FIELD_KEY.test(key)) return maskBankAccount(value);
  if (ID_FIELD_KEY.test(key)) return maskIdentifier(value);
  if (ADDRESS_FIELD_KEY.test(key)) return maskAddress(value);
  if (PERSON_NAME_FIELD_KEY.test(key)) return maskPersonName(value);
  return null;
}

function maskValue(
  value: unknown,
  key: string | null,
  options: { extraSensitiveKeys: readonly RegExp[]; maxDepth: number },
  depth: number,
  seen: WeakSet<object>
): unknown {
  if (key !== null && (SECRET_FIELD_KEY.test(key) || options.extraSensitiveKeys.some(pattern => pattern.test(key)))) {
    // Secret values are redacted regardless of type (numbers, objects, etc.).
    if (value === null || value === undefined) return value;
    return typeof value === 'string' && value.length === 0 ? '' : REDACTED;
  }
  if (key !== null && typeof value === 'string') {
    const masked = maskStringByKey(key, value);
    if (masked !== null) return masked;
    return redactSensitiveText(value);
  }
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return redactSensitiveText(value);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'bigint') return value.toString();
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Error) {
    return {
      name: value.name,
      message: redactSensitiveText(value.message),
    };
  }
  if (depth >= options.maxDepth) return '[Truncated]';
  if (typeof value === 'object') {
    if (seen.has(value)) return '[Circular]';
    seen.add(value);
    if (Array.isArray(value)) {
      return value.map(item => maskValue(item, null, options, depth + 1, seen));
    }
    const out: Record<string, unknown> = {};
    for (const [entryKey, entry] of Object.entries(value as Record<string, unknown>)) {
      out[entryKey] = maskValue(entry, entryKey, options, depth + 1, seen);
    }
    return out;
  }
  return String(value);
}

/**
 * Deep-copy a payload for audit/log/display with sensitive fields masked:
 * passwords/tokens/secrets/sessions become `[REDACTED]`; emails, phones, bank
 * accounts, tax/passport ids, person names and addresses are partially or
 * fully masked; webhook URLs are reduced to `scheme://host/…`; all remaining
 * strings pass through secret-pattern redaction. Structure and non-sensitive
 * values (order numbers, statuses, amounts) are preserved. Handles circular
 * references, dates and errors, and caps depth.
 */
export function maskSensitiveFields<T>(value: T, options: MaskSensitiveFieldsOptions = {}): T {
  const maxDepth = options.maxDepth ?? 8;
  if (!Number.isFinite(maxDepth) || maxDepth < 0) {
    throw new RangeError('maskSensitiveFields maxDepth must be a non-negative number.');
  }
  return maskValue(
    value,
    null,
    { extraSensitiveKeys: options.extraSensitiveKeys ?? [], maxDepth },
    0,
    new WeakSet<object>()
  ) as T;
}

// ---------------------------------------------------------------------------
// Internal in-app notification registry
// ---------------------------------------------------------------------------

export interface InternalNotificationData {
  /** Order UUID; required by every template that links to an order. */
  orderId?: string;
  /** Human order number, e.g. `OD2026121501`. */
  orderNo?: string;
  planVersion?: string | number;
  /** Preformatted reservation expiry, e.g. `formatBusinessDateTime(...)`. */
  expiresAt?: string;
  /** Preformatted promised ship date for overdue reminders. */
  promisedShipDate?: string;
  customerName?: string;
  actorName?: string;
  hours?: string | number;
  reason?: string;
  /** Preformatted USD amount, e.g. `formatUsdCents(997500)` → `$9,975.00`. */
  amountUsd?: string;
  /** Preformatted USD unit price for floor-price change notifications. */
  oldPriceUsd?: string;
  newPriceUsd?: string;
  skuCode?: string;
  /** Human-readable summary of affected SKUs/quantities for inventory events. */
  skuSummary?: string;
  targetName?: string;
  changeSummary?: string;
  alertTitle?: string;
  alertSummary?: string;
  backupLabel?: string;
  channelName?: string;
  problem?: string;
  // P28 after-sales notifications
  /** Short case summary (truncated; never includes secrets). */
  summary?: string;
  /** Internal user/customer label that registered the case. */
  reportedByLabel?: string;
  /** Liability owner type for AFTER_SALES_LIABILITY_CONFIRMED (`NOT_APPLICABLE` when n/a). */
  liabilityOwnerType?: string;
  /** Previous/next case status for AFTER_SALES_STATUS_CHANGED. */
  fromStatus?: string;
  toStatus?: string;
  /** Whole days a case has been pending for AFTER_SALES_OVERDUE. */
  ageDays?: string | number;
}

interface LocalizedText {
  title: string;
  body: string;
}

interface InternalTemplateDefinition {
  category: NotificationCategory;
  mandatory: boolean;
  link: (data: InternalNotificationData) => string;
  en: LocalizedText;
  'zh-CN': LocalizedText;
}

function requireOrderId(event: string, data: InternalNotificationData | undefined): string {
  const orderId = data?.orderId;
  if (typeof orderId !== 'string' || orderId.trim().length === 0) {
    throw new NotificationTemplateError('MISSING_DATA', `Missing required field "orderId" for ${event}.`, {
      event,
      field: 'orderId',
    });
  }
  return orderId;
}

function orderLink(
  event: string,
  data: InternalNotificationData | undefined,
  tab: InternalTab = 'orders'
): string {
  const orderId = requireOrderId(event, data);
  try {
    return buildInternalDeepLink(tab, { order: orderId });
  } catch (error) {
    if (error instanceof NotificationTemplateError) {
      throw new NotificationTemplateError('INVALID_DATA', `Invalid "orderId" for ${event}.`, {
        event,
        field: 'orderId',
      });
    }
    throw error;
  }
}

const INTERNAL_TEMPLATES = {
  // ---- Order lifecycle -----------------------------------------------------
  ORDER_SUBMITTED: {
    category: 'order',
    mandatory: false,
    link: data => orderLink('ORDER_SUBMITTED', data),
    en: {
      title: 'New order pending confirmation',
      body: 'Order {orderNo} was submitted and is awaiting sales confirmation.',
    },
    'zh-CN': {
      title: '新订单待确认',
      body: '订单 {orderNo} 已提交，等待业务员确认。',
    },
  },
  ORDER_MODIFIED: {
    category: 'order',
    mandatory: false,
    link: data => orderLink('ORDER_MODIFIED', data),
    en: {
      title: 'Order updated',
      body: 'The customer updated the quantities for order {orderNo}.',
    },
    'zh-CN': {
      title: '订单已修改',
      body: '客户修改了订单 {orderNo} 的数量。',
    },
  },
  ORDER_CANCELLED: {
    category: 'order',
    mandatory: false,
    link: data => orderLink('ORDER_CANCELLED', data),
    en: {
      title: 'Order cancelled',
      body: 'The customer cancelled pending order {orderNo}.',
    },
    'zh-CN': {
      title: '订单已取消',
      body: '客户取消了待确认订单 {orderNo}。',
    },
  },
  ORDER_CANCELLED_BY_ADMIN: {
    category: 'order',
    mandatory: false,
    link: data => orderLink('ORDER_CANCELLED_BY_ADMIN', data),
    en: {
      title: 'Order cancelled by administrator',
      body: 'An administrator cancelled pending order {orderNo}. Reason: {reason}',
    },
    'zh-CN': {
      title: '管理员已取消订单',
      body: '管理员取消了待确认订单 {orderNo}。原因：{reason}',
    },
  },
  PLAN_READY: {
    category: 'order',
    mandatory: false,
    link: data => orderLink('PLAN_READY', data),
    en: {
      title: 'Plan ready for customer acceptance',
      body: 'Plan v{planVersion} for order {orderNo} is ready for buyer acceptance.',
    },
    'zh-CN': {
      title: '方案待客户接受',
      body: '订单 {orderNo} 的方案 v{planVersion} 已就绪，等待客户接受。',
    },
  },
  PLAN_ACCEPTED: {
    category: 'order',
    mandatory: false,
    link: data => orderLink('PLAN_ACCEPTED', data),
    en: {
      title: 'Customer accepted the plan',
      body: 'The customer accepted plan v{planVersion} for order {orderNo}.',
    },
    'zh-CN': {
      title: '客户已接受方案',
      body: '客户已接受订单 {orderNo} 的方案 v{planVersion}。',
    },
  },
  PLAN_REJECTED: {
    category: 'order',
    mandatory: false,
    link: data => orderLink('PLAN_REJECTED', data),
    en: {
      title: 'Customer declined the plan',
      body: 'The customer declined plan v{planVersion} for order {orderNo}. Submit a revised plan or update the order.',
    },
    'zh-CN': {
      title: '客户已拒绝方案',
      body: '客户拒绝了订单 {orderNo} 的方案 v{planVersion}，请提交修订方案或更新订单。',
    },
  },
  ORDER_CONFIRMED: {
    category: 'order',
    mandatory: false,
    link: data => orderLink('ORDER_CONFIRMED', data),
    en: {
      title: 'Order confirmed',
      body: 'Order {orderNo} was confirmed and stock is reserved until {expiresAt}.',
    },
    'zh-CN': {
      title: '订单已确认',
      body: '订单 {orderNo} 已确认，库存预留至 {expiresAt}。',
    },
  },
  RESERVATION_EXPIRING: {
    category: 'order',
    mandatory: false,
    link: data => orderLink('RESERVATION_EXPIRING', data),
    en: {
      title: 'Reservation expiring soon',
      body: 'The stock reservation for order {orderNo} expires at {expiresAt}. Extend or release it explicitly.',
    },
    'zh-CN': {
      title: '预留即将到期',
      body: '订单 {orderNo} 的库存预留将于 {expiresAt} 到期，请明确延期或释放。',
    },
  },
  RESERVATION_EXPIRED: {
    category: 'order',
    mandatory: false,
    link: data => orderLink('RESERVATION_EXPIRED', data),
    en: {
      title: 'Reservation expired',
      body: 'The stock reservation for order {orderNo} expired. Stock remains held until an audited decision.',
    },
    'zh-CN': {
      title: '预留已过期',
      body: '订单 {orderNo} 的库存预留已过期，库存继续保留，等待审计处理。',
    },
  },
  RESERVATION_EXTENDED: {
    category: 'order',
    mandatory: false,
    link: data => orderLink('RESERVATION_EXTENDED', data),
    en: {
      title: 'Reservation extended',
      body: 'The reservation for order {orderNo} was extended to {expiresAt}.',
    },
    'zh-CN': {
      title: '预留已延期',
      body: '订单 {orderNo} 的库存预留已延期至 {expiresAt}。',
    },
  },
  RESERVATION_RELEASED: {
    category: 'order',
    mandatory: false,
    link: data => orderLink('RESERVATION_RELEASED', data),
    en: {
      title: 'Reservation released',
      body: 'The stock reservation for order {orderNo} was released.',
    },
    'zh-CN': {
      title: '预留已释放',
      body: '订单 {orderNo} 的库存预留已释放。',
    },
  },
  EXTENSION_REQUESTED: {
    category: 'order',
    mandatory: false,
    link: data => orderLink('EXTENSION_REQUESTED', data),
    en: {
      title: 'Extension request awaiting approval',
      body: '{actorName} requested {hours}h more for order {orderNo}.',
    },
    'zh-CN': {
      title: '延期申请待审批',
      body: '{actorName} 为订单 {orderNo} 申请追加 {hours} 小时预留。',
    },
  },
  EXTENSION_APPROVED: {
    category: 'order',
    mandatory: false,
    link: data => orderLink('EXTENSION_APPROVED', data),
    en: {
      title: 'Extension approved',
      body: 'The extension request for order {orderNo} was approved. The reservation now expires at {expiresAt}.',
    },
    'zh-CN': {
      title: '延期申请已批准',
      body: '订单 {orderNo} 的延期申请已批准，预留现至 {expiresAt} 到期。',
    },
  },
  EXTENSION_DECLINED: {
    category: 'order',
    mandatory: false,
    link: data => orderLink('EXTENSION_DECLINED', data),
    en: {
      title: 'Extension declined',
      body: 'The extension request for order {orderNo} was declined.',
    },
    'zh-CN': {
      title: '延期申请已拒绝',
      body: '订单 {orderNo} 的延期申请已被拒绝。',
    },
  },
  RELEASE_REQUESTED: {
    category: 'order',
    mandatory: false,
    link: data => orderLink('RELEASE_REQUESTED', data),
    en: {
      title: 'Release request awaiting approval',
      body: '{actorName} requested a verified full release for order {orderNo}.',
    },
    'zh-CN': {
      title: '释放申请待审批',
      body: '{actorName} 为订单 {orderNo} 申请经核验的整单释放。',
    },
  },
  RELEASE_APPROVED: {
    category: 'order',
    mandatory: false,
    link: data => orderLink('RELEASE_APPROVED', data),
    en: {
      title: 'Release approved',
      body: 'The full release for order {orderNo} was approved and executed.',
    },
    'zh-CN': {
      title: '释放申请已批准',
      body: '订单 {orderNo} 的整单释放申请已批准并执行。',
    },
  },
  RELEASE_DECLINED: {
    category: 'order',
    mandatory: false,
    link: data => orderLink('RELEASE_DECLINED', data),
    en: {
      title: 'Release declined',
      body: 'The full release request for order {orderNo} was declined.',
    },
    'zh-CN': {
      title: '释放申请已拒绝',
      body: '订单 {orderNo} 的整单释放申请已被拒绝。',
    },
  },
  CONFIRMED_RESERVATION_EXCEPTION: {
    category: 'order',
    mandatory: true,
    link: data => orderLink('CONFIRMED_RESERVATION_EXCEPTION', data),
    en: {
      title: 'Confirmed-order reservation exception',
      body: 'Order {orderNo} has an exception affecting its confirmed reservation. Review the order before acting; stock is not released automatically.',
    },
    'zh-CN': {
      title: '已确认订单预留异常',
      body: '订单 {orderNo} 的已确认预留出现异常，请先核查订单再处理；系统不会自动释放库存。',
    },
  },
  ORDER_CANCELLED_AFTER_CONFIRMATION: {
    category: 'order',
    mandatory: false,
    link: data => orderLink('ORDER_CANCELLED_AFTER_CONFIRMATION', data),
    en: {
      title: 'Confirmed order cancelled',
      body: 'Order {orderNo} was cancelled after an approved full release.',
    },
    'zh-CN': {
      title: '已确认订单已取消',
      body: '订单 {orderNo} 在获得批准的整单释放后已取消。',
    },
  },
  ORDER_SHIPPED: {
    category: 'order',
    mandatory: false,
    link: data => orderLink('ORDER_SHIPPED', data),
    en: {
      title: 'Order shipped',
      body: 'Order {orderNo} was shipped.',
    },
    'zh-CN': {
      title: '订单已发货',
      body: '订单 {orderNo} 已发货。',
    },
  },
  ORDER_SIGNED: {
    category: 'order',
    mandatory: false,
    link: data => orderLink('ORDER_SIGNED', data),
    en: {
      title: 'Order signed for',
      body: 'Order {orderNo} was delivered and signed for.',
    },
    'zh-CN': {
      title: '订单已签收',
      body: '订单 {orderNo} 已送达并签收完成。',
    },
  },
  SHIPMENT_OVERDUE: {
    category: 'order',
    mandatory: false,
    link: data => orderLink('SHIPMENT_OVERDUE', data),
    en: {
      title: 'Shipment overdue',
      body: 'Order {orderNo} exceeded its promised ship date ({promisedShipDate}). Do not release the reservation automatically.',
    },
    'zh-CN': {
      title: '出货超期提醒',
      body: '订单 {orderNo} 已超过承诺出货日期（{promisedShipDate}），请处理；不要自动释放预留。',
    },
  },
  CUSTOMER_TRANSFERRED_IN: {
    category: 'order',
    mandatory: false,
    link: () => buildInternalDeepLink('customers'),
    en: {
      title: 'Customer reassigned to you',
      body: 'Customer {customerName} has been reassigned to you. You are now the responsible salesperson.',
    },
    'zh-CN': {
      title: '客户已转交给你',
      body: '客户 {customerName} 已转交给你，你成为当前负责业务员。',
    },
  },
  CUSTOMER_TRANSFERRED_OUT: {
    category: 'order',
    mandatory: false,
    link: () => buildInternalDeepLink('customers'),
    en: {
      title: 'Customer reassigned',
      body: 'Customer {customerName} has been reassigned away from you. You will no longer receive notifications for this customer.',
    },
    'zh-CN': {
      title: '客户已转出',
      body: '客户 {customerName} 已转交给其他业务员，你不再接收该客户的后续通知。',
    },
  },
  ORDER_SOFT_DELETED: {
    category: 'order',
    mandatory: true,
    link: data => orderLink('ORDER_SOFT_DELETED', data),
    en: {
      title: 'Order logically deleted',
      body: 'Order {orderNo} was logically deleted. Order number, finance, approvals, performance and logs are retained.',
    },
    'zh-CN': {
      title: '订单已逻辑删除',
      body: '订单 {orderNo} 已逻辑删除，订单号、资金、审批、业绩与日志均保留。',
    },
  },
  ORDER_ARCHIVED: {
    category: 'order',
    mandatory: true,
    link: data => orderLink('ORDER_ARCHIVED', data),
    en: {
      title: 'Order archived',
      body: 'Order {orderNo} was archived. Historical records and evidence remain available to authorised users.',
    },
    'zh-CN': {
      title: '订单已归档',
      body: '订单 {orderNo} 已归档，历史记录与凭证仍可供授权人员查阅。',
    },
  },

  // ---- Finance -------------------------------------------------------------
  PAYMENT_RECORDED: {
    category: 'finance',
    mandatory: false,
    link: data => orderLink('PAYMENT_RECORDED', data, 'finance'),
    en: {
      title: 'Payment recorded',
      body: 'A payment of {amountUsd} was recorded for order {orderNo}.',
    },
    'zh-CN': {
      title: '已登记到账',
      body: '订单 {orderNo} 已登记到账 {amountUsd}。',
    },
  },
  ORDER_SETTLED: {
    category: 'finance',
    mandatory: true,
    link: data => orderLink('ORDER_SETTLED', data, 'finance'),
    en: {
      title: 'Order settled',
      body: 'Order {orderNo} is fully settled and ready for fulfilment.',
    },
    'zh-CN': {
      title: '订单已核销结清',
      body: '订单 {orderNo} 已核销结清，可进入履约。',
    },
  },
  OVERPAYMENT_RECORDED: {
    category: 'finance',
    mandatory: true,
    link: data => orderLink('OVERPAYMENT_RECORDED', data, 'finance'),
    en: {
      title: 'Overpayment recorded — refund approval required',
      body: 'Order {orderNo} received an overpayment of {amountUsd}. The excess is excluded from performance and requires a refund approval.',
    },
    'zh-CN': {
      title: '超付应退 — 需审批退款',
      body: '订单 {orderNo} 产生超付 {amountUsd}，超付金额不计入业绩，需审批退款。',
    },
  },
  REFUND_REQUESTED: {
    category: 'finance',
    mandatory: true,
    link: data => orderLink('REFUND_REQUESTED', data, 'finance'),
    en: {
      title: 'Refund awaiting approval',
      body: 'A refund of {amountUsd} for order {orderNo} is awaiting approval.',
    },
    'zh-CN': {
      title: '退款待审批',
      body: '订单 {orderNo} 的退款 {amountUsd} 等待审批。',
    },
  },
  REFUND_APPROVED: {
    category: 'finance',
    mandatory: false,
    link: data => orderLink('REFUND_APPROVED', data, 'finance'),
    en: {
      title: 'Refund approved',
      body: 'The refund of {amountUsd} for order {orderNo} was approved. Record the actual refund once it has been executed.',
    },
    'zh-CN': {
      title: '退款已批准',
      body: '订单 {orderNo} 的退款 {amountUsd} 已批准，请在真实退款后登记。',
    },
  },
  REFUND_REJECTED: {
    category: 'finance',
    mandatory: false,
    link: data => orderLink('REFUND_REJECTED', data, 'finance'),
    en: {
      title: 'Refund rejected',
      body: 'The refund request of {amountUsd} for order {orderNo} was rejected.',
    },
    'zh-CN': {
      title: '退款已拒绝',
      body: '订单 {orderNo} 的退款申请 {amountUsd} 已被拒绝。',
    },
  },
  REFUND_EXECUTED: {
    category: 'finance',
    mandatory: true,
    link: data => orderLink('REFUND_EXECUTED', data, 'finance'),
    en: {
      title: 'Refund executed',
      body: 'The refund of {amountUsd} for order {orderNo} was executed and recorded. Performance is reduced in the current period.',
    },
    'zh-CN': {
      title: '退款已执行',
      body: '订单 {orderNo} 的退款 {amountUsd} 已实际执行并登记，业绩在当期冲减。',
    },
  },
  REVERSAL_REQUESTED: {
    category: 'finance',
    mandatory: true,
    link: data => orderLink('REVERSAL_REQUESTED', data, 'finance'),
    en: {
      title: 'Settlement reversal awaiting approval',
      body: 'A settlement reversal of {amountUsd} for order {orderNo} is awaiting approval.',
    },
    'zh-CN': {
      title: '冲销待审批',
      body: '订单 {orderNo} 的冲销 {amountUsd} 等待审批。',
    },
  },
  REVERSAL_APPROVED: {
    category: 'finance',
    mandatory: false,
    link: data => orderLink('REVERSAL_APPROVED', data, 'finance'),
    en: {
      title: 'Reversal approved',
      body: 'The settlement reversal of {amountUsd} for order {orderNo} was approved.',
    },
    'zh-CN': {
      title: '冲销已批准',
      body: '订单 {orderNo} 的冲销 {amountUsd} 已批准。',
    },
  },
  REVERSAL_REJECTED: {
    category: 'finance',
    mandatory: false,
    link: data => orderLink('REVERSAL_REJECTED', data, 'finance'),
    en: {
      title: 'Reversal rejected',
      body: 'The settlement reversal request of {amountUsd} for order {orderNo} was rejected.',
    },
    'zh-CN': {
      title: '冲销已拒绝',
      body: '订单 {orderNo} 的冲销申请 {amountUsd} 已被拒绝。',
    },
  },
  REVERSAL_POSTED: {
    category: 'finance',
    mandatory: true,
    link: data => orderLink('REVERSAL_POSTED', data, 'finance'),
    en: {
      title: 'Reversal posted',
      body: 'The reversal of {amountUsd} for order {orderNo} was posted. Performance is reduced in the current period.',
    },
    'zh-CN': {
      title: '冲销已入账',
      body: '订单 {orderNo} 的冲销 {amountUsd} 已入账，业绩在当期冲减。',
    },
  },

  // ---- Approvals -----------------------------------------------------------
  PRICE_APPROVAL_REQUIRED: {
    category: 'approval',
    mandatory: true,
    link: data => orderLink('PRICE_APPROVAL_REQUIRED', data, 'approvals'),
    en: {
      title: 'Price change awaiting approval',
      body: 'The changed-price plan v{planVersion} for order {orderNo} is awaiting approval.',
    },
    'zh-CN': {
      title: '改价待审批',
      body: '订单 {orderNo} 的改价方案 v{planVersion} 等待审批。',
    },
  },
  PRICE_APPROVED: {
    category: 'approval',
    mandatory: false,
    link: data => orderLink('PRICE_APPROVED', data),
    en: {
      title: 'Price change approved',
      body: 'The price change for order {orderNo} (plan v{planVersion}) was approved. The plan is ready for buyer acceptance.',
    },
    'zh-CN': {
      title: '改价已批准',
      body: '订单 {orderNo} 的方案 v{planVersion} 改价已批准，等待客户接受。',
    },
  },
  PRICE_REJECTED: {
    category: 'approval',
    mandatory: false,
    link: data => orderLink('PRICE_REJECTED', data),
    en: {
      title: 'Price change declined',
      body: 'The price change for order {orderNo} (plan v{planVersion}) was declined. Submit a new plan or restore the reference price.',
    },
    'zh-CN': {
      title: '改价已拒绝',
      body: '订单 {orderNo} 的方案 v{planVersion} 改价已被拒绝，请提交新方案或恢复参考价。',
    },
  },
  CUSTOMER_ACCOUNT_REQUESTED: {
    category: 'approval',
    mandatory: true,
    link: () => buildInternalDeepLink('approvals'),
    en: {
      title: 'Customer account request awaiting approval',
      body: 'A new customer account request for {customerName} is awaiting approval.',
    },
    'zh-CN': {
      title: '客户账户申请待审批',
      body: '客户 {customerName} 的账户开通申请等待审批。',
    },
  },
  CUSTOMER_ACCOUNT_APPROVED: {
    category: 'approval',
    mandatory: false,
    link: () => buildInternalDeepLink('customers'),
    en: {
      title: 'Customer account approved',
      body: 'The customer account request for {customerName} was approved. Deliver the one-time temporary password through a secure channel.',
    },
    'zh-CN': {
      title: '客户账户申请已批准',
      body: '客户 {customerName} 的账户开通申请已批准，请通过安全渠道交付一次性临时密码。',
    },
  },
  CUSTOMER_ACCOUNT_REJECTED: {
    category: 'approval',
    mandatory: false,
    link: () => buildInternalDeepLink('customers'),
    en: {
      title: 'Customer account rejected',
      body: 'The customer account request for {customerName} was rejected. The applicant may revise and resubmit.',
    },
    'zh-CN': {
      title: '客户账户申请已拒绝',
      body: '客户 {customerName} 的账户开通申请已被拒绝，申请人可修改后重新提交。',
    },
  },
  ORDER_DELETION_REQUESTED: {
    category: 'approval',
    mandatory: true,
    link: data => orderLink('ORDER_DELETION_REQUESTED', data, 'approvals'),
    en: {
      title: 'Order deletion/archive awaiting approval',
      body: 'A logical-delete/archive request for order {orderNo} is awaiting approval.',
    },
    'zh-CN': {
      title: '订单删除/归档待审批',
      body: '订单 {orderNo} 的逻辑删除/归档申请等待审批。',
    },
  },
  ORDER_DELETION_APPROVED: {
    category: 'approval',
    mandatory: true,
    link: data => orderLink('ORDER_DELETION_APPROVED', data),
    en: {
      title: 'Order deletion/archive approved',
      body: 'The logical-delete/archive request for order {orderNo} was approved.',
    },
    'zh-CN': {
      title: '订单删除/归档已批准',
      body: '订单 {orderNo} 的逻辑删除/归档申请已批准。',
    },
  },
  ORDER_DELETION_REJECTED: {
    category: 'approval',
    mandatory: true,
    link: data => orderLink('ORDER_DELETION_REJECTED', data),
    en: {
      title: 'Order deletion/archive rejected',
      body: 'The logical-delete/archive request for order {orderNo} was rejected.',
    },
    'zh-CN': {
      title: '订单删除/归档已拒绝',
      body: '订单 {orderNo} 的逻辑删除/归档申请已被拒绝。',
    },
  },

  // ---- Inventory -----------------------------------------------------------
  INVENTORY_CORRECTION_REQUESTED: {
    category: 'inventory',
    mandatory: true,
    link: () => buildInternalDeepLink('inventory'),
    en: {
      title: 'Inventory correction awaiting approval',
      body: 'An inventory correction for {skuSummary} is awaiting approval. Reason: {reason}',
    },
    'zh-CN': {
      title: '库存更正待审批',
      body: '库存更正（{skuSummary}）等待审批。原因：{reason}',
    },
  },
  INVENTORY_CORRECTION_APPROVED: {
    category: 'inventory',
    mandatory: true,
    link: () => buildInternalDeepLink('inventory'),
    en: {
      title: 'Inventory correction approved',
      body: 'The inventory correction for {skuSummary} was approved and awaits execution by the authorised inventory user.',
    },
    'zh-CN': {
      title: '库存更正已批准',
      body: '库存更正（{skuSummary}）已批准，等待授权库存人员执行。',
    },
  },
  INVENTORY_CORRECTION_REJECTED: {
    category: 'inventory',
    mandatory: true,
    link: () => buildInternalDeepLink('inventory'),
    en: {
      title: 'Inventory correction rejected',
      body: 'The inventory correction for {skuSummary} was rejected.',
    },
    'zh-CN': {
      title: '库存更正已拒绝',
      body: '库存更正（{skuSummary}）已被拒绝。',
    },
  },
  INVENTORY_CORRECTION_EXECUTED: {
    category: 'inventory',
    mandatory: true,
    link: () => buildInternalDeepLink('inventory'),
    en: {
      title: 'Inventory correction executed',
      body: 'The inventory correction for {skuSummary} was executed. On-hand and unsellable changes are recorded with audit.',
    },
    'zh-CN': {
      title: '库存更正已执行',
      body: '库存更正（{skuSummary}）已执行，实际库存与不可售数量变更已留痕审计。',
    },
  },
  INVENTORY_LOSS_RECORDED: {
    category: 'inventory',
    mandatory: true,
    link: () => buildInternalDeepLink('inventory'),
    en: {
      title: 'Stock loss discrepancy recorded',
      body: 'A stock loss discrepancy was recorded for {skuSummary}. Existing reservations are retained and new sales for the affected SKU are frozen.',
    },
    'zh-CN': {
      title: '盘亏差异已记录',
      body: '已记录盘亏差异（{skuSummary}），现有预留保留，相关 SKU 新销售已冻结。',
    },
  },

  // ---- Security ------------------------------------------------------------
  PRICE_FLOOR_CHANGED: {
    category: 'security',
    mandatory: true,
    link: () => buildInternalDeepLink('pricing'),
    en: {
      title: 'SKU floor price changed',
      body: 'The floor price for SKU {skuCode} was changed by {actorName} from {oldPriceUsd} to {newPriceUsd}. Step-up and audit were recorded; please review.',
    },
    'zh-CN': {
      title: 'SKU 底价已修改',
      body: 'SKU {skuCode} 的底价已由 {actorName} 从 {oldPriceUsd} 修改为 {newPriceUsd}，已记录再次认证与审计，请核查。',
    },
  },
  PERMISSION_CHANGED: {
    category: 'security',
    mandatory: true,
    link: () => buildInternalDeepLink('security'),
    en: {
      title: 'Permissions changed',
      body: 'Access for {targetName} was changed by {actorName}: {changeSummary}',
    },
    'zh-CN': {
      title: '权限已变更',
      body: '{targetName} 的权限已由 {actorName} 变更：{changeSummary}',
    },
  },
  SECURITY_2FA_RESET: {
    category: 'security',
    mandatory: true,
    link: () => buildInternalDeepLink('security'),
    en: {
      title: 'Two-factor authentication reset',
      body: 'Two-factor authentication for {targetName} was reset by {actorName}. Old sessions are revoked and re-enrolment is required.',
    },
    'zh-CN': {
      title: '双重验证已重置',
      body: '{targetName} 的双重验证已由 {actorName} 重置，旧会话已撤销，需重新绑定。',
    },
  },
  SECURITY_ACCOUNT_LOCKED: {
    category: 'security',
    mandatory: true,
    link: () => buildInternalDeepLink('security'),
    en: {
      title: 'Account locked',
      body: 'Account {targetName} was locked after repeated failed sign-in attempts. Review before unlocking.',
    },
    'zh-CN': {
      title: '账户已锁定',
      body: '账户 {targetName} 因多次登录失败被锁定，解锁前请核查。',
    },
  },
  SECURITY_RECOVERY_USED: {
    category: 'security',
    mandatory: true,
    link: () => buildInternalDeepLink('security'),
    en: {
      title: 'Recovery code used',
      body: 'A recovery code was used for {targetName}. Verify the sign-in and reset 2FA if it was not expected.',
    },
    'zh-CN': {
      title: '恢复码已使用',
      body: '{targetName} 使用了恢复码登录，如非本人操作请立即重置 2FA。',
    },
  },

  // ---- System / operations -------------------------------------------------
  SYSTEM_ALERT_RAISED: {
    category: 'system',
    mandatory: true,
    link: () => buildInternalDeepLink('system'),
    en: {
      title: 'System alert: {alertTitle}',
      body: '{alertSummary}',
    },
    'zh-CN': {
      title: '系统告警：{alertTitle}',
      body: '{alertSummary}',
    },
  },
  SYSTEM_ALERT_RESOLVED: {
    category: 'system',
    mandatory: true,
    link: () => buildInternalDeepLink('system'),
    en: {
      title: 'System alert resolved: {alertTitle}',
      body: '{alertSummary}',
    },
    'zh-CN': {
      title: '系统告警已恢复：{alertTitle}',
      body: '{alertSummary}',
    },
  },
  BACKUP_FAILED: {
    category: 'system',
    mandatory: true,
    link: () => buildInternalDeepLink('system'),
    en: {
      title: 'Backup failed',
      body: 'Scheduled backup {backupLabel} failed. Check the backup worker and off-site destination; do not treat recent data as protected.',
    },
    'zh-CN': {
      title: '备份失败',
      body: '计划备份 {backupLabel} 失败，请检查备份任务与异地存储，切勿视为已受保护。',
    },
  },
  CHANNEL_CONFIG_PROBLEM: {
    category: 'system',
    mandatory: true,
    link: () => buildInternalDeepLink('system'),
    en: {
      title: 'Notification channel configuration issue',
      body: '{channelName} is not configured correctly: {problem}. In-app messages are still delivered; no group message was sent.',
    },
    'zh-CN': {
      title: '通知通道配置异常',
      body: '{channelName} 配置异常：{problem}。站内消息不受影响，群消息已跳过（未发送）。',
    },
  },

  // ---- Finance operations (fees, offline purchases, anomalies/risk) --------
  FEE_APPROVAL_REQUESTED: {
    category: 'approval',
    mandatory: true,
    link: data => orderLink('FEE_APPROVAL_REQUESTED', data, 'approvals'),
    en: {
      title: 'Fee approval awaiting decision',
      body: 'A fee of {amountUsd} for order {orderNo} is awaiting approval.',
    },
    'zh-CN': {
      title: '手续费待审批',
      body: '订单 {orderNo} 的手续费 {amountUsd} 等待审批。',
    },
  },
  FEE_APPROVED: {
    category: 'finance',
    mandatory: false,
    link: data => orderLink('FEE_APPROVED', data, 'finance'),
    en: {
      title: 'Fee approved',
      body: 'The fee of {amountUsd} for order {orderNo} was approved. It takes effect only after reconciliation applies it.',
    },
    'zh-CN': {
      title: '手续费已批准',
      body: '订单 {orderNo} 的手续费 {amountUsd} 已批准，需在核销应用后生效。',
    },
  },
  FEE_REJECTED: {
    category: 'finance',
    mandatory: false,
    link: data => orderLink('FEE_REJECTED', data, 'finance'),
    en: {
      title: 'Fee rejected',
      body: 'The fee request of {amountUsd} for order {orderNo} was rejected.',
    },
    'zh-CN': {
      title: '手续费已拒绝',
      body: '订单 {orderNo} 的手续费申请 {amountUsd} 已被拒绝。',
    },
  },
  FEE_CANCELLED: {
    category: 'finance',
    mandatory: false,
    link: data => orderLink('FEE_CANCELLED', data, 'finance'),
    en: {
      title: 'Fee approval cancelled',
      body: 'The unapplied fee approval of {amountUsd} for order {orderNo} was cancelled.',
    },
    'zh-CN': {
      title: '手续费审批已取消',
      body: '订单 {orderNo} 未应用的手续费审批 {amountUsd} 已取消。',
    },
  },
  OFFLINE_PURCHASE_REQUESTED: {
    category: 'approval',
    mandatory: true,
    link: () => buildInternalDeepLink('approvals'),
    en: {
      title: 'Offline purchase awaiting approval',
      body: 'An offline purchase of {amountUsd} for customer {customerName} is awaiting approval.',
    },
    'zh-CN': {
      title: '线下采购待审批',
      body: '客户 {customerName} 的线下采购 {amountUsd} 等待审批。',
    },
  },
  OFFLINE_PURCHASE_APPROVED: {
    category: 'finance',
    mandatory: false,
    link: () => buildInternalDeepLink('finance'),
    en: {
      title: 'Offline purchase approved',
      body: 'The offline purchase of {amountUsd} for customer {customerName} was approved and counted in performance.',
    },
    'zh-CN': {
      title: '线下采购已批准',
      body: '客户 {customerName} 的线下采购 {amountUsd} 已批准并计入业绩。',
    },
  },
  OFFLINE_PURCHASE_REJECTED: {
    category: 'finance',
    mandatory: false,
    link: () => buildInternalDeepLink('finance'),
    en: {
      title: 'Offline purchase rejected',
      body: 'The offline purchase request of {amountUsd} for customer {customerName} was rejected.',
    },
    'zh-CN': {
      title: '线下采购已拒绝',
      body: '客户 {customerName} 的线下采购申请 {amountUsd} 已被拒绝。',
    },
  },
  FINANCE_ANOMALY_OPENED: {
    category: 'finance',
    mandatory: true,
    link: data => orderLink('FINANCE_ANOMALY_OPENED', data, 'finance'),
    en: {
      title: 'Finance anomaly opened',
      body: 'A finance anomaly was opened for order {orderNo}. Outstanding dispatch is blocked pending review.',
    },
    'zh-CN': {
      title: '财务异常已开启',
      body: '订单 {orderNo} 已开启财务异常，未出库部分暂停发货，等待复核。',
    },
  },
  FINANCE_ANOMALY_RESOLVED: {
    category: 'finance',
    mandatory: true,
    link: data => orderLink('FINANCE_ANOMALY_RESOLVED', data, 'finance'),
    en: {
      title: 'Finance anomaly resolved',
      body: 'The finance anomaly for order {orderNo} was resolved.',
    },
    'zh-CN': {
      title: '财务异常已解决',
      body: '订单 {orderNo} 的财务异常已解决。',
    },
  },
  FINANCE_RISK_FROZEN: {
    category: 'finance',
    mandatory: false,
    link: data => orderLink('FINANCE_RISK_FROZEN', data, 'finance'),
    en: {
      title: 'Order risk frozen',
      body: 'Order {orderNo} is frozen for risk review; outstanding dispatch is blocked.',
    },
    'zh-CN': {
      title: '订单风险已冻结',
      body: '订单 {orderNo} 已因风险复核冻结，未出库部分暂停发货。',
    },
  },
  FINANCE_RISK_RELEASED: {
    category: 'finance',
    mandatory: false,
    link: data => orderLink('FINANCE_RISK_RELEASED', data, 'finance'),
    en: {
      title: 'Order risk released',
      body: 'The risk freeze on order {orderNo} was released.',
    },
    'zh-CN': {
      title: '订单风险已解除',
      body: '订单 {orderNo} 的风险冻结已解除。',
    },
  },
  // ---- P28 after-sales lifecycle notifications -----------------------------
  AFTER_SALES_REGISTERED: {
    category: 'order',
    mandatory: false,
    link: data => orderLink('AFTER_SALES_REGISTERED', data, 'after-sales'),
    en: {
      title: 'After-sales case registered',
      body: 'An after-sales case was registered for order {orderNo} by {reportedByLabel}: {summary}',
    },
    'zh-CN': {
      title: '售后已登记',
      body: '订单 {orderNo} 已由 {reportedByLabel} 登记售后：{summary}',
    },
  },
  AFTER_SALES_LIABILITY_CONFIRMED: {
    category: 'order',
    mandatory: false,
    link: data => orderLink('AFTER_SALES_LIABILITY_CONFIRMED', data, 'after-sales'),
    en: {
      title: 'After-sales liability recorded',
      body: 'Liability for the after-sales case on order {orderNo} was recorded as {liabilityOwnerType}.',
    },
    'zh-CN': {
      title: '售后责任已记录',
      body: '订单 {orderNo} 的售后责任已记录为 {liabilityOwnerType}。',
    },
  },
  AFTER_SALES_STATUS_CHANGED: {
    category: 'order',
    mandatory: false,
    link: data => orderLink('AFTER_SALES_STATUS_CHANGED', data, 'after-sales'),
    en: {
      title: 'After-sales case updated',
      body: 'The after-sales case for order {orderNo} moved from {fromStatus} to {toStatus}.',
    },
    'zh-CN': {
      title: '售后状态已更新',
      body: '订单 {orderNo} 的售后状态已由 {fromStatus} 变更为 {toStatus}。',
    },
  },
  AFTER_SALES_COMPLETED: {
    category: 'order',
    mandatory: false,
    link: data => orderLink('AFTER_SALES_COMPLETED', data, 'after-sales'),
    en: {
      title: 'After-sales case completed',
      body: 'The after-sales case for order {orderNo} was completed: {summary}',
    },
    'zh-CN': {
      title: '售后已完成',
      body: '订单 {orderNo} 的售后已完成：{summary}',
    },
  },
  AFTER_SALES_OVERDUE: {
    category: 'order',
    mandatory: false,
    link: data => orderLink('AFTER_SALES_OVERDUE', data, 'after-sales'),
    en: {
      title: 'After-sales case overdue',
      body: 'The after-sales case for order {orderNo} has been pending for {ageDays} day(s): {summary}',
    },
    'zh-CN': {
      title: '售后超期未结',
      body: '订单 {orderNo} 的售后已待处理 {ageDays} 天：{summary}',
    },
  },
  // ---- P31 customer follow-up reminders -----------------------------------
  CUSTOMER_FOLLOWUP_DUE: {
    category: 'system',
    mandatory: false,
    link: () => buildInternalDeepLink('followups'),
    en: {
      title: 'Customer follow-up due',
      body: 'The scheduled follow-up for customer {customerName} is due. Open Follow-ups to record the outcome.',
    },
    'zh-CN': {
      title: '客户跟进到期',
      body: '客户 {customerName} 的计划跟进已到期，请前往跟进列表记录结果。',
    },
  },
} as const satisfies Record<string, InternalTemplateDefinition>;

export type InternalNotificationEvent = keyof typeof INTERNAL_TEMPLATES;

export const INTERNAL_NOTIFICATION_EVENTS = Object.keys(
  INTERNAL_TEMPLATES
) as InternalNotificationEvent[];

export function isInternalNotificationEvent(value: unknown): value is InternalNotificationEvent {
  return (
    typeof value === 'string' && Object.prototype.hasOwnProperty.call(INTERNAL_TEMPLATES, value)
  );
}

function internalTemplate(event: InternalNotificationEvent): InternalTemplateDefinition {
  return (INTERNAL_TEMPLATES as Record<string, InternalTemplateDefinition>)[event];
}

export function getInternalNotificationCategory(event: InternalNotificationEvent): NotificationCategory {
  return internalTemplate(event).category;
}

/**
 * Events that subscription switches can never mute (explicit whitelist):
 * settlement/refund/reversal money facts, logical delete/archive, permission
 * and floor-price changes, inventory corrections/losses, security alerts,
 * system/backup/channel alerts, approval requests and confirmed-reservation
 * exceptions. Everything else follows the category-level preference.
 */
export const MANDATORY_NOTIFICATION_EVENTS: readonly InternalNotificationEvent[] =
  INTERNAL_NOTIFICATION_EVENTS.filter(event => internalTemplate(event).mandatory);

export const INTERNAL_EVENTS_BY_CATEGORY: Readonly<
  Record<NotificationCategory, readonly InternalNotificationEvent[]>
> = Object.freeze(
  Object.fromEntries(
    NOTIFICATION_CATEGORIES.map(category => [
      category,
      INTERNAL_NOTIFICATION_EVENTS.filter(event => internalTemplate(event).category === category),
    ])
  ) as Record<NotificationCategory, InternalNotificationEvent[]>
);

export function isMandatoryNotification(event: InternalNotificationEvent): boolean {
  return internalTemplate(event).mandatory;
}

/**
 * Whether an in-app notification should be delivered under the user's
 * category switches. Mandatory events always deliver; other events deliver
 * unless their category is explicitly set to `false`.
 */
export function isNotificationDeliverable(
  event: InternalNotificationEvent,
  preferences?: Partial<Record<NotificationCategory, boolean>> | null
): boolean {
  if (isMandatoryNotification(event)) return true;
  if (!preferences) return true;
  return preferences[internalTemplate(event).category] !== false;
}

// ---------------------------------------------------------------------------
// Internal template rendering
// ---------------------------------------------------------------------------

const PLACEHOLDER_REGEX = /\{([a-zA-Z][a-zA-Z0-9]*)\}/g;

const FIELD_LIMITS: Record<string, number> = {
  amountUsd: 40,
  oldPriceUsd: 40,
  newPriceUsd: 40,
  expiresAt: 80,
  promisedShipDate: 80,
  reason: 600,
  changeSummary: 600,
  alertSummary: 900,
  problem: 600,
  skuSummary: 400,
  alertTitle: 120,
  backupLabel: 120,
  channelName: 120,
  targetName: 120,
  actorName: 120,
  customerName: 120,
  skuCode: 64,
  // P28 after-sales fields. Long free-text summary is capped like `reason`.
  summary: 600,
  reportedByLabel: 120,
  liabilityOwnerType: 80,
  fromStatus: 80,
  toStatus: 80,
  ageDays: 20,
};

const FIELD_PATTERNS: Record<string, RegExp> = {
  orderNo: /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/,
  planVersion: /^\d{1,6}$/,
  hours: /^\d{1,4}(?:\.\d{1,2})?$/,
  skuCode: /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/,
};

function normalizePlaceholderValue(
  event: string,
  field: string,
  raw: unknown
): string {
  if (raw === undefined || raw === null) {
    throw new NotificationTemplateError('MISSING_DATA', `Missing required field "${field}" for ${event}.`, {
      event,
      field,
    });
  }
  let text: string;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) {
      throw new NotificationTemplateError('INVALID_DATA', `Field "${field}" for ${event} must be finite.`, {
        event,
        field,
      });
    }
    text = String(raw);
  } else if (typeof raw === 'string') {
    text = raw;
  } else {
    throw new NotificationTemplateError('INVALID_DATA', `Field "${field}" for ${event} must be text or a number.`, {
      event,
      field,
    });
  }
  if (text.trim().length === 0) {
    throw new NotificationTemplateError('MISSING_DATA', `Missing required field "${field}" for ${event}.`, {
      event,
      field,
    });
  }
  // Redact secret patterns before anything is stored in a notification.
  text = redactSensitiveText(text).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  const pattern = FIELD_PATTERNS[field];
  if (pattern && !pattern.test(text)) {
    throw new NotificationTemplateError('INVALID_DATA', `Field "${field}" for ${event} has an invalid format.`, {
      event,
      field,
    });
  }
  const limit = FIELD_LIMITS[field] ?? 200;
  if (text.length > limit) text = `${text.slice(0, Math.max(0, limit - 1))}…`;
  return text;
}

function renderTemplateString(
  event: string,
  field: 'title' | 'body',
  template: string,
  data: InternalNotificationData | undefined
): string {
  const bag = (data ?? {}) as Record<string, unknown>;
  const rendered = template.replace(PLACEHOLDER_REGEX, (_match, name: string) =>
    normalizePlaceholderValue(event, name, bag[name])
  );
  const safe = redactSensitiveText(rendered).trim();
  const limit = field === 'title' ? MAX_TITLE_LENGTH : MAX_BODY_LENGTH;
  const capped = safe.length > limit ? `${safe.slice(0, limit - 1)}…` : safe;
  if (capped.length === 0) {
    throw new NotificationTemplateError('INVALID_DATA', `Rendered ${field} is empty for ${event}.`, {
      event,
      field,
    });
  }
  return capped;
}

export interface RenderInternalNotificationInput {
  event: InternalNotificationEvent | string;
  locale?: InternalNotificationLocale;
  data?: InternalNotificationData;
}

export interface RenderedInternalNotification {
  eventType: InternalNotificationEvent;
  category: NotificationCategory;
  mandatory: boolean;
  title: string;
  body: string;
  deepLink: string;
  locale: InternalNotificationLocale;
  /** Template key aligned with `notification_templates.template_key`. */
  templateKey: string;
  templateVersion: number;
}

/**
 * Template keys match `notification_templates.template_key`
 * (`^[a-z][a-z0-9_.]{1,79}$`): lowercase channel prefix + `.<event-lowercase>`.
 */
export function internalTemplateKey(event: InternalNotificationEvent): string {
  return `in_app.${event.toLowerCase()}`;
}

/**
 * Render an internal in-app notification. `title`/`body` respect the DB
 * limits (200/2000); the deep link is a validated same-origin relative path.
 * The default locale is `en` (the internal UI default); both `en` and `zh-CN`
 * templates are provided.
 */
export function renderInternalNotification(
  input: RenderInternalNotificationInput
): RenderedInternalNotification {
  const event = input?.event;
  if (typeof event !== 'string' || !isInternalNotificationEvent(event)) {
    throw new NotificationTemplateError('UNSUPPORTED_EVENT', 'Unsupported internal notification event.');
  }
  const locale = input.locale ?? 'en';
  if (!isInternalNotificationLocale(locale)) {
    throw new NotificationTemplateError('UNSUPPORTED_LOCALE', 'Unsupported internal notification locale.', {
      event,
    });
  }
  const template = internalTemplate(event);
  const localized = template[locale];
  const data = input.data;

  const title = renderTemplateString(event, 'title', localized.title, data);
  const body = renderTemplateString(event, 'body', localized.body, data);

  let deepLink: string;
  try {
    deepLink = template.link(data ?? {});
  } catch (error) {
    if (error instanceof NotificationTemplateError && error.event === undefined) {
      throw new NotificationTemplateError(error.code, error.message, { event, field: error.field });
    }
    throw error;
  }
  if (!isSafeInternalDeepLink(deepLink)) {
    throw new NotificationTemplateError('INVALID_LINK', `Deep link for ${event} failed safety validation.`, {
      event,
    });
  }

  return {
    eventType: event,
    category: template.category,
    mandatory: template.mandatory,
    title,
    body,
    deepLink,
    locale,
    templateKey: internalTemplateKey(event),
    templateVersion: INTERNAL_TEMPLATE_VERSION,
  };
}

// ---------------------------------------------------------------------------
// WeCom group-robot minimal summaries
// ---------------------------------------------------------------------------

export const WECOM_GROUP_EVENTS = [
  'ORDER_PENDING_CONFIRMATION',
  'CUSTOMER_CONFIRMED',
  'ORDER_PENDING_PAYMENT',
  'RESERVATION_EXPIRING',
  'ORDER_PENDING_SHIPMENT',
] as const;
export type WeComGroupEvent = (typeof WECOM_GROUP_EVENTS)[number];

/**
 * Fixed, data-free task sentences. Nothing from the order/customer/finance
 * records is interpolated, so no customer name, order number, amount, SKU or
 * contact can leak into a public group even if a caller passes extra data.
 */
export const WECOM_GROUP_SUMMARY_TEXT: Readonly<Record<WeComGroupEvent, string>> = Object.freeze({
  ORDER_PENDING_CONFIRMATION: '你有新的待确认订单，请进入系统处理。',
  CUSTOMER_CONFIRMED: '客户已确认订单，请进入系统跟进后续处理。',
  ORDER_PENDING_PAYMENT: '你有待收款项的订单，请进入系统跟进。',
  RESERVATION_EXPIRING: '有订单预留即将到期，请进入系统处理。',
  ORDER_PENDING_SHIPMENT: '你有待发货订单，请进入系统处理。',
});

export interface WeComGroupTextMessage {
  msgtype: 'text';
  text: {
    content: string;
    mentioned_list: string[];
  };
}

export type WeComGroupBlockedReason =
  | 'MISSING_WECOM_MAPPING'
  | 'INVALID_WECOM_USER_ID'
  | 'UNSUPPORTED_EVENT';

export type WeComGroupSummaryResult =
  | {
      kind: 'ready';
      event: WeComGroupEvent;
      /** WeCom robot payload; only `mentioned_list` carries the @ (never @all). */
      message: WeComGroupTextMessage;
      content: string;
      /** Absolute login link to the authorised task list (workspace tab). */
      link: string;
      templateKey: string;
      templateVersion: number;
    }
  | {
      kind: 'blocked';
      event: string;
      reason: WeComGroupBlockedReason;
    };

export interface BuildWeComGroupSummaryInput {
  event: WeComGroupEvent | string;
  /** WeCom UserID mapped to the current responsible salesperson. */
  wecomUserId?: string | null;
  /** Public HTTPS base URL of the application, e.g. `https://direct.example.com`. */
  appBaseUrl: string;
}

export function isWeComGroupEvent(value: unknown): value is WeComGroupEvent {
  return typeof value === 'string' && (WECOM_GROUP_EVENTS as readonly string[]).includes(value);
}

const WECOM_USERID_REGEX = /^[A-Za-z0-9_][A-Za-z0-9_.@-]{0,63}$/;

function validateWeComUserId(
  raw: string | null | undefined
): { ok: true; userId: string } | { ok: false; reason: 'MISSING_WECOM_MAPPING' | 'INVALID_WECOM_USER_ID' } {
  if (raw === null || raw === undefined) return { ok: false, reason: 'MISSING_WECOM_MAPPING' };
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    return { ok: false, reason: 'MISSING_WECOM_MAPPING' };
  }
  const userId = raw.trim();
  if (
    userId.startsWith('@') ||
    userId.toLowerCase() === 'all' ||
    !WECOM_USERID_REGEX.test(userId)
  ) {
    return { ok: false, reason: 'INVALID_WECOM_USER_ID' };
  }
  return { ok: true, userId };
}

export function groupTemplateKey(event: WeComGroupEvent): string {
  return `wecom_group.${event.toLowerCase()}`;
}

/**
 * Build the minimal WeCom group message for the current salesperson.
 *
 * Security properties (R09-S01 / AT39):
 *  - content is a fixed static sentence plus `https://<app>/?tab=workspace`;
 *    no order/customer/amount/SKU/free-text data is accepted or interpolated;
 *  - the mention is exactly `mentioned_list: [currentWeComUserId]`; `@all`,
 *    mobile lists and multi-recipient mentions are impossible;
 *  - a missing/invalid mapping or an unsupported event returns `blocked` so
 *    the caller keeps the in-app notification and raises an admin config
 *    alert instead of broadcasting to the group;
 *  - invalid app base URL (http, userinfo, query) throws a safe config error.
 */
export function buildWeComGroupSummary(input: BuildWeComGroupSummaryInput): WeComGroupSummaryResult {
  const base = normalizeAppBaseUrl(input?.appBaseUrl);
  const event = input?.event;
  if (typeof event !== 'string' || !isWeComGroupEvent(event)) {
    return { kind: 'blocked', event: String(event ?? ''), reason: 'UNSUPPORTED_EVENT' };
  }
  const recipient = validateWeComUserId(input?.wecomUserId);
  if (!recipient.ok) {
    return { kind: 'blocked', event, reason: recipient.reason };
  }

  const relativeLink = '/?tab=workspace';
  if (!isSafeInternalDeepLink(relativeLink)) {
    throw new NotificationTemplateError('INVALID_LINK', 'Group task link failed safety validation.');
  }
  const link = `${base}${relativeLink}`;
  const content = `${WECOM_GROUP_SUMMARY_TEXT[event]} ${link}`;
  return {
    kind: 'ready',
    event,
    content,
    link,
    message: {
      msgtype: 'text',
      text: {
        content,
        mentioned_list: [recipient.userId],
      },
    },
    templateKey: groupTemplateKey(event),
    templateVersion: GROUP_TEMPLATE_VERSION,
  };
}

// ---------------------------------------------------------------------------
// Customer key-node messages (en / zh-CN / es / fr; in-app + email)
// ---------------------------------------------------------------------------

export const CUSTOMER_NOTIFICATION_EVENTS = [
  'ORDER_SUBMITTED',
  'PLAN_READY',
  'ORDER_CONFIRMED',
  'ORDER_SETTLED',
  'ORDER_SHIPPED',
  'ORDER_SIGNED',
  'ORDER_CANCELLED',
] as const;
export type CustomerNotificationEvent = (typeof CUSTOMER_NOTIFICATION_EVENTS)[number];

export function isCustomerNotificationEvent(value: unknown): value is CustomerNotificationEvent {
  return (
    typeof value === 'string' &&
    (CUSTOMER_NOTIFICATION_EVENTS as readonly string[]).includes(value)
  );
}

/**
 * Customer-safe data only: order number/id, optional plan version, reservation
 * expiry text, carrier/tracking number and greeting name. Internal fields
 * (reason, costs, floors, internal notes, SKU details, approval data) are not
 * part of this type and therefore cannot leak into customer messages.
 */
export interface CustomerNotificationData {
  orderId: string;
  orderNo: string;
  customerName?: string;
  planVersion?: string | number;
  /** Preformatted in the customer's locale/time zone. */
  expiresAt?: string;
  carrier?: string;
  trackingNo?: string;
}

interface CustomerEventCopy {
  subject: string;
  title: string;
  paragraphs: string[];
}

interface CustomerLocaleCopy {
  htmlLang: string;
  greeting: (name?: string) => string;
  linkLabel: string;
  closing: string;
  signature: string;
  shipping: (carrier?: string, trackingNo?: string) => string[];
  events: Record<
    CustomerNotificationEvent,
    (d: {
      orderNo: string;
      planVersion?: string;
      expiresAt?: string;
      carrier?: string;
      trackingNo?: string;
    }) => CustomerEventCopy
  >;
}

const SHIPPING_COPY: Record<
  CustomerLocale,
  (carrier?: string, trackingNo?: string) => string[]
> = {
  en: (carrier, trackingNo) => {
    const lines: string[] = [];
    if (carrier) lines.push(`Carrier: ${carrier}.`);
    if (trackingNo) lines.push(`Tracking number: ${trackingNo}.`);
    return lines;
  },
  'zh-CN': (carrier, trackingNo) => {
    const lines: string[] = [];
    if (carrier) lines.push(`承运商：${carrier}。`);
    if (trackingNo) lines.push(`运单号：${trackingNo}。`);
    return lines;
  },
  es: (carrier, trackingNo) => {
    const lines: string[] = [];
    if (carrier) lines.push(`Transportista: ${carrier}.`);
    if (trackingNo) lines.push(`Número de seguimiento: ${trackingNo}.`);
    return lines;
  },
  fr: (carrier, trackingNo) => {
    const lines: string[] = [];
    if (carrier) lines.push(`Transporteur : ${carrier}.`);
    if (trackingNo) lines.push(`Numéro de suivi : ${trackingNo}.`);
    return lines;
  },
};

const CUSTOMER_COPY: Record<CustomerLocale, CustomerLocaleCopy> = {
  en: {
    htmlLang: 'en',
    greeting: name => (name ? `Hello ${name},` : 'Hello,'),
    linkLabel: 'View order',
    closing: 'Thank you for choosing AOKING Direct.',
    signature: 'AOKING Direct',
    shipping: SHIPPING_COPY.en,
    events: {
      ORDER_SUBMITTED: d => ({
        subject: `Order ${d.orderNo} received`,
        title: 'Order received',
        paragraphs: [
          `We have received order ${d.orderNo}.`,
          'Your sales representative will review it and send you a confirmation plan.',
        ],
      }),
      PLAN_READY: d => ({
        subject: `Order ${d.orderNo}: your plan is ready`,
        title: 'Plan ready for review',
        paragraphs: [
          `A sales plan${d.planVersion ? ` (v${d.planVersion})` : ''} for order ${d.orderNo} is ready for your review.`,
          'Sign in to accept or decline the plan.',
        ],
      }),
      ORDER_CONFIRMED: d => ({
        subject: `Order ${d.orderNo} confirmed`,
        title: 'Order confirmed',
        paragraphs: [
          `Your order ${d.orderNo} has been confirmed.`,
          d.expiresAt
            ? `Stock is reserved for your order until ${d.expiresAt}.`
            : 'Stock has been reserved for your order.',
        ],
      }),
      ORDER_SETTLED: d => ({
        subject: `Order ${d.orderNo}: payment confirmed`,
        title: 'Payment confirmed',
        paragraphs: [
          `We have confirmed your payment for order ${d.orderNo}.`,
          'Your order is now being prepared for shipment.',
        ],
      }),
      ORDER_SHIPPED: d => ({
        subject: `Order ${d.orderNo} shipped`,
        title: 'Order shipped',
        paragraphs: [
          `Your order ${d.orderNo} has been shipped.`,
          ...SHIPPING_COPY.en(d.carrier, d.trackingNo),
        ],
      }),
      ORDER_SIGNED: d => ({
        subject: `Order ${d.orderNo} delivered`,
        title: 'Order delivered',
        paragraphs: [
          `Your order ${d.orderNo} has been delivered and signed for.`,
          'Thank you for your business.',
        ],
      }),
      ORDER_CANCELLED: d => ({
        subject: `Order ${d.orderNo} cancelled`,
        title: 'Order cancelled',
        paragraphs: [
          `Your order ${d.orderNo} has been cancelled.`,
          'If you have any questions, please contact your sales representative.',
        ],
      }),
    },
  },
  'zh-CN': {
    htmlLang: 'zh-CN',
    greeting: name => (name ? `您好，${name}：` : '您好：'),
    linkLabel: '查看订单',
    closing: '感谢您选择 AOKING Direct。',
    signature: 'AOKING Direct',
    shipping: SHIPPING_COPY['zh-CN'],
    events: {
      ORDER_SUBMITTED: d => ({
        subject: `订单 ${d.orderNo} 已提交`,
        title: '订单已提交',
        paragraphs: [
          `我们已收到订单 ${d.orderNo}。`,
          '业务员将尽快审核并向您发送确认方案。',
        ],
      }),
      PLAN_READY: d => ({
        subject: `订单 ${d.orderNo} 的方案待查看`,
        title: '方案待查看',
        paragraphs: [
          `订单 ${d.orderNo} 的销售方案${d.planVersion ? `（v${d.planVersion}）` : ''}已就绪，请查阅。`,
          '请登录后接受或拒绝该方案。',
        ],
      }),
      ORDER_CONFIRMED: d => ({
        subject: `订单 ${d.orderNo} 已确认`,
        title: '订单已确认',
        paragraphs: [
          `您的订单 ${d.orderNo} 已确认。`,
          d.expiresAt ? `库存已为您预留至 ${d.expiresAt}。` : '库存已为您预留。',
        ],
      }),
      ORDER_SETTLED: d => ({
        subject: `订单 ${d.orderNo} 付款已确认`,
        title: '付款已确认',
        paragraphs: [
          `我们已确认订单 ${d.orderNo} 的付款。`,
          '您的订单正在备货，即将安排发货。',
        ],
      }),
      ORDER_SHIPPED: d => ({
        subject: `订单 ${d.orderNo} 已发货`,
        title: '订单已发货',
        paragraphs: [
          `您的订单 ${d.orderNo} 已发货。`,
          ...SHIPPING_COPY['zh-CN'](d.carrier, d.trackingNo),
        ],
      }),
      ORDER_SIGNED: d => ({
        subject: `订单 ${d.orderNo} 已签收`,
        title: '订单已签收',
        paragraphs: [`您的订单 ${d.orderNo} 已送达并签收。`, '感谢您的惠顾。'],
      }),
      ORDER_CANCELLED: d => ({
        subject: `订单 ${d.orderNo} 已取消`,
        title: '订单已取消',
        paragraphs: [`您的订单 ${d.orderNo} 已取消。`, '如有疑问，请联系您的业务员。'],
      }),
    },
  },
  es: {
    htmlLang: 'es',
    greeting: name => (name ? `Hola, ${name}:` : 'Hola:'),
    linkLabel: 'Ver pedido',
    closing: 'Gracias por elegir AOKING Direct.',
    signature: 'AOKING Direct',
    shipping: SHIPPING_COPY.es,
    events: {
      ORDER_SUBMITTED: d => ({
        subject: `Pedido ${d.orderNo} recibido`,
        title: 'Pedido recibido',
        paragraphs: [
          `Hemos recibido el pedido ${d.orderNo}.`,
          'Su representante de ventas lo revisará y le enviará un plan de confirmación.',
        ],
      }),
      PLAN_READY: d => ({
        subject: `Pedido ${d.orderNo}: plan listo para revisar`,
        title: 'Plan listo para revisar',
        paragraphs: [
          `El plan de ventas${d.planVersion ? ` (v${d.planVersion})` : ''} del pedido ${d.orderNo} está listo para su revisión.`,
          'Inicie sesión para aceptar o rechazar el plan.',
        ],
      }),
      ORDER_CONFIRMED: d => ({
        subject: `Pedido ${d.orderNo} confirmado`,
        title: 'Pedido confirmado',
        paragraphs: [
          `Su pedido ${d.orderNo} ha sido confirmado.`,
          d.expiresAt
            ? `El stock está reservado para su pedido hasta ${d.expiresAt}.`
            : 'El stock está reservado para su pedido.',
        ],
      }),
      ORDER_SETTLED: d => ({
        subject: `Pedido ${d.orderNo}: pago confirmado`,
        title: 'Pago confirmado',
        paragraphs: [
          `Hemos confirmado el pago del pedido ${d.orderNo}.`,
          'Su pedido se está preparando para el envío.',
        ],
      }),
      ORDER_SHIPPED: d => ({
        subject: `Pedido ${d.orderNo} enviado`,
        title: 'Pedido enviado',
        paragraphs: [
          `Su pedido ${d.orderNo} ha sido enviado.`,
          ...SHIPPING_COPY.es(d.carrier, d.trackingNo),
        ],
      }),
      ORDER_SIGNED: d => ({
        subject: `Pedido ${d.orderNo} entregado`,
        title: 'Pedido entregado',
        paragraphs: [
          `Su pedido ${d.orderNo} ha sido entregado y firmado.`,
          'Gracias por su compra.',
        ],
      }),
      ORDER_CANCELLED: d => ({
        subject: `Pedido ${d.orderNo} cancelado`,
        title: 'Pedido cancelado',
        paragraphs: [
          `Su pedido ${d.orderNo} ha sido cancelado.`,
          'Si tiene alguna pregunta, póngase en contacto con su representante de ventas.',
        ],
      }),
    },
  },
  fr: {
    htmlLang: 'fr',
    greeting: name => (name ? `Bonjour ${name},` : 'Bonjour,'),
    linkLabel: 'Voir la commande',
    closing: 'Merci d’avoir choisi AOKING Direct.',
    signature: 'AOKING Direct',
    shipping: SHIPPING_COPY.fr,
    events: {
      ORDER_SUBMITTED: d => ({
        subject: `Commande ${d.orderNo} reçue`,
        title: 'Commande reçue',
        paragraphs: [
          `Nous avons bien reçu la commande ${d.orderNo}.`,
          'Votre représentant commercial va l’examiner et vous envoyer un plan de confirmation.',
        ],
      }),
      PLAN_READY: d => ({
        subject: `Commande ${d.orderNo} : plan prêt à consulter`,
        title: 'Plan prêt à consulter',
        paragraphs: [
          `Le plan commercial${d.planVersion ? ` (v${d.planVersion})` : ''} de la commande ${d.orderNo} est prêt pour votre examen.`,
          'Connectez-vous pour accepter ou refuser le plan.',
        ],
      }),
      ORDER_CONFIRMED: d => ({
        subject: `Commande ${d.orderNo} confirmée`,
        title: 'Commande confirmée',
        paragraphs: [
          `Votre commande ${d.orderNo} a été confirmée.`,
          d.expiresAt
            ? `Le stock est réservé pour votre commande jusqu’au ${d.expiresAt}.`
            : 'Le stock est réservé pour votre commande.',
        ],
      }),
      ORDER_SETTLED: d => ({
        subject: `Commande ${d.orderNo} : paiement confirmé`,
        title: 'Paiement confirmé',
        paragraphs: [
          `Nous avons confirmé le paiement de la commande ${d.orderNo}.`,
          'Votre commande est en cours de préparation pour l’expédition.',
        ],
      }),
      ORDER_SHIPPED: d => ({
        subject: `Commande ${d.orderNo} expédiée`,
        title: 'Commande expédiée',
        paragraphs: [
          `Votre commande ${d.orderNo} a été expédiée.`,
          ...SHIPPING_COPY.fr(d.carrier, d.trackingNo),
        ],
      }),
      ORDER_SIGNED: d => ({
        subject: `Commande ${d.orderNo} livrée`,
        title: 'Commande livrée',
        paragraphs: [
          `Votre commande ${d.orderNo} a été livrée et signée.`,
          'Merci pour votre confiance.',
        ],
      }),
      ORDER_CANCELLED: d => ({
        subject: `Commande ${d.orderNo} annulée`,
        title: 'Commande annulée',
        paragraphs: [
          `Votre commande ${d.orderNo} a été annulée.`,
          'Pour toute question, veuillez contacter votre représentant commercial.',
        ],
      }),
    },
  },
};

const ORDER_NO_REGEX = /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/;
const CUSTOMER_ID_REGEX = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

function normalizeOptionalCustomerText(
  event: string,
  field: string,
  raw: unknown,
  limit: number
): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'string' && typeof raw !== 'number') {
    throw new NotificationTemplateError('INVALID_DATA', `Field "${field}" for ${event} must be text.`, {
      event,
      field,
    });
  }
  let text = redactSensitiveText(String(raw))
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (text.length === 0) return undefined;
  if (text.length > limit) text = `${text.slice(0, Math.max(0, limit - 1))}…`;
  return text;
}

function normalizeCustomerMessageData(
  event: CustomerNotificationEvent,
  data: CustomerNotificationData | undefined
): {
  orderId: string;
  orderNo: string;
  customerName?: string;
  planVersion?: string;
  expiresAt?: string;
  carrier?: string;
  trackingNo?: string;
} {
  if (!data || typeof data !== 'object') {
    throw new NotificationTemplateError('MISSING_DATA', `Missing notification data for ${event}.`, {
      event,
      field: 'data',
    });
  }
  const orderId = typeof data.orderId === 'string' ? data.orderId.trim() : '';
  if (orderId.length === 0) {
    throw new NotificationTemplateError('MISSING_DATA', `Missing required field "orderId" for ${event}.`, {
      event,
      field: 'orderId',
    });
  }
  if (!CUSTOMER_ID_REGEX.test(orderId) || /token/i.test(orderId)) {
    throw new NotificationTemplateError('INVALID_DATA', `Invalid "orderId" for ${event}.`, {
      event,
      field: 'orderId',
    });
  }
  const orderNo = typeof data.orderNo === 'string' ? data.orderNo.trim() : '';
  if (orderNo.length === 0) {
    throw new NotificationTemplateError('MISSING_DATA', `Missing required field "orderNo" for ${event}.`, {
      event,
      field: 'orderNo',
    });
  }
  if (!ORDER_NO_REGEX.test(orderNo)) {
    throw new NotificationTemplateError('INVALID_DATA', `Invalid "orderNo" for ${event}.`, {
      event,
      field: 'orderNo',
    });
  }

  let planVersion: string | undefined;
  if (data.planVersion !== undefined && data.planVersion !== null && data.planVersion !== '') {
    const text = String(data.planVersion).trim();
    if (!/^\d{1,6}$/.test(text)) {
      throw new NotificationTemplateError('INVALID_DATA', `Invalid "planVersion" for ${event}.`, {
        event,
        field: 'planVersion',
      });
    }
    planVersion = text;
  }

  return {
    orderId,
    orderNo,
    customerName: normalizeOptionalCustomerText(event, 'customerName', data.customerName, 80),
    planVersion,
    expiresAt: normalizeOptionalCustomerText(event, 'expiresAt', data.expiresAt, 80),
    carrier: normalizeOptionalCustomerText(event, 'carrier', data.carrier, 80),
    trackingNo: normalizeOptionalCustomerText(event, 'trackingNo', data.trackingNo, 80),
  };
}

export function customerEmailTemplateKey(event: CustomerNotificationEvent): string {
  return `customer_email.${event.toLowerCase()}`;
}

export function customerInAppTemplateKey(event: CustomerNotificationEvent): string {
  return `customer_in_app.${event.toLowerCase()}`;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export interface RenderCustomerInAppInput {
  event: CustomerNotificationEvent | string;
  locale?: string | null;
  data: CustomerNotificationData;
}

export interface RenderedCustomerInAppNotification {
  eventType: CustomerNotificationEvent;
  locale: CustomerLocale;
  title: string;
  body: string;
  deepLink: string;
  templateKey: string;
  templateVersion: number;
}

/**
 * Render a customer in-app notification in one of the four customer locales
 * (unknown/missing preference falls back to `en`). Only customer-safe data is
 * accepted; the deep link is `/?tab=orders&order=<id>`.
 */
export function renderCustomerInAppNotification(
  input: RenderCustomerInAppInput
): RenderedCustomerInAppNotification {
  const event = input?.event;
  if (typeof event !== 'string' || !isCustomerNotificationEvent(event)) {
    throw new NotificationTemplateError('UNSUPPORTED_EVENT', 'Unsupported customer notification event.');
  }
  const locale = normalizeCustomerLocale(input.locale);
  const copy = CUSTOMER_COPY[locale];
  const data = normalizeCustomerMessageData(event, input.data);
  const rendered = copy.events[event](data);
  const deepLink = buildOrderDeepLink(data.orderId);
  const title = rendered.title.length > MAX_TITLE_LENGTH
    ? `${rendered.title.slice(0, MAX_TITLE_LENGTH - 1)}…`
    : rendered.title;
  const bodyRaw = rendered.paragraphs.join('\n\n');
  const body = bodyRaw.length > MAX_BODY_LENGTH
    ? `${bodyRaw.slice(0, MAX_BODY_LENGTH - 1)}…`
    : bodyRaw;
  return {
    eventType: event,
    locale,
    title,
    body,
    deepLink,
    templateKey: customerInAppTemplateKey(event),
    templateVersion: CUSTOMER_TEMPLATE_VERSION,
  };
}

export interface RenderCustomerEmailInput {
  event: CustomerNotificationEvent | string;
  locale?: string | null;
  data: CustomerNotificationData;
  /** Public HTTPS application base URL used for the absolute order link. */
  appBaseUrl: string;
}

export interface RenderedCustomerEmail {
  eventType: CustomerNotificationEvent;
  locale: CustomerLocale;
  /** Full subject including the `[AOKING Direct]` prefix, header-injection safe. */
  subject: string;
  title: string;
  text: string;
  html: string;
  /** Relative order deep link (as stored for in-app notifications). */
  deepLink: string;
  /** Absolute https link included in the email. */
  link: string;
  templateKey: string;
  templateVersion: number;
}

/**
 * Render a customer key-node email in the customer's language. The message
 * contains only customer-safe data (order number, optional plan version /
 * reservation expiry / carrier / tracking, greeting name) and a same-origin
 * order link; no internal approval, bank, floor-price or note data exists in
 * the input type. Subject text is sanitised against CR/LF header injection and
 * all interpolated values are HTML-escaped.
 */
export function renderCustomerEmail(input: RenderCustomerEmailInput): RenderedCustomerEmail {
  const event = input?.event;
  if (typeof event !== 'string' || !isCustomerNotificationEvent(event)) {
    throw new NotificationTemplateError('UNSUPPORTED_EVENT', 'Unsupported customer notification event.');
  }
  const locale = normalizeCustomerLocale(input.locale);
  const copy = CUSTOMER_COPY[locale];
  const data = normalizeCustomerMessageData(event, input.data);
  const rendered = copy.events[event](data);
  const deepLink = buildOrderDeepLink(data.orderId);
  const link = buildAbsoluteAppLink(input.appBaseUrl, deepLink);
  const greeting = copy.greeting(data.customerName);
  const subject = `[AOKING Direct] ${rendered.subject}`
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);

  const textLines = [
    greeting,
    '',
    ...rendered.paragraphs.flatMap(paragraph => [paragraph, '']),
    `${copy.linkLabel}: ${link}`,
    '',
    copy.closing,
    copy.signature,
  ];
  const text = textLines.join('\n');

  const paragraphsHtml = rendered.paragraphs
    .map(paragraph => `<p>${escapeHtml(paragraph)}</p>`)
    .join('\n');
  const html = [
    '<!doctype html>',
    `<html lang="${copy.htmlLang}">`,
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escapeHtml(subject)}</title>`,
    '</head>',
    '<body style="font-family: Arial, Helvetica, sans-serif; color: #1f2937; line-height: 1.5;">',
    `<p>${escapeHtml(greeting)}</p>`,
    paragraphsHtml,
    `<p><a href="${escapeHtml(link)}">${escapeHtml(copy.linkLabel)}</a></p>`,
    `<p>${escapeHtml(copy.closing)}<br>${escapeHtml(copy.signature)}</p>`,
    '</body>',
    '</html>',
  ].join('\n');

  return {
    eventType: event,
    locale,
    subject,
    title: rendered.title,
    text,
    html,
    deepLink,
    link,
    templateKey: customerEmailTemplateKey(event),
    templateVersion: CUSTOMER_TEMPLATE_VERSION,
  };
}
