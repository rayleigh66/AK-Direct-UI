/**
 * V1 deep-link helpers shared by notifications, workbench to-dos and the
 * workspace router.
 *
 * Contract (Lead/backend-intel): same-origin relative paths only, carrying
 * IDs — never tokens, customer names, amounts or SKU details:
 *   /?tab=orders&order=<orderUuid>
 *   /?tab=notifications&notification=<notificationId>
 * The target page re-authorises on open; parsing here never trusts other
 * parameters and rejects external URLs.
 */

export interface V1DeepLink {
  /** Target workspace tab, e.g. `orders`, `notifications`, `approvals`, `followups`. */
  tab: string | null;
  /** Order UUID to open in the order Drawer. */
  orderId: string | null;
  /** Notification ID to open in the message centre. */
  notificationId: string | null;
  /** Any other id-only query parameters (e.g. `notification`, `customer`). */
  params: Record<string, string>;
  /** The original input string. */
  raw: string;
}

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const SAFE_TAB = /^[a-z][a-z0-9-]{0,39}$/;
const ALLOWED_KEYS = new Set(['tab', 'order', 'notification', 'customer', 'sku', 'ref']);

/** True for a same-origin relative deep link (no scheme, host, protocol-relative or token query). */
export function isSafeDeepLink(link: string | null | undefined): link is string {
  if (typeof link !== 'string') return false;
  const value = link.trim();
  if (!value || value.length > 500) return false;
  if (!value.startsWith('/') || value.startsWith('//')) return false;
  if (value.includes('\\') || value.includes('://')) return false;
  try {
    const url = new URL(value, 'https://aoking.invalid');
    if (url.origin !== 'https://aoking.invalid') return false;
    for (const key of url.searchParams.keys()) {
      if (/token|secret|password|credential|auth/i.test(key)) return false;
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Parses `location.search`, a path (`/?tab=orders&order=...`) or a full
 * same-origin URL into a `V1DeepLink`. Unsafe/external inputs return an empty
 * result so callers can fall back to the default tab.
 */
export function parseV1DeepLink(input: string | null | undefined = typeof window !== 'undefined' ? window.location.search : ''): V1DeepLink {
  const raw = (input ?? '').trim();
  const empty: V1DeepLink = { tab: null, orderId: null, notificationId: null, params: {}, raw };
  if (!raw) return empty;
  let url: URL;
  try {
    if (raw.startsWith('/')) {
      if (raw.startsWith('//') || raw.includes('://') || raw.includes('\\')) return empty;
      url = new URL(raw, 'https://aoking.invalid');
      if (url.origin !== 'https://aoking.invalid') return empty;
    } else if (raw.startsWith('?')) {
      url = new URL(`/${raw}`, 'https://aoking.invalid');
    } else {
      url = new URL(raw, 'https://aoking.invalid');
      if (url.origin !== 'https://aoking.invalid') return empty;
    }
  } catch {
    return empty;
  }
  const params: Record<string, string> = {};
  for (const [key, value] of url.searchParams.entries()) {
    if (!ALLOWED_KEYS.has(key) || key === 'tab' || key === 'order' || key === 'notification') continue;
    const trimmed = value.trim();
    if (!trimmed || !SAFE_ID.test(trimmed)) continue;
    params[key] = trimmed;
  }
  const rawTab = (url.searchParams.get('tab') ?? '').trim();
  const rawOrder = (url.searchParams.get('order') ?? '').trim();
  const rawNotification = (url.searchParams.get('notification') ?? '').trim();
  return {
    tab: rawTab && SAFE_TAB.test(rawTab) ? rawTab : null,
    orderId: rawOrder && SAFE_ID.test(rawOrder) ? rawOrder : null,
    notificationId: rawNotification && SAFE_ID.test(rawNotification) ? rawNotification : null,
    params,
    raw,
  };
}

/** Builds an ID-only same-origin deep link: `/?tab=orders&order=<uuid>`. */
export function buildV1DeepLink(input: {
  tab?: string | null;
  order?: string | null;
  notification?: string | null;
  params?: Record<string, string | null | undefined>;
}): string {
  const search = new URLSearchParams();
  if (input.tab && SAFE_TAB.test(input.tab)) search.set('tab', input.tab);
  if (input.order && SAFE_ID.test(input.order)) search.set('order', input.order);
  if (input.notification && SAFE_ID.test(input.notification)) {
    search.set('notification', input.notification);
  }
  if (input.params) {
    for (const [key, value] of Object.entries(input.params)) {
      if (!ALLOWED_KEYS.has(key) || key === 'tab' || key === 'order' || key === 'notification') continue;
      if (value && SAFE_ID.test(value)) search.set(key, value);
    }
  }
  const query = search.toString();
  return query ? `/?${query}` : '/';
}

export interface NotificationLinkTarget {
  tab: string | null;
  orderId: string | null;
  notificationId: string | null;
}

/**
 * Resolves a notification's `deepLink` to the target page. Only ID-only
 * same-origin links are followed; anything else is rejected (`null`).
 */
export function resolveNotificationTarget(deepLink: string | null | undefined): NotificationLinkTarget | null {
  if (!isSafeDeepLink(deepLink)) return null;
  const parsed = parseV1DeepLink(deepLink);
  if (!parsed.tab && !parsed.orderId && !parsed.notificationId) return null;
  return { tab: parsed.tab, orderId: parsed.orderId, notificationId: parsed.notificationId };
}

/**
 * Fallback for links whose `tab` is not part of the URL contract (e.g. a
 * legacy `/?tab=followups`): keeps the link when safe, otherwise routes to the
 * notifications tab.
 */
export function safeNotificationLink(deepLink: string | null | undefined, fallback = '/?tab=notifications'): string {
  return isSafeDeepLink(deepLink) ? deepLink : fallback;
}
