import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Bell, BellRing, CheckCheck, RefreshCw, X } from 'lucide-react';
import type { AuthUserDto } from '../../../auth/api';
import { useInternalLanguage } from '../../internalLanguage';
import {
  getNotificationDetail,
  getNotificationUnreadCount,
  listNotificationCategories,
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
} from '../../api/v1Ops';
import type { NotificationCategoryDto, NotificationItemDto } from '../../typesV1Ops';
import { errorCode, errorStatus, opsErrorMessage } from './errors';
import { buildV1DeepLink, isSafeDeepLink, resolveNotificationTarget } from './deepLink';
import { emitNotificationsChanged, onNotificationsChanged } from './notificationsEvents';
import { EmptyState } from './states';

const FALLBACK_CATEGORIES: NotificationCategoryDto[] = [
  { id: 'order', labelEn: 'Orders', labelZh: '订单', sortOrder: 10, unreadCount: 0 },
  { id: 'finance', labelEn: 'Finance', labelZh: '财务', sortOrder: 20, unreadCount: 0 },
  { id: 'approval', labelEn: 'Approvals', labelZh: '审批', sortOrder: 30, unreadCount: 0 },
  { id: 'inventory', labelEn: 'Inventory', labelZh: '库存', sortOrder: 40, unreadCount: 0 },
  { id: 'security', labelEn: 'Security', labelZh: '安全', sortOrder: 50, unreadCount: 0 },
  { id: 'system', labelEn: 'System', labelZh: '系统', sortOrder: 60, unreadCount: 0 },
];

export interface NotificationBellProps {
  user: AuthUserDto;
  /**
   * Optional navigation callback provided by the shell. When omitted, the
   * bell navigates with a same-origin deep link (`/?tab=...&order=<id>`).
   */
  onNavigate?: (link: string) => void;
  /** Poll interval in ms; `0` disables polling. Polling GETs never extend the idle session. */
  pollMs?: number;
  testId?: string;
  className?: string;
}

function formatTime(value: string, zh: boolean): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  try {
    return new Intl.DateTimeFormat(zh ? 'zh-CN' : 'en-GB', {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(date);
  } catch {
    return value;
  }
}

/**
 * P16 internal notification bell: unread count (0 hidden, 99+), newest-first
 * dropdown with category tabs, unread filter, mark-one/mark-all read, and
 * re-authorised deep-link navigation. If the count request fails no fake
 * number is shown; notification details are re-authorised on the server when
 * opened (404 → "no longer available", never leaking whether it existed).
 */
export const NotificationBell: React.FC<NotificationBellProps> = ({
  user,
  onNavigate,
  pollMs = 60_000,
  testId = 'notification-bell',
  className = '',
}) => {
  const { t: ti, language } = useInternalLanguage();
  const zh = language === 'zh';
  const t = (en: string, cn: string) => ti(en, cn);
  const canRead = user.permissions.includes('notifications.read');
  const [unreadCount, setUnreadCount] = useState<number | null>(null);
  const [countError, setCountError] = useState(false);
  const [open, setOpen] = useState(false);
  const [categories, setCategories] = useState<NotificationCategoryDto[]>(FALLBACK_CATEGORIES);
  const [activeCategory, setActiveCategory] = useState<string>('ALL');
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [items, setItems] = useState<NotificationItemDto[]>([]);
  const [itemsLoading, setItemsLoading] = useState(false);
  const [itemsError, setItemsError] = useState('');
  const [hasMore, setHasMore] = useState(false);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [openingId, setOpeningId] = useState<string | null>(null);
  const [markingAll, setMarkingAll] = useState(false);
  const [panelNotice, setPanelNotice] = useState('');
  const rootRef = useRef<HTMLDivElement>(null);
  const bellRef = useRef<HTMLButtonElement>(null);

  const loadCount = useCallback(async () => {
    try {
      const result = await getNotificationUnreadCount();
      setUnreadCount(typeof result.unreadCount === 'number' ? result.unreadCount : 0);
      setCountError(false);
    } catch {
      // No fake numbers: keep the last known count, or show no badge at all.
      setCountError(true);
    }
  }, []);

  const loadCategories = useCallback(async () => {
    try {
      const result = await listNotificationCategories();
      if (result.length) setCategories(result);
    } catch {
      /* keep fallback category labels */
    }
  }, []);

  const loadItems = useCallback(
    async (options: { reset: boolean; category: string; unreadOnly: boolean; cursor?: string | null }) => {
      if (options.reset) {
        setItemsLoading(true);
        setItemsError('');
      } else {
        setLoadingMore(true);
      }
      try {
        const result = await listNotifications({
          category: options.category === 'ALL' ? undefined : options.category,
          unread: options.unreadOnly ? true : undefined,
          limit: 20,
          cursor: options.cursor ?? undefined,
          locale: language === 'zh' ? 'zh' : 'en',
        });
        setItems(previous => (options.reset ? result.items : [...previous, ...result.items]));
        setHasMore(Boolean(result.hasMore));
        setNextCursor(result.nextCursor ?? null);
        if (typeof result.unreadCount === 'number') setUnreadCount(result.unreadCount);
        if (result.categoryUnreadCounts) {
          setCategories(previous =>
            previous.map(category => ({
              ...category,
              unreadCount: result.categoryUnreadCounts?.[category.id] ?? category.unreadCount,
            }))
          );
        }
      } catch (err) {
        setItemsError(opsErrorMessage(err, ti));
      } finally {
        setItemsLoading(false);
        setLoadingMore(false);
      }
    },
    [language, ti]
  );

  useEffect(() => {
    if (!canRead) return;
    void loadCount();
    if (pollMs <= 0) return;
    const timer = window.setInterval(() => void loadCount(), pollMs);
    const onVisible = () => {
      if (document.visibilityState === 'visible') void loadCount();
    };
    document.addEventListener('visibilitychange', onVisible);
    const off = onNotificationsChanged(detail => {
      if (typeof detail.unreadCount === 'number') setUnreadCount(detail.unreadCount);
      else void loadCount();
    });
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      off();
    };
  }, [canRead, loadCount, pollMs]);

  // Refresh when the panel opens or when the internal language changes while open.
  useEffect(() => {
    if (!open) return;
    void loadCategories();
    void loadItems({ reset: true, category: activeCategory, unreadOnly });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, activeCategory, unreadOnly, language]);

  // Close on Escape / outside click.
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setOpen(false);
        bellRef.current?.focus({ preventScroll: true });
      }
    };
    const onPointer = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onPointer);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onPointer);
    };
  }, [open]);

  const unreadByCategory = useMemo(() => {
    const map: Record<string, number> = {};
    for (const category of categories) map[category.id] = category.unreadCount ?? 0;
    return map;
  }, [categories]);

  const badge = unreadCount === null ? '' : unreadCount > 99 ? '99+' : unreadCount > 0 ? String(unreadCount) : '';
  const categoryLabel = (id: string) => {
    const found = categories.find(category => category.id === id);
    if (found) return zh ? found.labelZh : found.labelEn;
    return id;
  };

  const navigate = (link: string) => {
    setOpen(false);
    if (onNavigate) onNavigate(link);
    else window.location.assign(link);
  };

  const openNotification = async (item: NotificationItemDto) => {
    if (openingId) return;
    setOpeningId(item.id);
    setPanelNotice('');
    setItemsError('');
    try {
      // Re-authorisation happens on the server when the detail is opened.
      const detail = await getNotificationDetail(item.id, language === 'zh' ? 'zh' : 'en');
      const notification = detail.notification ?? item;
      if (!notification.isRead) {
        try {
          const readResult = await markNotificationRead(notification.id);
          setUnreadCount(readResult.unreadCount);
          if (typeof detail.unreadCount === 'number') setUnreadCount(readResult.unreadCount);
          setItems(previous =>
            previous.map(entry => (entry.id === notification.id ? { ...entry, isRead: true, readAt: readResult.notification?.readAt ?? new Date().toISOString() } : entry))
          );
          emitNotificationsChanged({ unreadCount: readResult.unreadCount });
        } catch {
          /* reading state is best-effort; navigation still re-authorises the target */
        }
      }
      const target =
        notification.deepLink && isSafeDeepLink(notification.deepLink)
          ? notification.deepLink
          : notification.orderId
            ? buildV1DeepLink({ tab: 'orders', order: notification.orderId })
            : buildV1DeepLink({ tab: 'notifications', notification: notification.id });
      const resolved = resolveNotificationTarget(target);
      if (!resolved) {
        setPanelNotice(t('This notification link is not available. Open the message centre instead.', '该通知链接不可用，请前往消息中心查看。'));
        return;
      }
      navigate(target);
    } catch (err) {
      const code = errorCode(err);
      if (code === 'notification_not_found' || code === 'notification_forbidden' || errorStatus(err) === 404) {
        // Reassigned owner / suspended / deleted: treated as no longer available.
        setPanelNotice(t('This notification is no longer available to your account.', '该通知已不可查看。'));
        setItems(previous => previous.filter(entry => entry.id !== item.id));
        void loadCount();
      } else {
        setItemsError(opsErrorMessage(err, ti));
      }
    } finally {
      setOpeningId(null);
    }
  };

  const markAll = async () => {
    if (markingAll) return;
    setMarkingAll(true);
    setItemsError('');
    setPanelNotice('');
    try {
      const result = await markAllNotificationsRead(activeCategory === 'ALL' ? undefined : activeCategory);
      setUnreadCount(result.unreadCount);
      setItems(previous => previous.map(entry => ({ ...entry, isRead: true })));
      setCategories(previous => previous.map(category => ({ ...category, unreadCount: activeCategory === 'ALL' ? 0 : category.id === activeCategory ? 0 : category.unreadCount })));
      emitNotificationsChanged({ unreadCount: result.unreadCount });
      void loadCategories();
    } catch (err) {
      setItemsError(opsErrorMessage(err, ti));
    } finally {
      setMarkingAll(false);
    }
  };

  if (!canRead) return null;

  return (
    <div ref={rootRef} className={`relative ${className}`} data-testid={testId}>
      <button
        ref={bellRef}
        type="button"
        onClick={() => setOpen(current => !current)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={`${testId}-panel`}
        aria-label={
          unreadCount && unreadCount > 0
            ? t(`Notifications, ${unreadCount} unread`, `通知，${unreadCount} 条未读`)
            : t('Notifications', '通知')
        }
        data-testid={`${testId}-button`}
        className="relative grid h-10 w-10 place-items-center rounded-[10px] border border-[var(--line)] bg-white text-[#4f5150] hover:bg-[var(--subtle-bg)]"
      >
        {unreadCount && unreadCount > 0 ? (
          <BellRing className="h-4 w-4" aria-hidden="true" />
        ) : (
          <Bell className="h-4 w-4" aria-hidden="true" />
        )}
        {badge && (
          <span
            data-testid="notification-bell-count"
            className="absolute -right-1.5 -top-1.5 grid h-[18px] min-w-[18px] place-items-center rounded-full bg-[var(--orange)] px-1 text-[9px] font-bold leading-none text-[var(--ink)]"
          >
            {badge}
          </span>
        )}
        {countError && !badge && (
          <span
            data-testid="notification-bell-count-error"
            aria-hidden="true"
            className="absolute -right-1 -top-1 h-2 w-2 rounded-full bg-amber-500"
          />
        )}
      </button>

      {open && (
        <div
          id={`${testId}-panel`}
          role="dialog"
          aria-label={t('Notifications', '通知')}
          data-testid="notification-panel"
          className="fixed inset-x-2 top-[72px] z-[70] flex max-h-[calc(100dvh-88px)] flex-col overflow-hidden rounded-2xl border border-[var(--line)] bg-white shadow-2xl sm:absolute sm:inset-x-auto sm:right-0 sm:top-full sm:mt-2 sm:w-[400px] sm:max-h-[70vh]"
        >
          <div className="flex items-center justify-between gap-2 border-b border-[var(--line)] px-3 py-2.5">
            <div className="flex items-center gap-2">
              <span className="text-sm font-bold">{t('Notifications', '通知')}</span>
              {unreadCount !== null && unreadCount > 0 && (
                <span className="rounded-full bg-[var(--orange-pale)] px-1.5 py-0.5 text-[10px] font-bold text-[var(--orange-deep)]">
                  {unreadCount} {t('unread', '未读')}
                </span>
              )}
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => void markAll()}
                disabled={markingAll}
                data-testid="notification-mark-all-read"
                className="inline-flex min-h-[34px] items-center gap-1 rounded-lg px-2 text-[11px] font-semibold text-[var(--muted)] hover:bg-[var(--subtle-bg)] hover:text-[var(--ink)] disabled:opacity-40"
              >
                <CheckCheck className="h-3.5 w-3.5" aria-hidden="true" />
                {markingAll ? t('Marking…', '标记中…') : t('Mark all read', '全部已读')}
              </button>
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label={t('Close notifications', '关闭通知')}
                data-testid="notification-close"
                className="grid h-8 w-8 place-items-center rounded-lg text-[var(--muted)] hover:bg-[var(--subtle-bg)]"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          </div>

          <div className="flex items-center gap-1 overflow-x-auto border-b border-[var(--line)] px-2 py-1.5" role="tablist" aria-label={t('Notification categories', '通知分类')}>
            <button
              type="button"
              role="tab"
              aria-selected={activeCategory === 'ALL'}
              onClick={() => setActiveCategory('ALL')}
              data-testid="notification-category-all"
              className={`flex min-h-[32px] shrink-0 items-center gap-1 rounded-lg px-2.5 text-[11px] font-bold ${
                activeCategory === 'ALL' ? 'bg-[var(--nav-active-bg)] text-white' : 'text-[var(--muted)] hover:bg-[var(--subtle-bg)]'
              }`}
            >
              {t('All', '全部')}
            </button>
            {categories.map(category => {
              const count = unreadByCategory[category.id] ?? 0;
              return (
                <button
                  key={category.id}
                  type="button"
                  role="tab"
                  aria-selected={activeCategory === category.id}
                  onClick={() => setActiveCategory(category.id)}
                  data-testid={`notification-category-${category.id}`}
                  className={`flex min-h-[32px] shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-2.5 text-[11px] font-bold ${
                    activeCategory === category.id ? 'bg-[var(--nav-active-bg)] text-white' : 'text-[var(--muted)] hover:bg-[var(--subtle-bg)]'
                  }`}
                >
                  {zh ? category.labelZh : category.labelEn}
                  {count > 0 && (
                    <span className={`rounded-full px-1 text-[9px] ${activeCategory === category.id ? 'bg-white/20' : 'bg-[var(--orange-pale)] text-[var(--orange-deep)]'}`}>
                      {count > 99 ? '99+' : count}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          <div className="flex items-center justify-between gap-2 border-b border-[var(--line)] px-3 py-1.5">
            <label className="flex min-h-[34px] cursor-pointer items-center gap-1.5 text-[11px] font-semibold text-[var(--muted)]">
              <input
                type="checkbox"
                checked={unreadOnly}
                onChange={event => setUnreadOnly(event.target.checked)}
                data-testid="notification-unread-only"
                className="h-3.5 w-3.5 accent-[#ff681e]"
              />
              {t('Unread only', '只看未读')}
            </label>
            <button
              type="button"
              onClick={() => {
                setPanelNotice('');
                void loadCategories();
                void loadItems({ reset: true, category: activeCategory, unreadOnly });
                void loadCount();
              }}
              data-testid="notification-refresh"
              className="inline-flex min-h-[32px] items-center gap-1 rounded-lg px-2 text-[11px] font-semibold text-[var(--muted)] hover:bg-[var(--subtle-bg)]"
            >
              <RefreshCw className={`h-3 w-3 ${itemsLoading ? 'animate-spin motion-reduce:animate-none' : ''}`} aria-hidden="true" />
              {t('Refresh', '刷新')}
            </button>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
            {panelNotice && (
              <div role="alert" data-testid="notification-panel-notice" className="m-3 rounded-xl border border-amber-200 bg-amber-50 p-2.5 text-[11px] text-amber-900">
                {panelNotice}
              </div>
            )}
            {itemsError && (
              <div role="alert" data-testid="notification-error" className="m-3 rounded-xl border border-rose-200 bg-rose-50 p-2.5 text-[11px] text-rose-900">
                {itemsError}
                <button type="button" onClick={() => void loadItems({ reset: true, category: activeCategory, unreadOnly })} className="ml-2 underline underline-offset-2">
                  {t('Retry', '重试')}
                </button>
              </div>
            )}
            {itemsLoading && items.length === 0 ? (
              <div className="py-8 text-center text-xs text-[var(--muted)]">{t('Loading notifications…', '正在加载通知…')}</div>
            ) : items.length === 0 ? (
              <EmptyState
                icon={<Bell className="h-5 w-5" />}
                title={unreadOnly ? t('No unread notifications', '暂无未读通知') : t('No notifications yet', '暂无通知')}
                description={activeCategory !== 'ALL' ? t('Try another category or view all.', '可切换其他分类或查看全部。') : undefined}
                testId="notification-empty"
                className="!border-0 !bg-transparent"
              />
            ) : (
              <ul className="divide-y divide-[var(--line)]" data-testid="notification-list">
                {items.map(item => {
                  const unread = !item.isRead;
                  return (
                    <li key={item.id}>
                      <button
                        type="button"
                        onClick={() => void openNotification(item)}
                        disabled={openingId !== null}
                        data-testid={`notification-item-${item.id}`}
                        className={`flex w-full items-start gap-2.5 px-3 py-2.5 text-left transition-colors hover:bg-[var(--subtle-bg)] disabled:opacity-60 ${
                          unread ? 'bg-[#fffaf6]' : ''
                        }`}
                      >
                        <span
                          aria-hidden="true"
                          className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${unread ? 'bg-[var(--orange)]' : 'bg-transparent'}`}
                        />
                        <span className="min-w-0 flex-1">
                          <span className="flex flex-wrap items-center gap-1.5">
                            <span className={`min-w-0 break-words text-xs ${unread ? 'font-bold text-[var(--ink)]' : 'font-semibold text-[var(--ink-soft)]'}`}>
                              {item.title}
                            </span>
                            {item.mandatory && (
                              <span className="rounded-full border border-orange-200 bg-orange-50 px-1.5 py-0.5 text-[9px] font-bold text-orange-900">
                                {t('Required', '必达')}
                              </span>
                            )}
                          </span>
                          <span className="mt-0.5 line-clamp-2 block break-words text-[11px] leading-snug text-[var(--muted)]">{item.body}</span>
                          <span className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px] text-[var(--muted)]">
                            <span className="rounded bg-[var(--subtle-bg)] px-1.5 py-0.5 font-semibold">{categoryLabel(item.category)}</span>
                            <span>{formatTime(item.createdAt, zh)}</span>
                            {openingId === item.id && <span>{t('Opening…', '打开中…')}</span>}
                          </span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
            {hasMore && (
              <div className="border-t border-[var(--line)] p-2 text-center">
                <button
                  type="button"
                  disabled={loadingMore}
                  onClick={() =>
                    void loadItems({ reset: false, category: activeCategory, unreadOnly, cursor: nextCursor })
                  }
                  data-testid="notification-load-more"
                  className="fo-btn min-h-[36px] !text-[11px] disabled:opacity-50"
                >
                  {loadingMore ? t('Loading…', '加载中…') : t('Load more', '加载更多')}
                </button>
                <div className="mt-1 text-[10px] text-[var(--muted)]">
                  {t('Showing the newest notifications first.', '按时间倒序显示最新通知。')}
                </div>
              </div>
            )}
          </div>

          <div className="border-t border-[var(--line)] bg-[var(--subtle-bg)]/60 px-3 py-2">
            <a
              href={buildV1DeepLink({ tab: 'notifications' })}
              onClick={event => {
                if (onNavigate) {
                  event.preventDefault();
                  navigate(buildV1DeepLink({ tab: 'notifications' }));
                }
              }}
              data-testid="notification-view-all"
              className="flex min-h-[36px] items-center justify-center gap-1 text-xs font-bold text-[var(--ink)] underline-offset-2 hover:underline"
            >
              {t('View all notifications', '查看全部通知')}
            </a>
          </div>
        </div>
      )}
    </div>
  );
};
