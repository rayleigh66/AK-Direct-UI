// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('../src/real/api/v1Analytics', async () => {
  const actual = await vi.importActual<typeof import('../src/real/api/v1Analytics')>('../src/real/api/v1Analytics');
  return {
    ...actual,
    getAnalyticsOverview: vi.fn(),
    getAnalyticsOrders: vi.fn(),
    getAnalyticsCustomers: vi.fn(),
    getAnalyticsSkus: vi.fn(),
    getAnalyticsInventory: vi.fn(),
    getAnalyticsAfterSales: vi.fn(),
    getAnalyticsPerformance: vi.fn(),
    createAnalyticsExport: vi.fn(),
    createAuditExport: vi.fn(),
    listExportJobs: vi.fn(),
    downloadExportJob: vi.fn(),
  };
});

vi.mock('../src/real/api', async () => {
  const actual = await vi.importActual<typeof import('../src/real/api')>('../src/real/api');
  return {
    ...actual,
    listSalesUsers: vi.fn(),
    listAdminBrands: vi.fn(),
    listCustomerBrands: vi.fn(),
    listAdminWarehousesForAllocation: vi.fn(),
  };
});

import { AnalyticsDashboardView } from '../src/real/views/v1Analytics/AnalyticsDashboardView';
import { InternalLanguageProvider } from '../src/real/internalLanguage';
import * as analyticsApi from '../src/real/api/v1Analytics';
import * as realApi from '../src/real/api';
import { AuthApiError } from '../src/auth/api';

function expectText(element: Element | null, matcher: string | RegExp) {
  expect(element).toBeTruthy();
  const value = element?.textContent ?? '';
  if (typeof matcher === 'string') expect(value).toContain(matcher);
  else expect(value).toMatch(matcher);
}

const adminUser = {
  id: 'admin-1',
  type: 'internal' as const,
  username: 'admin@aoking.example',
  displayName: 'Admin',
  roles: ['admin'],
  permissions: ['analytics.read', 'analytics.export', 'orders.read_all', 'sales.read_all', 'finance.read'],
  mustChangePassword: false,
};
const salesUser = {
  id: 'sales-1',
  type: 'internal' as const,
  username: 'sam@aoking.example',
  displayName: 'Sam Sales',
  roles: ['sales'],
  permissions: ['analytics.read', 'sales.read_assigned', 'sales.write', 'notifications.read'],
  mustChangePassword: false,
};

const period = { from: '2026-12-01', to: '2027-01-01' };

const overview = {
  scope: 'all' as const,
  period,
  orders: {
    total: 6,
    pendingConfirmation: 2,
    confirmed: 3,
    shipped: 1,
    completed: 1,
    cancelled: 1,
    confirmedOrderAmountCents: 250000,
    confirmedTotalCents: 300000,
  },
  finance: {
    receiptsRecordedCents: 200000,
    netPerformanceCents: 180000,
    orderNetReceiptCents: 190000,
    offlinePurchaseCents: 10000,
    refundReversalCents: -20000,
  },
  generatedAt: '2026-12-16T05:00:00.000Z',
  notes: ['Confirmed-order amount is confirmed goods value, not accounting revenue.'],
};

const orderRow = {
  orderId: 'order-1',
  orderNo: 'OD2612150001',
  customerId: 'cust-1',
  customerCode: 'C000001',
  customerName: 'Acme Trading',
  status: 'CONFIRMED',
  salesName: 'Sam Sales',
  submittedAt: '2026-12-15T08:00:00.000Z',
  confirmedAt: '2026-12-15T09:00:00.000Z',
  confirmedTotalCents: 120000,
  goodsAmountCents: 110000,
  netReceiptCents: 120000,
};

function renderView(user = adminUser, onNavigate = vi.fn()) {
  render(
    <InternalLanguageProvider userKey={user.username}>
      <AnalyticsDashboardView user={user} onNavigate={onNavigate} />
    </InternalLanguageProvider>
  );
  return onNavigate;
}

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  vi.mocked(analyticsApi.getAnalyticsOverview).mockResolvedValue(overview);
  vi.mocked(analyticsApi.getAnalyticsOrders).mockResolvedValue({
    scope: 'all',
    period,
    page: 1,
    pageSize: 25,
    total: 1,
    hasMore: false,
    rows: [orderRow],
    generatedAt: '2026-12-16T05:00:00.000Z',
    notes: ['Orders are counted by submit time.'],
  });
  vi.mocked(analyticsApi.getAnalyticsCustomers).mockResolvedValue({
    scope: 'all',
    period,
    page: 1,
    pageSize: 25,
    total: 2,
    hasMore: false,
    rows: [
      {
        customerId: 'cust-1',
        customerCode: 'C000001',
        customerName: 'Acme Trading',
        countryAlpha3: 'USA',
        companyStatus: 'active',
        salesUserId: 'sales-1',
        salesName: 'Sam Sales',
        activityStatus: 'ACTIVE',
        lastPurchaseAt: '2026-12-10T00:00:00.000Z',
        daysSinceLastPurchase: 6,
        ordersInPeriod: 2,
        confirmedAmountInPeriodCents: 120000,
        purchase12mCents: 500000,
        netPerformanceInPeriodCents: 120000,
      },
      {
        customerId: 'cust-2',
        customerCode: 'C000002',
        customerName: 'Dormant Co',
        countryAlpha3: 'FRA',
        companyStatus: 'active',
        salesUserId: 'sales-2',
        salesName: 'Nina Sales',
        activityStatus: 'DORMANT',
        lastPurchaseAt: null,
        daysSinceLastPurchase: null,
        ordersInPeriod: 0,
        confirmedAmountInPeriodCents: 0,
        purchase12mCents: 0,
        netPerformanceInPeriodCents: 0,
      },
    ],
    activityCounts: { NEW: 0, ACTIVE: 1, AT_RISK: 0, DORMANT: 1 },
    thresholds: { activeDays: 30, dormantDays: 90 },
    generatedAt: '2026-12-16T05:00:00.000Z',
    notes: ['Customer activity is classification only.'],
  });
  vi.mocked(analyticsApi.getAnalyticsSkus).mockResolvedValue({
    scope: 'all',
    period,
    page: 1,
    pageSize: 25,
    total: 1,
    hasMore: false,
    rows: [
      { skuId: 'sku-1', skuCode: 'AK-BAG-BLK', productCode: 'AK-BAG', productTitle: 'Travel Pack', brandId: 'brand-1', brandName: 'AOKING', quantity: 12, amountCents: 50400, ordersCount: 1 },
    ],
    generatedAt: '2026-12-16T05:00:00.000Z',
    notes: ['SKU sales use confirmed order final lines, not dispatch quantity.'],
  });
  vi.mocked(analyticsApi.getAnalyticsInventory).mockResolvedValue({
    scope: 'all',
    asOf: '2026-12-16T05:00:00.000Z',
    page: 1,
    pageSize: 25,
    total: 1,
    hasMore: false,
    rows: [
      {
        skuId: 'sku-1',
        skuCode: 'AK-BAG-BLK',
        productTitle: 'Travel Pack',
        brandId: 'brand-1',
        brandName: 'AOKING',
        warehouseId: 'wh-1',
        warehouseCode: 'WH1',
        warehouseName: 'Main',
        onHand: 40,
        reserved: 12,
        unsellable: 2,
        available: 26,
        frozen: true,
        freezeId: 'freeze-1',
        reservedValueEstimateCents: 50400,
        estimatePriceSource: 'last_confirmed_unit_price',
      },
    ],
    totals: { onHand: 40, reserved: 12, unsellable: 2, available: 26, frozenRows: 1, reservedValueEstimateCurrentPageCents: 50400 },
    generatedAt: '2026-12-16T05:00:00.000Z',
    notes: ['Reserved value is estimated at last confirmed or base price; not cost/asset value.'],
  });
  vi.mocked(analyticsApi.getAnalyticsAfterSales).mockResolvedValue({
    scope: 'all',
    period,
    page: 1,
    pageSize: 25,
    total: 1,
    hasMore: false,
    rows: [
      {
        caseId: 'case-1',
        orderId: 'order-1',
        orderNo: 'OD2612150001',
        customerId: 'cust-1',
        customerCode: 'C000001',
        customerName: 'Acme Trading',
        salesName: 'Sam Sales',
        status: 'COMPLETED',
        liabilityStatus: 'CONFIRMED',
        liabilityOwnerType: 'INTERNAL',
        summary: 'Damaged item reported',
        issueTypes: ['DAMAGED'],
        issueQuantity: 2,
        openedAt: '2026-12-12T08:00:00.000Z',
        closedAt: '2026-12-14T08:00:00.000Z',
        handlingDays: 2,
      },
    ],
    summary: { total: 1, open: 0, inProgress: 0, completed: 1, rejectedOrCancelled: 0, liabilityConfirmed: 1, avgHandlingDays: 2 },
    generatedAt: '2026-12-16T05:00:00.000Z',
    notes: ['After-sales cases opened in the period within scope.'],
  });
  vi.mocked(analyticsApi.getAnalyticsPerformance).mockResolvedValue({
    scope: 'all',
    period,
    rows: [
      { salesUserId: 'sales-1', salesName: 'Sam Sales', netPerformanceCents: 180000, orderNetReceiptCents: 190000, offlinePurchaseCents: 10000, refundReversalCents: -20000, rank: 1 },
      { salesUserId: 'sales-2', salesName: 'Nina Sales', netPerformanceCents: 90000, orderNetReceiptCents: 90000, offlinePurchaseCents: 0, refundReversalCents: 0, rank: 2 },
    ],
    teamRanking: [
      { rank: 1, salesName: 'Sam Sales', netPerformanceCents: 180000, isSelf: true },
      { rank: 2, salesName: 'Nina Sales', netPerformanceCents: 90000, isSelf: false },
    ],
    generatedAt: '2026-12-16T05:00:00.000Z',
    notes: ['Team ranking shows only rank, name and net amount.'],
  });
  vi.mocked(analyticsApi.createAnalyticsExport).mockResolvedValue({
    export: {
      id: 'exp-1',
      reportType: 'ANALYTICS_ORDERS',
      format: 'CSV',
      scope: 'ALL',
      status: 'completed',
      requestedByUserId: 'admin-1',
      requestedByLabel: 'admin',
      params: {},
      rowCount: 1,
      byteSize: 120,
      sha256: 'a'.repeat(64),
      expiresAt: '2026-12-23T05:00:00.000Z',
      completedAt: '2026-12-16T05:00:00.000Z',
      createdAt: '2026-12-16T05:00:00.000Z',
      errorCode: null,
      downloadPath: '/api/admin/exports/exp-1/download',
    },
    idempotentReplay: false,
  });
  vi.mocked(analyticsApi.listExportJobs).mockResolvedValue({ exports: [], limit: 50, offset: 0 });
  vi.mocked(analyticsApi.downloadExportJob).mockResolvedValue('aoking-analytics_orders-exp-1.csv');
  vi.mocked(realApi.listSalesUsers).mockResolvedValue([
    { id: 'sales-1', name: 'Sam Sales', email: 'sam@aoking.example' },
    { id: 'sales-2', name: 'Nina Sales', email: 'nina@aoking.example' },
  ]);
  vi.mocked(realApi.listAdminBrands).mockResolvedValue([{ id: 'brand-1', code: 'AK', name: 'AOKING', nameEn: 'AOKING' } as never]);
  vi.mocked(realApi.listCustomerBrands).mockResolvedValue([]);
  vi.mocked(realApi.listAdminWarehousesForAllocation).mockResolvedValue([{ id: 'wh-1', code: 'WH1', name: 'Main', nameEn: 'Main', active: true, createdAt: '', updatedAt: '' } as never]);
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
});

describe('AnalyticsDashboardView (P30)', () => {
  it('renders the admin overview KPI cards, explicit N/A metrics and calculation notes', async () => {
    renderView();
    expect(await screen.findByTestId('analytics-dashboard')).toBeTruthy();
    await waitFor(() => expectText(screen.getByTestId('analytics-kpi-confirmedTotal'), '$3,000.00'));
    expectText(screen.getByTestId('analytics-kpi-confirmedOrders'), '3');
    expectText(screen.getByTestId('analytics-kpi-receipts'), '$2,000.00');
    expectText(screen.getByTestId('analytics-kpi-netPerformance'), '+$1,800.00');
    expectText(screen.getByTestId('analytics-kpi-refunds'), '−$200.00');
    expectText(screen.getByTestId('analytics-kpi-pendingConfirmation'), '2');
    // Metrics not aggregated by the server are shown as N/A, never as 0.
    expectText(screen.getByTestId('analytics-kpi-outstanding-na'), 'N/A');
    expectText(screen.getByTestId('analytics-kpi-durations-na'), 'N/A');
    expectText(screen.getByTestId('analytics-kpi-turnover-na'), 'N/A');
    expectText(screen.getByTestId('analytics-scope-note'), /Business-wide scope/);
    expectText(screen.getByTestId('analytics-overview-notes'), /not accounting revenue/);
    expect(analyticsApi.getAnalyticsOverview).toHaveBeenCalledWith('all', expect.objectContaining({ from: expect.any(String), to: expect.any(String) }));
  });

  it('drills into orders with server pagination, filters and CSV/XLSX export + download', async () => {
    renderView();
    await screen.findByTestId('analytics-overview');
    fireEvent.click(screen.getByTestId('analytics-tab-orders'));
    expect(await screen.findByTestId('analytics-orders-table')).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId('analytics-order-order-1')).toBeTruthy());
    expectText(screen.getByTestId('analytics-order-order-1'), 'OD2612150001');
    expectText(screen.getByTestId('analytics-order-order-1'), '$1,200.00');

    // Status filter is sent to the server query.
    fireEvent.change(screen.getByTestId('analytics-filter-status'), { target: { value: 'CONFIRMED' } });
    await waitFor(() => expect(analyticsApi.getAnalyticsOrders).toHaveBeenLastCalledWith('all', expect.objectContaining({ status: 'CONFIRMED' })));

    // Export creates a job with the current filters and downloads it immediately.
    fireEvent.change(screen.getByTestId('export-orders-format'), { target: { value: 'XLSX' } });
    fireEvent.click(screen.getByTestId('export-orders-run'));
    await waitFor(() =>
      expect(analyticsApi.createAnalyticsExport).toHaveBeenCalledWith('all', {
        reportType: 'ANALYTICS_ORDERS',
        format: 'XLSX',
        idempotencyKey: expect.any(String),
        params: expect.objectContaining({ status: 'CONFIRMED', from: expect.any(String), to: expect.any(String) }),
      })
    );
    await waitFor(() => expect(analyticsApi.downloadExportJob).toHaveBeenCalledWith('exp-1', '/api/admin/exports/exp-1/download'));
    expectText(await screen.findByTestId('export-orders-notice'), /Export created \(1 rows, XLSX\)/);

    // Export history dialog lists only own exports and shows an empty state when none.
    fireEvent.click(screen.getByTestId('export-orders-history'));
    expect(await screen.findByTestId('export-orders-jobs-empty')).toBeTruthy();
  });

  it('paginates with the server-reported total and surfaces load errors with retry', async () => {
    vi.mocked(analyticsApi.getAnalyticsOrders).mockResolvedValue({
      scope: 'all',
      period,
      page: 1,
      pageSize: 25,
      total: 60,
      hasMore: true,
      rows: [orderRow],
      generatedAt: '2026-12-16T05:00:00.000Z',
      notes: [],
    });
    renderView();
    await screen.findByTestId('analytics-overview');
    fireEvent.click(screen.getByTestId('analytics-tab-orders'));
    await waitFor(() => expect(screen.getByTestId('analytics-pagination')).toBeTruthy());
    expectText(screen.getByTestId('analytics-pagination-info'), /1–25 of 60/);
    fireEvent.click(screen.getByTestId('analytics-pagination-next'));
    await waitFor(() => expect(analyticsApi.getAnalyticsOrders).toHaveBeenLastCalledWith('all', expect.objectContaining({ page: 2 })));

    // SKU report failure shows an error with retry; retry reloads successfully.
    vi.mocked(analyticsApi.getAnalyticsSkus).mockRejectedValue(new AuthApiError(500, 'internal_error', 'Unexpected server error.'));
    fireEvent.click(screen.getByTestId('analytics-tab-skus'));
    expect(await screen.findByTestId('analytics-skus-error')).toBeTruthy();
    vi.mocked(analyticsApi.getAnalyticsSkus).mockResolvedValue({
      scope: 'all',
      period,
      page: 1,
      pageSize: 25,
      total: 1,
      hasMore: false,
      rows: [{ skuId: 'sku-1', skuCode: 'AK-BAG-BLK', productCode: 'AK-BAG', productTitle: 'Travel Pack', brandId: 'brand-1', brandName: 'AOKING', quantity: 12, amountCents: 50400, ordersCount: 1 }],
      generatedAt: '2026-12-16T05:00:00.000Z',
      notes: [],
    });
    fireEvent.click(screen.getByTestId('analytics-skus-error-retry'));
    await waitFor(() => expect(screen.getByTestId('analytics-sku-sku-1')).toBeTruthy());
  });

  it('shows customer activity thresholds, inventory estimates and after-sales summary with N/A for SKU totals', async () => {
    renderView();
    await screen.findByTestId('analytics-overview');

    fireEvent.click(screen.getByTestId('analytics-tab-customers'));
    await waitFor(() => expect(screen.getByTestId('analytics-activity-summary')).toBeTruthy());
    expectText(screen.getByTestId('analytics-activity-count-ACTIVE'), '1');
    expectText(screen.getByTestId('analytics-activity-count-DORMANT'), '1');
    expectText(screen.getByTestId('analytics-activity-summary'), /never changes the customer tier/);
    await waitFor(() => expectText(screen.getByTestId('analytics-customer-cust-1'), /Acme Trading/));
    expectText(screen.getByTestId('analytics-customer-cust-2'), /N\/A/);

    fireEvent.click(screen.getByTestId('analytics-tab-inventory'));
    expect(await screen.findByTestId('analytics-inventory-totals')).toBeTruthy();
    expectText(screen.getByTestId('analytics-inv-reserved'), '12');
    expectText(screen.getByTestId('analytics-inv-estimate'), '$504.00');
    expectText(screen.getByTestId('analytics-inventory-totals'), /NOT cost or asset value/);
    await waitFor(() => expectText(screen.getByTestId('analytics-inventory-sku-1-wh-1'), /Main/));

    fireEvent.click(screen.getByTestId('analytics-tab-after-sales'));
    expect(await screen.findByTestId('analytics-after-sales-summary')).toBeTruthy();
    expectText(screen.getByTestId('analytics-as-total'), '1');
    expectText(screen.getByTestId('analytics-as-avgdays'), '2.0 d');
    expectText(screen.getByTestId('analytics-after-sales-sku-na'), /SKU-level .* not yet aggregated/);
    await waitFor(() => expectText(screen.getByTestId('analytics-after-sales-case-1'), /OD2612150001/));
  });

  it('isolates the sales view: self scope + team ranking only, default performance tab, no salesperson filter', async () => {
    vi.mocked(analyticsApi.getAnalyticsOverview).mockResolvedValue({ ...overview, scope: 'self' });
    vi.mocked(analyticsApi.getAnalyticsPerformance).mockResolvedValue({
      scope: 'self',
      period,
      rows: [{ salesUserId: 'sales-1', salesName: 'Sam Sales', netPerformanceCents: 180000, orderNetReceiptCents: 190000, offlinePurchaseCents: 10000, refundReversalCents: -20000, rank: 1 }],
      teamRanking: [
        { rank: 1, salesName: 'Sam Sales', netPerformanceCents: 180000, isSelf: true },
        { rank: 2, salesName: 'Nina Sales', netPerformanceCents: 90000, isSelf: false },
      ],
      generatedAt: '2026-12-16T05:00:00.000Z',
      notes: ['Team ranking shows only rank, name and net amount.'],
    });
    renderView(salesUser);
    await screen.findByTestId('analytics-dashboard');
    // Sales land on the performance & ranking tab.
    expect(await screen.findByTestId('analytics-performance-panel')).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId('analytics-ranking-table')).toBeTruthy());
    expectText(screen.getByTestId('analytics-sales-scope-banner'), /Other salespeople’s customers and order details are never shown/);
    expect(analyticsApi.getAnalyticsPerformance).toHaveBeenCalledWith('self', expect.objectContaining({ from: expect.any(String), to: expect.any(String) }));
    // Own performance only; team ranking contains aggregate rows (name + net only).
    expectText(screen.getByTestId('analytics-my-net'), '+$1,800.00');
    expectText(screen.getByTestId('analytics-ranking-table'), /Nina Sales/);
    // No export controls for a sales account without analytics.export.
    expect(screen.queryByTestId('export-performance-run')).toBeNull();
    // Salesperson filter is never offered to sales.
    fireEvent.click(screen.getByTestId('analytics-tab-orders'));
    await waitFor(() => expect(screen.getByTestId('analytics-orders-table')).toBeTruthy());
    expect(screen.queryByTestId('analytics-filter-sales')).toBeNull();
    expect(analyticsApi.getAnalyticsOrders).toHaveBeenCalledWith('self', expect.any(Object));
  });

  it('denies access without analytics.read', () => {
    renderView({ ...adminUser, permissions: ['sales.read_assigned'] });
    expect(screen.getByTestId('analytics-permission-notice')).toBeTruthy();
    expect(analyticsApi.getAnalyticsOverview).not.toHaveBeenCalled();
  });

  it('validates the custom UTC period range before applying', async () => {
    renderView();
    await screen.findByTestId('analytics-overview');
    fireEvent.change(screen.getByTestId('analytics-period-from'), { target: { value: '2026-12-10' } });
    fireEvent.change(screen.getByTestId('analytics-period-to'), { target: { value: '2026-12-01' } });
    fireEvent.click(screen.getByTestId('analytics-period-apply'));
    expect(await screen.findByTestId('analytics-period-error')).toBeTruthy();
    expectText(screen.getByTestId('analytics-period-error'), /end date must be after the start/i);
    fireEvent.change(screen.getByTestId('analytics-period-to'), { target: { value: '2026-12-20' } });
    fireEvent.click(screen.getByTestId('analytics-period-apply'));
    await waitFor(() =>
      expect(analyticsApi.getAnalyticsOverview).toHaveBeenLastCalledWith('all', { from: '2026-12-10', to: '2026-12-20' })
    );
  });
});
