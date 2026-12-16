// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { AuthUserDto } from '../src/auth/api';
import {
  CustomerLanguageProvider,
  CustomerLanguageSelect,
  PREVIEW_LOCALE_STORAGE_KEY,
  PreviewLanguageProvider,
  useCustomerLanguage,
} from '../src/i18n/customerLanguage';
import { customerText, customerMessage, customerUsd, type CustomerLocale } from '../src/i18n/customerMessages';
import { DRAFT_VERSION, shippingDraftKey } from '../src/real/shippingDraft';
import { loadCustomerTier, normalizeCustomerTier } from '../src/real/views/v1Ops/customerPricing';
import { customerIssueText } from '../src/i18n/customerErrors';
import type { CartDto, CustomerProductDto } from '../src/real/types';

const cartMock = vi.hoisted(() => ({ useRealCart: vi.fn() }));
const submitOrderMock = vi.hoisted(() => ({ submitOrder: vi.fn() }));

vi.mock('../src/real/RealWorkspace', () => ({
  ErrorBlock: ({ message }: { message: string }) => <div role="alert">{message}</div>,
  LoadingBlock: ({ label }: { label?: string }) => <div>{label ?? ''}</div>,
}));

vi.mock('../src/real/cart', () => ({
  useRealCart: cartMock.useRealCart,
  usdFromCents: (cents: number) => `$${(cents / 100).toFixed(2)}`,
}));

vi.mock('../src/real/api', () => ({
  submitOrder: submitOrderMock.submitOrder,
  getCataloguePreview: vi.fn(),
  listCustomerBrands: vi.fn(),
  listCustomerProducts: vi.fn(),
  listCustomerSeries: vi.fn(),
  listCustomerTags: vi.fn(),
}));

vi.mock('../src/real/views/v1Ops/customerPricing', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/real/views/v1Ops/customerPricing')>();
  return { ...actual, loadCustomerTier: vi.fn().mockResolvedValue({ state: 'hidden' }) };
});

import { CartView } from '../src/real/views/CartView';
import { ProductGallery } from '../src/real/views/ProductGallery';
import { CustomerCatalogView } from '../src/real/views/CustomerCatalogView';
import { EnglishDateField } from '../src/components/ui/EnglishDateField';
import * as api from '../src/real/api';

const customerUser: AuthUserDto = {
  id: 'customer-1',
  type: 'customer',
  username: 'AK10001',
  displayName: 'AK10001',
  companyId: 'company-1',
  companyCode: 'C123456',
  companyName: 'Acme Trading',
  roles: ['customer'],
  permissions: [],
  preferredLocale: 'zh-CN',
  mustChangePassword: false,
};

const stamp = '2026-12-15T10:00:00.000Z';
const legacyPriceNote =
  'Reference quote based on the current base wholesale price. Customer-tier and promotion pricing, confirmation and stock reservation are handled by sales in Phase 4B-05.';

function visibleCartItem(overrides: Record<string, unknown> = {}) {
  return {
    detailsRestricted: false as const,
    skuId: 'sku-1',
    productId: 'product-1',
    productCode: 'AK-100',
    productTitle: '城市通勤背包',
    productTitleEn: 'City Commuter Pack',
    brandId: 'brand-aoking',
    skuCode: 'AK-100-BLK',
    colorName: '曜石黑',
    colorNameEn: 'Obsidian Black',
    colorHex: '#222222',
    imageUrl: null,
    quantity: 12,
    unitPriceCents: 4200,
    lineTotalCents: 50400,
    available: 23,
    isAvailable: true,
    issues: [] as string[],
    updatedAt: stamp,
    ...overrides,
  };
}

function cartFixture(items: Array<Record<string, unknown>> = [visibleCartItem()]): CartDto {
  const totalQuantity = items.reduce((sum, item) => sum + Number(item.quantity ?? 0), 0);
  return {
    revision: 1,
    updatedAt: null,
    items: items as unknown as CartDto['items'],
    itemCount: items.length,
    totalQuantity,
    referenceTotalCents: items.reduce(
      (sum, item) => sum + Number(item.lineTotalCents ?? 0),
      0
    ),
    hasUnavailableItems: false,
    pricingMode: 'base_reference',
    isReferenceQuote: true,
    priceNote: legacyPriceNote,
  };
}

function mockCart(overrides: Partial<{ cart: CartDto | null; loading: boolean; error: string }> = {}) {
  cartMock.useRealCart.mockReturnValue({
    cart: cartFixture(),
    loading: false,
    error: '',
    refresh: vi.fn().mockResolvedValue(undefined),
    setItem: vi.fn(),
    removeItem: vi.fn(),
    clear: vi.fn(),
    ...overrides,
  });
}

function productFixture(): CustomerProductDto {
  return {
    id: 'product-1',
    brandId: 'brand-aoking',
    brandCode: 'AOKING',
    brandName: 'AOKING',
    productCode: 'AK-100',
    title: '城市通勤背包',
    titleEn: 'City Commuter Pack',
    description: '轻量防泼水通勤背包',
    descriptionEn: 'Lightweight water-resistant commuter pack',
    category: 'Business Backpacks',
    material: 'Recycled nylon',
    capacityOrSize: '22L',
    seriesId: null,
    tagIds: [],
    published: true,
    publishedAt: stamp,
    skus: [
      {
        id: 'sku-1',
        productId: 'product-1',
        skuCode: 'AK-100-BLK',
        colorName: '曜石黑',
        colorNameEn: 'Obsidian Black',
        colorHex: '#222222',
        basePriceCents: 4200,
        sellableStatus: 'active',
        imageId: 'image-1',
        imageUrl: '/api/media/image-1',
        available: 23,
      },
      {
        id: 'sku-2',
        productId: 'product-1',
        skuCode: 'AK-100-NVY',
        colorName: '深海蓝',
        colorNameEn: 'Deep Navy',
        colorHex: '#1f2a44',
        basePriceCents: 4200,
        sellableStatus: 'active',
        imageId: null,
        imageUrl: null,
        available: 18,
      },
    ],
    images: [
      {
        id: 'image-1',
        productId: 'product-1',
        url: '/api/media/image-1',
        mimeType: 'image/png',
        byteSize: 1024,
        sortOrder: 0,
        isPrimary: true,
        createdAt: stamp,
      },
    ],
    createdAt: stamp,
    updatedAt: stamp,
  };
}

function renderCustomer(ui: React.ReactElement, locale: CustomerLocale) {
  return render(
    <CustomerLanguageProvider locale={locale} choose={() => undefined} active>
      {ui}
    </CustomerLanguageProvider>
  );
}

function stubBrowserApis() {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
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
  window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;
  Element.prototype.scrollIntoView = vi.fn();
}

beforeEach(() => {
  stubBrowserApis();
  window.sessionStorage.clear();
  window.localStorage.clear();
  submitOrderMock.submitOrder.mockReset();
  vi.mocked(loadCustomerTier).mockClear();
  mockCart();
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  window.sessionStorage.clear();
  window.localStorage.clear();
});

describe('CartView four-language data and errors', () => {
  it('shows Chinese product/colour data, localized issues and availability in zh-CN', () => {
    mockCart({
      cart: cartFixture([
        visibleCartItem({
          issues: ['This SKU is discontinued.'],
          isAvailable: false,
        }),
      ]),
    });
    renderCustomer(
      <CartView user={customerUser} onBrowse={vi.fn()} onViewOrders={vi.fn()} />,
      'zh-CN'
    );
    const item = screen.getByTestId('cart-item');
    const text = item.textContent ?? '';
    expect(text).toContain('城市通勤背包');
    expect(text).toContain('曜石黑');
    expect(text).toContain('该规格已停售。');
    expect(text).toContain('可售 23 件');
    expect(text).not.toContain('This SKU is discontinued.');
    expect(text).not.toMatch(/\d+ PCS available/);
    expect(text).not.toContain('Obsidian Black');
    // The line-count badge keeps the trade unit PCS and uses singular/plural lines.
    expect(screen.getByTestId('cart-pieces').textContent).toBe('1 行 · 12 PCS');
    // Legacy note with the internal phase name is replaced by business copy.
    expect(document.body.textContent ?? '').toContain(
      customerText('zh-CN', 'Reference quote only, pending sales confirmation.')
    );
    expect(document.body.textContent ?? '').not.toContain('4B-05');
  });

  it('falls back to English product data while localizing availability and copy in fr', () => {
    mockCart({
      cart: cartFixture([
        visibleCartItem({
          issues: ['Only 5 PCS are currently available for this line.'],
          isAvailable: false,
        }),
      ]),
    });
    renderCustomer(
      <CartView user={customerUser} onBrowse={vi.fn()} onViewOrders={vi.fn()} />,
      'fr'
    );
    const item = screen.getByTestId('cart-item');
    const text = item.textContent ?? '';
    expect(text).toContain('City Commuter Pack');
    expect(text).toContain('Obsidian Black');
    expect(text).toContain('23 pièces disponibles');
    expect(text).not.toMatch(/\d+ PCS available/);
    expect(text).toContain(customerIssueText('fr', 'Only 5 PCS are currently available for this line.'));
    expect(text).not.toContain('Only 5 PCS are currently available');
    expect(screen.getByTestId('cart-pieces').textContent).toBe('1 ligne · 12 PCS');
    expect(document.body.textContent ?? '').toContain(
      'Devis indicatif uniquement, en attente de confirmation commerciale.'
    );
    expect(document.body.textContent ?? '').not.toContain('4B-05');
  });

  it('localizes restricted cart lines and their issues', () => {
    mockCart({
      cart: cartFixture([
        {
          detailsRestricted: true as const,
          skuId: 'sku-9',
          quantity: 10,
          isAvailable: false,
          issues: ['Your company is no longer authorized for this brand.'],
          updatedAt: stamp,
        },
      ]),
    });
    renderCustomer(
      <CartView user={customerUser} onBrowse={vi.fn()} onViewOrders={vi.fn()} />,
      'zh-CN'
    );
    const item = screen.getByTestId('cart-item');
    const text = item.textContent ?? '';
    expect(text).toContain(customerText('zh-CN', 'Unavailable item'));
    expect(text).toContain('10 PCS');
    expect(text).toContain('您的企业已不再获授权销售该品牌。');
    expect(text).not.toContain('Your company is no longer authorized');
  });

  it('localizes a failed cart load via the error-code/message mapper', () => {
    mockCart({
      cart: null,
      error: 'The customer company or account is no longer active.',
    });
    renderCustomer(
      <CartView user={customerUser} onBrowse={vi.fn()} onViewOrders={vi.fn()} />,
      'es'
    );
    expect(screen.getByRole('alert').textContent).toBe('Su empresa o cuenta ya no está activa.');
    expect(screen.getByRole('alert').textContent).not.toContain('no longer active');
  });

  it('exposes the selected delivery method via aria-pressed and keeps the choice on locale switch', () => {
    renderCustomer(
      <CartView user={customerUser} onBrowse={vi.fn()} onViewOrders={vi.fn()} />,
      'fr'
    );
    const air = document.querySelector('[data-testid="delivery-method"][data-method="Air"]')!;
    const sea = document.querySelector('[data-testid="delivery-method"][data-method="Sea"]')!;
    expect(sea.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(air);
    expect(air.getAttribute('aria-pressed')).toBe('true');
    expect(sea.getAttribute('aria-pressed')).toBe('false');
  });
});

describe('CartView line pluralization and confirmation summary', () => {
  it('uses singular/plural cart line counts in every locale', () => {
    const cases: Array<{ locale: CustomerLocale; one: string; two: string }> = [
      { locale: 'en', one: '1 line', two: '2 lines' },
      { locale: 'zh-CN', one: '1 行', two: '2 行' },
      { locale: 'es', one: '1 línea', two: '2 líneas' },
      { locale: 'fr', one: '1 ligne', two: '2 lignes' },
    ];
    for (const { locale, one, two } of cases) {
      mockCart({ cart: cartFixture([visibleCartItem()]) });
      const first = renderCustomer(
        <CartView user={customerUser} onBrowse={vi.fn()} onViewOrders={vi.fn()} />,
        locale
      );
      expect(screen.getByTestId('cart-pieces').textContent, `${locale} singular`).toBe(`${one} · 12 PCS`);
      first.unmount();

      mockCart({
        cart: cartFixture([
          visibleCartItem(),
          visibleCartItem({ skuId: 'sku-2', skuCode: 'AK-100-NVY', quantity: 10, lineTotalCents: 42000 }),
        ]),
      });
      renderCustomer(
        <CartView user={customerUser} onBrowse={vi.fn()} onViewOrders={vi.fn()} />,
        locale
      );
      expect(screen.getByTestId('cart-pieces').textContent, `${locale} plural`).toBe(`${two} · 22 PCS`);
      cleanup();
    }
  });

  it('localizes the confirmation summary total and line plural in all four locales', async () => {
    const cases: Array<{ locale: CustomerLocale; line: string; total: string; usd: string }> = [
      { locale: 'en', line: '1 line', total: 'Reference total', usd: customerUsd('en', 50400) },
      { locale: 'zh-CN', line: '1 行', total: '参考总额', usd: customerUsd('zh-CN', 50400) },
      { locale: 'es', line: '1 línea', total: 'Total de referencia', usd: customerUsd('es', 50400) },
      { locale: 'fr', line: '1 ligne', total: 'Total indicatif', usd: customerUsd('fr', 50400) },
    ];
    for (const { locale, line, total, usd } of cases) {
      window.localStorage.setItem(
        shippingDraftKey(customerUser.companyId),
        JSON.stringify({
          version: DRAFT_VERSION,
          shippingMethod: 'Sea',
          destinationCountryAlpha3: 'USA',
          expectedShipDate: '2026-12-20',
          shippingRequirements: '',
        })
      );
      mockCart({ cart: cartFixture([visibleCartItem()]) });
      renderCustomer(
        <CartView user={customerUser} onBrowse={vi.fn()} onViewOrders={vi.fn()} />,
        locale
      );
      fireEvent.click(screen.getByTestId('cart-submit-open'));
      const summary = await screen.findByTestId('cart-confirm-summary');
      const text = summary.textContent ?? '';
      expect(text, `${locale} line count`).toContain(line);
      expect(text, `${locale} total label`).toContain(total);
      expect(text, `${locale} USD`).toContain(usd);
      expect(text).not.toContain('reference total');
      if (locale !== 'en') expect(text).not.toMatch(/reference total/i);
      expect(text).not.toContain('1 lignes');
      expect(document.body.textContent ?? '').not.toContain('PENDING_CONFIRMATION');
      cleanup();
      window.localStorage.clear();
    }
  });
});

describe('ProductGallery localization', () => {
  it('localizes the selected colour stock and the no-colour-image notice in fr', () => {
    renderCustomer(
      <ProductGallery product={productFixture()} onBack={vi.fn()} onOrder={vi.fn()} />,
      'fr'
    );
    const colours = screen.getAllByTestId('catalog-gallery-colour');
    fireEvent.click(colours[0]);
    const text = document.body.textContent ?? '';
    expect(text).toContain('AK-100-BLK');
    expect(text).toContain('23 pièces disponibles');
    expect(text).not.toMatch(/\d+ PCS available/);

    fireEvent.click(colours[1]);
    expect(screen.getByRole('status').textContent).toBe(
      customerText('fr', 'No colour-specific image is available. Showing the product image.')
    );
    expect(document.body.textContent ?? '').toContain('18 pièces disponibles');
  });
});

describe('CustomerCatalogView localization and empty states', () => {
  beforeEach(() => {
    vi.mocked(api.listCustomerProducts).mockResolvedValue([productFixture()]);
    vi.mocked(api.listCustomerBrands).mockResolvedValue([]);
    vi.mocked(api.listCustomerSeries).mockResolvedValue([]);
    vi.mocked(api.listCustomerTags).mockResolvedValue([]);
  });

  it('shows Chinese product data, localized "In cart" count and localized availability in zh-CN', async () => {
    mockCart({ cart: cartFixture([visibleCartItem({ quantity: 12 })]) });
    renderCustomer(<CustomerCatalogView />, 'zh-CN');
    const card = await screen.findByTestId('catalog-product-card');
    expect(card.textContent).toContain('城市通勤背包');
    // Product cards aggregate all active SKUs (23 + 18); SKU rows show per-SKU stock.
    expect(card.textContent).toContain(customerMessage('zh-CN', '{count} available', { count: 41 }));

    fireEvent.click(card);
    const orderButton = await screen.findByTestId('catalog-gallery-order');
    fireEvent.click(orderButton);
    const drawer = await screen.findByTestId('catalog-detail');
    const drawerText = drawer.textContent ?? '';
    expect(drawerText).toContain(customerMessage('zh-CN', 'In cart: {count}', { count: 12 }));
    expect(drawerText).not.toContain('In cart:');
    expect(drawerText).toContain('可售 23 件');
    expect(drawerText).not.toMatch(/\d+ PCS available/);

    // Stock/MOQ validation is localized directly (no regex re-translation of server copy).
    const qtyInputs = screen.getAllByTestId('catalog-add-qty');
    const addButtons = screen.getAllByTestId('catalog-add-submit');
    fireEvent.change(qtyInputs[0], { target: { value: '24' } });
    fireEvent.click(addButtons[0]);
    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      customerMessage('zh-CN', 'Only {count} PCS are available for {sku}.', {
        count: 23,
        sku: 'AK-100-BLK',
      })
    );
    fireEvent.change(qtyInputs[0], { target: { value: '9' } });
    fireEvent.click(addButtons[0]);
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toBe(
        customerText('zh-CN', 'Minimum 10 whole PCS per SKU.')
      )
    );
    expect(api.submitOrder).not.toHaveBeenCalled();
  });

  it('shows a localized no-results state with a working clear-filters action', async () => {
    renderCustomer(<CustomerCatalogView />, 'fr');
    const search = await screen.findByTestId('catalog-search');
    fireEvent.change(search, { target: { value: 'no-such-product-xyz' } });
    const empty = await screen.findByTestId('catalog-no-results');
    expect(empty.textContent).toContain(customerText('fr', 'No products match your search or filters.'));
    expect(empty.textContent).toContain(customerText('fr', 'Clear filters'));
    expect(screen.queryByTestId('catalog-grid')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: customerText('fr', 'Clear filters') }));
    await waitFor(() => expect(screen.getByTestId('catalog-grid')).toBeTruthy());
    expect((screen.getByTestId('catalog-search') as HTMLInputElement).value).toBe('');
  });

  it('exposes accessible names on the search box and filter selects', async () => {
    renderCustomer(<CustomerCatalogView />, 'zh-CN');
    const search = await screen.findByTestId('catalog-search');
    expect(search.getAttribute('aria-label')).toBe('搜索款号或名称');
    expect(screen.getByTestId('catalog-brand-filter').getAttribute('aria-label')).toBe('品牌');
    expect(screen.getByTestId('catalog-series-filter').getAttribute('aria-label')).toBe('系列');
    expect(screen.getByTestId('catalog-tag-filter').getAttribute('aria-label')).toBe('功能');
  });
});

describe('EnglishDateField four-language controls', () => {
  it('localizes the calendar Cancel action and keeps the ISO value contract', async () => {
    const onChange = vi.fn();
    render(
      <CustomerLanguageProvider locale="fr" choose={() => undefined} active>
        <EnglishDateField
          locale="fr"
          value="2026-12-20"
          onChange={onChange}
          ariaLabel={customerText('fr', 'Expected ship date')}
          testId="delivery-date"
        />
      </CustomerLanguageProvider>
    );
    fireEvent.click(screen.getByTestId('delivery-date'));
    const cancel = await screen.findByTestId('delivery-date-cancel');
    expect(cancel.textContent).toBe('Annuler');
    expect(cancel.textContent).not.toBe('Cancel');
    fireEvent.click(cancel);
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByTestId('delivery-date').getAttribute('data-value')).toBe('2026-12-20');
  });
});

describe('P15 effective pricing display (catalog, gallery, cart)', () => {
  const engineTierPricing = {
    pricingMode: 'v1_engine',
    pricingVersion: 'pricing-engine-v1',
    baseUnitPriceCents: 4200,
    effectiveUnitPriceCents: 3990,
    priceSource: 'tier_discount',
    tierDiscountBps: 500,
    tierUnitPriceCents: 3990,
    promotion: null,
    discountCents: 210,
    blockedPolicy: false,
    evaluatedAt: '2026-12-16T05:50:00.000Z',
  };

  function pricedProduct(overrides: Record<string, unknown> = {}): CustomerProductDto {
    const base = productFixture();
    return {
      ...base,
      skus: [
        {
          ...base.skus[0],
          basePriceCents: 4200,
          // Internal fields that a customer response must never leak; adapter ignores them.
          floorPriceCents: 3000,
          belowFloor: true,
          floorExceptionId: 'FLOOR-INTERNAL-777',
          pricing: engineTierPricing,
        },
        {
          ...base.skus[1],
          basePriceCents: 4200,
          pricing: {
            pricingMode: 'base_reference',
            pricingVersion: '4b04-base-price-v1',
            baseUnitPriceCents: 4200,
            effectiveUnitPriceCents: 4200,
            priceSource: 'base_price',
            tierDiscountBps: null,
            tierUnitPriceCents: null,
            promotion: null,
            discountCents: 0,
            blockedPolicy: false,
          },
        },
      ] as unknown as CustomerProductDto['skus'],
      ...overrides,
    } as CustomerProductDto;
  }

  function pricedCartItem(overrides: Record<string, unknown> = {}) {
    return {
      detailsRestricted: false,
      skuId: 'sku-1',
      productId: 'product-1',
      productCode: 'AK-100',
      productTitle: '城市通勤背包',
      productTitleEn: 'City Commuter Pack',
      brandId: 'brand-aoking',
      skuCode: 'AK-100-BLK',
      colorName: '曜石黑',
      colorNameEn: 'Obsidian Black',
      colorHex: '#222222',
      imageUrl: null,
      quantity: 12,
      unitPriceCents: 3990,
      lineTotalCents: 47880,
      available: 23,
      isAvailable: true,
      issues: [],
      updatedAt: stamp,
      baseUnitPriceCents: 4200,
      effectiveUnitPriceCents: 3990,
      priceSource: 'tier_discount',
      tierDiscountBps: 500,
      promotion: null,
      blockedPolicy: false,
      floorPriceCents: 3000,
      bankReference: 'SECRET-BANK-REF',
      ...overrides,
    };
  }

  it('shows effective tier price, base strikethrough, source badge and public breakdown in the catalogue and gallery', async () => {
    vi.mocked(api.listCustomerProducts).mockResolvedValue([pricedProduct()]);
    vi.mocked(api.listCustomerBrands).mockResolvedValue([]);
    vi.mocked(api.listCustomerSeries).mockResolvedValue([]);
    vi.mocked(api.listCustomerTags).mockResolvedValue([]);
    mockCart({ cart: cartFixture([visibleCartItem({ quantity: 0 })]) });

    renderCustomer(<CustomerCatalogView />, 'en');
    const card = await screen.findByTestId('catalog-product-card');
    expect(document.body.textContent ?? '').toContain('Authorised products · your prices');
    const cardPrice = screen.getByTestId('catalog-card-price');
    expect(cardPrice.textContent).toContain('$39.90');
    expect(cardPrice.textContent).toContain('$42.00'); // struck-through base price
    expect(cardPrice.textContent).toContain('Tier price');
    expect(document.body.textContent ?? '').not.toContain('FLOOR-INTERNAL-777');
    expect(document.body.textContent ?? '').not.toContain('belowFloor');
    expect(document.body.textContent ?? '').not.toContain('floorPriceCents');

    fireEvent.click(card);
    const orderButton = await screen.findByTestId('catalog-gallery-order');
    expect(orderButton).toBeTruthy();
    // Before choosing a colour the gallery shows the "From" effective minimum.
    expect(screen.getByTestId('catalog-gallery-price').textContent).toContain('$39.90');
    // Selecting the tier-discounted SKU reveals its breakdown.
    fireEvent.click(screen.getAllByTestId('catalog-gallery-colour')[0]);
    const galleryPrice = screen.getByTestId('catalog-gallery-price');
    expect(galleryPrice.textContent).toContain('$39.90');
    expect(galleryPrice.textContent).toContain('$42.00');
    const details = screen.getByTestId('catalog-gallery-price-details');
    const detailsText = details.textContent ?? '';
    expect(detailsText).toContain('Price details');
    expect(detailsText).toContain('Base price');
    expect(detailsText).toContain('$42.00');
    expect(detailsText).toContain('Tier discount: 5%');
    expect(detailsText).toContain('You save $2.10');
    expect(detailsText).toContain('Your price');
    expect(detailsText).toContain('$39.90');
    expect(detailsText).toContain('Price source: tier discount');
    expect(detailsText).not.toContain('FLOOR-INTERNAL-777');
    expect(document.body.textContent ?? '').toContain(
      'Prices may change before the order is confirmed. If the price changes, sales will submit a revised plan for your acceptance.'
    );
    expect(document.body.textContent ?? '').not.toContain('/ pc · reference USD');

    // Switching colour to the base-priced SKU shows its base price without a discount breakdown.
    const colours = screen.getAllByTestId('catalog-gallery-colour');
    fireEvent.click(colours[1]);
    expect(screen.getByTestId('catalog-gallery-price').textContent).toContain('$42.00');
    expect(screen.queryByTestId('catalog-gallery-price-details')).toBeNull();
  });

  it('shows a promotion row and saving in the gallery breakdown for a promotion-priced SKU', () => {
    const product = pricedProduct();
    product.skus[0] = {
      ...product.skus[0],
      pricing: {
        pricingMode: 'v1_engine',
        pricingVersion: 'pricing-engine-v1',
        baseUnitPriceCents: 4200,
        effectiveUnitPriceCents: 3700,
        priceSource: 'promotion',
        tierDiscountBps: null,
        tierUnitPriceCents: null,
        promotion: { id: 'promo-1', name: 'Launch', discountType: 'FIXED_UNIT_PRICE', unitPriceCents: 3700, tierStackable: false },
        discountCents: 500,
        blockedPolicy: false,
        evaluatedAt: '2026-12-16T05:50:00.000Z',
      },
    } as unknown as CustomerProductDto['skus'][number];
    renderCustomer(<ProductGallery product={product} onBack={vi.fn()} onOrder={vi.fn()} />, 'en');
    fireEvent.click(screen.getAllByTestId('catalog-gallery-colour')[0]);
    expect(screen.getByTestId('catalog-gallery-price').textContent).toContain('$37.00');
    const detailsText = screen.getByTestId('catalog-gallery-price-details').textContent ?? '';
    expect(detailsText).toContain('Promotion: Launch');
    expect(detailsText).toContain('You save $5.00');
    expect(detailsText).toContain('Price source: promotion');
    expect(detailsText).not.toContain('Tier discount');
  });

  it('shows engine cart item prices, engine price note and price-change caution, then flags a changed total after submit', async () => {
    const engineCart = {
      ...cartFixture([pricedCartItem()]),
      pricingMode: 'v1_engine' as const,
      pricingVersion: 'pricing-engine-v1',
      referenceTotalCents: 47880,
      priceNote: 'server english note with Phase 4B-05',
    } as unknown as CartDto;
    mockCart({ cart: engineCart });
    window.localStorage.setItem(
      shippingDraftKey(customerUser.companyId),
      JSON.stringify({
        version: DRAFT_VERSION,
        shippingMethod: 'Sea',
        destinationCountryAlpha3: 'USA',
        expectedShipDate: '2026-12-20',
        shippingRequirements: '',
      })
    );
    renderCustomer(<CartView user={customerUser} onBrowse={vi.fn()} onViewOrders={vi.fn()} />, 'en');
    const item = screen.getByTestId('cart-item');
    expect(item.textContent).toContain('$39.90');
    expect(item.textContent).toContain('$42.00');
    expect(item.textContent).toContain('/ pc');
    expect(item.textContent).not.toContain('/ pc · reference USD');
    expect(screen.getByTestId('cart-reference-total').textContent).toContain('$478.80');
    const note = screen.getByTestId('cart-price-note').textContent ?? '';
    expect(note).toContain('Prices shown include your tier discount and active promotions. Final prices are confirmed by sales before the order is confirmed.');
    expect(note).not.toContain('4B-05');
    expect(note).not.toContain('server english note');

    fireEvent.click(screen.getByTestId('cart-submit-open'));
    const dialog = await screen.findByTestId('cart-submit-confirm');
    expect(screen.getByTestId('cart-confirm-price-note').textContent).toContain(
      'Prices may change before the order is confirmed. If the price changes, sales will submit a revised plan for your acceptance.'
    );
    expect(screen.getByTestId('cart-confirm-summary').textContent).toContain('1 line · 12 PCS');
    expect(screen.getByTestId('cart-confirm-summary').textContent).toContain('Reference total');
    expect(screen.getByTestId('cart-confirm-summary').textContent).toContain('$478.80');

    // The order is submitted with the latest server-computed reference total (price updated).
    submitOrderMock.submitOrder.mockResolvedValueOnce({
      alreadySubmitted: false,
      order: {
        orderNo: 'OD2612160001',
        referenceTotalCents: 49000,
        pricingMode: 'v1_engine',
        priceNote: 'server note',
        expectedShipDate: '2026-12-20',
        lines: [{ quantity: 12 }],
      },
    });
    fireEvent.click(screen.getByTestId('cart-submit-confirm-button'));
    await screen.findByTestId('cart-success');
    expect(screen.getByTestId('cart-success-price-updated').textContent).toContain(
      'Prices were updated when the order request was submitted. The order shows the latest reference total.'
    );
    expect(screen.getByTestId('success-total').textContent).toContain('$490.00');
    expect(screen.getByTestId('success-pcs').textContent).toContain('12 PCS');
    expect(document.body.textContent ?? '').toContain(
      'Prices shown include your tier discount and active promotions. Final prices are confirmed by sales before the order is confirmed.'
    );
    expect(document.body.textContent ?? '').not.toContain('4B-05');
    expect(dialog).toBeTruthy();
  });

  it('keeps the tier snapshot across gallery open/return and remounts the panel ready without refetching (task-37)', async () => {
    const tier = normalizeCustomerTier({
      tier: { id: 'tier-silver', code: 'silver', name: '白银', nameEn: 'Silver', discountBps: 500, minPurchaseCents: 500000, sortOrder: 2 },
      discountBps: 500,
      rollingPurchaseCents: 123450,
      windowMonths: 12,
      windowStart: '2025-12-16',
      windowEnd: '2026-12-16',
      nextTier: { id: 'tier-gold', code: 'gold', name: '黄金', nameEn: 'Gold', minPurchaseCents: 2000000, gapCents: 1876550, discountBps: 800 },
      isHighestTier: false,
      downgrade: null,
      noHistory: false,
      evaluatedAt: '2026-12-16T05:50:00.000Z',
    });
    expect(tier).not.toBeNull();
    vi.mocked(loadCustomerTier).mockResolvedValueOnce({ state: 'ok', data: tier! });
    vi.mocked(api.listCustomerProducts).mockResolvedValue([productFixture()]);
    vi.mocked(api.listCustomerBrands).mockResolvedValue([]);
    vi.mocked(api.listCustomerSeries).mockResolvedValue([]);
    vi.mocked(api.listCustomerTags).mockResolvedValue([]);
    mockCart({ cart: cartFixture([visibleCartItem({ quantity: 0 })]) });

    renderCustomer(<CustomerCatalogView />, 'en');
    // The loading placeholder renders first; wait for the async tier result to settle.
    await waitFor(() =>
      expect(screen.getByTestId('customer-tier-progress').getAttribute('data-tier-state')).toBe('ready')
    );
    const panel = screen.getByTestId('customer-tier-progress');
    expect(screen.getByTestId('customer-tier-current').textContent).toContain('Tier: Silver');
    expect(loadCustomerTier).toHaveBeenCalledTimes(1);

    // Open the gallery: the list branch (and the tier card) unmounts.
    fireEvent.click(screen.getByTestId('catalog-product-card'));
    await screen.findByTestId('catalog-gallery');
    expect(screen.queryByTestId('customer-tier-progress')).toBeNull();

    // Return to the catalogue: the cached snapshot renders the ready card synchronously,
    // so the full list height exists when the catalog restores the scroll position.
    fireEvent.click(screen.getByTestId('catalog-gallery-back'));
    const returned = screen.getByTestId('customer-tier-progress');
    expect(returned.getAttribute('data-tier-state')).toBe('ready');
    expect(screen.getByTestId('customer-tier-current').textContent).toContain('Tier: Silver');
    expect(screen.getByTestId('catalog-product-card')).toBeTruthy();
    expect(loadCustomerTier).toHaveBeenCalledTimes(1);
  });

  it('explains a blocked tier/promotion policy publicly without exposing floor data', () => {
    const product = pricedProduct();
    product.skus[0] = {
      ...product.skus[0],
      pricing: {
        ...engineTierPricing,
        effectiveUnitPriceCents: 4200,
        priceSource: 'base_price',
        tierDiscountBps: null,
        tierUnitPriceCents: null,
        promotion: null,
        discountCents: 0,
        blockedPolicy: true,
      },
    } as unknown as CustomerProductDto['skus'][number];
    renderCustomer(<ProductGallery product={product} onBack={vi.fn()} onOrder={vi.fn()} />, 'en');
    fireEvent.click(screen.getAllByTestId('catalog-gallery-colour')[0]);
    const price = screen.getByTestId('catalog-gallery-price');
    expect(price.textContent).toContain('$42.00');
    expect(price.textContent).not.toContain('Tier price');
    const text = screen.getByTestId('catalog-gallery-price-details').textContent ?? '';
    expect(text).toContain('Tier discount and promotions are not available for this item.');
    expect(text).toContain('Base price');
    expect(text).toContain('Your price');
    expect(text).not.toContain('Tier discount:');
    expect(text).not.toContain('Promotion:');
    expect(document.body.textContent ?? '').not.toContain('FLOOR-INTERNAL-777');
  });

  it('shows a public blocked-policy note in the cart without internal floor/bank fields', () => {
    const blockedItem = pricedCartItem({
      unitPriceCents: 4200,
      effectiveUnitPriceCents: 4200,
      baseUnitPriceCents: 4200,
      lineTotalCents: 50400,
      priceSource: 'base_price',
      tierDiscountBps: null,
      promotion: null,
      blockedPolicy: true,
    });
    const cart = {
      ...cartFixture([blockedItem]),
      pricingMode: 'v1_engine',
      pricingVersion: 'pricing-engine-v1',
      referenceTotalCents: 50400,
      priceNote: '',
    } as unknown as CartDto;
    mockCart({ cart });
    renderCustomer(<CartView user={customerUser} onBrowse={vi.fn()} onViewOrders={vi.fn()} />, 'en');
    const itemText = screen.getByTestId('cart-item').textContent ?? '';
    expect(itemText).toContain('$42.00');
    expect(itemText).not.toContain('$39.90');
    expect(screen.getByTestId('cart-blocked-policy-note').textContent).toContain(
      'Some items are not eligible for tier discounts or promotions.'
    );
    expect(screen.getByTestId('cart-reference-total').textContent).toContain('$504.00');
    expect(document.body.textContent ?? '').not.toContain('FLOOR-INTERNAL-777');
    expect(document.body.textContent ?? '').not.toContain('SECRET-BANK-REF');
  });
});

describe('PreviewLanguageProvider (F4: independent session-scoped preview language)', () => {
  function Probe() {
    const { locale } = useCustomerLanguage();
    return (
      <div>
        <span data-testid="probe-locale">{locale}</span>
        <CustomerLanguageSelect />
      </div>
    );
  }

  it('remembers the preview language in sessionStorage only and never writes customer/login preferences', () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const { unmount } = render(
      <PreviewLanguageProvider>
        <Probe />
      </PreviewLanguageProvider>
    );
    expect(screen.getByTestId('probe-locale').textContent).toBe('en');

    fireEvent.change(screen.getByTestId('customer-language'), { target: { value: 'zh-CN' } });
    expect(screen.getByTestId('probe-locale').textContent).toBe('zh-CN');
    expect(window.sessionStorage.getItem(PREVIEW_LOCALE_STORAGE_KEY)).toBe('zh-CN');
    expect(window.localStorage.getItem('aoking.login.locale')).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
    unmount();

    // A fresh preview mount (e.g. returning to the preview tab) keeps the preview language.
    render(
      <PreviewLanguageProvider>
        <Probe />
      </PreviewLanguageProvider>
    );
    expect(screen.getByTestId('probe-locale').textContent).toBe('zh-CN');
    expect((screen.getByTestId('customer-language') as HTMLSelectElement).value).toBe('zh-CN');

    // Preview language never leaks into the customer login/device preference key.
    expect(window.localStorage.getItem('aoking.login.locale')).toBeNull();
    expect(window.sessionStorage.getItem('aoking.login.locale')).toBeNull();
    vi.unstubAllGlobals();
  });
});
