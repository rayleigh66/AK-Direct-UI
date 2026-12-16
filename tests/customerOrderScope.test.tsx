// @vitest-environment jsdom
/**
 * Customer-scope isolation guard for the order-drawer transaction panels.
 *
 * When `scope === 'customer'`, every panel must render only the public
 * four-language view and call only `/api/customer/*` client functions — even
 * if the caller accidentally passes a permissive `can` callback. Internal
 * finance / fulfilment / after-sales endpoints must never be requested.
 */
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { InternalLanguageProvider } from '../src/real/internalLanguage';
import { CustomerLanguageProvider } from '../src/i18n/customerLanguage';
import { StepUpProvider } from '../src/real/components/v1Ops/StepUpProvider';

vi.mock('../src/real/api/v1Finance', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/real/api/v1Finance')>();
  return {
    ...actual,
    // Customer-only endpoints
    getCustomerOrderFinance: vi.fn(),
    getCustomerOrderTimeline: vi.fn(),
    getCustomerOrderLogistics: vi.fn(),
    getCustomerOrderDocuments: vi.fn(),
    confirmCustomerReceipt: vi.fn(),
    listCustomerAfterSales: vi.fn(),
    createCustomerAfterSales: vi.fn(),
    downloadCustomerDocument: vi.fn(),
    // Internal endpoints that must never be called in customer scope
    getOrderLedger: vi.fn(),
    getReconciliation: vi.fn(),
    listFeeApprovals: vi.fn(),
    listReviews: vi.fn(),
    listAnomalies: vi.fn(),
    listRiskFreezes: vi.fn(),
    listBankAccounts: vi.fn(),
    listRefunds: vi.fn(),
    listReversals: vi.fn(),
    listReceipts: vi.fn(),
    getOrderFulfillment: vi.fn(),
    listOrderDocuments: vi.fn(),
    listDocumentTemplates: vi.fn(),
    listAfterSalesCases: vi.fn(),
    getOrderItems: vi.fn(),
    listCorrections: vi.fn(),
    listFulfillmentQueue: vi.fn(),
    getAfterSalesStats: vi.fn(),
  };
});

import { FinanceOrderPanel } from '../src/real/views/v1Finance/FinanceOrderPanel';
import { FulfillmentOrderPanel } from '../src/real/views/v1Fulfillment/FulfillmentOrderPanel';
import { DocumentsOrderPanel } from '../src/real/views/v1Fulfillment/DocumentsOrderPanel';
import { AfterSalesOrderPanel } from '../src/real/views/v1Fulfillment/AfterSalesOrderPanel';
import { OrderActivityPanel } from '../src/real/views/v1Fulfillment/OrderActivityPanel';
import * as api from '../src/real/api/v1Finance';

const INTERNAL_FUNCTIONS = [
  'getOrderLedger',
  'getReconciliation',
  'listFeeApprovals',
  'listReviews',
  'listAnomalies',
  'listRiskFreezes',
  'listBankAccounts',
  'listRefunds',
  'listReversals',
  'listReceipts',
  'getOrderFulfillment',
  'listOrderDocuments',
  'listDocumentTemplates',
  'listAfterSalesCases',
  'getOrderItems',
  'listCorrections',
  'listFulfillmentQueue',
  'getAfterSalesStats',
] as const;

function expectNoInternalCalls() {
  for (const fn of INTERNAL_FUNCTIONS) {
    expect(vi.mocked(api[fn] as unknown as ReturnType<typeof vi.fn>), `${fn} must not be called in customer scope`).not.toHaveBeenCalled();
  }
}

function renderCustomerScope(ui: React.ReactElement) {
  return render(
    <InternalLanguageProvider userKey="customer-scope-test">
      <CustomerLanguageProvider locale="en" choose={() => undefined}>
        <StepUpProvider>{ui}</StepUpProvider>
      </CustomerLanguageProvider>
    </InternalLanguageProvider>
  );
}

// Customer portal accounts hold no internal permissions; pass a deliberately
// permissive `can` to prove the scope guard (not permission gating) isolates
// the customer view.
const permissiveCan = () => true;

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api.getCustomerOrderFinance).mockResolvedValue({
    orderId: 'order-1',
    orderNo: 'OD2612000001',
    currency: 'USD',
    orderTotalCents: 100000,
    payableCents: 100000,
    paidCents: 100000,
    refundedCents: 0,
    outstandingCents: 0,
    status: 'PAID',
    payments: [{ id: 'pay-1', date: '2026-12-14T08:00:00.000Z', amountCents: 100000, kind: 'PAYMENT', status: 'ACTIVE' }],
    refunds: [],
  });
  vi.mocked(api.getCustomerOrderTimeline).mockResolvedValue({
    events: [
      { node: 'SUBMITTED', occurredAt: '2026-12-10T08:00:00.000Z' },
      { node: 'SHIPPED', occurredAt: '2026-12-15T08:00:00.000Z' },
    ],
  });
  vi.mocked(api.getCustomerOrderLogistics).mockResolvedValue({
    logistics: { transportMode: 'Sea', carrier: 'COSCO', trackingNo: 'COSU1', status: 'IN_TRANSIT' },
  });
  vi.mocked(api.getCustomerOrderDocuments).mockResolvedValue([
    { id: 'doc-1', docType: 'CI', version: 1, documentNo: 'OD-1-CI-v1', publishedAt: '2026-12-15T08:00:00.000Z' },
  ]);
  vi.mocked(api.listCustomerAfterSales).mockResolvedValue([
    { id: 'case-1', orderId: 'order-1', status: 'OPEN', openedAt: '2026-12-15T09:00:00.000Z', summary: 'Damaged carton', lines: [] },
  ]);
});

afterEach(() => {
  cleanup();
});

describe('customer scope renders public panels and never calls internal APIs', () => {
  it('FinanceOrderPanel with scope=customer renders the public payment panel only', async () => {
    renderCustomerScope(<FinanceOrderPanel orderId="order-1" scope="customer" can={permissiveCan} />);
    expect(await screen.findByTestId('customer-payment-panel')).toBeTruthy();
    expect(screen.queryByTestId('finance-order-panel')).toBeNull();
    expect(api.getCustomerOrderFinance).toHaveBeenCalledWith('order-1');
    expectNoInternalCalls();
  });

  it('FulfillmentOrderPanel with scope=customer renders timeline/logistics/documents only', async () => {
    renderCustomerScope(<FulfillmentOrderPanel orderId="order-1" scope="customer" can={permissiveCan} />);
    expect(await screen.findByTestId('customer-fulfilment-panel')).toBeTruthy();
    expect(screen.queryByTestId('fulfillment-order-panel')).toBeNull();
    await waitFor(() => expect(api.getCustomerOrderTimeline).toHaveBeenCalledWith('order-1'));
    await waitFor(() => expect(api.getCustomerOrderLogistics).toHaveBeenCalledWith('order-1'));
    await waitFor(() => expect(api.getCustomerOrderDocuments).toHaveBeenCalledWith('order-1'));
    expectNoInternalCalls();
  });

  it('DocumentsOrderPanel with scope=customer renders the public document list only', async () => {
    renderCustomerScope(<DocumentsOrderPanel orderId="order-1" scope="customer" can={permissiveCan} />);
    expect(await screen.findByTestId('customer-documents-panel')).toBeTruthy();
    expect(screen.queryByTestId('documents-order-panel')).toBeNull();
    expect(api.getCustomerOrderDocuments).toHaveBeenCalledWith('order-1');
    expectNoInternalCalls();
  });

  it('AfterSalesOrderPanel with scope=customer renders the public after-sales panel only', async () => {
    renderCustomerScope(<AfterSalesOrderPanel orderId="order-1" scope="customer" can={permissiveCan} />);
    expect(await screen.findByTestId('customer-after-sales-panel')).toBeTruthy();
    expect(screen.queryByTestId('after-sales-order-panel')).toBeNull();
    expect(api.listCustomerAfterSales).toHaveBeenCalledWith('order-1');
    expectNoInternalCalls();
  });

  it('OrderActivityPanel with scope=customer renders only the public timeline', async () => {
    renderCustomerScope(<OrderActivityPanel orderId="order-1" scope="customer" can={permissiveCan} />);
    expect(await screen.findByTestId('customer-order-activity')).toBeTruthy();
    expect(screen.queryByTestId('order-activity-panel')).toBeNull();
    expect(api.getCustomerOrderTimeline).toHaveBeenCalledWith('order-1');
    expectNoInternalCalls();
  });
});
