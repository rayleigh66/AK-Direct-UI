/**
 * In-app notification service (P16): internal message centre, customer
 * notifications, read state and category preferences.
 *
 * Security invariants:
 *  - every query is scoped to the authenticated recipient (`recipient_id`);
 *  - order-linked notifications are additionally filtered by CURRENT customer
 *    assignment for sales users (managers/admins need `orders.read_all` or
 *    `sales.read_all`); a reassigned former owner cannot list, count, read or
 *    open the notification (404, no existence leak);
 *  - `notifications` is append-only; read state lives in `notification_reads`;
 *  - title/body/deepLink are re-rendered in the requested internal locale (or
 *    the customer's current preferred locale) from the stored outbox template
 *    data when the event is registered, falling back to the stored text for
 *    legacy rows. User data is never treated as a translation key;
 *  - deep links are validated before leaving the service; only IDs are carried.
 */

import type { PoolClient } from 'pg';
import type { AuthContext } from '../auth/types.js';
import { writeAudit } from '../audit/audit.js';
import type { DbPool } from '../db/pool.js';
import { withTransaction } from '../db/transaction.js';
import { HttpError } from '../http/errors.js';
import {
  CUSTOMER_NOTIFICATION_EVENTS,
  INTERNAL_EVENTS_BY_CATEGORY,
  MANDATORY_NOTIFICATION_EVENTS,
  NOTIFICATION_CATEGORIES,
  isCustomerNotificationEvent,
  isInternalNotificationEvent,
  isInternalNotificationLocale,
  isMandatoryNotification,
  isNotificationCategory,
  renderCustomerInAppNotification,
  renderInternalNotification,
  type CustomerLocale,
  type CustomerNotificationData,
  type InternalNotificationData,
  type InternalNotificationLocale,
  type NotificationCategory,
} from './messages.js';
import {
  decodeCursor,
  encodeCursor,
  isUuid,
  parseLimit,
  parseUuidParam,
  singleQueryValue,
  toIso,
} from './validation.js';

type Queryable = Pick<PoolClient, 'query'>;

export interface NotificationItemDto {
  id: string;
  category: string;
  eventType: string;
  title: string;
  body: string;
  deepLink: string | null;
  orderId: string | null;
  mandatory: boolean;
  createdAt: string;
  readAt: string | null;
  isRead: boolean;
}

export interface NotificationListDto {
  items: NotificationItemDto[];
  /** Global unread count for the recipient (bell badge). */
  unreadCount: number;
  categoryUnreadCounts: Record<string, number>;
  /** Total matching the current category/unread filter. */
  total: number;
  hasMore: boolean;
  nextCursor: string | null;
  generatedAt: string;
}

export interface CustomerNotificationListDto {
  items: NotificationItemDto[];
  unreadCount: number;
  total: number;
  hasMore: boolean;
  nextCursor: string | null;
  generatedAt: string;
}

export interface UnreadCountDto {
  unreadCount: number;
  categoryUnreadCounts?: Record<string, number>;
  generatedAt: string;
}

export interface NotificationPreferencesDto {
  preferences: Array<{
    category: NotificationCategory;
    inAppEnabled: boolean;
    emailEnabled: boolean;
    webhookEnabled: boolean;
    locked: boolean;
    hasMandatoryEvents: boolean;
  }>;
  mandatoryEvents: string[];
  note: string;
}

interface NotificationRow {
  id: string;
  category_id: string;
  event_type: string;
  title: string;
  body: string;
  deep_link: string | null;
  order_id: string | null;
  created_at: Date;
  cursor_at: string;
  read_at: Date | null;
  outbox_event_type: string | null;
  outbox_payload: unknown;
  current_sales_user_id?: string | null;
}

const NOTIFICATION_SELECT = `
  SELECT n.id, n.category_id, n.event_type, n.title, n.body, n.deep_link, n.order_id,
         n.created_at,
         to_char(n.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_at,
         r.read_at,
         o.event_type AS outbox_event_type, o.payload AS outbox_payload
  FROM notifications n
  LEFT JOIN notification_reads r ON r.notification_id = n.id
  LEFT JOIN domain_outbox o ON o.id = n.outbox_id
  LEFT JOIN orders ord ON ord.id = n.order_id
  LEFT JOIN customer_companies c ON c.id = ord.company_id
`;

function internalAccessSql(): string {
  // $1 = internal user id, $2 = read-all flag (manager/admin).
  return `($2::boolean OR n.order_id IS NULL OR c.assigned_sales_user_id = $1)`;
}

function customerAccessSql(): string {
  // $1 = customer user id, $2 = company id.
  return `(n.order_id IS NULL OR ord.company_id = $2)`;
}

function hasReadAllOrders(auth: AuthContext): boolean {
  const permissions = auth.user.permissions;
  return permissions.includes('orders.read_all') || permissions.includes('sales.read_all');
}

export function parseInternalLocale(raw: unknown): InternalNotificationLocale {
  const value = singleQueryValue(raw);
  if (value === undefined) return 'en';
  const normalized = value.toLowerCase();
  if (normalized === 'en' || normalized.startsWith('en-')) return 'en';
  if (normalized === 'zh' || normalized === 'zh-cn' || normalized === 'zh_cn') return 'zh-CN';
  throw new HttpError(400, 'invalid_locale', 'locale must be en or zh-CN.');
}

export function parseNotificationCategory(raw: unknown): NotificationCategory | undefined {
  const value = singleQueryValue(raw);
  if (value === undefined) return undefined;
  const normalized = value.toLowerCase();
  if (!isNotificationCategory(normalized)) {
    throw new HttpError(400, 'invalid_category', 'category is not a valid notification category.');
  }
  return normalized;
}

export function parseUnreadFlag(raw: unknown): boolean {
  const value = singleQueryValue(raw);
  if (value === undefined) return false;
  return value === '1' || value.toLowerCase() === 'true';
}

function payloadData(payload: unknown): Record<string, unknown> | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const data = (payload as { data?: unknown }).data;
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  return data as Record<string, unknown>;
}

/** Re-render internal content in the requested locale; fall back to stored text. */
function localizeInternalRow(
  row: NotificationRow,
  locale: InternalNotificationLocale
): { title: string; body: string; deepLink: string | null } {
  const data = payloadData(row.outbox_payload);
  if (data && row.outbox_event_type && isInternalNotificationEvent(row.outbox_event_type)) {
    try {
      const rendered = renderInternalNotification({
        event: row.outbox_event_type,
        locale,
        data: data as InternalNotificationData,
      });
      return { title: rendered.title, body: rendered.body, deepLink: rendered.deepLink };
    } catch {
      // Stored content is the safe fallback (e.g. a legacy row or data drift).
    }
  }
  return { title: row.title, body: row.body, deepLink: row.deep_link };
}

function localizeCustomerRow(
  row: NotificationRow,
  locale: CustomerLocale
): { title: string; body: string; deepLink: string | null } {
  const data = payloadData(row.outbox_payload);
  if (data && row.outbox_event_type && isCustomerNotificationEvent(row.outbox_event_type)) {
    try {
      const rendered = renderCustomerInAppNotification({
        event: row.outbox_event_type,
        locale,
        data: data as unknown as CustomerNotificationData,
      });
      return { title: rendered.title, body: rendered.body, deepLink: rendered.deepLink };
    } catch {
      // Stored content is the safe fallback.
    }
  }
  return { title: row.title, body: row.body, deepLink: row.deep_link };
}

function toInternalItem(row: NotificationRow, locale: InternalNotificationLocale): NotificationItemDto {
  const localized = localizeInternalRow(row, locale);
  const mandatory =
    row.outbox_event_type && isInternalNotificationEvent(row.outbox_event_type)
      ? isMandatoryNotification(row.outbox_event_type)
      : false;
  return {
    id: row.id,
    category: row.category_id,
    eventType: row.outbox_event_type ?? row.event_type,
    title: localized.title,
    body: localized.body,
    deepLink: localized.deepLink,
    orderId: row.order_id,
    mandatory,
    createdAt: toIso(row.created_at) ?? new Date(0).toISOString(),
    readAt: toIso(row.read_at),
    isRead: row.read_at !== null,
  };
}

function toCustomerItem(row: NotificationRow, locale: CustomerLocale): NotificationItemDto {
  const localized = localizeCustomerRow(row, locale);
  return {
    id: row.id,
    category: row.category_id,
    eventType: row.outbox_event_type ?? row.event_type,
    title: localized.title,
    body: localized.body,
    deepLink: localized.deepLink,
    orderId: row.order_id,
    mandatory: false,
    createdAt: toIso(row.created_at) ?? new Date(0).toISOString(),
    readAt: toIso(row.read_at),
    isRead: row.read_at !== null,
  };
}

async function dbNow(client: Queryable): Promise<Date> {
  const result = await client.query<{ now: Date }>('SELECT now() AS now');
  return new Date(result.rows[0].now);
}

async function assertInternalActive(client: Queryable, auth: AuthContext): Promise<void> {
  if (auth.user.type !== 'internal') {
    throw new HttpError(403, 'forbidden', 'An internal session is required.');
  }
  const result = await client.query<{ status: string }>(
    'SELECT status FROM internal_users WHERE id = $1',
    [auth.user.id]
  );
  if (!result.rows[0] || result.rows[0].status !== 'active') {
    throw new HttpError(403, 'account_inactive', 'The internal account is not active.');
  }
}

/**
 * Re-authorise order-linked notification access under the current assignment.
 * Locks the customer company row FOR SHARE when `lock` is set so a concurrent
 * reassignment serialises with read-state writes.
 */
async function assertInternalOrderAccess(
  client: Queryable,
  auth: AuthContext,
  orderId: string | null,
  lock = false
): Promise<void> {
  if (orderId === null || hasReadAllOrders(auth)) return;
  const result = await client.query<{ assigned_sales_user_id: string | null }>(
    `SELECT c.assigned_sales_user_id
     FROM orders o JOIN customer_companies c ON c.id = o.company_id
     WHERE o.id = $1 ${lock ? 'FOR SHARE OF c' : ''}`,
    [orderId]
  );
  if (!result.rows[0] || result.rows[0].assigned_sales_user_id !== auth.user.id) {
    throw new HttpError(404, 'notification_not_found', 'Notification not found.');
  }
}

interface CategoryAggregate {
  total: number;
  unread: number;
}

async function internalCategoryAggregates(
  client: Queryable,
  auth: AuthContext
): Promise<Record<string, CategoryAggregate>> {
  const readAll = hasReadAllOrders(auth);
  const result = await client.query<{ category_id: string; total: number; unread: number }>(
    `SELECT n.category_id,
            COUNT(*)::int AS total,
            COUNT(*) FILTER (WHERE r.notification_id IS NULL)::int AS unread
     FROM notifications n
     LEFT JOIN notification_reads r ON r.notification_id = n.id
     LEFT JOIN orders ord ON ord.id = n.order_id
     LEFT JOIN customer_companies c ON c.id = ord.company_id
     WHERE n.recipient_type = 'internal' AND n.recipient_id = $1
       AND ${internalAccessSql()}
     GROUP BY n.category_id`,
    [auth.user.id, readAll]
  );
  const map: Record<string, CategoryAggregate> = {};
  for (const category of NOTIFICATION_CATEGORIES) map[category] = { total: 0, unread: 0 };
  for (const row of result.rows) {
    map[row.category_id] = { total: Number(row.total), unread: Number(row.unread) };
  }
  return map;
}

function summarizeUnread(aggregates: Record<string, CategoryAggregate>): {
  unreadCount: number;
  categoryUnreadCounts: Record<string, number>;
} {
  const categoryUnreadCounts: Record<string, number> = {};
  let unreadCount = 0;
  for (const category of NOTIFICATION_CATEGORIES) {
    const unread = aggregates[category]?.unread ?? 0;
    categoryUnreadCounts[category] = unread;
    unreadCount += unread;
  }
  return { unreadCount, categoryUnreadCounts };
}

// ---------------------------------------------------------------------------
// Internal notification endpoints
// ---------------------------------------------------------------------------

export interface ListInternalNotificationsParams {
  category?: NotificationCategory;
  unreadOnly?: boolean;
  limit: number;
  cursor?: string | null;
  locale: InternalNotificationLocale;
}

export async function listInternalNotifications(
  pool: DbPool,
  auth: AuthContext,
  params: ListInternalNotificationsParams
): Promise<NotificationListDto> {
  await assertInternalActive(pool, auth);
  const readAll = hasReadAllOrders(auth);
  const category = params.category ?? null;
  const unreadOnly = params.unreadOnly === true;
  const cursor = decodeCursor(params.cursor);
  const limit = params.limit;

  const aggregates = await internalCategoryAggregates(pool, auth);
  const { unreadCount, categoryUnreadCounts } = summarizeUnread(aggregates);
  let total: number;
  if (category) {
    total = unreadOnly
      ? (aggregates[category]?.unread ?? 0)
      : (aggregates[category]?.total ?? 0);
  } else {
    total = unreadOnly
      ? unreadCount
      : Object.values(aggregates).reduce((sum, entry) => sum + entry.total, 0);
  }

  const queryParams: unknown[] = [auth.user.id, readAll, category, unreadOnly, limit + 1];
  let cursorSql = '';
  if (cursor) {
    queryParams.push(cursor.createdAt, cursor.id);
    cursorSql = `AND (n.created_at, n.id) < ($${queryParams.length - 1}::timestamptz, $${queryParams.length}::uuid)`;
  }
  const rows = await pool.query<NotificationRow>(
    `${NOTIFICATION_SELECT}
     WHERE n.recipient_type = 'internal' AND n.recipient_id = $1
       AND ${internalAccessSql()}
       AND ($3::text IS NULL OR n.category_id = $3)
       AND ($4::boolean = false OR r.notification_id IS NULL)
       ${cursorSql}
     ORDER BY n.created_at DESC, n.id DESC
     LIMIT $5`,
    queryParams
  );
  const hasMore = rows.rows.length > limit;
  const page = hasMore ? rows.rows.slice(0, limit) : rows.rows;
  const now = await dbNow(pool);
  const last = page[page.length - 1];
  return {
    items: page.map(row => toInternalItem(row, params.locale)),
    unreadCount,
    categoryUnreadCounts,
    total,
    hasMore,
    nextCursor:
      hasMore && last ? encodeCursor({ createdAt: last.cursor_at, id: last.id }) : null,
    generatedAt: now.toISOString(),
  };
}

export async function getInternalUnreadCount(
  pool: DbPool,
  auth: AuthContext
): Promise<UnreadCountDto> {
  await assertInternalActive(pool, auth);
  const aggregates = await internalCategoryAggregates(pool, auth);
  const { unreadCount, categoryUnreadCounts } = summarizeUnread(aggregates);
  const now = await dbNow(pool);
  return { unreadCount, categoryUnreadCounts, generatedAt: now.toISOString() };
}

export async function getInternalNotification(
  pool: DbPool,
  auth: AuthContext,
  rawId: string,
  locale: InternalNotificationLocale
): Promise<{ notification: NotificationItemDto; unreadCount: number }> {
  const id = parseUuidParam(rawId, 'id');
  await assertInternalActive(pool, auth);
  const readAll = hasReadAllOrders(auth);
  const result = await pool.query<NotificationRow>(
    `${NOTIFICATION_SELECT}
     WHERE n.id = $3 AND n.recipient_type = 'internal' AND n.recipient_id = $1
       AND ${internalAccessSql()}`,
    [auth.user.id, readAll, id]
  );
  const row = result.rows[0];
  if (!row) throw new HttpError(404, 'notification_not_found', 'Notification not found.');
  const aggregates = await internalCategoryAggregates(pool, auth);
  return {
    notification: toInternalItem(row, locale),
    unreadCount: summarizeUnread(aggregates).unreadCount,
  };
}

async function loadInternalNotificationForWrite(
  client: PoolClient,
  auth: AuthContext,
  id: string
): Promise<NotificationRow> {
  const row = await client.query<NotificationRow>(
    `${NOTIFICATION_SELECT}
     WHERE n.id = $2 AND n.recipient_type = 'internal' AND n.recipient_id = $1`,
    [auth.user.id, id]
  );
  const notification = row.rows[0];
  if (!notification) throw new HttpError(404, 'notification_not_found', 'Notification not found.');
  await assertInternalOrderAccess(client, auth, notification.order_id, true);
  return notification;
}

export async function markInternalNotificationRead(
  pool: DbPool,
  auth: AuthContext,
  rawId: string,
  locale: InternalNotificationLocale
): Promise<{ notification: NotificationItemDto; unreadCount: number; alreadyRead: boolean }> {
  const id = parseUuidParam(rawId, 'id');
  return withTransaction(pool, async client => {
    await assertInternalActive(client, auth);
    const row = await loadInternalNotificationForWrite(client, auth, id);
    const inserted = await client.query<{ read_at: Date }>(
      `INSERT INTO notification_reads (notification_id, recipient_type, recipient_id, read_at)
       VALUES ($1, 'internal', $2, now())
       ON CONFLICT (notification_id) DO NOTHING
       RETURNING read_at`,
      [id, auth.user.id]
    );
    let readAt: Date;
    if (inserted.rows[0]) {
      readAt = inserted.rows[0].read_at;
    } else {
      const existing = await client.query<{ read_at: Date }>(
        'SELECT read_at FROM notification_reads WHERE notification_id = $1',
        [id]
      );
      readAt = existing.rows[0]?.read_at ?? new Date();
    }
    const updatedRow: NotificationRow = { ...row, read_at: readAt };
    const aggregates = await internalCategoryAggregates(client, auth);
    return {
      notification: toInternalItem(updatedRow, locale),
      unreadCount: summarizeUnread(aggregates).unreadCount,
      alreadyRead: !inserted.rows[0],
    };
  });
}

export async function markAllInternalNotificationsRead(
  pool: DbPool,
  auth: AuthContext,
  category: NotificationCategory | undefined
): Promise<{ markedCount: number; unreadCount: number }> {
  return withTransaction(pool, async client => {
    await assertInternalActive(client, auth);
    const readAll = hasReadAllOrders(auth);
    const result = await client.query(
      `INSERT INTO notification_reads (notification_id, recipient_type, recipient_id, read_at)
       SELECT n.id, n.recipient_type, n.recipient_id, now()
       FROM notifications n
       LEFT JOIN domain_outbox o ON o.id = n.outbox_id
       LEFT JOIN orders ord ON ord.id = n.order_id
       LEFT JOIN customer_companies c ON c.id = ord.company_id
       WHERE n.recipient_type = 'internal' AND n.recipient_id = $1
         AND ${internalAccessSql()}
         AND ($3::text IS NULL OR n.category_id = $3)
         AND NOT EXISTS (SELECT 1 FROM notification_reads r WHERE r.notification_id = n.id)
       ON CONFLICT (notification_id) DO NOTHING`,
      [auth.user.id, readAll, category ?? null]
    );
    const aggregates = await internalCategoryAggregates(client, auth);
    return {
      markedCount: result.rowCount ?? 0,
      unreadCount: summarizeUnread(aggregates).unreadCount,
    };
  });
}

export interface NotificationCategoryDto {
  id: string;
  labelEn: string;
  labelZh: string;
  sortOrder: number;
  unreadCount: number;
}

export async function listNotificationCategories(
  pool: DbPool,
  auth: AuthContext
): Promise<NotificationCategoryDto[]> {
  await assertInternalActive(pool, auth);
  const aggregates = await internalCategoryAggregates(pool, auth);
  const rows = await pool.query<{
    id: string;
    label_en: string;
    label_zh: string;
    sort_order: number;
  }>(
    `SELECT id, label_en, label_zh, sort_order
     FROM notification_categories WHERE active = true ORDER BY sort_order, id`
  );
  return rows.rows.map(row => ({
    id: row.id,
    labelEn: row.label_en,
    labelZh: row.label_zh,
    sortOrder: Number(row.sort_order),
    unreadCount: aggregates[row.id]?.unread ?? 0,
  }));
}

function categoryIsLocked(category: NotificationCategory): boolean {
  const events = INTERNAL_EVENTS_BY_CATEGORY[category];
  return events.length > 0 && events.every(event => isMandatoryNotification(event));
}

function buildPreferencesResponse(
  rows: ReadonlyArray<{
    category_id: string;
    in_app_enabled: boolean;
    email_enabled: boolean;
    webhook_enabled: boolean;
  }>
): NotificationPreferencesDto {
  const byCategory = new Map(rows.map(row => [row.category_id, row]));
  return {
    preferences: NOTIFICATION_CATEGORIES.map(category => {
      const row = byCategory.get(category);
      const events = INTERNAL_EVENTS_BY_CATEGORY[category];
      const hasMandatoryEvents = events.some(event => isMandatoryNotification(event));
      return {
        category,
        inAppEnabled: row ? row.in_app_enabled : true,
        emailEnabled: row ? row.email_enabled : false,
        webhookEnabled: row ? row.webhook_enabled : false,
        locked: categoryIsLocked(category),
        hasMandatoryEvents,
      };
    }),
    mandatoryEvents: [...MANDATORY_NOTIFICATION_EVENTS],
    note: 'Mandatory notifications cannot be disabled; category switches only control optional notifications.',
  };
}

interface PreferenceRow {
  category_id: string;
  in_app_enabled: boolean;
  email_enabled: boolean;
  webhook_enabled: boolean;
}

async function loadPreferenceRows(client: Queryable, userId: string): Promise<PreferenceRow[]> {
  const result = await client.query<PreferenceRow>(
    `SELECT category_id, in_app_enabled, email_enabled, webhook_enabled
     FROM notification_preferences WHERE internal_user_id = $1`,
    [userId]
  );
  return result.rows;
}

export async function getNotificationPreferences(
  pool: DbPool,
  auth: AuthContext
): Promise<NotificationPreferencesDto> {
  await assertInternalActive(pool, auth);
  return buildPreferencesResponse(await loadPreferenceRows(pool, auth.user.id));
}

export interface PreferenceUpdateInput {
  category: NotificationCategory;
  inAppEnabled?: boolean;
  emailEnabled?: boolean;
  webhookEnabled?: boolean;
}

function invalidPreferences(message: string): HttpError {
  return new HttpError(400, 'invalid_preferences', message);
}

export function parsePreferenceUpdates(body: unknown): PreferenceUpdateInput[] {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw invalidPreferences('Request body must be an object with a preferences array.');
  }
  const raw = (body as { preferences?: unknown }).preferences;
  if (!Array.isArray(raw)) {
    throw invalidPreferences('preferences must be an array.');
  }
  if (raw.length > NOTIFICATION_CATEGORIES.length * 3) {
    throw invalidPreferences('Too many preference entries.');
  }
  const updates: PreferenceUpdateInput[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw invalidPreferences('Each preference entry must be an object.');
    }
    const record = entry as Record<string, unknown>;
    const category = typeof record.category === 'string' ? record.category.toLowerCase() : '';
    if (!isNotificationCategory(category)) {
      throw new HttpError(400, 'invalid_category', 'category is not a valid notification category.');
    }
    if (seen.has(category)) {
      throw invalidPreferences('Duplicate category in preferences.');
    }
    seen.add(category);
    const update: PreferenceUpdateInput = { category };
    let provided = 0;
    for (const field of ['inAppEnabled', 'emailEnabled', 'webhookEnabled'] as const) {
      const value = record[field];
      if (value === undefined) continue;
      if (typeof value !== 'boolean') {
        throw invalidPreferences(`${field} must be a boolean.`);
      }
      update[field] = value;
      provided += 1;
    }
    if (provided === 0) {
      throw invalidPreferences('Each preference entry must include at least one switch.');
    }
    if (categoryIsLocked(category) && update.inAppEnabled === false) {
      throw new HttpError(
        400,
        'mandatory_category_locked',
        'This category contains only mandatory notifications and cannot be disabled.'
      );
    }
    updates.push(update);
  }
  return updates;
}

export async function updateNotificationPreferences(
  pool: DbPool,
  auth: AuthContext,
  updates: PreferenceUpdateInput[]
): Promise<NotificationPreferencesDto> {
  return withTransaction(pool, async client => {
    await assertInternalActive(client, auth);
    const current = await loadPreferenceRows(client, auth.user.id);
    const byCategory = new Map(current.map(row => [row.category_id, row]));
    for (const update of updates) {
      const existing = byCategory.get(update.category);
      const next = {
        inAppEnabled: update.inAppEnabled ?? existing?.in_app_enabled ?? true,
        emailEnabled: update.emailEnabled ?? existing?.email_enabled ?? false,
        webhookEnabled: update.webhookEnabled ?? existing?.webhook_enabled ?? false,
      };
      await client.query(
        `INSERT INTO notification_preferences
          (internal_user_id, category_id, in_app_enabled, email_enabled, webhook_enabled, updated_at)
         VALUES ($1, $2, $3, $4, $5, now())
         ON CONFLICT (internal_user_id, category_id) DO UPDATE SET
           in_app_enabled = EXCLUDED.in_app_enabled,
           email_enabled = EXCLUDED.email_enabled,
           webhook_enabled = EXCLUDED.webhook_enabled,
           updated_at = now()`,
        [auth.user.id, update.category, next.inAppEnabled, next.emailEnabled, next.webhookEnabled]
      );
      byCategory.set(update.category, {
        category_id: update.category,
        in_app_enabled: next.inAppEnabled,
        email_enabled: next.emailEnabled,
        webhook_enabled: next.webhookEnabled,
      });
    }
    if (updates.length > 0) {
      await writeAudit(client, {
        actorType: 'internal',
        actorId: auth.user.id,
        actorLabel: auth.user.username,
        action: 'NOTIFICATION_PREFERENCES_UPDATE',
        targetType: 'internal_user',
        targetId: auth.user.id,
        details: {
          changes: updates.map(update => ({
            category: update.category,
            inAppEnabled: update.inAppEnabled ?? null,
            emailEnabled: update.emailEnabled ?? null,
            webhookEnabled: update.webhookEnabled ?? null,
          })),
        },
      });
    }
    return buildPreferencesResponse([...byCategory.values()]);
  });
}

// ---------------------------------------------------------------------------
// Customer notifications
// ---------------------------------------------------------------------------

interface CustomerContext {
  companyId: string;
  preferredLocale: CustomerLocale;
}

async function assertCustomerActive(client: Queryable, auth: AuthContext): Promise<CustomerContext> {
  if (auth.user.type !== 'customer') {
    throw new HttpError(403, 'forbidden', 'A customer session is required.');
  }
  const result = await client.query<{
    status: string;
    company_id: string;
    company_status: string;
    preferred_locale: string | null;
  }>(
    `SELECT cu.status, cu.company_id, c.status AS company_status, cu.preferred_locale
     FROM customer_users cu JOIN customer_companies c ON c.id = cu.company_id
     WHERE cu.id = $1`,
    [auth.user.id]
  );
  const row = result.rows[0];
  if (!row || row.status !== 'active' || row.company_status !== 'active') {
    throw new HttpError(
      403,
      'account_inactive',
      'The customer account or company is not active.'
    );
  }
  const locale: CustomerLocale =
    row.preferred_locale === 'zh-CN' ||
    row.preferred_locale === 'es' ||
    row.preferred_locale === 'fr' ||
    row.preferred_locale === 'en'
      ? row.preferred_locale
      : 'en';
  return { companyId: row.company_id, preferredLocale: locale };
}

export interface ListCustomerNotificationsParams {
  category?: NotificationCategory;
  unreadOnly?: boolean;
  limit: number;
  cursor?: string | null;
}

async function customerUnreadCount(
  client: Queryable,
  customerId: string,
  companyId: string
): Promise<number> {
  const result = await client.query<{ unread: number }>(
    `SELECT COUNT(*)::int AS unread
     FROM notifications n
     LEFT JOIN notification_reads r ON r.notification_id = n.id
     LEFT JOIN orders ord ON ord.id = n.order_id
     WHERE n.recipient_type = 'customer' AND n.recipient_id = $1
       AND ${customerAccessSql()}
       AND r.notification_id IS NULL`,
    [customerId, companyId]
  );
  return Number(result.rows[0]?.unread ?? 0);
}

export async function listCustomerNotifications(
  pool: DbPool,
  auth: AuthContext,
  params: ListCustomerNotificationsParams
): Promise<CustomerNotificationListDto> {
  const context = await assertCustomerActive(pool, auth);
  const category = params.category ?? null;
  const unreadOnly = params.unreadOnly === true;
  const cursor = decodeCursor(params.cursor);

  const aggregate = await pool.query<{ total: number; unread: number }>(
    `SELECT COUNT(*)::int AS total,
            COUNT(*) FILTER (WHERE r.notification_id IS NULL)::int AS unread
     FROM notifications n
     LEFT JOIN notification_reads r ON r.notification_id = n.id
     LEFT JOIN orders ord ON ord.id = n.order_id
     WHERE n.recipient_type = 'customer' AND n.recipient_id = $1
       AND ${customerAccessSql()}
       AND ($3::text IS NULL OR n.category_id = $3)`,
    [auth.user.id, context.companyId, category]
  );
  const total = Number(
    unreadOnly ? aggregate.rows[0]?.unread ?? 0 : aggregate.rows[0]?.total ?? 0
  );
  const unreadCount = await customerUnreadCount(pool, auth.user.id, context.companyId);

  const queryParams: unknown[] = [
    auth.user.id,
    context.companyId,
    category,
    unreadOnly,
    params.limit + 1,
  ];
  let cursorSql = '';
  if (cursor) {
    queryParams.push(cursor.createdAt, cursor.id);
    cursorSql = `AND (n.created_at, n.id) < ($${queryParams.length - 1}::timestamptz, $${queryParams.length}::uuid)`;
  }
  const rows = await pool.query<NotificationRow>(
    `${NOTIFICATION_SELECT}
     WHERE n.recipient_type = 'customer' AND n.recipient_id = $1
       AND ${customerAccessSql()}
       AND ($3::text IS NULL OR n.category_id = $3)
       AND ($4::boolean = false OR r.notification_id IS NULL)
       ${cursorSql}
     ORDER BY n.created_at DESC, n.id DESC
     LIMIT $5`,
    queryParams
  );
  const hasMore = rows.rows.length > params.limit;
  const page = hasMore ? rows.rows.slice(0, params.limit) : rows.rows;
  const now = await dbNow(pool);
  const last = page[page.length - 1];
  return {
    items: page.map(row => toCustomerItem(row, context.preferredLocale)),
    unreadCount,
    total,
    hasMore,
    nextCursor:
      hasMore && last ? encodeCursor({ createdAt: last.cursor_at, id: last.id }) : null,
    generatedAt: now.toISOString(),
  };
}

export async function getCustomerUnreadCount(
  pool: DbPool,
  auth: AuthContext
): Promise<{ unreadCount: number; generatedAt: string }> {
  const context = await assertCustomerActive(pool, auth);
  const unreadCount = await customerUnreadCount(pool, auth.user.id, context.companyId);
  const now = await dbNow(pool);
  return { unreadCount, generatedAt: now.toISOString() };
}

export async function getCustomerNotification(
  pool: DbPool,
  auth: AuthContext,
  rawId: string
): Promise<{ notification: NotificationItemDto; unreadCount: number }> {
  const id = parseUuidParam(rawId, 'id');
  const context = await assertCustomerActive(pool, auth);
  const result = await pool.query<NotificationRow>(
    `${NOTIFICATION_SELECT}
     WHERE n.id = $3 AND n.recipient_type = 'customer' AND n.recipient_id = $1
       AND ${customerAccessSql()}`,
    [auth.user.id, context.companyId, id]
  );
  const row = result.rows[0];
  if (!row) throw new HttpError(404, 'notification_not_found', 'Notification not found.');
  const unreadCount = await customerUnreadCount(pool, auth.user.id, context.companyId);
  return { notification: toCustomerItem(row, context.preferredLocale), unreadCount };
}

async function loadCustomerNotificationForWrite(
  client: PoolClient,
  auth: AuthContext,
  id: string,
  context: CustomerContext
): Promise<NotificationRow> {
  const result = await client.query<NotificationRow>(
    `${NOTIFICATION_SELECT}
     WHERE n.id = $3 AND n.recipient_type = 'customer' AND n.recipient_id = $1
       AND ${customerAccessSql()}`,
    [auth.user.id, context.companyId, id]
  );
  const row = result.rows[0];
  if (!row) throw new HttpError(404, 'notification_not_found', 'Notification not found.');
  return row;
}

export async function markCustomerNotificationRead(
  pool: DbPool,
  auth: AuthContext,
  rawId: string
): Promise<{ notification: NotificationItemDto; unreadCount: number; alreadyRead: boolean }> {
  const id = parseUuidParam(rawId, 'id');
  return withTransaction(pool, async client => {
    const context = await assertCustomerActive(client, auth);
    const row = await loadCustomerNotificationForWrite(client, auth, id, context);
    const inserted = await client.query<{ read_at: Date }>(
      `INSERT INTO notification_reads (notification_id, recipient_type, recipient_id, read_at)
       VALUES ($1, 'customer', $2, now())
       ON CONFLICT (notification_id) DO NOTHING
       RETURNING read_at`,
      [id, auth.user.id]
    );
    let readAt: Date;
    if (inserted.rows[0]) {
      readAt = inserted.rows[0].read_at;
    } else {
      const existing = await client.query<{ read_at: Date }>(
        'SELECT read_at FROM notification_reads WHERE notification_id = $1',
        [id]
      );
      readAt = existing.rows[0]?.read_at ?? new Date();
    }
    const updatedRow: NotificationRow = { ...row, read_at: readAt };
    const unreadCount = await customerUnreadCount(client, auth.user.id, context.companyId);
    return {
      notification: toCustomerItem(updatedRow, context.preferredLocale),
      unreadCount,
      alreadyRead: !inserted.rows[0],
    };
  });
}

export async function markAllCustomerNotificationsRead(
  pool: DbPool,
  auth: AuthContext,
  category: NotificationCategory | undefined
): Promise<{ markedCount: number; unreadCount: number }> {
  return withTransaction(pool, async client => {
    const context = await assertCustomerActive(client, auth);
    const result = await client.query(
      `INSERT INTO notification_reads (notification_id, recipient_type, recipient_id, read_at)
       SELECT n.id, n.recipient_type, n.recipient_id, now()
       FROM notifications n
       LEFT JOIN orders ord ON ord.id = n.order_id
       WHERE n.recipient_type = 'customer' AND n.recipient_id = $1
         AND ${customerAccessSql()}
         AND ($3::text IS NULL OR n.category_id = $3)
         AND NOT EXISTS (SELECT 1 FROM notification_reads r WHERE r.notification_id = n.id)
       ON CONFLICT (notification_id) DO NOTHING`,
      [auth.user.id, context.companyId, category ?? null]
    );
    const unreadCount = await customerUnreadCount(client, auth.user.id, context.companyId);
    return {
      markedCount: result.rowCount ?? 0,
      unreadCount,
    };
  });
}

export { CUSTOMER_NOTIFICATION_EVENTS, isUuid };
export type { CustomerLocale };
