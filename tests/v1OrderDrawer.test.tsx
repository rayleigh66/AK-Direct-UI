// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { InternalLanguageProvider } from '../src/real/internalLanguage';
import type { CustomerOrderDto, InternalOrderDto } from '../src/real/types';

vi.mock('../src/real/RealWorkspace', () => ({
  ErrorBlock: ({ message }: { message: string }) => message,
  LoadingBlock: () => null,
}));

vi.mock('../src/real/api', () => ({
  cancelCustomerOrder: vi.fn(),
  confirmSalesOrder: vi.fn(),
  decidePlanAcceptance: vi.fn(),
  getAdminCompany: vi.fn(),
  getAdminOrder: vi.fn(),
  getCustomerOrder: vi.fn(),
  getSalesOrder: vi.fn(),
  listAdminOrders: vi.fn(),
  listCustomerOrders: vi.fn(),
  listSalesOrders: vi.fn(),
  listSalesUsers: vi.fn(),
  listSalesWarehouses: vi.fn(),
  modifyOrderLines: vi.fn(),
  requestOrderExtension: vi.fn(),
  requestOrderRelease: vi.fn(),
  saveSalesPlan: vi.fn(),
}));

import { OrdersView } from '../src/real/views/OrdersView';
import * as api from '../src/real/api';

const line = {
  id: 'line-1',
  lineNumber: 1,
  skuId: 'sku-1',
  productId: 'product-1',
  productCode: 'UAT-PR18-001',
  productTitle: 'PR18 UAT 旅行背包',
  productTitleEn: 'PR18 UAT Travel Pack',
  skuCode: 'UAT-PR18-001-BLK',
  colorName: '曜石黑',
  colorNameEn: 'Obsidian Black',
  colorHex: '#23272B',
  quantity: 12,
  baseUnitPriceCents: 4200,
  referenceUnitPriceCents: 4200,
  lineReferenceCents: 50400,
  priceSource: 'base_price' as const,
  pricingVersion: 'pricing-v1',
};

function internalOrder(overrides: Partial<InternalOrderDto> = {}): InternalOrderDto {
  return {
    id: 'order-1',
    orderNo: 'OD2611100001',
    status: 'PENDING_CONFIRMATION',
    statusLabel: 'Pending confirmation',
    revision: 2,
    lines: [line],
    referenceTotalCents: 50400,
    finalTotalCents: null,
    pricingMode: 'base_reference',
    pricingVersion: 'pricing-v1',
    isReferenceQuote: true,
    priceNote: 'Reference prices only.',
    shippingMethod: 'Sea',
    destinationCountryAlpha3: 'USA',
    expectedShipDate: '2026-12-01',
    shippingRequirements: '',
    customerVisibleNote: 'Awaiting sales confirmation.',
    submittedAt: '2026-11-10T08:00:00.000Z',
    updatedAt: '2026-11-10T08:00:00.000Z',
    cancelledAt: null,
    cancelReason: null,
    cancellationKind: null,
    currentPlan: null,
    planHistory: [],
    acceptance: null,
    canAcceptPlan: false,
    canRejectPlan: false,
    buyerAuthorized: false,
    confirmation: null,
    history: [],
    company: { id: 'company-1', customerCode: 'C180018', shortName: 'PR18 UAT Customer' },
    submittedByUsername: 'AK180018A',
    assignedSalesUserId: 'sales-1',
    currentAssignedSalesUserId: 'sales-1',
    pendingPriceApproval: false,
    pendingExtensionRequest: false,
    pendingReleaseRequest: false,
    ...overrides,
  };
}

function customerOrder(overrides: Partial<CustomerOrderDto> = {}): CustomerOrderDto {
  return {
    id: 'order-2',
    orderNo: 'OD2611100002',
    status: 'PENDING_CONFIRMATION',
    statusLabel: 'Pending confirmation',
    revision: 1,
    lines: [line],
    referenceTotalCents: 50400,
    finalTotalCents: null,
    pricingMode: 'base_reference',
    pricingVersion: 'pricing-v1',
    isReferenceQuote: true,
    priceNote: 'Reference prices only.',
    shippingMethod: 'Sea',
    destinationCountryAlpha3: 'USA',
    expectedShipDate: '2026-12-01',
    shippingRequirements: '',
    customerVisibleNote: 'Awaiting sales confirmation.',
    submittedAt: '2026-11-10T08:00:00.000Z',
    updatedAt: '2026-11-10T08:00:00.000Z',
    cancelledAt: null,
    cancelReason: null,
    cancellationKind: null,
    currentPlan: null,
    planHistory: [],
    acceptance: null,
    canAcceptPlan: false,
    canRejectPlan: false,
    buyerAuthorized: false,
    confirmation: null,
    history: [],
    ...overrides,
  };
}

function renderOrders(
  scope: 'customer' | 'sales' | 'admin',
  extraSections?: React.ComponentProps<typeof OrdersView>['extraSections']
) {
  return render(
    <InternalLanguageProvider userKey={`v1-order-drawer-${scope}`}>
      <OrdersView scope={scope} extraSections={extraSections} />
    </InternalLanguageProvider>
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  window.history.replaceState({}, '', '/');
  window.localStorage.clear();
  Object.defineProperty(window, 'scrollTo', { configurable: true, value: vi.fn() });
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
  vi.mocked(api.listSalesUsers).mockResolvedValue([]);
  vi.mocked(api.listSalesWarehouses).mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('P08 unified order drawer deep links and section slots', () => {
  it('restores an internal order from ?order=<id>&section=<key> on refresh and opens the requested tab', async () => {
    const order = internalOrder();
    vi.mocked(api.listSalesOrders).mockResolvedValue([order]);
    vi.mocked(api.getSalesOrder).mockResolvedValue(order);
    window.history.replaceState({}, '', '/?tab=orders&order=order-1&section=finance');

    renderOrders('sales');

    const drawer = await screen.findByTestId('order-detail-drawer');
    expect(drawer.textContent).toContain(order.orderNo);
    expect(screen.getByTestId('order-drawer-tab-finance').getAttribute('aria-selected')).toBe('true');
    expect(screen.getByTestId('order-drawer-section-placeholder-finance')).toBeTruthy();
    expect(screen.queryByTestId('order-detail')).toBeNull();
    // URL is kept intact for a refresh at this exact deep link.
    expect(window.location.search).toContain('order=order-1');
    expect(window.location.search).toContain('section=finance');

    // Switching to Overview updates the URL and renders the existing content.
    fireEvent.click(screen.getByTestId('order-drawer-tab-overview'));
    await waitFor(() => expect(screen.getByTestId('order-detail')).toBeTruthy());
    expect(screen.getByTestId('order-drawer-tab-overview').getAttribute('aria-selected')).toBe('true');
    expect(window.location.search).not.toContain('section=');
    expect(window.location.search).toContain('order=order-1');

    // Keyboard tab navigation (ArrowRight) selects the next section and syncs the URL.
    const overviewTab = screen.getByTestId('order-drawer-tab-overview');
    overviewTab.focus();
    fireEvent.keyDown(overviewTab, { key: 'ArrowRight' });
    expect(screen.getByTestId('order-drawer-tab-finance').getAttribute('aria-selected')).toBe('true');
    expect(screen.getByTestId('order-drawer-section-placeholder-finance')).toBeTruthy();
    expect(window.location.search).toContain('section=finance');
    fireEvent.click(screen.getByTestId('order-drawer-tab-overview'));
    await waitFor(() => expect(screen.getByTestId('order-detail')).toBeTruthy());

    // Closing cleans the URL and unmounts the detail.
    fireEvent.click(screen.getByTestId('order-drawer-close'));
    await waitFor(() => expect(screen.queryByTestId('order-detail-drawer')).toBeNull(), {
      timeout: 2_000,
    });
    expect(window.location.search).not.toContain('order=');
    expect(window.location.search).not.toContain('section=');
    expect(screen.queryByTestId('order-detail')).toBeNull();
  });

  it('renders an injected finance panel in its tab slot without disturbing the overview', async () => {
    const order = internalOrder();
    vi.mocked(api.listSalesOrders).mockResolvedValue([order]);
    vi.mocked(api.getSalesOrder).mockResolvedValue(order);

    renderOrders('sales', {
      finance: <div data-testid="finance-slot-panel">Finance panel from a later module</div>,
    });

    fireEvent.click(await screen.findByTestId('internal-order-card'));
    const drawer = await screen.findByTestId('order-detail-drawer');
    await waitFor(() => expect(within(drawer).getByTestId('order-detail')).toBeTruthy());

    fireEvent.click(within(drawer).getByTestId('order-drawer-tab-finance'));
    expect(within(drawer).getByTestId('finance-slot-panel').textContent).toContain('Finance panel');
    expect(within(drawer).queryByTestId('order-detail')).toBeNull();
    // The status header stays fixed while tabs change.
    expect(within(drawer).getByTestId('order-drawer-header').textContent).toContain(order.orderNo);

    fireEvent.click(within(drawer).getByTestId('order-drawer-tab-overview'));
    expect(within(drawer).getByTestId('order-detail')).toBeTruthy();
  });

  it('opens a customer order from a deep link in the same unified drawer and supports keyboard tab navigation', async () => {
    const order = customerOrder();
    vi.mocked(api.listCustomerOrders).mockResolvedValue([order]);
    vi.mocked(api.getCustomerOrder).mockResolvedValue(order);
    window.history.replaceState({}, '', '/?tab=orders&order=order-2');

    renderOrders('customer');

    const drawer = await screen.findByTestId('order-detail-drawer');
    expect(drawer.getAttribute('data-order-drawer-kind')).toBe('order');
    const detail = await within(drawer).findByTestId('order-detail');
    expect(detail.textContent).toContain(order.orderNo);
    expect(within(drawer).getByTestId('order-cancel-open')).toBeTruthy();

    // With no customer panels supplied, only the overview exists and no tab
    // bar is rendered (customers never see English "not connected" tabs).
    expect(within(drawer).queryByTestId('order-drawer-tabs')).toBeNull();
    expect(within(drawer).queryByTestId('order-drawer-tab-finance')).toBeNull();
    expect(drawer.getAttribute('aria-modal')).toBe('true');

    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('order-detail-drawer')).toBeNull(), {
      timeout: 2_000,
    });
    expect(window.location.search).not.toContain('order=');
  });

  it('passes the loaded order to render-prop section panels and keeps static nodes working', async () => {
    const order = internalOrder();
    vi.mocked(api.listSalesOrders).mockResolvedValue([order]);
    vi.mocked(api.getSalesOrder).mockResolvedValue(order);

    renderOrders('sales', {
      finance: loaded => (
        <div data-testid="finance-slot-panel">
          Finance for {loaded.id} / {loaded.orderNo}
        </div>
      ),
      logs: <div data-testid="static-logs-panel">Static logs panel</div>,
    });

    fireEvent.click(await screen.findByTestId('internal-order-card'));
    const drawer = await screen.findByTestId('order-detail-drawer');
    await waitFor(() => expect(within(drawer).getByTestId('order-detail')).toBeTruthy());

    fireEvent.click(within(drawer).getByTestId('order-drawer-tab-finance'));
    expect(within(drawer).getByTestId('finance-slot-panel').textContent).toContain('order-1');
    expect(within(drawer).getByTestId('finance-slot-panel').textContent).toContain(order.orderNo);

    fireEvent.click(within(drawer).getByTestId('order-drawer-tab-logs'));
    expect(within(drawer).getByTestId('static-logs-panel').textContent).toContain('Static logs panel');

    // A render-prop panel is never invoked for a section without a provider;
    // unprovided internal sections keep the honest placeholder.
    fireEvent.click(within(drawer).getByTestId('order-drawer-tab-fulfillment'));
    expect(within(drawer).getByTestId('order-drawer-section-placeholder-fulfillment')).toBeTruthy();
  });

  it('shows customer drawer tabs only for supplied panels and passes the customer order to render props', async () => {
    const order = customerOrder();
    vi.mocked(api.listCustomerOrders).mockResolvedValue([order]);
    vi.mocked(api.getCustomerOrder).mockResolvedValue(order);

    renderOrders('customer', {
      fulfillment: loaded => (
        <div data-testid="customer-fulfillment-panel">Delivery progress for {loaded.orderNo}</div>
      ),
    });

    fireEvent.click(await screen.findByTestId('customer-order-card'));
    const drawer = await screen.findByTestId('order-detail-drawer');
    await within(drawer).findByTestId('order-detail');
    // Overview + supplied panel only: no English "not connected" tabs for customers.
    expect(within(drawer).getByTestId('order-drawer-tabs')).toBeTruthy();
    expect(within(drawer).getByTestId('order-drawer-tab-overview')).toBeTruthy();
    expect(within(drawer).getByTestId('order-drawer-tab-fulfillment')).toBeTruthy();
    expect(within(drawer).queryByTestId('order-drawer-tab-finance')).toBeNull();
    expect(within(drawer).queryByTestId('order-drawer-tab-logs')).toBeNull();

    fireEvent.click(within(drawer).getByTestId('order-drawer-tab-fulfillment'));
    expect(within(drawer).getByTestId('customer-fulfillment-panel').textContent).toContain(
      order.orderNo
    );
  });

  it('opening an order pushes ?order=<id> and closing removes it (deep-link contract)', async () => {
    const order = internalOrder();
    vi.mocked(api.listAdminOrders).mockResolvedValue([order]);
    vi.mocked(api.getAdminOrder).mockResolvedValue(order);

    renderOrders('admin');
    fireEvent.click(await screen.findByTestId('internal-order-card'));
    await screen.findByTestId('order-detail-drawer');
    expect(window.location.search).toContain('order=order-1');
    expect(window.location.search).toContain('tab=orders');

    // Browser Back closes the drawer (history entry pushed on open).
    window.history.back();
    await waitFor(() => expect(screen.queryByTestId('order-detail-drawer')).toBeNull(), {
      timeout: 2_000,
    });
    expect(window.location.search).not.toContain('order=');
  });
});
