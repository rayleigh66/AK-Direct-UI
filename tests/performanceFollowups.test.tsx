// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('../src/real/api/v1Analytics', async () => {
  const actual = await vi.importActual<typeof import('../src/real/api/v1Analytics')>('../src/real/api/v1Analytics');
  return {
    ...actual,
    getAnalyticsPerformance: vi.fn(),
    getAnalyticsCustomers: vi.fn(),
    listAdminSalesTargets: vi.fn(),
    listSalesSalesTargets: vi.fn(),
    upsertSalesTarget: vi.fn(),
    createAnalyticsExport: vi.fn(),
    createAuditExport: vi.fn(),
    listExportJobs: vi.fn(),
    downloadExportJob: vi.fn(),
    listFollowups: vi.fn(),
    createFollowup: vi.fn(),
    updateFollowup: vi.fn(),
    completeFollowup: vi.fn(),
    listCustomerNotesForInternal: vi.fn(),
    createCustomerNote: vi.fn(),
    updateCustomerNote: vi.fn(),
    listCustomerNoteVersions: vi.fn(),
  };
});

vi.mock('../src/real/api/v1Ops', async () => {
  const actual = await vi.importActual<typeof import('../src/real/api/v1Ops')>('../src/real/api/v1Ops');
  return {
    ...actual,
    listSalespersonOptions: vi.fn(),
    listCompanyOptionsForAdmin: vi.fn(),
    listCompanyOptionsForSales: vi.fn(),
  };
});

import { PerformanceTargetsView } from '../src/real/views/v1Analytics/PerformanceTargetsView';
import { FollowUpsView } from '../src/real/views/v1Analytics/FollowUpsView';
import { InternalLanguageProvider } from '../src/real/internalLanguage';
import * as analyticsApi from '../src/real/api/v1Analytics';
import * as opsApi from '../src/real/api/v1Ops';
import { AuthApiError } from '../src/auth/api';

function expectText(element: Element | null, matcher: string | RegExp) {
  expect(element).toBeTruthy();
  const value = element?.textContent ?? '';
  if (typeof matcher === 'string') expect(value).toContain(matcher);
  else expect(value).toMatch(matcher);
}

const now = new Date();
const YEAR = now.getUTCFullYear();
const MONTH = now.getUTCMonth();
const MONTH_START = new Date(Date.UTC(YEAR, MONTH, 1)).toISOString().slice(0, 10);
const NEXT_MONTH_START = new Date(Date.UTC(YEAR, MONTH + 1, 1)).toISOString().slice(0, 10);
const PREV_MONTH_START = new Date(Date.UTC(YEAR, MONTH - 1, 1)).toISOString().slice(0, 10);
const QUARTER = Math.floor(MONTH / 3) + 1;
const QUARTER_START = `${YEAR}-${String((QUARTER - 1) * 3 + 1).padStart(2, '0')}-01`;
const NEXT_QUARTER_START = new Date(Date.UTC(YEAR, (QUARTER - 1) * 3 + 3, 1)).toISOString().slice(0, 10);

const manager = {
  id: 'mgr-1',
  type: 'internal' as const,
  username: 'manager@aoking.example',
  displayName: 'Morgan Manager',
  roles: ['manager'],
  permissions: ['analytics.read', 'analytics.export', 'orders.read_all', 'sales.read_all', 'targets.manage', 'followups.write'],
  mustChangePassword: false,
};
const salesUser = {
  id: 'sales-1',
  type: 'internal' as const,
  username: 'sam@aoking.example',
  displayName: 'Sam Sales',
  roles: ['sales'],
  permissions: ['analytics.read', 'followups.write', 'sales.read_assigned'],
  mustChangePassword: false,
};

const performance = {
  scope: 'all' as const,
  period: { from: MONTH_START, to: NEXT_MONTH_START },
  rows: [
    { salesUserId: 'sales-1', salesName: 'Sam Sales', netPerformanceCents: 18000000, orderNetReceiptCents: 19000000, offlinePurchaseCents: 1000000, refundReversalCents: -2000000, rank: 1 },
    { salesUserId: 'sales-2', salesName: 'Nina Sales', netPerformanceCents: 9000000, orderNetReceiptCents: 9000000, offlinePurchaseCents: 0, refundReversalCents: 0, rank: 2 },
    { salesUserId: 'sales-3', salesName: 'Omar Sales', netPerformanceCents: 1000000, orderNetReceiptCents: 1000000, offlinePurchaseCents: 0, refundReversalCents: 0, rank: 3 },
  ],
  teamRanking: [
    { rank: 1, salesName: 'Sam Sales', netPerformanceCents: 18000000, isSelf: true },
    { rank: 2, salesName: 'Nina Sales', netPerformanceCents: 9000000, isSelf: false },
    { rank: 3, salesName: 'Omar Sales', netPerformanceCents: 1000000, isSelf: false },
  ],
  generatedAt: '2026-12-16T05:00:00.000Z',
  notes: ['Ranking shows only rank, name and net performance.'],
};

const salesPerformance = {
  scope: 'self' as const,
  period: { from: MONTH_START, to: NEXT_MONTH_START },
  rows: [performance.rows[0]],
  teamRanking: performance.teamRanking,
  generatedAt: '2026-12-16T05:00:00.000Z',
  notes: performance.notes,
};

const samTarget = {
  id: 't-1',
  salesUserId: 'sales-1',
  salesName: 'Sam Sales',
  periodType: 'MONTH' as const,
  periodStart: MONTH_START,
  periodEnd: NEXT_MONTH_START,
  targetAmountCents: 20000000,
  currency: 'USD',
  note: 'Focus on reorders',
  netPerformanceCents: 18000000,
  achievementPercent: 90,
  remainingCents: 2000000,
};
const oldTarget = {
  id: 't-old',
  salesUserId: 'sales-1',
  salesName: 'Sam Sales',
  periodType: 'MONTH' as const,
  periodStart: PREV_MONTH_START,
  periodEnd: MONTH_START,
  targetAmountCents: 10000000,
  currency: 'USD',
  note: 'Previous month',
  netPerformanceCents: 10000000,
  achievementPercent: 100,
  remainingCents: 0,
};
const quarterTarget = {
  id: 't-q',
  salesUserId: 'sales-2',
  salesName: 'Nina Sales',
  periodType: 'QUARTER' as const,
  periodStart: QUARTER_START,
  periodEnd: NEXT_QUARTER_START,
  targetAmountCents: 30000000,
  currency: 'USD',
  note: 'Quarter target',
  netPerformanceCents: 9000000,
  achievementPercent: 30,
  remainingCents: 21000000,
};

const companies = [
  { id: 'cust-1', customerCode: 'C000001', shortName: 'Acme Trading', status: 'active', assignedSalesUserId: 'sales-1' },
  { id: 'cust-2', customerCode: 'C000002', shortName: 'Beta Imports', status: 'active', assignedSalesUserId: 'sales-1' },
];

const activityReport = {
  scope: 'all' as const,
  period: { from: MONTH_START, to: NEXT_MONTH_START },
  page: 1,
  pageSize: 10,
  total: 1,
  hasMore: false,
  rows: [
    {
      customerId: 'cust-1',
      customerCode: 'C000001',
      customerName: 'Acme Trading',
      countryAlpha3: 'USA',
      companyStatus: 'active' as const,
      salesUserId: 'sales-1',
      salesName: 'Sam Sales',
      activityStatus: 'ACTIVE' as const,
      lastPurchaseAt: '2026-12-10T00:00:00.000Z',
      daysSinceLastPurchase: 6,
      ordersInPeriod: 2,
      confirmedAmountInPeriodCents: 120000,
      purchase12mCents: 500000,
      netPerformanceInPeriodCents: 120000,
    },
  ],
  activityCounts: { NEW: 0, ACTIVE: 1, AT_RISK: 0, DORMANT: 0 },
  thresholds: { activeDays: 30, dormantDays: 90 },
  generatedAt: '2026-12-16T05:00:00.000Z',
  notes: [],
};

const followups = [
  {
    id: 'f-1',
    companyId: 'cust-1',
    salesUserId: 'sales-1',
    salesName: 'Sam Sales',
    followupType: 'CALL' as const,
    content: 'Call about reorder plan',
    nextContactAt: new Date(Date.now() - 86400000).toISOString(),
    status: 'OPEN' as const,
    createdByUserId: 'mgr-1',
    createdByLabel: 'manager',
    createdAt: '2026-12-10T08:00:00.000Z',
    updatedAt: '2026-12-10T08:00:00.000Z',
    completedAt: null,
    completedByLabel: null,
  },
  {
    id: 'f-2',
    companyId: 'cust-1',
    salesUserId: 'sales-1',
    salesName: 'Sam Sales',
    followupType: 'EMAIL' as const,
    content: 'Sent catalogue update',
    nextContactAt: null,
    status: 'DONE' as const,
    createdByUserId: 'mgr-1',
    createdByLabel: 'manager',
    createdAt: '2026-12-08T08:00:00.000Z',
    updatedAt: '2026-12-09T08:00:00.000Z',
    completedAt: '2026-12-09T08:00:00.000Z',
    completedByLabel: 'manager',
  },
];

const notes = [
  {
    id: 'n-1',
    companyId: 'cust-1',
    orderId: null,
    visibility: 'INTERNAL' as const,
    content: 'Internal: customer prefers air freight',
    version: 1,
    createdByUserId: 'mgr-1',
    createdByLabel: 'manager',
    updatedByUserId: 'mgr-1',
    updatedByLabel: 'manager',
    createdAt: '2026-12-09T08:00:00.000Z',
    updatedAt: '2026-12-09T08:00:00.000Z',
  },
  {
    id: 'n-2',
    companyId: 'cust-1',
    orderId: null,
    visibility: 'CUSTOMER' as const,
    content: 'Your order is scheduled for Friday.',
    version: 2,
    createdByUserId: 'mgr-1',
    createdByLabel: 'manager',
    updatedByUserId: 'mgr-1',
    updatedByLabel: 'manager',
    createdAt: '2026-12-08T08:00:00.000Z',
    updatedAt: '2026-12-11T08:00:00.000Z',
  },
];

function renderTargets(user = manager, initialTab?: 'targets' | 'ranking') {
  const onNavigate = vi.fn();
  render(
    <InternalLanguageProvider userKey={user.username}>
      <PerformanceTargetsView user={user} onNavigate={onNavigate} initialTab={initialTab} />
    </InternalLanguageProvider>
  );
  return onNavigate;
}

function renderFollowups(user = manager, initialCompanyId?: string) {
  const onNavigate = vi.fn();
  render(
    <InternalLanguageProvider userKey={user.username}>
      <FollowUpsView user={user} initialCompanyId={initialCompanyId} onNavigate={onNavigate} />
    </InternalLanguageProvider>
  );
  return onNavigate;
}

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  vi.mocked(analyticsApi.getAnalyticsPerformance).mockResolvedValue(performance);
  vi.mocked(analyticsApi.getAnalyticsCustomers).mockResolvedValue(activityReport);
  vi.mocked(analyticsApi.listAdminSalesTargets).mockResolvedValue([samTarget, oldTarget, quarterTarget] as never);
  vi.mocked(analyticsApi.listSalesSalesTargets).mockResolvedValue([samTarget] as never);
  vi.mocked(analyticsApi.upsertSalesTarget).mockResolvedValue({ target: { ...samTarget, id: 't-new' } } as never);
  vi.mocked(opsApi.listSalespersonOptions).mockResolvedValue([
    { id: 'sales-1', name: 'Sam Sales', email: 'sam@aoking.example' },
    { id: 'sales-2', name: 'Nina Sales', email: 'nina@aoking.example' },
    { id: 'sales-3', name: 'Omar Sales', email: 'omar@aoking.example' },
  ] as never);
  vi.mocked(analyticsApi.createAnalyticsExport).mockResolvedValue({
    export: {
      id: 'exp-1',
      reportType: 'ANALYTICS_PERFORMANCE',
      format: 'CSV',
      scope: 'ALL',
      status: 'completed',
      requestedByUserId: 'mgr-1',
      requestedByLabel: 'manager',
      params: {},
      rowCount: 3,
      byteSize: 100,
      sha256: 'b'.repeat(64),
      expiresAt: '2026-12-23T05:00:00.000Z',
      completedAt: '2026-12-16T05:00:00.000Z',
      createdAt: '2026-12-16T05:00:00.000Z',
      errorCode: null,
      downloadPath: '/api/admin/exports/exp-1/download',
    },
    idempotentReplay: false,
  });
  vi.mocked(analyticsApi.listExportJobs).mockResolvedValue({ exports: [], limit: 50, offset: 0 });
  vi.mocked(analyticsApi.downloadExportJob).mockResolvedValue('aoking-performance.csv');
  vi.mocked(opsApi.listCompanyOptionsForAdmin).mockResolvedValue(companies as never);
  vi.mocked(opsApi.listCompanyOptionsForSales).mockResolvedValue(companies as never);
  vi.mocked(analyticsApi.listFollowups).mockResolvedValue(followups as never);
  vi.mocked(analyticsApi.createFollowup).mockResolvedValue({ ...followups[0], id: 'f-new', content: 'Discuss new catalogue' } as never);
  vi.mocked(analyticsApi.updateFollowup).mockResolvedValue({ ...followups[0], content: 'Updated follow-up' } as never);
  vi.mocked(analyticsApi.completeFollowup).mockResolvedValue({ ...followups[0], status: 'DONE' } as never);
  vi.mocked(analyticsApi.listCustomerNotesForInternal).mockResolvedValue(notes as never);
  vi.mocked(analyticsApi.createCustomerNote).mockResolvedValue({ ...notes[1], id: 'n-new' } as never);
  vi.mocked(analyticsApi.updateCustomerNote).mockResolvedValue({ ...notes[1], version: 3 } as never);
  vi.mocked(analyticsApi.listCustomerNoteVersions).mockResolvedValue([
    { noteId: 'n-2', version: 1, content: 'Your order is scheduled for Thursday.', changeNote: 'created', changedByUserId: 'mgr-1', changedByLabel: 'manager', createdAt: '2026-12-08T08:00:00.000Z' },
    { noteId: 'n-2', version: 2, content: 'Your order is scheduled for Friday.', changeNote: 'clarified date', changedByUserId: 'mgr-1', changedByLabel: 'manager', createdAt: '2026-12-11T08:00:00.000Z' },
  ] as never);
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
});

describe('PerformanceTargetsView (P31)', () => {
  it('manager: shows current-period targets + achievement, lists salespeople without a target, and upserts via PUT', async () => {
    renderTargets();
    expect(await screen.findByTestId('performance-view')).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId('targets-table')).toBeTruthy());
    expectText(screen.getByTestId('targets-row-t-1'), 'Sam Sales');
    expectText(screen.getByTestId('targets-row-t-1'), '$200,000.00');
    expectText(screen.getByTestId('targets-row-t-1'), '$180,000.00');
    expectText(screen.getByTestId('targets-achievement-t-1'), '90%');
    expectText(screen.getByTestId('targets-row-t-1'), '$20,000.00');
    // Only the selected period's target is listed (old month is hidden).
    expect(screen.queryByTestId('targets-row-t-old')).toBeNull();

    // Nina and Omar have no target for the selected period.
    await waitFor(() => expect(screen.getByTestId('targets-missing-card')).toBeTruthy());
    expect(screen.getByTestId('targets-missing-sales-2')).toBeTruthy();
    expect(screen.getByTestId('targets-missing-sales-3')).toBeTruthy();

    // Open the create modal prefilled for Nina.
    fireEvent.click(screen.getByTestId('targets-missing-set-sales-2'));
    expect(await screen.findByTestId('targets-modal')).toBeTruthy();
    expect((screen.getByTestId('targets-form-sales') as HTMLSelectElement).value).toBe('sales-2');
    expect((screen.getByTestId('targets-form-month') as HTMLInputElement).value).toBe(MONTH_START.slice(0, 7));

    // Invalid amount is rejected client-side.
    fireEvent.change(screen.getByTestId('targets-form-amount'), { target: { value: 'abc' } });
    fireEvent.submit(document.getElementById('targets-form') as HTMLFormElement);
    expect(await screen.findByTestId('targets-form-error')).toBeTruthy();
    expect(analyticsApi.upsertSalesTarget).not.toHaveBeenCalled();

    fireEvent.change(screen.getByTestId('targets-form-amount'), { target: { value: '120000.50' } });
    fireEvent.change(screen.getByTestId('targets-form-note'), { target: { value: 'New quarter push' } });
    fireEvent.submit(document.getElementById('targets-form') as HTMLFormElement);
    await waitFor(() =>
      expect(analyticsApi.upsertSalesTarget).toHaveBeenCalledWith({
        salesUserId: 'sales-2',
        periodType: 'MONTH',
        periodStart: MONTH_START,
        targetAmountCents: 12000050,
        note: 'New quarter push',
      })
    );
    expectText(await screen.findByTestId('targets-notice'), /Target saved/);
  });

  it('manager: ranking joins targets and shows “No target set” (never 0%) for members without a target; quarter switch refetches', async () => {
    renderTargets(manager, 'ranking');
    expect(await screen.findByTestId('ranking-table')).toBeTruthy();
    await waitFor(() => expectText(screen.getByTestId('ranking-achievement-1'), '90%'));
    expectText(screen.getByTestId('ranking-row-2'), /Nina Sales/);
    expectText(screen.getByTestId('ranking-achievement-2'), 'No target set');
    expectText(screen.getByTestId('ranking-row-3'), /Omar Sales/);
    expectText(screen.getByTestId('ranking-achievement-3'), 'No target set');
    expectText(screen.getByTestId('ranking-row-1'), '$200,000.00');
    expectText(screen.getByTestId('ranking-notes'), /only rank, name and net performance/);
    expect(analyticsApi.getAnalyticsPerformance).toHaveBeenCalledWith('all', { from: MONTH_START, to: NEXT_MONTH_START, limit: 200 });

    // Switch to quarter: both targets and the performance window follow.
    vi.mocked(analyticsApi.getAnalyticsPerformance).mockResolvedValue({
      ...performance,
      period: { from: QUARTER_START, to: NEXT_QUARTER_START },
    });
    fireEvent.click(screen.getByTestId('targets-period-type-quarter'));
    await waitFor(() => expect(analyticsApi.listAdminSalesTargets).toHaveBeenLastCalledWith({ periodType: 'QUARTER' }));
    await waitFor(() =>
      expect(analyticsApi.getAnalyticsPerformance).toHaveBeenLastCalledWith('all', { from: QUARTER_START, to: NEXT_QUARTER_START, limit: 200 })
    );
    await waitFor(() => expectText(screen.getByTestId('ranking-achievement-2'), '30%'));
    expectText(screen.getByTestId('ranking-achievement-1'), 'No target set');
    expectText(screen.getByTestId('targets-period-label'), /Quarter/);
  });

  it('sales: self targets only (no create/edit), own achievement card, team ranking with achievement', async () => {
    vi.mocked(analyticsApi.getAnalyticsPerformance).mockResolvedValue(salesPerformance);
    renderTargets(salesUser);
    expect(await screen.findByTestId('performance-view')).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId('targets-table')).toBeTruthy());
    expectText(screen.getByTestId('targets-row-t-1'), 'Sam Sales');
    expectText(screen.getByTestId('targets-achievement-t-1'), '90%');
    expect(screen.getByTestId('targets-sales-scope')).toBeTruthy();
    expect(screen.queryByTestId('targets-create')).toBeNull();
    expect(screen.queryByTestId('targets-edit-t-1')).toBeNull();
    expect(screen.queryByTestId('targets-missing-card')).toBeNull();
    expect(analyticsApi.listSalesSalesTargets).toHaveBeenCalledWith({ periodType: 'MONTH' });
    expect(analyticsApi.listAdminSalesTargets).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('performance-tab-ranking'));
    expect(await screen.findByTestId('ranking-table')).toBeTruthy();
    await waitFor(() => expectText(screen.getByTestId('ranking-achievement-1'), '90%'));
    expectText(screen.getByTestId('ranking-achievement-2'), 'No target set');
    expectText(screen.getByTestId('performance-my-net'), '$180,000.00');
    expectText(screen.getByTestId('performance-my-target'), '$200,000.00');
    expectText(screen.getByTestId('performance-my-achievement'), '90%');
    // No export button without analytics.export.
    expect(screen.queryByTestId('export-ranking-run')).toBeNull();
  });

  it('sales without a target: explicit “No target set” warning, never 0%', async () => {
    vi.mocked(analyticsApi.getAnalyticsPerformance).mockResolvedValue(salesPerformance);
    vi.mocked(analyticsApi.listSalesSalesTargets).mockResolvedValue([]);
    renderTargets(salesUser);
    expect(await screen.findByTestId('targets-own-missing')).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId('targets-empty')).toBeTruthy());
    fireEvent.click(screen.getByTestId('performance-tab-ranking'));
    await screen.findByTestId('ranking-table');
    await waitFor(() => expectText(screen.getByTestId('ranking-achievement-1'), 'No target set'));
    expectText(screen.getByTestId('performance-my-target'), 'No target set');
    expectText(screen.getByTestId('performance-my-achievement'), 'No target set');
  });
});

describe('FollowUpsView (P31 CRM)', () => {
  it('shows customer activity, follow-up status/overdue, and creates/edits/completes follow-ups', async () => {
    renderFollowups();
    expect(await screen.findByTestId('followups-view')).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId('followups-list')).toBeTruthy());
    expect(analyticsApi.listFollowups).toHaveBeenCalledWith('all', 'cust-1', { status: undefined });
    const f1 = screen.getByTestId('followup-card-f-1');
    expectText(f1, 'Call about reorder plan');
    expectText(f1, 'Overdue');
    expectText(screen.getByTestId('followup-card-f-2'), 'Done');
    // Customer activity classification + thresholds note.
    await waitFor(() => expectText(screen.getByTestId('followups-activity-status'), 'Active'));
    expectText(screen.getByTestId('followups-activity'), /never changes the tier/);

    // Complete an open follow-up explicitly.
    fireEvent.click(screen.getByTestId('followup-complete-f-1'));
    await waitFor(() => expect(analyticsApi.completeFollowup).toHaveBeenCalledWith('all', 'f-1'));
    expectText(await screen.findByTestId('followups-notice'), /Follow-up completed/);

    // Edit: clears the next-contact date (sent as null) and updates content.
    fireEvent.click(screen.getByTestId('followup-edit-f-1'));
    expect(await screen.findByTestId('followup-modal')).toBeTruthy();
    expect((screen.getByTestId('followup-form-content') as HTMLTextAreaElement).value).toBe('Call about reorder plan');
    fireEvent.change(screen.getByTestId('followup-form-content'), { target: { value: 'Updated follow-up' } });
    fireEvent.change(screen.getByTestId('followup-form-next'), { target: { value: '' } });
    fireEvent.submit(document.getElementById('followup-form') as HTMLFormElement);
    await waitFor(() =>
      expect(analyticsApi.updateFollowup).toHaveBeenCalledWith('all', 'cust-1', 'f-1', {
        followupType: 'CALL',
        content: 'Updated follow-up',
        nextContactAt: null,
      })
    );

    // Create a new follow-up with a next-contact date (09:00 UTC on that date).
    fireEvent.click(screen.getByTestId('followup-create'));
    await screen.findByTestId('followup-modal');
    fireEvent.change(screen.getByTestId('followup-form-type'), { target: { value: 'MESSAGE' } });
    fireEvent.change(screen.getByTestId('followup-form-content'), { target: { value: 'Discuss new catalogue' } });
    fireEvent.change(screen.getByTestId('followup-form-next'), { target: { value: '2026-12-20' } });
    fireEvent.submit(document.getElementById('followup-form') as HTMLFormElement);
    await waitFor(() =>
      expect(analyticsApi.createFollowup).toHaveBeenCalledWith('all', 'cust-1', {
        followupType: 'MESSAGE',
        content: 'Discuss new catalogue',
        nextContactAt: '2026-12-20T09:00:00.000Z',
      })
    );
    expectText(await screen.findByTestId('followups-notice'), /Follow-up created/);
  });

  it('notes: internal/customer visibility, creation, editing and full version history', async () => {
    renderFollowups();
    await screen.findByTestId('followups-list');
    fireEvent.click(screen.getByTestId('followups-tab-notes'));
    await waitFor(() => expect(screen.getByTestId('notes-list')).toBeTruthy());
    expectText(screen.getByTestId('note-visibility-n-1'), 'Internal only');
    expectText(screen.getByTestId('note-visibility-n-2'), 'Customer visible');
    expectText(screen.getByTestId('note-version-badge-n-2'), 'v2');
    expect(analyticsApi.listCustomerNotesForInternal).toHaveBeenCalledWith('all', 'cust-1', { visibility: undefined });

    // Version history modal lists every version with change notes.
    fireEvent.click(screen.getByTestId('note-versions-n-2'));
    expect(await screen.findByTestId('note-versions-modal')).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId('note-versions-list')).toBeTruthy());
    expect(analyticsApi.listCustomerNoteVersions).toHaveBeenCalledWith('all', 'cust-1', 'n-2');
    expectText(screen.getByTestId('note-version-2'), 'clarified date');
    expectText(screen.getByTestId('note-version-1'), 'Your order is scheduled for Thursday.');
    fireEvent.click(screen.getByTestId('note-versions-modal-close'));
    await waitFor(() => expect(screen.queryByTestId('note-versions-modal')).toBeNull());

    // Edit a note: appends a version server-side; change note is sent.
    fireEvent.click(screen.getByTestId('note-edit-n-2'));
    expect(await screen.findByTestId('note-modal')).toBeTruthy();
    expect(screen.queryByTestId('note-form-visibility')).toBeNull();
    fireEvent.change(screen.getByTestId('note-form-content'), { target: { value: 'Your order is scheduled for Monday.' } });
    fireEvent.change(screen.getByTestId('note-form-change'), { target: { value: 'rescheduled' } });
    fireEvent.submit(document.getElementById('note-form') as HTMLFormElement);
    await waitFor(() =>
      expect(analyticsApi.updateCustomerNote).toHaveBeenCalledWith('all', 'cust-1', 'n-2', {
        content: 'Your order is scheduled for Monday.',
        changeNote: 'rescheduled',
      })
    );
    expectText(await screen.findByTestId('followups-notice'), /version history/);

    // Create a customer-visible note.
    fireEvent.click(screen.getByTestId('note-create'));
    await screen.findByTestId('note-modal');
    fireEvent.change(screen.getByTestId('note-form-visibility'), { target: { value: 'CUSTOMER' } });
    fireEvent.change(screen.getByTestId('note-form-content'), { target: { value: 'Dispatch is booked for Tuesday.' } });
    fireEvent.submit(document.getElementById('note-form') as HTMLFormElement);
    await waitFor(() =>
      expect(analyticsApi.createCustomerNote).toHaveBeenCalledWith('all', 'cust-1', {
        visibility: 'CUSTOMER',
        content: 'Dispatch is booked for Tuesday.',
      })
    );
  });

  it('deep-linked customer outside the current scope shows a safe notice and does not load another customer’s data', async () => {
    renderFollowups(salesUser, 'old-cust');
    expect(await screen.findByTestId('followups-company-not-found')).toBeTruthy();
    expectText(screen.getByTestId('followups-company-not-found'), /not in your current scope/);
    expect(opsApi.listCompanyOptionsForSales).toHaveBeenCalled();
    expect(opsApi.listCompanyOptionsForAdmin).not.toHaveBeenCalled();
    await waitFor(() => expect((screen.getByTestId('followups-company-select') as HTMLSelectElement).value).toBe(''));
    expect(analyticsApi.listFollowups).not.toHaveBeenCalled();
    expect(analyticsApi.listCustomerNotesForInternal).not.toHaveBeenCalled();

    // Selecting a customer manually loads that customer's follow-ups (sales scope).
    fireEvent.change(screen.getByTestId('followups-company-select'), { target: { value: 'cust-2' } });
    await waitFor(() => expect(analyticsApi.listFollowups).toHaveBeenCalledWith('self', 'cust-2', { status: undefined }));
    expect(screen.queryByTestId('followups-company-not-found')).toBeNull();
  });

  it('deep-linked customer in scope preselects that customer; missing permission is denied', async () => {
    const { unmount } = render(
      <InternalLanguageProvider userKey="sales">
        <FollowUpsView user={salesUser} initialCompanyId="cust-2" />
      </InternalLanguageProvider>
    );
    await waitFor(() => expect(analyticsApi.listFollowups).toHaveBeenCalledWith('self', 'cust-2', { status: undefined }));
    expect((screen.getByTestId('followups-company-select') as HTMLSelectElement).value).toBe('cust-2');
    unmount();

    renderFollowups({ ...manager, permissions: ['analytics.read', 'orders.read_all'] });
    expect(await screen.findByTestId('followups-permission-notice')).toBeTruthy();
    expect(opsApi.listCompanyOptionsForAdmin).not.toHaveBeenCalled();
  });
});
