/**
 * Lightweight same-tab sync for the P16 notification surfaces: marking a
 * notification read in the message centre refreshes the topbar bell without a
 * full page reload. Polling continues to cover cross-tab / server-side changes.
 */
export const NOTIFICATIONS_CHANGED_EVENT = 'aoking:notifications-changed';

export function emitNotificationsChanged(detail: { unreadCount?: number } = {}): void {
  if (typeof window === 'undefined') return;
  try {
    window.dispatchEvent(new CustomEvent(NOTIFICATIONS_CHANGED_EVENT, { detail }));
  } catch {
    /* CustomEvent is unavailable only in non-browser test shims */
  }
}

export function onNotificationsChanged(handler: (detail: { unreadCount?: number }) => void): () => void {
  if (typeof window === 'undefined') return () => undefined;
  const listener = (event: Event) => {
    const detail = (event as CustomEvent<{ unreadCount?: number }>).detail ?? {};
    handler(detail);
  };
  window.addEventListener(NOTIFICATIONS_CHANGED_EVENT, listener);
  return () => window.removeEventListener(NOTIFICATIONS_CHANGED_EVENT, listener);
}
