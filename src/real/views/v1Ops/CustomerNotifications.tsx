import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Bell, BellRing, CheckCheck, ExternalLink, RefreshCw, X } from 'lucide-react';
import type { AuthUserDto } from '../../../auth/api';
import { useCustomerLanguage } from '../../../i18n/customerLanguage';
import { securityText } from '../../components/v1Ops/customerSecurityMessages';
import {
  getCustomerNotificationDetail,
  getCustomerUnreadCount,
  listCustomerNotifications,
  markAllCustomerNotificationsRead,
  markCustomerNotificationRead,
} from '../../api/v1Ops';
import type { NotificationItemDto } from '../../typesV1Ops';
import { Modal } from '../../components/v1Ops/Modal';
import { EmptyState } from '../../components/v1Ops/states';
import { errorCode, errorStatus } from '../../components/v1Ops/errors';
import { buildV1DeepLink, isSafeDeepLink, resolveNotificationTarget } from '../../components/v1Ops/deepLink';
import { emitNotificationsChanged, onNotificationsChanged } from '../../components/v1Ops/notificationsEvents';

/**
 * P16 customer notifications: public company events only (order submitted,
 * confirmed, paid/settled, shipped, delivered, cancelled, refunded...). Titles
 * and bodies are localized by the server in the customer's account language;
 * the surrounding UI is four-language here. Deep links are ID-only and the
 * target page re-authorises. There are no mandatory/preference switches for
 * customers in V1.
 */

function formatTime(value: string, locale: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  try {
    return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(date);
  } catch {
    return value;
  }
}

function customerTarget(item: NotificationItemDto): string {
  if (item.deepLink && isSafeDeepLink(item.deepLink)) return item.deepLink;
  if (item.orderId) return buildV1DeepLink({ tab: 'orders', order: item.orderId });
  return buildV1DeepLink({ tab: 'notifications', notification: item.id });
}

function navigateTo(link: string, onNavigate?: (link: string) => void) {
  if (onNavigate) onNavigate(link);
  else window.location.assign(link);
}

export interface CustomerNotificationsViewProps {
  user: AuthUserDto;
  /** `/?tab=notifications&notification=<id>` deep link; re-authorised on open. */
  initialNotificationId?: string | null;
  onNavigate?: (link: string) => void;
}

/** Customer message centre (four languages; only public company events). */
export const CustomerNotificationsView: React.FC<CustomerNotificationsViewProps> = ({
  initialNotificationId,
  onNavigate,
}) => {
  const { locale } = useCustomerLanguage();
  const L = (en: string) => securityText(locale, en);
  const [items, setItems] = useState<NotificationItemDto[]>([]);
  const [unreadCount, setUnreadCount] = useState<number | null>(null);
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [hasMore, setHasMore] = useState(false);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [markingAll, setMarkingAll] = useState(false);
  const [detail, setDetail] = useState<NotificationItemDto | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const load = useCallback(
    async (options: { append?: boolean; cursor?: string | null; unread?: boolean } = {}) => {
      if (options.append) setLoadingMore(true);
      else setLoading(true);
      if (!options.append) setError('');
      try {
        const result = await listCustomerNotifications({
          unread: (options.unread ?? unreadOnly) ? true : undefined,
          limit: 20,
          cursor: options.cursor ?? undefined,
        });
        setItems(previous => (options.append ? [...previous, ...result.items] : result.items));
        setUnreadCount(result.unreadCount);
        setHasMore(Boolean(result.hasMore));
        setNextCursor(result.nextCursor ?? null);
      } catch {
        setError(L('Notifications could not be loaded.'));
      } finally {
        setLoading(false);
        setLoadingMore(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [unreadOnly, locale]
  );

  const openDetail = useCallback(
    async (notificationId: string) => {
      setDetailLoading(true);
      setError('');
      setNotice('');
      try {
        const result = await getCustomerNotificationDetail(notificationId);
        const notification = result.notification;
        setDetail(notification);
        if (!notification.isRead) {
          try {
            const read = await markCustomerNotificationRead(notificationId);
            setUnreadCount(read.unreadCount);
            setItems(previous =>
              previous.map(entry =>
                entry.id === notificationId
                  ? { ...entry, isRead: true, readAt: read.notification?.readAt ?? new Date().toISOString() }
                  : entry
              )
            );
            emitNotificationsChanged({ unreadCount: read.unreadCount });
          } catch {
            /* detail is visible; read state can be retried from the list */
          }
        }
      } catch (err) {
        const code = errorCode(err);
        if (code === 'notification_not_found' || code === 'notification_forbidden' || errorStatus(err) === 404) {
          setNotice(L('This notification is no longer available.'));
          setDetail(null);
          void load();
        } else if (code === 'account_inactive' || code === 'customer_inactive' || code === 'company_inactive') {
          setNotice(L('This notification is no longer available.'));
        } else {
          setError(L('Notifications could not be loaded.'));
        }
      } finally {
        setDetailLoading(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [load, locale]
  );

  useEffect(() => {
    void load();
    void getCustomerUnreadCount()
      .then(result => setUnreadCount(result.unreadCount))
      .catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [unreadOnly, locale]);

  useEffect(() => {
    if (!initialNotificationId) return;
    void openDetail(initialNotificationId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialNotificationId]);

  useEffect(() => {
    const off = onNotificationsChanged(detailEvent => {
      if (typeof detailEvent.unreadCount === 'number') setUnreadCount(detailEvent.unreadCount);
    });
    return off;
  }, []);

  const markOne = async (item: NotificationItemDto) => {
    if (busyId) return;
    setBusyId(item.id);
    setError('');
    try {
      const read = await markCustomerNotificationRead(item.id);
      setUnreadCount(read.unreadCount);
      setItems(previous =>
        previous.map(entry =>
          entry.id === item.id ? { ...entry, isRead: true, readAt: read.notification?.readAt ?? new Date().toISOString() } : entry
        )
      );
      emitNotificationsChanged({ unreadCount: read.unreadCount });
    } catch (err) {
      if (errorCode(err) === 'notification_not_found' || errorStatus(err) === 404) {
        setNotice(L('This notification is no longer available.'));
        void load();
      } else {
        setError(L('Notifications could not be loaded.'));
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
      const result = await markAllCustomerNotificationsRead();
      setUnreadCount(result.unreadCount);
      setItems(previous => previous.map(entry => ({ ...entry, isRead: true })));
      emitNotificationsChanged({ unreadCount: result.unreadCount });
    } catch {
      setError(L('Notifications could not be loaded.'));
    } finally {
      setMarkingAll(false);
    }
  };

  const detailTarget = detail ? customerTarget(detail) : null;
  const detailCanOpen = detailTarget && resolveNotificationTarget(detailTarget);

  return (
    <div data-testid="customer-notifications-view" className="mx-auto w-full max-w-3xl space-y-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="fo-page-title">{L('Notifications')}</h1>
          <p className="mt-1 text-xs leading-relaxed text-[var(--muted)]">
            {locale === 'zh-CN'
              ? '仅显示本企业的公开订单动态；点击通知时服务端会再次校验访问权限。'
              : locale === 'es'
                ? 'Solo se muestran las novedades públicas de su empresa. El acceso se comprueba de nuevo al abrir cada notificación.'
                : locale === 'fr'
                  ? 'Seules les actualités publiques de votre entreprise sont affichées. L’accès est vérifié à nouveau à l’ouverture.'
                  : 'Only your company’s public order updates are shown. Access is checked again on the server when a notification is opened.'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setNotice('');
              void load();
              void getCustomerUnreadCount().then(result => setUnreadCount(result.unreadCount)).catch(() => undefined);
            }}
            disabled={loading}
            data-testid="customer-notifications-refresh"
            className="fo-btn inline-flex min-h-[42px] items-center gap-1.5 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin motion-reduce:animate-none' : ''}`} aria-hidden="true" />
            {L('Refresh')}
          </button>
          <button
            type="button"
            onClick={() => void markAll()}
            disabled={markingAll}
            data-testid="customer-notifications-mark-all"
            className="fo-btn fo-btn-primary inline-flex min-h-[42px] items-center gap-1.5 disabled:opacity-50"
          >
            <CheckCheck className="h-4 w-4" aria-hidden="true" />
            {markingAll ? L('Saving…') : L('Mark all read')}
          </button>
        </div>
      </header>

      {notice && (
        <div role="alert" data-testid="customer-notifications-notice" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
          {notice}
        </div>
      )}
      {error && (
        <div role="alert" data-testid="customer-notifications-error" className="flex flex-wrap items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-900">
          <span className="flex-1">{error}</span>
          <button type="button" onClick={() => void load()} className="fo-btn min-h-[36px]">
            {L('Retry')}
          </button>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <label className="flex min-h-[40px] cursor-pointer items-center gap-1.5 rounded-xl border border-[var(--line)] bg-white px-3 text-[11px] font-semibold text-[var(--muted)]">
          <input
            type="checkbox"
            checked={unreadOnly}
            onChange={event => setUnreadOnly(event.target.checked)}
            data-testid="customer-notifications-unread-only"
            className="h-3.5 w-3.5 accent-[#ff681e]"
          />
          {L('Unread only')}
        </label>
        {unreadCount !== null && unreadCount > 0 && (
          <span className="text-[11px] font-semibold text-[var(--muted)]" data-testid="customer-notifications-unread">
            {unreadCount} {L('Unread')}
          </span>
        )}
      </div>

      {loading && items.length === 0 ? (
        <div className="fo-card py-10 text-center text-xs text-[var(--muted)]" data-testid="customer-notifications-loading">
          {L('Loading notifications…')}
        </div>
      ) : items.length === 0 ? (
        <EmptyState
          icon={<Bell className="h-5 w-5" />}
          title={unreadOnly ? L('No unread notifications') : L('No notifications yet')}
          description={unreadOnly ? undefined : L('No notifications yet. Order and payment updates will appear here.')}
          action={
            unreadOnly
              ? { label: L('View all notifications'), onClick: () => setUnreadOnly(false) }
              : { label: L('Refresh'), onClick: () => void load() }
          }
          testId="customer-notifications-empty"
        />
      ) : (
        <ul className="space-y-2.5" data-testid="customer-notifications-list">
          {items.map(item => (
            <li key={item.id} data-testid={`customer-notification-${item.id}`}>
              <div className={`fo-card flex flex-wrap items-start gap-3 p-3.5 ${item.isRead ? '' : '!border-[var(--orange)]/40'}`}>
                <span aria-hidden="true" className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${item.isRead ? 'bg-transparent' : 'bg-[var(--orange)]'}`} />
                <div className="min-w-0 flex-1">
                  <button
                    type="button"
                    onClick={() => void openDetail(item.id)}
                    data-testid={`customer-notification-open-${item.id}`}
                    className="block w-full text-left"
                  >
                    <div className={`break-words text-sm ${item.isRead ? 'font-semibold text-[var(--ink-soft)]' : 'font-bold text-[var(--ink)]'}`}>
                      {item.title}
                    </div>
                    <div className="mt-1 line-clamp-2 break-words text-xs leading-relaxed text-[var(--muted)]">{item.body}</div>
                  </button>
                  <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[10px] text-[var(--muted)]">
                    <span>{formatTime(item.createdAt, locale)}</span>
                    <span
                      className={`rounded-full border px-1.5 py-0.5 font-bold ${
                        item.isRead ? 'border-slate-200 bg-slate-100 text-slate-600' : 'border-orange-200 bg-orange-50 text-orange-900'
                      }`}
                    >
                      {item.isRead ? L('Read') : L('Unread')}
                    </span>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void openDetail(item.id)}
                    data-testid={`customer-notification-view-${item.id}`}
                    className="fo-btn min-h-[36px] !px-2.5 !text-[11px]"
                  >
                    {L('Open')}
                  </button>
                  {!item.isRead && (
                    <button
                      type="button"
                      disabled={busyId === item.id}
                      onClick={() => void markOne(item)}
                      data-testid={`customer-notification-read-${item.id}`}
                      className="fo-btn min-h-[36px] !px-2.5 !text-[11px] disabled:opacity-40"
                    >
                      {busyId === item.id ? L('Saving…') : L('Mark read')}
                    </button>
                  )}
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}

      {hasMore && (
        <div className="text-center">
          <button
            type="button"
            disabled={loadingMore}
            onClick={() => void load({ append: true, cursor: nextCursor })}
            data-testid="customer-notifications-load-more"
            className="fo-btn min-h-[40px] disabled:opacity-50"
          >
            {loadingMore ? L('Loading…') : L('Load more')}
          </button>
        </div>
      )}

      <p className="text-[11px] leading-relaxed text-[var(--muted)]">{L('Showing the newest notifications first.')}</p>

      <Modal
        open={detail !== null || detailLoading}
        onClose={() => setDetail(null)}
        title={detail?.title ?? L('Notifications')}
        description={detail ? formatTime(detail.createdAt, locale) : undefined}
        size="md"
        testId="customer-notification-detail-modal"
        footer={
          detail ? (
            <>
              <button type="button" onClick={() => setDetail(null)} className="fo-btn min-h-[42px]">
                {L('Close')}
              </button>
              {detailCanOpen && detailTarget && (
                <button
                  type="button"
                  onClick={() => {
                    setDetail(null);
                    navigateTo(detailTarget, onNavigate);
                  }}
                  data-testid="customer-notification-detail-open-link"
                  className="fo-btn fo-btn-primary inline-flex min-h-[42px] items-center gap-1.5"
                >
                  <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                  {detail.orderId ? L('Open order') : L('Open related page')}
                </button>
              )}
            </>
          ) : undefined
        }
      >
        {detailLoading && !detail ? (
          <div className="py-8 text-center text-xs text-[var(--muted)]">{L('Loading…')}</div>
        ) : detail ? (
          <div className="space-y-3" data-testid="customer-notification-detail-body">
            <div className="whitespace-pre-wrap break-words rounded-xl border border-[var(--line)] bg-[var(--subtle-bg)] p-3 text-xs leading-relaxed text-[var(--ink-soft)]">
              {detail.body}
            </div>
            <p className="text-[11px] leading-relaxed text-[var(--muted)]">
              {locale === 'zh-CN'
                ? '打开关联页面时服务端会再次校验您的企业访问权限。'
                : locale === 'es'
                  ? 'El acceso de su empresa se comprueba de nuevo en el servidor al abrir la página relacionada.'
                  : locale === 'fr'
                    ? 'L’accès de votre entreprise est vérifié à nouveau sur le serveur à l’ouverture de la page associée.'
                    : 'Your company’s access is checked again on the server when the related page opens.'}
            </p>
          </div>
        ) : null}
      </Modal>
    </div>
  );
};

export interface CustomerNotificationBellProps {
  user: AuthUserDto;
  onNavigate?: (link: string) => void;
  pollMs?: number;
  testId?: string;
}

/**
 * Customer header notification bell (optional, four languages): unread count
 * (0 hidden, 99+), newest-first dropdown, mark-all and re-authorised deep
 * links. Polling GETs never extend the idle session.
 */
export const CustomerNotificationBell: React.FC<CustomerNotificationBellProps> = ({
  onNavigate,
  pollMs = 60_000,
  testId = 'customer-notification-bell',
}) => {
  const { locale } = useCustomerLanguage();
  const L = (en: string) => securityText(locale, en);
  const [unreadCount, setUnreadCount] = useState<number | null>(null);
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<NotificationItemDto[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [openingId, setOpeningId] = useState<string | null>(null);
  const [markingAll, setMarkingAll] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  const loadCount = useCallback(async () => {
    try {
      const result = await getCustomerUnreadCount();
      setUnreadCount(result.unreadCount);
    } catch {
      /* never show a fake count */
    }
  }, []);

  const loadItems = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const result = await listCustomerNotifications({ limit: 10 });
      setItems(result.items);
      setUnreadCount(result.unreadCount);
    } catch {
      setError(L('Notifications could not be loaded.'));
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [locale]);

  useEffect(() => {
    void loadCount();
    if (pollMs <= 0) return;
    const timer = window.setInterval(() => void loadCount(), pollMs);
    const off = onNotificationsChanged(detail => {
      if (typeof detail.unreadCount === 'number') setUnreadCount(detail.unreadCount);
      else void loadCount();
    });
    return () => {
      window.clearInterval(timer);
      off();
    };
  }, [loadCount, pollMs]);

  useEffect(() => {
    if (!open) return;
    setNotice('');
    void loadItems();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, locale]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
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

  const openNotification = async (item: NotificationItemDto) => {
    if (openingId) return;
    setOpeningId(item.id);
    setNotice('');
    setError('');
    try {
      const result = await getCustomerNotificationDetail(item.id);
      const notification = result.notification;
      if (!notification.isRead) {
        try {
          const read = await markCustomerNotificationRead(notification.id);
          setUnreadCount(read.unreadCount);
          setItems(previous => previous.map(entry => (entry.id === notification.id ? { ...entry, isRead: true } : entry)));
          emitNotificationsChanged({ unreadCount: read.unreadCount });
        } catch {
          /* reading is best-effort; the target page re-authorises */
        }
      }
      setOpen(false);
      navigateTo(customerTarget(notification), onNavigate);
    } catch (err) {
      const code = errorCode(err);
      if (code === 'notification_not_found' || code === 'notification_forbidden' || errorStatus(err) === 404 || code === 'account_inactive') {
        setNotice(L('This notification is no longer available.'));
        setItems(previous => previous.filter(entry => entry.id !== item.id));
        void loadCount();
      } else {
        setError(L('Notifications could not be loaded.'));
      }
    } finally {
      setOpeningId(null);
    }
  };

  const markAll = async () => {
    if (markingAll) return;
    setMarkingAll(true);
    setError('');
    try {
      const result = await markAllCustomerNotificationsRead();
      setUnreadCount(result.unreadCount);
      setItems(previous => previous.map(entry => ({ ...entry, isRead: true })));
      emitNotificationsChanged({ unreadCount: result.unreadCount });
    } catch {
      setError(L('Notifications could not be loaded.'));
    } finally {
      setMarkingAll(false);
    }
  };

  const badge = unreadCount === null ? '' : unreadCount > 99 ? '99+' : unreadCount > 0 ? String(unreadCount) : '';

  return (
    <div ref={rootRef} className="relative" data-testid={testId}>
      <button
        type="button"
        onClick={() => setOpen(current => !current)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={unreadCount && unreadCount > 0 ? `${L('Notifications')} (${unreadCount})` : L('Notifications')}
        data-testid={`${testId}-button`}
        className="relative grid h-10 w-10 place-items-center rounded-[10px] border border-[var(--line)] bg-white text-[#4f5150] hover:bg-[var(--subtle-bg)]"
      >
        {unreadCount && unreadCount > 0 ? <BellRing className="h-4 w-4" aria-hidden="true" /> : <Bell className="h-4 w-4" aria-hidden="true" />}
        {badge && (
          <span
            data-testid="customer-notification-bell-count"
            className="absolute -right-1.5 -top-1.5 grid h-[18px] min-w-[18px] place-items-center rounded-full bg-[var(--orange)] px-1 text-[9px] font-bold leading-none text-[var(--ink)]"
          >
            {badge}
          </span>
        )}
      </button>
      {open && (
        <div
          role="dialog"
          aria-label={L('Notifications')}
          data-testid="customer-notification-panel"
          className="fixed inset-x-2 top-[72px] z-[70] flex max-h-[calc(100dvh-88px)] flex-col overflow-hidden rounded-2xl border border-[var(--line)] bg-white shadow-2xl sm:absolute sm:inset-x-auto sm:right-0 sm:top-full sm:mt-2 sm:w-[360px] sm:max-h-[70vh]"
        >
          <div className="flex items-center justify-between gap-2 border-b border-[var(--line)] px-3 py-2.5">
            <span className="text-sm font-bold">{L('Notifications')}</span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => void markAll()}
                disabled={markingAll}
                data-testid="customer-notification-mark-all-read"
                className="inline-flex min-h-[34px] items-center gap-1 rounded-lg px-2 text-[11px] font-semibold text-[var(--muted)] hover:bg-[var(--subtle-bg)] disabled:opacity-40"
              >
                <CheckCheck className="h-3.5 w-3.5" aria-hidden="true" />
                {markingAll ? L('Saving…') : L('Mark all read')}
              </button>
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label={L('Close')}
                data-testid="customer-notification-close"
                className="grid h-8 w-8 place-items-center rounded-lg text-[var(--muted)] hover:bg-[var(--subtle-bg)]"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
            {notice && (
              <div role="alert" data-testid="customer-notification-panel-notice" className="m-3 rounded-xl border border-amber-200 bg-amber-50 p-2.5 text-[11px] text-amber-900">
                {notice}
              </div>
            )}
            {error && (
              <div role="alert" data-testid="customer-notification-error" className="m-3 rounded-xl border border-rose-200 bg-rose-50 p-2.5 text-[11px] text-rose-900">
                {error}
                <button type="button" onClick={() => void loadItems()} className="ml-2 underline underline-offset-2">
                  {L('Retry')}
                </button>
              </div>
            )}
            {loading && items.length === 0 ? (
              <div className="py-8 text-center text-xs text-[var(--muted)]">{L('Loading notifications…')}</div>
            ) : items.length === 0 ? (
              <EmptyState icon={<Bell className="h-5 w-5" />} title={L('No notifications yet')} description={L('No notifications yet. Order and payment updates will appear here.')} className="!border-0 !bg-transparent" testId="customer-notification-empty" />
            ) : (
              <ul className="divide-y divide-[var(--line)]" data-testid="customer-notification-list">
                {items.map(item => (
                  <li key={item.id}>
                    <button
                      type="button"
                      onClick={() => void openNotification(item)}
                      disabled={openingId !== null}
                      data-testid={`customer-notification-item-${item.id}`}
                      className={`flex w-full items-start gap-2.5 px-3 py-2.5 text-left hover:bg-[var(--subtle-bg)] disabled:opacity-60 ${item.isRead ? '' : 'bg-[#fffaf6]'}`}
                    >
                      <span aria-hidden="true" className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${item.isRead ? 'bg-transparent' : 'bg-[var(--orange)]'}`} />
                      <span className="min-w-0 flex-1">
                        <span className={`block break-words text-xs ${item.isRead ? 'font-semibold text-[var(--ink-soft)]' : 'font-bold'}`}>{item.title}</span>
                        <span className="mt-0.5 line-clamp-2 block break-words text-[11px] leading-snug text-[var(--muted)]">{item.body}</span>
                        <span className="mt-1 block text-[10px] text-[var(--muted)]">{formatTime(item.createdAt, locale)}</span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="border-t border-[var(--line)] bg-[var(--subtle-bg)]/60 px-3 py-2">
            <a
              href={buildV1DeepLink({ tab: 'notifications' })}
              onClick={event => {
                if (onNavigate) {
                  event.preventDefault();
                  setOpen(false);
                  onNavigate(buildV1DeepLink({ tab: 'notifications' }));
                }
              }}
              data-testid="customer-notification-view-all"
              className="flex min-h-[36px] items-center justify-center text-xs font-bold text-[var(--ink)] underline-offset-2 hover:underline"
            >
              {L('View all notifications')}
            </a>
          </div>
        </div>
      )}
    </div>
  );
};
