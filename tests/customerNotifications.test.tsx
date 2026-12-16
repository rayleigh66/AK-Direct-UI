// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('../src/real/api/v1Ops', async () => {
  const actual = await vi.importActual<typeof import('../src/real/api/v1Ops')>('../src/real/api/v1Ops');
  return {
    ...actual,
    listCustomerNotifications: vi.fn(),
    getCustomerUnreadCount: vi.fn(),
    getCustomerNotificationDetail: vi.fn(),
    markCustomerNotificationRead: vi.fn(),
    markAllCustomerNotificationsRead: vi.fn(),
  };
});

import { CustomerNotificationsView, CustomerNotificationBell } from '../src/real/views/v1Ops/CustomerNotifications';
import { CustomerLanguageProvider } from '../src/i18n/customerLanguage';
import * as opsApi from '../src/real/api/v1Ops';
import type { CustomerLocale } from '../src/i18n/customerMessages';

function expectText(element: Element | null, matcher: string | RegExp) {
  expect(element).toBeTruthy();
  const value = element?.textContent ?? '';
  if (typeof matcher === 'string') expect(value).toContain(matcher);
  else expect(value).toMatch(matcher);
}

const customerUser = {
  id: 'cu-1',
  type: 'customer' as const,
  username: 'AK000123A',
  displayName: 'AK000123A',
  companyId: 'company-1',
  roles: ['customer'],
  permissions: ['customer.self'],
  mustChangePassword: false,
};

const items = [
  {
    id: 'cn-1',
    category: 'order',
    eventType: 'ORDER_CONFIRMED',
    title: 'Order OD2612150001 confirmed',
    body: 'Your order has been confirmed and stock is reserved.',
    deepLink: '/?tab=orders&order=order-1',
    orderId: 'order-1',
    mandatory: false,
    createdAt: '2026-12-15T09:00:00.000Z',
    readAt: null,
    isRead: false,
  },
  {
    id: 'cn-2',
    category: 'finance',
    eventType: 'PAYMENT_SETTLED',
    title: 'Payment received',
    body: 'Your payment has been recorded and the order is settled.',
    deepLink: '/?tab=orders&order=order-2',
    orderId: 'order-2',
    mandatory: false,
    createdAt: '2026-12-14T09:00:00.000Z',
    readAt: '2026-12-14T10:00:00.000Z',
    isRead: true,
  },
];

function renderWithLocale(node: React.ReactNode, locale: CustomerLocale = 'en') {
  return render(
    <CustomerLanguageProvider active locale={locale} choose={() => undefined}>
      {node}
    </CustomerLanguageProvider>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  vi.mocked(opsApi.listCustomerNotifications).mockResolvedValue({
    items,
    unreadCount: 1,
    total: 2,
    hasMore: false,
    nextCursor: null,
    generatedAt: '2026-12-15T09:05:00.000Z',
  });
  vi.mocked(opsApi.getCustomerUnreadCount).mockResolvedValue({ unreadCount: 1 });
  vi.mocked(opsApi.markAllCustomerNotificationsRead).mockResolvedValue({ markedCount: 1, unreadCount: 0 });
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
});

describe('CustomerNotificationsView (P16 customer)', () => {
  it('renders four-language UI, opens a re-authorised notification and marks it read', async () => {
    vi.mocked(opsApi.getCustomerNotificationDetail).mockResolvedValue({ notification: items[0] });
    vi.mocked(opsApi.markCustomerNotificationRead).mockResolvedValue({
      notification: { ...items[0], isRead: true, readAt: '2026-12-15T09:10:00.000Z' },
      unreadCount: 0,
      alreadyRead: false,
    });
    const onNavigate = vi.fn();
    renderWithLocale(<CustomerNotificationsView user={customerUser} onNavigate={onNavigate} />, 'es');
    expect(await screen.findByTestId('customer-notifications-view')).toBeTruthy();
    expectText(screen.getByTestId('customer-notifications-view'), /Notificaciones/);
    await waitFor(() => expect(screen.getByTestId('customer-notification-cn-1')).toBeTruthy());
    // Title/body come from the server (already localized); UI labels are Spanish.
    expectText(screen.getByTestId('customer-notification-cn-1'), /Order OD2612150001 confirmed/);

    fireEvent.click(screen.getByTestId('customer-notification-open-cn-1'));
    expect(await screen.findByTestId('customer-notification-detail-modal')).toBeTruthy();
    await waitFor(() => expect(opsApi.getCustomerNotificationDetail).toHaveBeenCalledWith('cn-1'));
    await waitFor(() => expect(opsApi.markCustomerNotificationRead).toHaveBeenCalledWith('cn-1'));
    const openLink = await screen.findByTestId('customer-notification-detail-open-link');
    fireEvent.click(openLink);
    expect(onNavigate).toHaveBeenCalledWith('/?tab=orders&order=order-1');
  });

  it('shows a neutral message when a deep-linked notification is no longer available', async () => {
    vi.mocked(opsApi.getCustomerNotificationDetail).mockRejectedValue(
      Object.assign(new Error('not found'), { status: 404, code: 'notification_not_found', details: {} })
    );
    renderWithLocale(<CustomerNotificationsView user={customerUser} initialNotificationId="cn-old" />);
    await waitFor(() => expectText(screen.getByTestId('customer-notifications-notice'), /no longer available/i));
    expect(screen.queryByTestId('customer-notification-detail-modal')).toBeNull();
  });

  it('marks all read and shows the unread-only empty state without leaking internal fields', async () => {
    renderWithLocale(<CustomerNotificationsView user={customerUser} />);
    await waitFor(() => expect(screen.getByTestId('customer-notification-cn-1')).toBeTruthy());
    fireEvent.click(screen.getByTestId('customer-notifications-mark-all'));
    await waitFor(() => expect(opsApi.markAllCustomerNotificationsRead).toHaveBeenCalledTimes(1));

    vi.mocked(opsApi.listCustomerNotifications).mockResolvedValue({
      items: [],
      unreadCount: 0,
      total: 0,
      hasMore: false,
      nextCursor: null,
    });
    fireEvent.click(screen.getByTestId('customer-notifications-unread-only'));
    expect(await screen.findByTestId('customer-notifications-empty')).toBeTruthy();
    // Customer notifications never expose internal-only fields.
    const body = document.body.textContent ?? '';
    expect(body).not.toMatch(/internal note|credit|risk_state|audit/i);
  });
});

describe('CustomerNotificationBell (P16 customer)', () => {
  it('shows the unread badge, opens the newest items and navigates to the order', async () => {
    vi.mocked(opsApi.getCustomerNotificationDetail).mockResolvedValue({ notification: items[0] });
    vi.mocked(opsApi.markCustomerNotificationRead).mockResolvedValue({
      notification: { ...items[0], isRead: true, readAt: '2026-12-15T09:10:00.000Z' },
      unreadCount: 0,
      alreadyRead: false,
    });
    const onNavigate = vi.fn();
    renderWithLocale(<CustomerNotificationBell user={customerUser} onNavigate={onNavigate} pollMs={0} />, 'fr');
    await waitFor(() => expectText(screen.getByTestId('customer-notification-bell-count'), '1'));
    fireEvent.click(screen.getByTestId('customer-notification-bell-button'));
    expect(await screen.findByTestId('customer-notification-panel')).toBeTruthy();
    const item = await screen.findByTestId('customer-notification-item-cn-1');
    fireEvent.click(item);
    await waitFor(() => expect(onNavigate).toHaveBeenCalledWith('/?tab=orders&order=order-1'));
    expect(opsApi.getCustomerNotificationDetail).toHaveBeenCalledWith('cn-1');
    expect(opsApi.markCustomerNotificationRead).toHaveBeenCalledWith('cn-1');
  });
});
