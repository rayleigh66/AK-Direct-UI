// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('../src/real/api/v1Ops', async () => {
  const actual = await vi.importActual<typeof import('../src/real/api/v1Ops')>('../src/real/api/v1Ops');
  return {
    ...actual,
    getNotificationUnreadCount: vi.fn(),
    listNotificationCategories: vi.fn(),
    listNotifications: vi.fn(),
    getNotificationDetail: vi.fn(),
    markNotificationRead: vi.fn(),
    markAllNotificationsRead: vi.fn(),
    getNotificationPreferences: vi.fn(),
    updateNotificationPreferences: vi.fn(),
    getAdminWorkbench: vi.fn(),
    getSalesWorkbench: vi.fn(),
  };
});

import { NotificationBell } from '../src/real/components/v1Ops/NotificationBell';
import { NotificationsView } from '../src/real/views/v1Ops/NotificationsView';
import { WorkbenchView } from '../src/real/views/v1Ops/WorkbenchView';
import * as opsApi from '../src/real/api/v1Ops';
import type { WorkbenchResponse } from '../src/real/typesV1Ops';

function expectText(element: Element | null, matcher: string | RegExp) {
  expect(element).toBeTruthy();
  const value = element?.textContent ?? '';
  if (typeof matcher === 'string') expect(value).toContain(matcher);
  else expect(value).toMatch(matcher);
}

const internalUser = {
  id: 'u-1',
  type: 'internal' as const,
  username: 'sales@aoking.example',
  displayName: 'Sam Sales',
  roles: ['sales'],
  permissions: ['notifications.read', 'sales.read_assigned', 'orders.delete.request'],
  mustChangePassword: false,
};

const adminUser = {
  ...internalUser,
  id: 'u-admin',
  roles: ['admin'],
  permissions: ['notifications.read', 'orders.read_all', 'sales.read_all'],
};

const categories = [
  { id: 'order', labelEn: 'Orders', labelZh: '订单', sortOrder: 10, unreadCount: 2 },
  { id: 'finance', labelEn: 'Finance', labelZh: '财务', sortOrder: 20, unreadCount: 0 },
  { id: 'approval', labelEn: 'Approvals', labelZh: '审批', sortOrder: 30, unreadCount: 1 },
  { id: 'inventory', labelEn: 'Inventory', labelZh: '库存', sortOrder: 40, unreadCount: 0 },
  { id: 'security', labelEn: 'Security', labelZh: '安全', sortOrder: 50, unreadCount: 0 },
  { id: 'system', labelEn: 'System', labelZh: '系统', sortOrder: 60, unreadCount: 0 },
];

const items = [
  {
    id: 'n-1',
    category: 'order',
    eventType: 'ORDER_SUBMITTED',
    title: 'New order OD2612150001',
    body: 'A new order is waiting for confirmation.',
    deepLink: '/?tab=orders&order=order-1',
    orderId: 'order-1',
    mandatory: false,
    createdAt: '2026-12-15T09:00:00.000Z',
    readAt: null,
    isRead: false,
  },
  {
    id: 'n-2',
    category: 'approval',
    eventType: 'ORDER_DELETE_REQUESTED',
    title: 'Delete request awaiting approval',
    body: 'A salesperson requested logical deletion.',
    deepLink: '/?tab=approvals&order=order-2',
    orderId: 'order-2',
    mandatory: true,
    createdAt: '2026-12-15T08:00:00.000Z',
    readAt: null,
    isRead: false,
  },
];

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  vi.mocked(opsApi.getNotificationUnreadCount).mockResolvedValue({ unreadCount: 3 });
  vi.mocked(opsApi.listNotificationCategories).mockResolvedValue(categories);
  vi.mocked(opsApi.listNotifications).mockResolvedValue({
    items,
    unreadCount: 3,
    categoryUnreadCounts: { order: 2, finance: 0, approval: 1, inventory: 0, security: 0, system: 0 },
    total: 2,
    hasMore: false,
    nextCursor: null,
    generatedAt: '2026-12-15T09:05:00.000Z',
  });
  vi.mocked(opsApi.markAllNotificationsRead).mockResolvedValue({ markedCount: 2, unreadCount: 0 });
  vi.mocked(opsApi.getNotificationPreferences).mockResolvedValue({
    preferences: [
      { category: 'order', inAppEnabled: true, emailEnabled: false, webhookEnabled: false, locked: false, hasMandatoryEvents: true },
      { category: 'security', inAppEnabled: true, emailEnabled: true, webhookEnabled: false, locked: true, hasMandatoryEvents: true },
    ],
    mandatoryEvents: ['ORDER_DELETED', 'SECURITY_ALERT'],
    note: 'Mandatory events always bypass preferences.',
  });
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
});

describe('NotificationBell (P16)', () => {
  it('shows the unread badge, lists newest-first items and opens a re-authorised deep link', async () => {
    vi.mocked(opsApi.getNotificationDetail).mockResolvedValue({ notification: { ...items[0], isRead: false }, unreadCount: 3 });
    vi.mocked(opsApi.markNotificationRead).mockResolvedValue({
      notification: { ...items[0], isRead: true, readAt: '2026-12-15T09:06:00.000Z' },
      unreadCount: 2,
      alreadyRead: false,
    });
    const onNavigate = vi.fn();
    render(<NotificationBell user={internalUser} onNavigate={onNavigate} pollMs={0} />);

    await waitFor(() => expectText(screen.getByTestId('notification-bell-count'), '3'));
    fireEvent.click(screen.getByTestId('notification-bell-button'));
    expect(await screen.findByTestId('notification-panel')).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId('notification-item-n-1')).toBeTruthy());
    expect(screen.getByTestId('notification-list').textContent?.indexOf('New order')).toBeLessThan(
      screen.getByTestId('notification-list').textContent?.indexOf('Delete request') ?? -1
    );

    fireEvent.click(screen.getByTestId('notification-item-n-1'));
    await waitFor(() => expect(onNavigate).toHaveBeenCalledWith('/?tab=orders&order=order-1'));
    expect(opsApi.getNotificationDetail).toHaveBeenCalledWith('n-1', 'en');
    expect(opsApi.markNotificationRead).toHaveBeenCalledWith('n-1');
    await waitFor(() => expect(screen.getByTestId('notification-bell-count').textContent).toBe('2'));
  });

  it('refuses to open a notification that the server no longer authorises (404) and removes it', async () => {
    vi.mocked(opsApi.getNotificationDetail).mockRejectedValue(
      Object.assign(new Error('not found'), { status: 404, code: 'notification_not_found', details: {} })
    );
    const onNavigate = vi.fn();
    render(<NotificationBell user={internalUser} onNavigate={onNavigate} pollMs={0} />);
    fireEvent.click(await screen.findByTestId('notification-bell-button'));
    const item = await screen.findByTestId('notification-item-n-1');
    fireEvent.click(item);
    expect(await screen.findByTestId('notification-panel-notice')).toBeTruthy();
    expectText(screen.getByTestId('notification-panel-notice'), /no longer available/i);
    expect(onNavigate).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByTestId('notification-item-n-1')).toBeNull());
  });

  it('marks all notifications read and updates the badge', async () => {
    render(<NotificationBell user={internalUser} onNavigate={vi.fn()} pollMs={0} />);
    await waitFor(() => expectText(screen.getByTestId('notification-bell-count'), '3'));
    fireEvent.click(screen.getByTestId('notification-bell-button'));
    await screen.findByTestId('notification-item-n-1');
    fireEvent.click(screen.getByTestId('notification-mark-all-read'));
    await waitFor(() => expect(opsApi.markAllNotificationsRead).toHaveBeenCalledWith(undefined));
    await waitFor(() => expect(screen.queryByTestId('notification-bell-count')).toBeNull());
  });

  it('renders nothing without notifications.read', () => {
    const { container } = render(
      <NotificationBell user={{ ...internalUser, permissions: [] }} onNavigate={vi.fn()} pollMs={0} />
    );
    expect(container.textContent).toBe('');
  });
});

describe('NotificationsView (P16 message centre)', () => {
  it('deep-links to a notification, re-authorises it, marks it read and shows the detail with its link', async () => {
    vi.mocked(opsApi.getNotificationDetail).mockResolvedValue({ notification: { ...items[1], isRead: false }, unreadCount: 3 });
    vi.mocked(opsApi.markNotificationRead).mockResolvedValue({
      notification: { ...items[1], isRead: true, readAt: '2026-12-15T09:07:00.000Z' },
      unreadCount: 2,
      alreadyRead: false,
    });
    render(<NotificationsView user={internalUser} initialNotificationId="n-2" />);
    expect(await screen.findByTestId('notification-detail-modal')).toBeTruthy();
    await waitFor(() => expect(opsApi.getNotificationDetail).toHaveBeenCalledWith('n-2', 'en'));
    await waitFor(() => expect(opsApi.markNotificationRead).toHaveBeenCalledWith('n-2'));
    expect(await screen.findByTestId('notification-detail-open-link')).toBeTruthy();
  });

  it('shows a neutral message for an unavailable deep-linked notification', async () => {
    vi.mocked(opsApi.getNotificationDetail).mockRejectedValue(
      Object.assign(new Error('forbidden'), { status: 404, code: 'notification_not_found', details: {} })
    );
    render(<NotificationsView user={internalUser} initialNotificationId="n-old" />);
    await waitFor(() => expectText(screen.getByTestId('notifications-notice'), /no longer available/i));
    expect(screen.queryByTestId('notification-detail-modal')).toBeNull();
  });

  it('marks all read respecting the selected category, and protects mandatory preferences', async () => {
    render(<NotificationsView user={internalUser} />);
    await waitFor(() => expect(screen.getByTestId('notifications-tab-order')).toBeTruthy());
    await screen.findByTestId('notification-row-n-1');

    // Mark all read in the order category only.
    fireEvent.click(screen.getByTestId('notifications-tab-order'));
    await waitFor(() => expect(opsApi.listNotifications).toHaveBeenLastCalledWith(expect.objectContaining({ category: 'order' })));
    fireEvent.click(screen.getByTestId('notifications-mark-all'));
    await waitFor(() => expect(opsApi.markAllNotificationsRead).toHaveBeenCalledWith('order'));

    // Preferences: locked security category cannot disable in-app; order can.
    fireEvent.click(screen.getByTestId('notifications-preferences'));
    const prefBody = await screen.findByTestId('notification-prefs-body');
    expect(prefBody).toBeTruthy();
    const locked = screen.getByTestId('notification-pref-in-app-security') as HTMLInputElement;
    expect(locked.disabled).toBe(true);
    const orderToggle = screen.getByTestId('notification-pref-in-app-order') as HTMLInputElement;
    expect(orderToggle.disabled).toBe(false);
    fireEvent.click(orderToggle);
    fireEvent.click(screen.getByTestId('notification-prefs-save'));
    await waitFor(() =>
      expect(opsApi.updateNotificationPreferences).toHaveBeenCalledWith(
        expect.arrayContaining([expect.objectContaining({ category: 'order', inAppEnabled: false })])
      )
    );
  });
});

describe('WorkbenchView (P16)', () => {
  const workbench: WorkbenchResponse = {
    scope: 'all',
    generatedAt: '2026-12-15T09:10:00.000Z',
    counts: {
      pending_confirmation: 2,
      price_approval: 1,
      pending_payment: 1,
      reservation_expiring: 1,
      reservation_overdue: 0,
      pending_dispatch: 1,
      dispatch_overdue: 0,
      customer_followup: 1,
      order_delete_approval: 1,
      customer_account_approval: 0,
      inventory_correction_approval: 0,
      total: 8,
    },
    items: [
      {
        id: 'pending_confirmation:order-1',
        kind: 'pending_confirmation',
        title: 'Order OD2612150001 waiting for confirmation',
        titleZh: '订单 OD2612150001 待确认',
        orderId: 'order-1',
        orderNo: 'OD2612150001',
        customerName: 'Acme',
        dueAt: null,
        urgency: 'normal',
        link: '/?tab=orders&order=order-1',
      },
      {
        id: 'reservation_overdue:order-2',
        kind: 'reservation_overdue',
        title: 'Reservation overdue for OD2612140002',
        titleZh: '订单 OD2612140002 预留已超期',
        orderId: 'order-2',
        orderNo: 'OD2612140002',
        customerName: 'Beta',
        dueAt: '2026-12-14T08:00:00.000Z',
        urgency: 'overdue',
        link: '/?tab=orders&order=order-2',
      },
    ],
    hasMore: false,
  };

  it('renders real counts, filters by clicking a card, and opens the order deep link', async () => {
    vi.mocked(opsApi.getAdminWorkbench).mockResolvedValue(workbench);
    const onNavigate = vi.fn();
    render(<WorkbenchView user={adminUser} onNavigate={onNavigate} />);
    expect(await screen.findByTestId('workbench-view')).toBeTruthy();
    await waitFor(() => expectText(screen.getByTestId('workbench-count-pending_confirmation'), '2'));
    expectText(screen.getByTestId('workbench-count-order_delete_approval'), '1');
    expectText(screen.getByTestId('workbench-total'), /8/);
    expect(screen.getByTestId('workbench-list').textContent).toContain('OD2612150001');

    // Clicking a stat card filters the to-do list (real derived counts).
    fireEvent.click(screen.getByTestId('workbench-card-reservation_overdue'));
    await waitFor(() => expect(screen.queryByTestId('workbench-todo-pending_confirmation:order-1')).toBeNull());
    expect(screen.getByTestId('workbench-todo-reservation_overdue:order-2')).toBeTruthy();

    fireEvent.click(screen.getByTestId('workbench-open-reservation_overdue:order-2'));
    expect(onNavigate).toHaveBeenCalledWith('/?tab=orders&order=order-2');
  });

  it('uses the self-scoped sales workbench and shows the empty state', async () => {
    vi.mocked(opsApi.getSalesWorkbench).mockResolvedValue({
      scope: 'self',
      generatedAt: '2026-12-15T09:10:00.000Z',
      counts: { pending_confirmation: 0, total: 0 },
      items: [],
      hasMore: false,
    });
    render(<WorkbenchView user={internalUser} onNavigate={vi.fn()} />);
    expect(await screen.findByTestId('workbench-empty')).toBeTruthy();
    expect(opsApi.getSalesWorkbench).toHaveBeenCalled();
    expect(opsApi.getAdminWorkbench).not.toHaveBeenCalled();
    expectText(screen.getByTestId('workbench-scope'), /My customers/);
  });
});
