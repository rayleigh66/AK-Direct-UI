// @vitest-environment jsdom
/**
 * P02.2 four-language closure for OrdersView (task-20).
 *
 * Renders the customer order list + unified OrderDrawer across fr / es / zh-CN
 * (and en) and guards against the P02.2 gap classes:
 *   - raw enums (ACCEPTED / APPROVED / PENDING / NOT_REQUIRED / ...)
 *   - English history event labels / reasons on the customer timeline
 *   - English product/colour names when zh-CN content exists
 *   - legacy internal-phase price notes ("Phase 4B-05")
 *   - untranslated headings, status notes, cancellation reasons and `/ pc`
 *   - raw server error text (mapped via customerErrorMessage)
 */
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AuthApiError } from '../src/auth/api';
import { CustomerLanguageProvider } from '../src/i18n/customerLanguage';
import {
  customerEnumLabel,
  customerHistoryEventDetail,
  customerHistoryEventLabel,
  customerMessage,
  customerPriceNote,
  customerSystemNote,
  customerText,
  LEGACY_REFERENCE_PRICE_NOTE,
  type CustomerLocale,
} from '../src/i18n/customerMessages';
import { customerErrorMessage } from '../src/i18n/customerErrors';
import type { CustomerOrderDto } from '../src/real/types';

vi.mock('../src/real/RealWorkspace', () => ({
  ErrorBlock: ({ message }: { message: string }) => <div role="alert">{message}</div>,
  LoadingBlock: ({ label }: { label?: string }) => <div>{label ?? ''}</div>,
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
import { InternalLanguageProvider } from '../src/real/internalLanguage';
import * as api from '../src/real/api';

const stamp = '2026-11-10T08:00:00.000Z';
const RESERVE_UNTIL = '2026-12-15T12:00:00.000Z';

const RAW_ENUM_PATTERN =
  /\b(ACCEPTED|APPROVED|PENDING|SUBMITTED|NOT_REQUIRED|SUPERSEDED|REJECTED|ACTIVE|EXPIRED|RELEASED|CONFIRMED|ADMIN_CANCELLED|PLAN_ACCEPTED|PLAN_REJECTED|PLAN_SUBMITTED|PRICE_APPROVED|PRICE_REJECTED|LINES_MODIFIED|RESERVATION_EXPIRED|RESERVATION_EXTENDED|RESERVATION_RELEASED)\b/;

const baseLine = {
  id: 'line-1',
  lineNumber: 1,
  skuId: 'sku-1',
  productId: 'product-1',
  productCode: 'AK-TRIP',
  productTitle: '旅行背包',
  productTitleEn: 'Travel Pack',
  skuCode: 'AK-TRIP-BLK',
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

const planLine = {
  lineNumber: 1,
  skuId: 'sku-1',
  productId: 'product-1',
  productCode: 'AK-TRIP',
  productTitle: '旅行背包',
  productTitleEn: 'Travel Pack',
  skuCode: 'AK-TRIP-BLK',
  colorName: '曜石黑',
  colorNameEn: 'Obsidian Black',
  colorHex: '#23272B',
  quantity: 12,
  referenceUnitPriceCents: 4200,
  unitPriceCents: 4100,
  lineTotalCents: 49200,
  priceChanged: true,
};

function plan(overrides: Partial<NonNullable<CustomerOrderDto['currentPlan']>> = {}) {
  return {
    id: 'plan-1',
    version: 2,
    status: 'ACCEPTED' as const,
    planDigest: 'digest-1',
    quantityTotal: 12,
    totalCents: 49200,
    requiresPriceApproval: true,
    priceApprovalStatus: 'APPROVED' as const,
    acceptanceReady: true,
    canAccept: false,
    canReject: false,
    lines: [planLine],
    acceptance: { id: 'acc-1', outcome: 'ACCEPTED' as const, decidedAt: stamp },
    createdAt: stamp,
    ...overrides,
  };
}

function confirmedOrder(): CustomerOrderDto {
  return {
    id: 'order-i18n-1',
    orderNo: 'OD2611100009',
    status: 'CONFIRMED',
    statusLabel: 'Confirmed',
    revision: 3,
    lines: [baseLine],
    referenceTotalCents: 50400,
    finalTotalCents: 49200,
    pricingMode: 'base_reference',
    pricingVersion: 'pricing-v1',
    isReferenceQuote: true,
    priceNote: LEGACY_REFERENCE_PRICE_NOTE,
    shippingMethod: 'Sea',
    destinationCountryAlpha3: 'USA',
    expectedShipDate: '2026-12-20',
    shippingRequirements: '',
    customerVisibleNote: `Order confirmed. Stock is reserved until ${RESERVE_UNTIL}.`,
    submittedAt: stamp,
    updatedAt: stamp,
    cancelledAt: null,
    cancelReason: null,
    cancellationKind: null,
    currentPlan: plan(),
    planHistory: [{ version: 2, status: 'ACCEPTED', totalCents: 49200, createdAt: stamp }],
    acceptance: { id: 'acc-1', outcome: 'ACCEPTED', decidedAt: stamp },
    canAcceptPlan: false,
    canRejectPlan: false,
    buyerAuthorized: true,
    confirmation: {
      confirmedAt: stamp,
      finalTotalCents: 49200,
      finalLines: [{ ...planLine, baseReferenceUnitPriceCents: 4200 }],
      reservation: {
        id: 'res-1',
        version: 1,
        status: 'ACTIVE',
        effectiveStatus: 'ACTIVE',
        overdue: false,
        confirmedAt: stamp,
        expiresAt: RESERVE_UNTIL,
        hardDeadlineAt: '2026-12-18T12:00:00.000Z',
        totalExtensionHours: 24,
        releasedAt: null,
        releaseReason: null,
      },
    },
    history: [
      {
        eventType: 'SUBMITTED',
        fromStatus: null,
        toStatus: 'PENDING_CONFIRMATION',
        reason: 'Order submitted',
        createdAt: stamp,
      },
      {
        eventType: 'PLAN_ACCEPTED',
        fromStatus: 'PENDING_CONFIRMATION',
        toStatus: 'PENDING_CONFIRMATION',
        reason: 'Plan accepted by the buyer confirmer',
        createdAt: stamp,
      },
      {
        eventType: 'PRICE_APPROVED',
        fromStatus: 'PENDING_CONFIRMATION',
        toStatus: 'PENDING_CONFIRMATION',
        reason: 'Price change approved — 备注定金',
        createdAt: stamp,
      },
      {
        eventType: 'CONFIRMED',
        fromStatus: 'PENDING_CONFIRMATION',
        toStatus: 'CONFIRMED',
        reason: `Order confirmed. Stock is reserved until ${RESERVE_UNTIL}.`,
        createdAt: stamp,
      },
    ] as unknown as CustomerOrderDto['history'],
  };
}

function pendingPlanOrder(): CustomerOrderDto {
  return {
    ...confirmedOrder(),
    id: 'order-i18n-2',
    orderNo: 'OD2611100010',
    status: 'PENDING_CONFIRMATION',
    revision: 2,
    finalTotalCents: null,
    customerVisibleNote: 'Order submitted.',
    currentPlan: plan({
      status: 'REJECTED',
      priceApprovalStatus: 'REJECTED',
      acceptance: null,
    }),
    planHistory: [],
    acceptance: null,
    confirmation: null,
    canAcceptPlan: true,
    canRejectPlan: true,
    history: [
      {
        eventType: 'SUBMITTED',
        fromStatus: null,
        toStatus: 'PENDING_CONFIRMATION',
        reason: 'Order submitted',
        createdAt: stamp,
      },
      {
        eventType: 'PLAN_REJECTED',
        fromStatus: 'PENDING_CONFIRMATION',
        toStatus: 'PENDING_CONFIRMATION',
        reason: 'Plan returned to sales — 价格太高，请重新报价',
        createdAt: stamp,
      },
    ] as unknown as CustomerOrderDto['history'],
  };
}

function cancelledOrder(): CustomerOrderDto {
  return {
    ...confirmedOrder(),
    id: 'order-i18n-3',
    orderNo: 'OD2611100011',
    status: 'CANCELLED',
    currentPlan: null,
    planHistory: [],
    acceptance: null,
    confirmation: null,
    canAcceptPlan: false,
    canRejectPlan: false,
    cancelledAt: stamp,
    cancelReason: 'Customer cancelled before confirmation.',
    customerVisibleNote: 'Customer cancelled before confirmation.',
    history: [
      {
        eventType: 'CANCELLED',
        fromStatus: 'PENDING_CONFIRMATION',
        toStatus: 'CANCELLED',
        reason: 'Order cancelled by customer — Customer cancelled before confirmation.',
        createdAt: stamp,
      },
    ] as unknown as CustomerOrderDto['history'],
  };
}

function renderCustomer(locale: CustomerLocale, order: CustomerOrderDto) {
  vi.mocked(api.listCustomerOrders).mockResolvedValue([order]);
  vi.mocked(api.getCustomerOrder).mockResolvedValue(order);
  return render(
    <InternalLanguageProvider userKey={`orders-i18n-${locale}`}>
      <CustomerLanguageProvider locale={locale} choose={vi.fn()}>
        <OrdersView scope="customer" />
      </CustomerLanguageProvider>
    </InternalLanguageProvider>
  );
}

async function openDetail() {
  fireEvent.click(await screen.findByTestId('customer-order-card'));
  const drawer = await screen.findByTestId('order-detail-drawer');
  await within(drawer).findByTestId('order-detail');
  return drawer;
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
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('OrdersView customer four-language closure (P02.2 / task-20)', () => {
  it.each(['fr', 'es', 'zh-CN'] as CustomerLocale[])(
    'localizes the customer list, plan, confirmation, history and notes in %s',
    async locale => {
      const order = confirmedOrder();
      renderCustomer(locale, order);

      // Heading + subtitle follow the selected language (QA P02.2 gap heading).
      const card = await screen.findByTestId('customer-order-card');
      const listText = document.body.textContent ?? '';
      expect(listText).toContain(customerText(locale, 'My company orders'));
      expect(listText).toContain(customerText(locale, 'All accounts of your company can see these orders.'));
      expect(listText).not.toContain('My company orders');
      expect(listText).not.toContain('All accounts of your company can see these orders.');
      expect(listText).toContain(customerText(locale, 'Sea'));

      fireEvent.click(card);
      const drawer = await screen.findByTestId('order-detail-drawer');
      await within(drawer).findByTestId('order-detail');
      const text = drawer.textContent ?? '';

      // Product/colour names: zh-CN uses maintained content; es/fr fall back to English.
      if (locale === 'zh-CN') {
        expect(text).toContain('旅行背包');
        expect(text).toContain('曜石黑');
      } else {
        expect(text).toContain('Travel Pack');
        expect(text).toContain('Obsidian Black');
      }

      // Enums are localized labels, never raw codes.
      for (const expected of [
        customerEnumLabel(locale, 'planStatus', 'ACCEPTED'),
        customerEnumLabel(locale, 'priceApproval', 'APPROVED'),
        customerEnumLabel(locale, 'acceptance', 'ACCEPTED'),
        customerEnumLabel(locale, 'reservation', 'ACTIVE'),
      ]) {
        expect(text).toContain(expected);
      }
      expect(text).not.toMatch(RAW_ENUM_PATTERN);

      // Timeline: localized labels, English server labels stripped, user text kept.
      expect(text).toContain(customerHistoryEventLabel(locale, 'PLAN_ACCEPTED'));
      expect(text).toContain(customerHistoryEventLabel(locale, 'CONFIRMED'));
      expect(text).toContain('备注定金');
      expect(text).not.toContain('Plan accepted by the buyer confirmer');
      expect(text).not.toContain('Order submitted');
      expect(text).not.toContain('Price change approved');

      // Status note + reservation note are localized, with no phase leak.
      expect(text).toContain(
        customerSystemNote(locale, `Order confirmed. Stock is reserved until ${RESERVE_UNTIL}.`)
      );
      expect(text).not.toContain('4B-05');
      expect(text).not.toContain('Phase');
      expect(text).not.toContain('Reference quote based on the current base wholesale price. Customer-tier');

      // The price note lives in the help disclosure: open it with keyboard focus
      // and verify the legacy internal-phase note is replaced by business copy.
      const helpButton = within(drawer).getByRole('button', {
        name: new RegExp(customerText(locale, 'Reference pricing details')),
      });
      fireEvent.focus(helpButton);
      const tooltip = await within(drawer).findByRole('tooltip');
      expect(tooltip.textContent).toContain(customerPriceNote(locale, LEGACY_REFERENCE_PRICE_NOTE));
      expect(tooltip.textContent).not.toContain('4B-05');
      expect(tooltip.textContent).not.toContain('Phase');
      if (locale !== 'en') {
        expect(tooltip.textContent).not.toContain(
          'Reference quote based on the current base wholesale price.'
        );
      }
      fireEvent.blur(helpButton);

      // `/ pc` and "Reference prices only." use dictionary entries.
      expect(text).toContain(customerText(locale, '/ pc'));
      expect(text).toContain(customerText(locale, 'Reference prices only.'));
      expect(text).toContain(customerText(locale, 'Order details'));
      expect(text).toContain(customerText(locale, 'Expected ship'));
      expect(text).toContain(customerText(locale, 'Sales plan'));
      expect(text).toContain(customerText(locale, 'Confirmed order'));
    }
  );

  it('localizes declined/returned plan copies and keeps user rejection reason verbatim', async () => {
    for (const locale of ['fr', 'es', 'zh-CN'] as CustomerLocale[]) {
      const declined = pendingPlanOrder();
      renderCustomer(locale, declined);
      const drawer = await openDetail();
      const text = drawer.textContent ?? '';
      expect(text).toContain(
        customerText(locale, 'The price change was declined. Sales must submit a new price state.')
      );
      expect(text).not.toContain('The price change was declined. Sales must submit a new price state.');
      expect(text).not.toContain('The buyer returned this plan to sales.');
      expect(text).toContain(customerHistoryEventLabel(locale, 'PLAN_REJECTED'));
      expect(text).toContain(
        customerHistoryEventDetail(locale, 'PLAN_REJECTED', 'Plan returned to sales — 价格太高，请重新报价')
      );
      expect(text).toContain('价格太高，请重新报价');
      expect(text).not.toMatch(RAW_ENUM_PATTERN);
      cleanup();

      // Buyer rejected the plan while the price approval stayed approved.
      const returned = {
        ...pendingPlanOrder(),
        currentPlan: plan({ status: 'REJECTED', priceApprovalStatus: 'APPROVED', acceptance: null }),
      };
      renderCustomer(locale, returned);
      const drawer2 = await openDetail();
      const text2 = drawer2.textContent ?? '';
      expect(text2).toContain(customerText(locale, 'The buyer returned this plan to sales.'));
      expect(text2).not.toContain('The buyer returned this plan to sales.');
      expect(text2).not.toContain('The price change was declined. Sales must submit a new price state.');
      expect(text2).not.toMatch(RAW_ENUM_PATTERN);
      cleanup();
    }
  });

  it('localizes the cancellation reason and cancelled timeline without raw enums', async () => {
    for (const locale of ['fr', 'es', 'zh-CN'] as CustomerLocale[]) {
      const order = cancelledOrder();
      renderCustomer(locale, order);
      const drawer = await openDetail();
      const text = drawer.textContent ?? '';

      expect(text).toContain(customerHistoryEventLabel(locale, 'CANCELLED'));
      expect(text).toContain(customerSystemNote(locale, 'Customer cancelled before confirmation.'));
      expect(text).not.toContain('Order cancelled by customer');
      expect(text).not.toContain('Customer cancelled before confirmation.');
      expect(text).not.toMatch(RAW_ENUM_PATTERN);
      cleanup();
    }
  });

  it('keeps English enum labels readable in en (no raw codes) and shows the price-changed badge only where localized', async () => {
    const order = confirmedOrder();
    renderCustomer('en', order);
    const drawer = await openDetail();
    const text = drawer.textContent ?? '';
    expect(text).toContain('Plan status: accepted');
    expect(text).toContain('Price approval: approved');
    expect(text).toContain('Buyer decision: accepted');
    expect(text).toContain('Reservation: active');
    expect(text).not.toMatch(RAW_ENUM_PATTERN);
    // English fallback keeps the legacy badge copy until a localized key exists.
    expect(text).toContain('price changed');
  });

  function renderCustomerRaw(locale: CustomerLocale, order: CustomerOrderDto) {
    return render(
      <InternalLanguageProvider userKey={`orders-i18n-raw-${locale}`}>
        <CustomerLanguageProvider locale={locale} choose={vi.fn()}>
          <OrdersView scope="customer" />
        </CustomerLanguageProvider>
      </InternalLanguageProvider>
    );
  }

  it('maps customer API errors to localized messages without echoing raw server text', async () => {
    vi.mocked(api.listCustomerOrders).mockResolvedValue([confirmedOrder()]);
    vi.mocked(api.getCustomerOrder).mockRejectedValueOnce(
      new AuthApiError(409, 'order_version_conflict', 'The order changed in another session.')
    );
    renderCustomerRaw('fr', confirmedOrder());
    const card = await screen.findByTestId('customer-order-card');
    fireEvent.click(card);
    const drawer = await screen.findByTestId('order-detail-drawer');
    const error = await within(drawer).findByRole('alert');
    expect(error.textContent).toContain(
      customerErrorMessage(
        new AuthApiError(409, 'order_version_conflict', 'The order changed in another session.'),
        'fr'
      )
    );
    expect(error.textContent).not.toContain('The order changed in another session.');
    cleanup();

    // Unknown server failures never leak internal text; a localized fallback is shown.
    vi.mocked(api.listCustomerOrders).mockResolvedValue([confirmedOrder()]);
    vi.mocked(api.getCustomerOrder).mockRejectedValueOnce(
      new Error('Internal stack trace: /srv/app secret-token')
    );
    renderCustomerRaw('fr', confirmedOrder());
    fireEvent.click(await screen.findByTestId('customer-order-card'));
    const drawer2 = await screen.findByTestId('order-detail-drawer');
    const error2 = await within(drawer2).findByRole('alert');
    expect(error2.textContent).not.toContain('Internal stack trace');
    expect(error2.textContent).not.toContain('secret-token');
    expect(error2.textContent).toContain(
      customerErrorMessage(new Error('Internal stack trace: /srv/app secret-token'), 'fr')
    );
  });

  it('keeps customer drawer tabs hidden until a localized panel is supplied', async () => {
    renderCustomer('fr', confirmedOrder());
    const drawer = await openDetail();
    expect(within(drawer).queryByTestId('order-drawer-tabs')).toBeNull();
    expect(within(drawer).queryByTestId('order-drawer-tab-finance')).toBeNull();
    expect(within(drawer).queryByTestId('order-drawer-tab-logs')).toBeNull();
    // No English placeholder copy is exposed to customers.
    expect(drawer.textContent).not.toContain('not connected yet');
    expect(drawer.textContent).not.toContain('Overview');
  });

  it('localizes the list-level load error instead of showing raw server English', async () => {
    vi.mocked(api.listCustomerOrders).mockRejectedValue(
      new AuthApiError(500, 'internal_error', 'SQLSTATE 42P01 at /srv/app/orders.ts')
    );
    render(
      <InternalLanguageProvider userKey="orders-i18n-list-error">
        <CustomerLanguageProvider locale="fr" choose={vi.fn()}>
          <OrdersView scope="customer" />
        </CustomerLanguageProvider>
      </InternalLanguageProvider>
    );
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).not.toContain('SQLSTATE');
    expect(alert.textContent).not.toContain('/srv/app');
    expect(alert.textContent).toContain(
      customerErrorMessage(
        new AuthApiError(500, 'internal_error', 'SQLSTATE 42P01 at /srv/app/orders.ts'),
        'fr'
      )
    );
  });
});
