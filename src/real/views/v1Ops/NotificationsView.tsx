import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Bell,
  BellRing,
  CheckCheck,
  ExternalLink,
  RefreshCw,
  Settings2,
} from 'lucide-react';
import type { AuthUserDto } from '../../../auth/api';
import { useInternalLanguage } from '../../internalLanguage';
import {
  getNotificationDetail,
  getNotificationPreferences,
  getNotificationUnreadCount,
  listNotificationCategories,
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  updateNotificationPreferences,
} from '../../api/v1Ops';
import type {
  NotificationCategoryDto,
  NotificationItemDto,
  NotificationPreferencesResponse,
} from '../../typesV1Ops';
import { PageHeader } from '../../components/v1Ops/PageHeader';
import { Tabs } from '../../components/v1Ops/Tabs';
import { DataTable } from '../../components/v1Ops/DataTable';
import { Modal } from '../../components/v1Ops/Modal';
import { StatusBadge } from '../../components/v1Ops/StatusBadge';
import { EmptyState, ErrorState, InlineAlert } from '../../components/v1Ops/states';
import { errorCode, errorStatus, opsErrorMessage } from '../../components/v1Ops/errors';
import { buildV1DeepLink, isSafeDeepLink, resolveNotificationTarget } from '../../components/v1Ops/deepLink';
import { emitNotificationsChanged } from '../../components/v1Ops/notificationsEvents';

export interface NotificationsViewProps {
  user: AuthUserDto;
  /**
   * Deep link `/?tab=notifications&notification=<id>`: opens and re-authorises
   * the notification on the server. Unavailable/foreign notifications show a
   * neutral "no longer available" message.
   */
  initialNotificationId?: string | null;
  onNavigate?: (link: string) => void;
}

function formatDateTime(value: string | null | undefined, zh: boolean): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  try {
    return new Intl.DateTimeFormat(zh ? 'zh-CN' : 'en-GB', { dateStyle: 'medium', timeStyle: 'short' }).format(date);
  } catch {
    return value;
  }
}

const FALLBACK_CATEGORIES: NotificationCategoryDto[] = [
  { id: 'order', labelEn: 'Orders', labelZh: '订单', sortOrder: 10, unreadCount: 0 },
  { id: 'finance', labelEn: 'Finance', labelZh: '财务', sortOrder: 20, unreadCount: 0 },
  { id: 'approval', labelEn: 'Approvals', labelZh: '审批', sortOrder: 30, unreadCount: 0 },
  { id: 'inventory', labelEn: 'Inventory', labelZh: '库存', sortOrder: 40, unreadCount: 0 },
  { id: 'security', labelEn: 'Security', labelZh: '安全', sortOrder: 50, unreadCount: 0 },
  { id: 'system', labelEn: 'System', labelZh: '系统', sortOrder: 60, unreadCount: 0 },
];

/**
 * P16 internal message centre: category tabs with unread counts, unread-only
 * filter, newest-first list with cursor "load more", re-authorised detail
 * view, single/all read, ID-only deep links and subscription preferences
 * (mandatory categories are locked and cannot be disabled). Reading a
 * notification never completes a derived to-do.
 */
export const NotificationsView: React.FC<NotificationsViewProps> = ({
  user,
  initialNotificationId,
  onNavigate,
}) => {
  const { t: ti, language } = useInternalLanguage();
  const zh = language === 'zh';
  const t = (en: string, cn: string) => ti(en, cn);
  const canRead = user.permissions.includes('notifications.read');

  const [categories, setCategories] = useState<NotificationCategoryDto[]>(FALLBACK_CATEGORIES);
  const [activeCategory, setActiveCategory] = useState<string>('ALL');
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [items, setItems] = useState<NotificationItemDto[]>([]);
  const [unreadCount, setUnreadCount] = useState<number | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [markingAll, setMarkingAll] = useState(false);
  const [detail, setDetail] = useState<NotificationItemDto | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [prefsOpen, setPrefsOpen] = useState(false);
  const [prefsLoading, setPrefsLoading] = useState(false);
  const [prefs, setPrefs] = useState<NotificationPreferencesResponse | null>(null);
  const [prefsError, setPrefsError] = useState('');
  const [prefsBusy, setPrefsBusy] = useState(false);
  const [prefsNotice, setPrefsNotice] = useState('');

  const loadCategories = useCallback(async () => {
    try {
      const result = await listNotificationCategories();
      if (result.length) setCategories(result);
    } catch {
      /* keep fallback labels */
    }
  }, []);

  const loadList = useCallback(
    async (options: { reset: boolean; category?: string; unreadOnly?: boolean; cursor?: string | null }) => {
      const category = options.category ?? activeCategory;
      const unread = options.unreadOnly ?? unreadOnly;
      if (options.reset) {
        setLoading(true);
        setError('');
      } else {
        setLoadingMore(true);
      }
      try {
        const result = await listNotifications({
          category: category === 'ALL' ? undefined : category,
          unread: unread ? true : undefined,
          limit: 20,
          cursor: options.cursor ?? undefined,
          locale: language === 'zh' ? 'zh' : 'en',
        });
        setItems(previous => (options.reset ? result.items : [...previous, ...result.items]));
        setUnreadCount(result.unreadCount);
        setHasMore(Boolean(result.hasMore));
        setNextCursor(result.nextCursor ?? null);
        if (result.categoryUnreadCounts) {
          setCategories(previous =>
            previous.map(entry => ({
              ...entry,
              unreadCount: result.categoryUnreadCounts?.[entry.id] ?? entry.unreadCount,
            }))
          );
        }
      } catch (err) {
        setError(opsErrorMessage(err, ti));
      } finally {
        setLoading(false);
        setLoadingMore(false);
      }
    },
    [activeCategory, unreadOnly, language, ti]
  );

  const openDetailById = useCallback(
    async (notificationId: string) => {
      setDetailLoading(true);
      setError('');
      setNotice('');
      try {
        const result = await getNotificationDetail(notificationId, language === 'zh' ? 'zh' : 'en');
        const notification = result.notification;
        setDetail(notification);
        if (!notification.isRead) {
          try {
            const read = await markNotificationRead(notificationId);
            setUnreadCount(read.unreadCount);
            setItems(previous =>
              previous.map(entry => (entry.id === notificationId ? { ...entry, isRead: true, readAt: read.notification?.readAt ?? new Date().toISOString() } : entry))
            );
            emitNotificationsChanged({ unreadCount: read.unreadCount });
          } catch {
            /* detail already loaded; read state can be retried from the list */
          }
        }
      } catch (err) {
        const code = errorCode(err);
        if (code === 'notification_not_found' || code === 'notification_forbidden' || errorStatus(err) === 404) {
          setNotice(t('This notification is no longer available to your account.', '该通知已不可查看。'));
          void loadList({ reset: true });
          void loadCategories();
        } else {
          setError(opsErrorMessage(err, ti));
        }
      } finally {
        setDetailLoading(false);
      }
    },
    [language, ti, loadList, loadCategories]
  );

  useEffect(() => {
    if (!canRead) return;
    void loadCategories();
    void loadList({ reset: true });
    void getNotificationUnreadCount()
      .then(result => setUnreadCount(result.unreadCount))
      .catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canRead, activeCategory, unreadOnly, language]);

  useEffect(() => {
    if (!canRead || !initialNotificationId) return;
    void openDetailById(initialNotificationId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialNotificationId, canRead]);

  const markOne = async (item: NotificationItemDto) => {
    if (busyId) return;
    setBusyId(item.id);
    setError('');
    try {
      const result = await markNotificationRead(item.id);
      setUnreadCount(result.unreadCount);
      setItems(previous =>
        previous.map(entry => (entry.id === item.id ? { ...entry, isRead: true, readAt: result.notification?.readAt ?? new Date().toISOString() } : entry))
      );
      setCategories(previous =>
        previous.map(category =>
          category.id === item.category ? { ...category, unreadCount: Math.max(0, category.unreadCount - 1) } : category
        )
      );
      emitNotificationsChanged({ unreadCount: result.unreadCount });
    } catch (err) {
      const code = errorCode(err);
      if (code === 'notification_not_found' || errorStatus(err) === 404) {
        setNotice(t('This notification is no longer available to your account.', '该通知已不可查看。'));
        void loadList({ reset: true });
      } else {
        setError(opsErrorMessage(err, ti));
      }
    } finally {
      setBusyId(null);
    }
  };

  const markAll = async () => {
    if (markingAll) return;
    setMarkingAll(true);
    setError('');
    try {
      const result = await markAllNotificationsRead(activeCategory === 'ALL' ? undefined : activeCategory);
      setUnreadCount(result.unreadCount);
      setItems(previous => previous.map(entry => ({ ...entry, isRead: true })));
      setCategories(previous =>
        previous.map(category => ({
          ...category,
          unreadCount: activeCategory === 'ALL' ? 0 : category.id === activeCategory ? 0 : category.unreadCount,
        }))
      );
      setNotice(
        result.markedCount > 0
          ? t(`Marked ${result.markedCount} notifications as read. Reading does not complete to-dos.`, `已标记 ${result.markedCount} 条通知为已读；已读不会完成待办。`)
          : t('No unread notifications in this view.', '当前视图没有未读通知。')
      );
      emitNotificationsChanged({ unreadCount: result.unreadCount });
      void loadCategories();
    } catch (err) {
      setError(opsErrorMessage(err, ti));
    } finally {
      setMarkingAll(false);
    }
  };

  const openPreferences = async () => {
    setPrefsOpen(true);
    setPrefsError('');
    setPrefsNotice('');
    setPrefsLoading(true);
    try {
      setPrefs(await getNotificationPreferences());
    } catch (err) {
      setPrefsError(opsErrorMessage(err, ti));
    } finally {
      setPrefsLoading(false);
    }
  };

  const togglePref = (category: string, key: 'inAppEnabled' | 'emailEnabled' | 'webhookEnabled', value: boolean) => {
    setPrefs(previous =>
      previous
        ? {
            ...previous,
            preferences: previous.preferences.map(pref => (pref.category === category ? { ...pref, [key]: value } : pref)),
          }
        : previous
    );
  };

  const savePreferences = async () => {
    if (!prefs || prefsBusy) return;
    setPrefsBusy(true);
    setPrefsError('');
    setPrefsNotice('');
    try {
      const updated = await updateNotificationPreferences(
        prefs.preferences.map(pref => ({
          category: pref.category,
          inAppEnabled: pref.inAppEnabled,
          emailEnabled: pref.emailEnabled,
          webhookEnabled: pref.webhookEnabled,
        }))
      );
      setPrefs(updated);
      setPrefsNotice(t('Notification preferences saved. Mandatory events are always delivered in-app.', '通知偏好已保存。必达事件始终送达站内。'));
    } catch (err) {
      setPrefsError(opsErrorMessage(err, ti));
    } finally {
      setPrefsBusy(false);
    }
  };

  const categoryLabel = (id: string) => {
    const found = categories.find(category => category.id === id);
    if (found) return zh ? found.labelZh : found.labelEn;
    return id;
  };

  const openTarget = (notification: NotificationItemDto) => {
    const raw =
      notification.deepLink && isSafeDeepLink(notification.deepLink)
        ? notification.deepLink
        : notification.orderId
          ? buildV1DeepLink({ tab: 'orders', order: notification.orderId })
          : buildV1DeepLink({ tab: 'notifications', notification: notification.id });
    const target = resolveNotificationTarget(raw);
    if (!target) return;
    if (target.tab === 'notifications' && target.notificationId) {
      setDetail(null);
      void openDetailById(target.notificationId);
      return;
    }
    if (onNavigate) onNavigate(raw);
    else window.location.assign(raw);
  };

  const tabs = useMemo(
    () => [
      { key: 'ALL', label: t('All', '全部'), count: unreadCount ?? 0, testId: 'notifications-tab-all' },
      ...categories.map(category => ({
        key: category.id,
        label: zh ? category.labelZh : category.labelEn,
        count: category.unreadCount,
        testId: `notifications-tab-${category.id}`,
      })),
    ],
    [categories, unreadCount, zh, t]
  );

  if (!canRead) {
    return (
      <div className="fo-card mx-auto max-w-xl p-6 text-center" data-testid="notifications-permission-notice">
        <Bell className="mx-auto mb-2 h-6 w-6 text-[var(--muted)]" aria-hidden="true" />
        <h2 className="text-base font-bold">{t('Notifications are not available for this account', '当前账户无法查看通知')}</h2>
        <p className="mt-1 text-xs text-[var(--muted)]">
          {t('Viewing the message centre requires the notifications.read permission.', '查看消息中心需要 notifications.read 权限。')}
        </p>
      </div>
    );
  }

  return (
    <div data-testid="notifications-view" className="space-y-4">
      <PageHeader
        title={t('Message centre', '消息中心')}
        eyebrow={t('Notifications', '通知')}
        description={t(
          'Newest first, grouped by category. Opening a notification re-authorises it on the server; if you are no longer the owner of the customer or the item was removed, the detail is withheld. Reading a notification never completes a to-do — to-dos only disappear when the underlying business state changes.',
          '按时间倒序、按分类展示。打开通知时服务端会再次鉴权；若你已不是该客户当前负责人或内容已失效，将不显示详情。已读不会完成待办——待办只在真实业务状态变化后消失。'
        )}
        actions={
          <>
            <button
              type="button"
              onClick={() => {
                void loadCategories();
                void loadList({ reset: true });
                void getNotificationUnreadCount().then(result => setUnreadCount(result.unreadCount)).catch(() => undefined);
              }}
              disabled={loading}
              data-testid="notifications-refresh"
              className="fo-btn inline-flex min-h-[42px] items-center gap-1.5 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin motion-reduce:animate-none' : ''}`} aria-hidden="true" />
              {t('Refresh', '刷新')}
            </button>
            <button
              type="button"
              onClick={() => void openPreferences()}
              data-testid="notifications-preferences"
              className="fo-btn inline-flex min-h-[42px] items-center gap-1.5"
            >
              <Settings2 className="h-4 w-4" aria-hidden="true" />
              {t('Preferences', '通知偏好')}
            </button>
            <button
              type="button"
              onClick={() => void markAll()}
              disabled={markingAll}
              data-testid="notifications-mark-all"
              className="fo-btn fo-btn-primary inline-flex min-h-[42px] items-center gap-1.5 disabled:opacity-50"
            >
              <CheckCheck className="h-4 w-4" aria-hidden="true" />
              {markingAll ? t('Marking…', '标记中…') : t('Mark all read', '全部标为已读')}
            </button>
          </>
        }
      />

      {notice && (
        <InlineAlert tone="info" live="polite" testId="notifications-notice">
          {notice}
        </InlineAlert>
      )}
      {error && (
        <InlineAlert
          tone="danger"
          live="assertive"
          testId="notifications-error"
          action={
            <button type="button" onClick={() => void loadList({ reset: true })} className="fo-btn min-h-[36px]">
              {t('Retry', '重试')}
            </button>
          }
        >
          {error}
        </InlineAlert>
      )}

      <Tabs
        tabs={tabs}
        active={activeCategory}
        onChange={next => {
          setActiveCategory(next);
          setNotice('');
        }}
        ariaLabel={t('Notification categories', '通知分类')}
        testId="notifications-tabs"
        actions={
          <label className="flex min-h-[40px] cursor-pointer items-center gap-1.5 rounded-xl border border-[var(--line)] bg-white px-3 text-[11px] font-semibold text-[var(--muted)]">
            <input
              type="checkbox"
              checked={unreadOnly}
              onChange={event => setUnreadOnly(event.target.checked)}
              data-testid="notifications-unread-only"
              className="h-3.5 w-3.5 accent-[#ff681e]"
            />
            {t('Unread only', '只看未读')}
          </label>
        }
      />

      <DataTable<NotificationItemDto>
        testId="notifications-table"
        caption={t('Notifications', '通知')}
        loading={loading && items.length === 0}
        loadingLabel={t('Loading notifications…', '正在加载通知…')}
        rowTestId={item => `notification-row-${item.id}`}
        onRowOpen={item => void openDetailById(item.id)}
        columns={[
          {
            key: 'notification',
            header: t('Notification', '通知'),
            render: item => (
              <div className="flex min-w-0 items-start gap-2.5">
                <span aria-hidden="true" className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${item.isRead ? 'bg-transparent' : 'bg-[var(--orange)]'}`} />
                <div className="min-w-0">
                  <div className={`break-words text-xs ${item.isRead ? 'font-semibold text-[var(--ink-soft)]' : 'font-bold text-[var(--ink)]'}`}>
                    {item.title}
                  </div>
                  <div className="mt-0.5 line-clamp-2 break-words text-[11px] leading-snug text-[var(--muted)]">{item.body}</div>
                </div>
              </div>
            ),
          },
          {
            key: 'category',
            header: t('Category', '分类'),
            render: item => (
              <div className="flex flex-wrap items-center gap-1">
                <span className="rounded bg-[var(--subtle-bg)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--ink-soft)]">{categoryLabel(item.category)}</span>
                {item.mandatory && <StatusBadge value="mandatory" label={t('Required', '必达')} tone="orange" />}
              </div>
            ),
            hideOnMobile: true,
          },
          {
            key: 'time',
            header: t('Time', '时间'),
            render: item => <span className="whitespace-nowrap text-[11px]">{formatDateTime(item.createdAt, zh)}</span>,
          },
          {
            key: 'status',
            header: t('Read', '状态'),
            render: item => (
              <StatusBadge
                value={item.isRead ? 'read' : 'unread'}
                label={item.isRead ? t('Read', '已读') : t('Unread', '未读')}
                tone={item.isRead ? 'neutral' : 'orange'}
              />
            ),
            hideOnMobile: true,
          },
          {
            key: 'actions',
            header: '',
            align: 'right',
            render: item => (
              <div className="flex flex-wrap justify-end gap-1.5">
                <button
                  type="button"
                  onClick={event => {
                    event.stopPropagation();
                    void openDetailById(item.id);
                  }}
                  data-testid={`notification-open-${item.id}`}
                  className="fo-btn min-h-[34px] !px-2.5 !text-[11px]"
                >
                  {t('Open', '查看')}
                </button>
                {!item.isRead && (
                  <button
                    type="button"
                    disabled={busyId === item.id}
                    onClick={event => {
                      event.stopPropagation();
                      void markOne(item);
                    }}
                    data-testid={`notification-read-${item.id}`}
                    className="fo-btn min-h-[34px] !px-2.5 !text-[11px] disabled:opacity-40"
                  >
                    {busyId === item.id ? t('Saving…', '保存中…') : t('Mark read', '标为已读')}
                  </button>
                )}
              </div>
            ),
          },
        ]}
        rows={items}
        rowKey={item => item.id}
        footer={
          hasMore ? (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] text-[var(--muted)]">{t('Showing the newest notifications first.', '按时间倒序显示最新通知。')}</span>
              <button
                type="button"
                disabled={loadingMore}
                onClick={() => void loadList({ reset: false, cursor: nextCursor })}
                data-testid="notifications-load-more"
                className="fo-btn min-h-[38px] disabled:opacity-50"
              >
                {loadingMore ? t('Loading…', '加载中…') : t('Load more', '加载更多')}
              </button>
            </div>
          ) : undefined
        }
        empty={
          <EmptyState
            icon={<Bell className="h-5 w-5" />}
            title={unreadOnly ? t('No unread notifications', '暂无未读通知') : t('No notifications yet', '暂无通知')}
            description={
              activeCategory !== 'ALL'
                ? t('Try another category or view all notifications.', '可切换其他分类或查看全部通知。')
                : t('New order, payment, approval, inventory, security and system events will appear here.', '订单、财务、审批、库存、安全与系统事件会显示在这里。')
            }
            action={
              activeCategory !== 'ALL' || unreadOnly
                ? {
                    label: t('View all notifications', '查看全部通知'),
                    onClick: () => {
                      setActiveCategory('ALL');
                      setUnreadOnly(false);
                    },
                  }
                : { label: t('Refresh', '刷新'), onClick: () => void loadList({ reset: true }) }
            }
            testId="notifications-empty"
          />
        }
      />

      {/* Notification detail (re-authorised on open) */}
      <Modal
        open={detail !== null || detailLoading}
        onClose={() => setDetail(null)}
        title={detail?.title ?? t('Notification', '通知')}
        description={
          detail
            ? `${categoryLabel(detail.category)} · ${formatDateTime(detail.createdAt, zh)}${detail.mandatory ? ` · ${t('Required notification', '必达通知')}` : ''}`
            : undefined
        }
        size="md"
        testId="notification-detail-modal"
        footer={
          detail ? (
            <>
              <button type="button" onClick={() => setDetail(null)} className="fo-btn min-h-[42px]">
                {t('Close', '关闭')}
              </button>
              {detail.deepLink && isSafeDeepLink(detail.deepLink) && resolveNotificationTarget(detail.deepLink) && (
                <button
                  type="button"
                  onClick={() => openTarget(detail)}
                  data-testid="notification-detail-open-link"
                  className="fo-btn fo-btn-primary inline-flex min-h-[42px] items-center gap-1.5"
                >
                  <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                  {t('Open related page', '打开关联页面')}
                </button>
              )}
            </>
          ) : undefined
        }
      >
        {detailLoading && !detail ? (
          <div className="py-8 text-center text-xs text-[var(--muted)]">{t('Checking access and loading…', '正在校验权限并加载…')}</div>
        ) : detail ? (
          <div className="space-y-3" data-testid="notification-detail-body">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="rounded bg-[var(--subtle-bg)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--ink-soft)]">{categoryLabel(detail.category)}</span>
              <StatusBadge
                value={detail.isRead ? 'read' : 'unread'}
                label={detail.isRead ? t('Read', '已读') : t('Unread', '未读')}
                tone={detail.isRead ? 'neutral' : 'orange'}
              />
              {detail.mandatory && <StatusBadge value="mandatory" label={t('Required', '必达')} tone="orange" />}
            </div>
            <div className="whitespace-pre-wrap break-words rounded-xl border border-[var(--line)] bg-[var(--subtle-bg)] p-3 text-xs leading-relaxed text-[var(--ink-soft)]">
              {detail.body}
            </div>
            {detail.orderId && (
              <div className="text-[11px] text-[var(--muted)]">
                {t('Related order', '关联订单')}: <span className="font-mono">{detail.orderId}</span>
              </div>
            )}
            <p className="text-[11px] leading-relaxed text-[var(--muted)]">
              {t(
                'Opening the related page re-authorises access on the server. If you are no longer the current owner of the customer, access is denied. Reading this notification does not complete any to-do.',
                '打开关联页面时服务端会再次鉴权；若你已不是该客户当前负责人，将拒绝访问。阅读本通知不会完成任何待办。'
              )}
            </p>
          </div>
        ) : null}
      </Modal>

      {/* Notification preferences */}
      <Modal
        open={prefsOpen}
        onClose={() => {
          if (!prefsBusy) setPrefsOpen(false);
        }}
        title={t('Notification preferences', '通知偏好')}
        description={t(
          'Choose which optional categories are delivered in-app, by email or by WeCom group webhook. Mandatory categories and mandatory events cannot be disabled; email/WeCom channels take effect once P33/P34 configure real credentials (no external messages are sent in this release).',
          '可选择可选分类的站内、邮件或企业微信群通知。必达分类与必达事件不可关闭；邮件/企业微信通道在 P33/P34 配置真实凭据后生效（本版本不发送任何外部消息）。'
        )}
        size="lg"
        busy={prefsBusy}
        testId="notification-prefs-modal"
        footer={
          <>
            <button type="button" onClick={() => setPrefsOpen(false)} disabled={prefsBusy} className="fo-btn min-h-[42px] disabled:opacity-50">
              {t('Close', '关闭')}
            </button>
            <button
              type="button"
              onClick={() => void savePreferences()}
              disabled={prefsBusy || !prefs}
              data-testid="notification-prefs-save"
              className="fo-btn fo-btn-primary min-h-[42px] disabled:opacity-50"
            >
              {prefsBusy ? t('Saving…', '保存中…') : t('Save preferences', '保存偏好')}
            </button>
          </>
        }
      >
        {prefsLoading ? (
          <div className="py-8 text-center text-xs text-[var(--muted)]">{t('Loading preferences…', '正在加载偏好…')}</div>
        ) : prefsError ? (
          <ErrorState
            message={prefsError}
            onRetry={() => void openPreferences()}
            testId="notification-prefs-error"
          />
        ) : prefs ? (
          <div className="space-y-3" data-testid="notification-prefs-body">
            {prefsNotice && (
              <InlineAlert tone="success" live="polite" testId="notification-prefs-notice">
                {prefsNotice}
              </InlineAlert>
            )}
            {prefs.note && (
              <InlineAlert tone="info" testId="notification-prefs-note">
                {prefs.note}
              </InlineAlert>
            )}
            <div className="overflow-x-auto">
              <table className="fo-table w-full">
                <caption className="sr-only">{t('Notification preferences by category', '按分类的通知偏好')}</caption>
                <thead>
                  <tr>
                    <th scope="col">{t('Category', '分类')}</th>
                    <th scope="col">{t('In-app', '站内')}</th>
                    <th scope="col">{t('Email (P33)', '邮件（P33）')}</th>
                    <th scope="col">{t('WeCom (P33)', '企业微信（P33）')}</th>
                  </tr>
                </thead>
                <tbody>
                  {prefs.preferences.map(pref => (
                    <tr key={pref.category} data-testid={`notification-pref-row-${pref.category}`}>
                      <td>
                        <div className="flex flex-wrap items-center gap-1.5 font-semibold">
                          {categoryLabel(pref.category)}
                          {pref.locked && <StatusBadge value="mandatory" label={t('Required — cannot disable', '必达不可关闭')} tone="orange" />}
                          {!pref.locked && pref.hasMandatoryEvents && <StatusBadge value="mandatory" label={t('Some events required', '部分事件必达')} tone="warning" />}
                        </div>
                      </td>
                      <td>
                        <input
                          type="checkbox"
                          checked={pref.inAppEnabled}
                          disabled={pref.locked}
                          onChange={event => togglePref(pref.category, 'inAppEnabled', event.target.checked)}
                          aria-label={t(`In-app notifications for ${pref.category}`, `${pref.category} 站内通知`)}
                          data-testid={`notification-pref-in-app-${pref.category}`}
                          className="h-4 w-4 accent-[#ff681e] disabled:opacity-50"
                        />
                      </td>
                      <td>
                        <input
                          type="checkbox"
                          checked={pref.emailEnabled}
                          onChange={event => togglePref(pref.category, 'emailEnabled', event.target.checked)}
                          aria-label={t(`Email notifications for ${pref.category}`, `${pref.category} 邮件通知`)}
                          data-testid={`notification-pref-email-${pref.category}`}
                          className="h-4 w-4 accent-[#ff681e]"
                        />
                      </td>
                      <td>
                        <input
                          type="checkbox"
                          checked={pref.webhookEnabled}
                          onChange={event => togglePref(pref.category, 'webhookEnabled', event.target.checked)}
                          aria-label={t(`WeCom notifications for ${pref.category}`, `${pref.category} 企业微信通知`)}
                          data-testid={`notification-pref-webhook-${pref.category}`}
                          className="h-4 w-4 accent-[#ff681e]"
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-[11px] leading-relaxed text-[var(--muted)]">
              {t(
                'Mandatory events (settlement, deletion, permission changes, floor-price changes, inventory corrections, security and alerts) always bypass these switches. Turning off optional in-app notifications only hides optional events in that category.',
                '必达事件（核销、删除、权限变更、底价修改、库存更正、安全与告警）始终绕过这些开关。关闭可选站内通知只影响该分类的可选事件。'
              )}
            </p>
          </div>
        ) : null}
      </Modal>
    </div>
  );
};
