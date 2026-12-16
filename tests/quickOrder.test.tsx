// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const { cartRefresh } = vi.hoisted(() => ({ cartRefresh: vi.fn() }));

vi.mock('../src/real/cart', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/real/cart')>();
  return {
    ...actual,
    useRealCart: () => ({
      cart: null,
      refresh: cartRefresh,
      setItem: vi.fn(),
      removeItem: vi.fn(),
      clear: vi.fn(),
    }),
  };
});

vi.mock('../src/real/api/v1Analytics', async () => {
  const actual = await vi.importActual<typeof import('../src/real/api/v1Analytics')>('../src/real/api/v1Analytics');
  return {
    ...actual,
    getCustomerQuickOrderReorder: vi.fn(),
    previewCustomerQuickOrder: vi.fn(),
    previewCustomerQuickOrderList: vi.fn(),
    addCustomerQuickOrderToCart: vi.fn(),
    getMyCartRevision: vi.fn(),
    getSalesQuickOrderReorder: vi.fn(),
    previewSalesQuickOrder: vi.fn(),
    previewSalesQuickOrderList: vi.fn(),
  };
});

vi.mock('../src/real/api', async () => {
  const actual = await vi.importActual<typeof import('../src/real/api')>('../src/real/api');
  return {
    ...actual,
    listCustomerProducts: vi.fn(),
  };
});

vi.mock('../src/real/api/v1Ops', async () => {
  const actual = await vi.importActual<typeof import('../src/real/api/v1Ops')>('../src/real/api/v1Ops');
  return {
    ...actual,
    listCompanyOptionsForSales: vi.fn(),
  };
});

import { QuickOrderView } from '../src/real/views/v1Analytics/QuickOrderView';
import { InternalLanguageProvider } from '../src/real/internalLanguage';
import { CustomerLanguageProvider } from '../src/i18n/customerLanguage';
import { customerText, customerUsd, type CustomerLocale } from '../src/i18n/customerMessages';
import * as analyticsApi from '../src/real/api/v1Analytics';
import * as realApi from '../src/real/api';
import * as opsApi from '../src/real/api/v1Ops';
import { AuthApiError } from '../src/auth/api';

function expectText(element: Element | null, matcher: string | RegExp) {
  expect(element).toBeTruthy();
  const value = element?.textContent ?? '';
  if (typeof matcher === 'string') expect(value).toContain(matcher);
  else expect(value).toMatch(matcher);
}

function tpl(locale: CustomerLocale, key: string, values: Record<string, string | number>): string {
  let out = customerText(locale, key);
  for (const [name, value] of Object.entries(values)) out = out.split(`{${name}}`).join(String(value));
  return out;
}

const customerUser = {
  id: 'cust-user-1',
  type: 'customer' as const,
  username: 'buyer@acme.example',
  displayName: 'Acme Buyer',
  roles: ['customer'],
  permissions: [],
  mustChangePassword: false,
};
const salesUser = {
  id: 'sales-1',
  type: 'internal' as const,
  username: 'sam@aoking.example',
  displayName: 'Sam Sales',
  roles: ['sales'],
  permissions: ['analytics.read', 'sales.read_assigned'],
  mustChangePassword: false,
};

const eligibleLine = {
  skuId: 'sku-1',
  skuCode: 'AK-BAG-BLK',
  productId: 'prod-1',
  productTitle: '旅行背包',
  productTitleEn: 'Travel Pack',
  colorName: '黑色',
  colorNameEn: 'Black',
  brandId: 'brand-1',
  quantity: 20,
  eligible: true,
  reasons: [],
  unitPriceCents: 4200,
  lineTotalCents: 84000,
  priceSource: 'tier',
  pricingBlockers: [],
  stockAvailable: 30,
  frozen: false,
  moq: 10,
  minQuantity: 10,
  lastOrderedAt: '2026-12-01T00:00:00.000Z',
  lastQuantity: 20,
  lastPaidUnitPriceCents: 4500,
};

const blockedLine = {
  ...eligibleLine,
  skuId: 'sku-2',
  skuCode: 'AK-BAG-RED',
  productTitle: '旅行背包',
  productTitleEn: 'Travel Pack',
  colorName: '红色',
  colorNameEn: 'Red',
  quantity: 10,
  eligible: false,
  reasons: [{ code: 'insufficient_stock', message: 'Only 3 PCS are currently available.' }],
  unitPriceCents: null,
  lineTotalCents: null,
  priceSource: null,
  stockAvailable: 3,
  lastOrderedAt: undefined,
  lastQuantity: undefined,
  lastPaidUnitPriceCents: undefined,
};

function makePreview(lines: Array<Record<string, unknown>>, extras: Record<string, unknown> = {}) {
  const eligibleLines = lines.filter(line => line.eligible).length;
  const blockedLines = lines.length - eligibleLines;
  const eligibleTotalCents = lines
    .filter(line => line.eligible)
    .reduce((sum, line) => sum + Number(line.lineTotalCents ?? 0), 0);
  return {
    companyId: 'cust-1',
    generatedAt: '2026-12-16T05:00:00.000Z',
    currency: 'USD',
    lines,
    totals: {
      lines: lines.length,
      eligibleLines,
      blockedLines,
      eligibleTotalCents,
      allEligible: blockedLines === 0 && lines.length > 0,
    },
    notes: ['Prices are current reference prices; final prices are confirmed by sales.'],
    ...extras,
  };
}

const allEligiblePreview = makePreview([eligibleLine]);
const mixedPreview = makePreview([eligibleLine, blockedLine]);

function renderCustomer(locale: CustomerLocale = 'en', onNavigate = vi.fn(), onCartChanged = vi.fn()) {
  render(
    <InternalLanguageProvider userKey="customer">
      <CustomerLanguageProvider locale={locale} choose={() => undefined}>
        <QuickOrderView user={customerUser} onNavigate={onNavigate} onCartChanged={onCartChanged} />
      </CustomerLanguageProvider>
    </InternalLanguageProvider>
  );
  return { onNavigate, onCartChanged };
}

function renderSales(user = salesUser) {
  const onNavigate = vi.fn();
  render(
    <InternalLanguageProvider userKey={user.username}>
      <QuickOrderView user={user} onNavigate={onNavigate} />
    </InternalLanguageProvider>
  );
  return onNavigate;
}

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  cartRefresh.mockResolvedValue(undefined);
  vi.mocked(analyticsApi.getCustomerQuickOrderReorder).mockResolvedValue(mixedPreview as never);
  vi.mocked(analyticsApi.previewCustomerQuickOrder).mockResolvedValue(mixedPreview as never);
  vi.mocked(analyticsApi.previewCustomerQuickOrderList).mockResolvedValue({ ...allEligiblePreview, importErrors: [] } as never);
  vi.mocked(analyticsApi.addCustomerQuickOrderToCart).mockResolvedValue({
    cart: { revision: 8, items: [] },
    addedSkuIds: ['sku-1'],
    preview: allEligiblePreview,
  } as never);
  vi.mocked(analyticsApi.getMyCartRevision).mockResolvedValue({ revision: 7 });
  vi.mocked(analyticsApi.getSalesQuickOrderReorder).mockResolvedValue(allEligiblePreview as never);
  vi.mocked(analyticsApi.previewSalesQuickOrder).mockResolvedValue(allEligiblePreview as never);
  vi.mocked(analyticsApi.previewSalesQuickOrderList).mockResolvedValue({ ...allEligiblePreview, importErrors: [] } as never);
  vi.mocked(realApi.listCustomerProducts).mockResolvedValue([
    {
      id: 'prod-1',
      productCode: 'AK-BAG',
      title: '旅行背包',
      titleEn: 'Travel Pack',
      brandName: 'AOKING',
      brandId: 'brand-1',
      skus: [
        { id: 'sku-9', skuCode: 'AK-BAG-RED', colorName: '红色', colorNameEn: 'Red', colorHex: '#ff0000', basePriceCents: 4000, sellableStatus: 'active', available: 12 },
        { id: 'sku-10', skuCode: 'AK-BAG-OLD', colorName: '旧款', colorNameEn: 'Old', colorHex: '#000000', basePriceCents: 3000, sellableStatus: 'discontinued', available: 0 },
      ],
    },
  ] as never);
  vi.mocked(opsApi.listCompanyOptionsForSales).mockResolvedValue([
    { id: 'cust-1', customerCode: 'C000001', shortName: 'Acme Trading', status: 'active' },
    { id: 'cust-2', customerCode: 'C000002', shortName: 'Beta Imports', status: 'active' },
  ] as never);
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
});

describe('QuickOrderView (P32) — customer', () => {
  it('zh-CN reorder shows current price/stock/MOQ, blocked reasons, reference-only last paid price and localized controls', async () => {
    renderCustomer('zh-CN');
    expect(await screen.findByTestId('quick-order-view')).toBeTruthy();
    expectText(screen.getByTestId('quick-order-view'), customerText('zh-CN', 'Quick order'));
    await waitFor(() => expect(analyticsApi.getCustomerQuickOrderReorder).toHaveBeenCalledWith({ limit: 50 }));
    await waitFor(() => expect(screen.getByTestId('quick-order-line-sku-1')).toBeTruthy());

    const line1 = screen.getByTestId('quick-order-line-sku-1');
    expectText(line1, '旅行背包');
    expectText(line1, 'AK-BAG-BLK');
    expectText(line1, customerUsd('zh-CN', 4200));
    expectText(line1, customerUsd('zh-CN', 84000));
    // Historical paid price is displayed for reference only.
    expectText(
      line1,
      tpl('zh-CN', 'Last paid {amount} (reference only)', { amount: customerUsd('zh-CN', 4500) })
    );
    expectText(screen.getByTestId('quick-order-total'), customerUsd('zh-CN', 84000));
    expectText(screen.getByTestId('quick-order-eligible-count'), '1');
    expectText(screen.getByTestId('quick-order-blocked-count'), '1');

    // Blocked line shows the localized reason from the shared P32 dictionary.
    const line2 = screen.getByTestId('quick-order-line-sku-2');
    expectText(line2, customerText('zh-CN', 'Not enough stock is available for the requested quantity.'));
    expectText(line2, customerText('zh-CN', 'Blocked'));
    expectText(line2, customerText('zh-CN', 'Available: {count} PCS').split('{count}').join('3'));
    // Add to cart is disabled while any line is blocked.
    expect((screen.getByTestId('quick-order-add-to-cart') as HTMLButtonElement).disabled).toBe(true);
    expectText(screen.getByTestId('quick-order-eligibility-note'), customerText('zh-CN', 'Fix the blocked lines or remove them before adding to the cart.'));
    expectText(screen.getByTestId('quick-order-history-note'), customerText('zh-CN', 'Last paid price is for reference only and is not reused.'));
    expectText(screen.getByTestId('quick-order-reorder-note'), /复购建议来自/);
    expectText(screen.getByTestId('quick-order-mode-note'), /参考价/);
  });

  it('add-to-cart re-reads the cart revision, posts expectedRevision + items, refreshes the shared cart and clears the selection', async () => {
    vi.mocked(analyticsApi.getCustomerQuickOrderReorder).mockResolvedValue(allEligiblePreview as never);
    vi.mocked(analyticsApi.previewCustomerQuickOrder).mockResolvedValue(allEligiblePreview as never);
    const { onCartChanged, onNavigate } = renderCustomer('en');
    await waitFor(() => expect(screen.getByTestId('quick-order-line-sku-1')).toBeTruthy());
    expectText(screen.getByTestId('quick-order-eligibility-note'), customerText('en', 'All lines are eligible at current prices and stock.'));

    fireEvent.click(screen.getByTestId('quick-order-add-to-cart'));
    await waitFor(() => expect(analyticsApi.addCustomerQuickOrderToCart).toHaveBeenCalledWith({ expectedRevision: 7, items: [{ skuId: 'sku-1', quantity: 20 }] }));
    expect(analyticsApi.getMyCartRevision).toHaveBeenCalled();
    expect(cartRefresh).toHaveBeenCalled();
    expect(onCartChanged).toHaveBeenCalled();
    expectText(
      await screen.findByTestId('quick-order-notice'),
      tpl('en', 'Added to the shared cart ({count} lines). Review the cart and submit an order request when ready.', { count: 1 })
    );
    // The selection is cleared after a successful add.
    expect(await screen.findByTestId('quick-order-selection-empty')).toBeTruthy();
    fireEvent.click(screen.getByTestId('quick-order-review-cart'));
    expect(onNavigate).toHaveBeenCalledWith('/?tab=cart');
  });

  it('quick_order_blocked (409): nothing is added, the blocked preview is shown and the error is localized', async () => {
    const blockedPreview = makePreview([{ ...eligibleLine, eligible: false, reasons: [{ code: 'insufficient_stock', message: 'Only 5 PCS are currently available.' }], unitPriceCents: null, lineTotalCents: null, stockAvailable: 5 }]);
    vi.mocked(analyticsApi.getCustomerQuickOrderReorder).mockResolvedValue(allEligiblePreview as never);
    vi.mocked(analyticsApi.previewCustomerQuickOrder).mockResolvedValue(allEligiblePreview as never);
    vi.mocked(analyticsApi.addCustomerQuickOrderToCart).mockRejectedValue(
      new AuthApiError(409, 'quick_order_blocked', 'Some lines cannot be added.', { preview: blockedPreview })
    );
    const { onCartChanged } = renderCustomer('en');
    await waitFor(() => expect(screen.getByTestId('quick-order-line-sku-1')).toBeTruthy());
    fireEvent.click(screen.getByTestId('quick-order-add-to-cart'));

    expectText(await screen.findByTestId('quick-order-error'), customerText('en', 'Some lines cannot be added at current prices or stock. Nothing was added; review the highlighted lines.'));
    await waitFor(() => expectText(screen.getByTestId('quick-order-line-sku-1'), customerText('en', 'Blocked')));
    expectText(screen.getByTestId('quick-order-line-sku-1'), customerText('en', 'Not enough stock is available for the requested quantity.'));
    expect((screen.getByTestId('quick-order-add-to-cart') as HTMLButtonElement).disabled).toBe(true);
    expect(cartRefresh).not.toHaveBeenCalled();
    expect(onCartChanged).not.toHaveBeenCalled();
  });

  it('cart_revision_conflict (409): reloads the latest cart, asks the customer to review and re-previews current prices', async () => {
    vi.mocked(analyticsApi.getCustomerQuickOrderReorder).mockResolvedValue(allEligiblePreview as never);
    vi.mocked(analyticsApi.previewCustomerQuickOrder).mockResolvedValue(allEligiblePreview as never);
    vi.mocked(analyticsApi.addCustomerQuickOrderToCart).mockRejectedValue(
      new AuthApiError(409, 'cart_revision_conflict', 'Cart changed.', { cart: { revision: 9, items: [] } })
    );
    const { onCartChanged } = renderCustomer('en');
    await waitFor(() => expect(screen.getByTestId('quick-order-line-sku-1')).toBeTruthy());
    fireEvent.click(screen.getByTestId('quick-order-add-to-cart'));

    expectText(
      await screen.findByTestId('quick-order-error'),
      customerText('en', 'The cart changed in another session. The latest cart was loaded; review and add again.')
    );
    expect(cartRefresh).toHaveBeenCalled();
    expect(onCartChanged).toHaveBeenCalled();
    // Current prices are re-validated after the conflict (reorder preview + conflict re-preview).
    await waitFor(() => expect(vi.mocked(analyticsApi.previewCustomerQuickOrder).mock.calls.length).toBeGreaterThanOrEqual(2));
    // The selection is kept so the customer can review and retry.
    expect(screen.getByTestId('quick-order-line-sku-1')).toBeTruthy();
  });

  it('pasted list import reports localized row errors and previews valid lines', async () => {
    const imported = {
      ...makePreview([{ ...eligibleLine, skuId: 'sku-3', skuCode: 'AK-LIST-3', quantity: 10, lineTotalCents: 42000, lastOrderedAt: undefined, lastQuantity: undefined, lastPaidUnitPriceCents: undefined }]),
      importErrors: [{ row: 2, raw: 'BAD,5', message: 'Unknown SKU code: BAD.' }],
    };
    vi.mocked(analyticsApi.previewCustomerQuickOrderList).mockResolvedValue(imported as never);
    vi.mocked(analyticsApi.previewCustomerQuickOrder).mockResolvedValue(imported as never);
    renderCustomer('en');
    await screen.findByTestId('quick-order-reorder-panel');
    fireEvent.click(screen.getByTestId('quick-order-tab-paste'));
    fireEvent.change(screen.getByTestId('quick-order-paste-input'), { target: { value: 'AK-LIST-3,10\nBAD,5' } });
    fireEvent.click(screen.getByTestId('quick-order-paste-check'));
    await waitFor(() => expect(analyticsApi.previewCustomerQuickOrderList).toHaveBeenCalledWith({ text: 'AK-LIST-3,10\nBAD,5' }));
    const expectedRow = tpl('en', 'Row {row}: {message}', {
      row: 2,
      message: tpl('en', 'Unknown SKU code: {sku}.', { sku: 'BAD' }),
    });
    expect(await screen.findByTestId('quick-order-import-error-2')).toBeTruthy();
    expectText(screen.getByTestId('quick-order-import-error-2'), expectedRow);
    expectText(screen.getByTestId('quick-order-import-errors'), 'Import errors (1)');
    await waitFor(() => expect(screen.getByTestId('quick-order-line-sku-3')).toBeTruthy());
    expectText(screen.getByTestId('quick-order-line-sku-3'), 'AK-LIST-3');
  });

  it('SKU search shows authorised published SKUs only and adds a selection that is then priced by the server', async () => {
    const line9 = {
      ...eligibleLine,
      skuId: 'sku-9',
      skuCode: 'AK-BAG-RED',
      colorName: '红色',
      colorNameEn: 'Red',
      quantity: 10,
      lineTotalCents: 42000,
      lastOrderedAt: undefined,
      lastQuantity: undefined,
      lastPaidUnitPriceCents: undefined,
    };
    // Start from an empty reorder history so the selection contains only the searched SKU.
    vi.mocked(analyticsApi.getCustomerQuickOrderReorder).mockResolvedValue(makePreview([]) as never);
    vi.mocked(analyticsApi.previewCustomerQuickOrder).mockResolvedValue(makePreview([line9]) as never);
    renderCustomer('en');
    await screen.findByTestId('quick-order-reorder-panel');
    fireEvent.click(screen.getByTestId('quick-order-tab-search'));
    fireEvent.change(screen.getByTestId('quick-order-search-input'), { target: { value: 'travel' } });
    await waitFor(() => expect(realApi.listCustomerProducts).toHaveBeenCalledWith({ search: 'travel' }));
    expect(await screen.findByTestId('quick-order-result-sku-9')).toBeTruthy();
    expect(screen.queryByTestId('quick-order-result-sku-10')).toBeNull();
    expectText(screen.getByTestId('quick-order-result-sku-9'), 'Travel Pack');
    expectText(screen.getByTestId('quick-order-result-sku-9'), 'Red');
    expectText(screen.getByTestId('quick-order-result-sku-9'), /Available: 12 PCS/);

    fireEvent.click(screen.getByTestId('quick-order-add-sku-9'));
    await waitFor(() =>
      expect(analyticsApi.previewCustomerQuickOrder).toHaveBeenLastCalledWith([{ skuId: 'sku-9', quantity: 10 }])
    );
    expect(await screen.findByTestId('quick-order-line-sku-9')).toBeTruthy();
    expectText(screen.getByTestId('quick-order-result-sku-9'), /Added to selection/);
  });
});

describe('QuickOrderView (P32) — sales read-only preview', () => {
  it('previews a current customer read-only: sales reorder/preview APIs by company, no cart writes', async () => {
    renderSales();
    expect(await screen.findByTestId('quick-order-view')).toBeTruthy();
    await waitFor(() => expect(analyticsApi.getSalesQuickOrderReorder).toHaveBeenCalledWith('cust-1', { limit: 50 }));
    await waitFor(() => expect(screen.getByTestId('quick-order-line-sku-1')).toBeTruthy());
    expectText(screen.getByTestId('quick-order-view'), 'Quick order preview (sales)');
    expect(screen.getByTestId('quick-order-readonly-note')).toBeTruthy();
    expect(screen.queryByTestId('quick-order-add-to-cart')).toBeNull();
    expect(analyticsApi.getCustomerQuickOrderReorder).not.toHaveBeenCalled();
    expect(analyticsApi.getMyCartRevision).not.toHaveBeenCalled();
    expect(analyticsApi.addCustomerQuickOrderToCart).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(analyticsApi.previewSalesQuickOrder).toHaveBeenCalledWith('cust-1', [{ skuId: 'sku-1', quantity: 20 }])
    );

    // Changing the customer company re-reads that customer's reorder history.
    fireEvent.change(screen.getByTestId('quick-order-company'), { target: { value: 'cust-2' } });
    await waitFor(() => expect(analyticsApi.getSalesQuickOrderReorder).toHaveBeenCalledWith('cust-2', { limit: 50 }));
  });

  it('internal users without analytics.read are denied', async () => {
    renderSales({ ...salesUser, permissions: ['sales.read_assigned'] });
    expect(await screen.findByTestId('quick-order-permission-notice')).toBeTruthy();
    expect(analyticsApi.getSalesQuickOrderReorder).not.toHaveBeenCalled();
  });
});
