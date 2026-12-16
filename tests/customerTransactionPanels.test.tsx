// @vitest-environment jsdom
/**
 * Customer-facing finance / fulfilment / after-sales panels (P23/P27/P28).
 *
 * Verifies four-language rendering, public-only fields (no internal approval,
 * bank, voucher, warehouse or risk data), empty/error states, receipt
 * confirmation and after-sales registration.
 */
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { CustomerLanguageProvider } from '../src/i18n/customerLanguage';
import type { CustomerLocale } from '../src/i18n/customerMessages';

vi.mock('../src/real/api/v1Finance', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/real/api/v1Finance')>();
  return {
    ...actual,
    getCustomerOrderFinance: vi.fn(),
    getCustomerOrderTimeline: vi.fn(),
    getCustomerOrderLogistics: vi.fn(),
    getCustomerOrderDocuments: vi.fn(),
    confirmCustomerReceipt: vi.fn(),
    listCustomerAfterSales: vi.fn(),
    createCustomerAfterSales: vi.fn(),
    downloadCustomerDocument: vi.fn(),
  };
});

import { CustomerOrderFinancePanel } from '../src/real/views/v1Finance/CustomerOrderFinancePanel';
import { CustomerOrderFulfillmentPanel } from '../src/real/views/v1Fulfillment/CustomerOrderFulfillmentPanel';
import { CustomerAfterSalesPanel } from '../src/real/views/v1Fulfillment/AfterSalesOrderPanel';
import { DocumentsOrderPanel } from '../src/real/views/v1Fulfillment/DocumentsOrderPanel';
import * as api from '../src/real/api/v1Finance';
import { customerTx } from '../src/real/views/v1Finance/customerTransactionMessages';

function renderCustomer(ui: React.ReactElement, locale: CustomerLocale = 'en') {
  return render(
    <CustomerLanguageProvider locale={locale} choose={() => undefined}>
      {ui}
    </CustomerLanguageProvider>
  );
}

const financeFixture = {
  orderId: 'order-1',
  orderNo: 'OD2612000001',
  currency: 'USD',
  orderTotalCents: 100000,
  payableCents: 100000,
  paidCents: 99750,
  refundedCents: 2000,
  refundedGoodsCents: 2000,
  refundedOverpaymentCents: 0,
  outstandingCents: 250,
  overpaymentCents: 0,
  status: 'PARTIALLY_PAID',
  payments: [
    {
      id: 'pay-1',
      date: '2026-12-14T08:00:00.000Z',
      amountCents: 99750,
      kind: 'PAYMENT',
      status: 'ACTIVE',
      goodsAmountCents: 99750,
      overpaymentCents: 0,
      // Internal-only fields a server must never leak; normaliser drops them.
      bankReference: 'SECRET-BANK-REF',
      voucher: { storageKey: 'internal/voucher.pdf' },
      approvalNote: 'INTERNAL-APPROVAL-NOTE',
    },
  ],
  refunds: [
    {
      id: 'refund-1',
      date: '2026-12-15T09:00:00.000Z',
      amountCents: 2000,
      kind: 'GOODS',
      refundKind: 'GOODS',
      status: 'EXECUTED',
    },
  ],
} as unknown as Awaited<ReturnType<typeof api.getCustomerOrderFinance>>;

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api.getCustomerOrderFinance).mockResolvedValue(financeFixture);
  vi.mocked(api.getCustomerOrderTimeline).mockResolvedValue({
    events: [
      { node: 'SUBMITTED', occurredAt: '2026-12-10T08:00:00.000Z' },
      { node: 'CONFIRMED', occurredAt: '2026-12-11T08:00:00.000Z' },
      { node: 'PAID', occurredAt: '2026-12-14T08:00:00.000Z' },
      { node: 'SHIPPED', occurredAt: '2026-12-15T08:00:00.000Z' },
    ],
  });
  vi.mocked(api.getCustomerOrderLogistics).mockResolvedValue({
    logistics: {
      transportMode: 'Sea',
      carrier: 'COSCO',
      forwarder: 'Global Forwarder',
      trackingNo: 'COSU123456',
      trackingUrl: 'https://track.example.com/COSU123456',
      etaDate: '2027-01-10',
      status: 'IN_TRANSIT',
    },
  });
  vi.mocked(api.getCustomerOrderDocuments).mockResolvedValue([
    {
      id: 'doc-1',
      docType: 'CI',
      version: 1,
      documentNo: 'OD-1-CI-v1',
      status: 'ISSUED',
      publishedAt: '2026-12-15T08:00:00.000Z',
      fileName: 'OD-1-CI-v1.pdf',
      mimeType: 'application/pdf',
      byteSize: 20480,
    },
    { id: 'doc-2', docType: 'PL', version: 1, documentNo: 'OD-1-PL-v1', publishedAt: '2026-12-15T08:00:00.000Z' },
  ]);
  vi.mocked(api.listCustomerAfterSales).mockResolvedValue([
    {
      id: 'case-1',
      orderId: 'order-1',
      orderNo: 'OD2612000001',
      status: 'IN_PROGRESS',
      openedAt: '2026-12-15T09:00:00.000Z',
      summary: 'One carton damaged in transit',
      lines: [{ issueType: 'DAMAGED', issueQuantity: 2, completedQuantity: 1 }],
    },
  ]);
});

afterEach(() => {
  cleanup();
});

describe('CustomerOrderFinancePanel · P23 public payment records', () => {
  it('shows payable, paid, refunded, outstanding and public records in English', async () => {
    renderCustomer(<CustomerOrderFinancePanel orderId="order-1" />, 'en');
    expect(await screen.findByTestId('customer-payment-panel')).toBeTruthy();
    expect(screen.getByTestId('customer-payment-payable').textContent).toContain('$1000.00');
    expect(screen.getByTestId('customer-payment-paid').textContent).toContain('$997.50');
    expect(screen.getByTestId('customer-payment-refunded').textContent).toContain('$20.00');
    expect(screen.getByTestId('customer-payment-outstanding').textContent).toContain('$2.50');
    expect(screen.getByTestId('customer-payment-status').textContent).toContain('Payment status: partially paid');
    expect(screen.getByTestId('customer-payment-record-pay-1')).toBeTruthy();
    expect(screen.getByTestId('customer-payment-refund-refund-1')).toBeTruthy();
    expect(screen.getByTestId('customer-payment-refund-refund-1').textContent).toContain('Goods refund');
    expect(screen.getByTestId('customer-payment-record-pay-1').textContent).toContain('Applied to this order $997.50');
  });

  it('never renders internal bank, voucher, approval or risk fields', async () => {
    renderCustomer(<CustomerOrderFinancePanel orderId="order-1" />, 'en');
    await screen.findByTestId('customer-payment-panel');
    const text = document.body.textContent ?? '';
    expect(text).not.toContain('SECRET-BANK-REF');
    expect(text).not.toContain('internal/voucher.pdf');
    expect(text).not.toContain('INTERNAL-APPROVAL-NOTE');
    expect(text).not.toContain('storageKey');
    // No internal finance vocabulary in the customer panel.
    for (const forbidden of ['Settlement', 'settlement', 'Reversal', 'reversal', 'Approval', 'approval', 'Risk freeze', 'voucher', 'Voucher']) {
      expect(text).not.toContain(forbidden);
    }
  });

  it('renders four languages for the payment panel', async () => {
    const expectations: Array<{ locale: CustomerLocale; heading: string; payable: string; empty: string }> = [
      { locale: 'zh-CN', heading: '付款与退款', payable: '应付金额', empty: '暂无付款记录。' },
      { locale: 'es', heading: 'Pagos y reembolsos', payable: 'Importe a pagar', empty: 'Aún no hay registros de pago.' },
      { locale: 'fr', heading: 'Paiements et remboursements', payable: 'Montant dû', empty: 'Aucun paiement enregistré pour le moment.' },
    ];
    for (const expectation of expectations) {
      vi.mocked(api.getCustomerOrderFinance).mockResolvedValue({ ...financeFixture, payments: [], refunds: [] });
      const { unmount } = renderCustomer(<CustomerOrderFinancePanel orderId="order-1" />, expectation.locale);
      expect(await screen.findByText(expectation.heading)).toBeTruthy();
      expect(screen.getByText(expectation.payable)).toBeTruthy();
      expect(screen.getByTestId('customer-payment-empty').textContent).toContain(expectation.empty);
      expect(screen.getByTestId('customer-refund-empty').textContent).toContain(
        customerTx(expectation.locale, 'No refund records yet.')
      );
      unmount();
    }
  });

  it('shows a localized retry state when loading fails', async () => {
    const { AuthApiError } = await import('../src/auth/api');
    vi.mocked(api.getCustomerOrderFinance).mockRejectedValue(new AuthApiError(500, 'request_failed', 'Internal stack trace'));
    renderCustomer(<CustomerOrderFinancePanel orderId="order-1" />, 'zh-CN');
    expect(await screen.findByTestId('customer-payment-error')).toBeTruthy();
    const text = screen.getByTestId('customer-payment-error').textContent ?? '';
    expect(text).toContain('付款详情加载失败。');
    expect(text).not.toContain('Internal stack trace');
    fireEvent.click(screen.getByTestId('customer-payment-retry'));
    await waitFor(() => expect(api.getCustomerOrderFinance).toHaveBeenCalledTimes(2));
  });
});

describe('CustomerOrderFulfillmentPanel · P27 timeline, logistics, receipt', () => {
  it('renders localized timeline and tracking information in Chinese', async () => {
    renderCustomer(<CustomerOrderFulfillmentPanel orderId="order-1" />, 'zh-CN');
    expect(await screen.findByTestId('customer-fulfilment-panel')).toBeTruthy();
    expect(screen.getByText('履约与物流')).toBeTruthy();
    expect(screen.getByTestId('customer-progress-node-SHIPPED')).toBeTruthy();
    expect(screen.getByTestId('customer-progress-node-CONFIRMED').textContent).toContain('订单已确认');
    expect(screen.getByTestId('customer-logistics-card').textContent).toContain('COSCO');
    expect(screen.getByTestId('customer-logistics-card').textContent).toContain('海运');
    expect(screen.getByTestId('customer-logistics-status').textContent).toContain('运输中');
    // no raw enum codes in customer UI
    const text = document.body.textContent ?? '';
    expect(text).not.toContain('IN_TRANSIT');
    expect(text).not.toContain('CONFIRMED');
  });

  it('confirms receipt after shipment and shows the confirmation notice', async () => {
    vi.mocked(api.confirmCustomerReceipt).mockResolvedValue(undefined);
    renderCustomer(<CustomerOrderFulfillmentPanel orderId="order-1" />, 'en');
    await screen.findByTestId('customer-fulfilment-panel');
    fireEvent.click(await screen.findByTestId('customer-confirm-receipt-open'));
    expect(await screen.findByTestId('customer-confirm-receipt-dialog')).toBeTruthy();
    fireEvent.click(screen.getByTestId('customer-confirm-receipt-submit'));
    await waitFor(() => expect(api.confirmCustomerReceipt).toHaveBeenCalledTimes(1));
    const [orderId, key] = vi.mocked(api.confirmCustomerReceipt).mock.calls[0];
    expect(orderId).toBe('order-1');
    expect(key).toMatch(/^confirm-receipt-/);
    expect(await screen.findByTestId('customer-fulfilment-notice')).toBeTruthy();
  });

  it('keeps receipt confirmation disabled before shipment', async () => {
    vi.mocked(api.getCustomerOrderTimeline).mockResolvedValue({
      events: [
        { node: 'SUBMITTED', occurredAt: '2026-12-10T08:00:00.000Z' },
        { node: 'CONFIRMED', occurredAt: '2026-12-11T08:00:00.000Z' },
      ],
    });
    renderCustomer(<CustomerOrderFulfillmentPanel orderId="order-1" />, 'en');
    expect(await screen.findByTestId('customer-confirm-receipt-hint')).toBeTruthy();
    expect(screen.queryByTestId('customer-confirm-receipt-open')).toBeNull();
  });

  it('lists published documents with PDF/HTML downloads and public file metadata', async () => {
    vi.mocked(api.downloadCustomerDocument).mockResolvedValue(undefined);
    renderCustomer(<DocumentsOrderPanel orderId="order-1" scope="customer" can={() => false} />, 'en');
    expect(await screen.findByTestId('customer-documents-panel')).toBeTruthy();
    const card = screen.getByTestId('customer-document-doc-1');
    expect(card.textContent).toContain('Commercial invoice');
    // Public metadata only: format tag, size and file name; never internal storage/status fields.
    expect(screen.getByTestId('customer-document-format-doc-1').textContent).toBe('PDF');
    expect(card.textContent).toContain('20.0 KB');
    expect(card.textContent).toContain('OD-1-CI-v1.pdf');
    expect(card.textContent).not.toContain('application/pdf');
    expect(card.textContent).not.toContain('ISSUED');
    // Legacy rows without fileName/mimeType still default to a PDF format tag.
    expect(screen.getByTestId('customer-document-format-doc-2').textContent).toBe('PDF');
    fireEvent.click(screen.getByTestId('customer-document-download-pdf-doc-1'));
    await waitFor(() => expect(api.downloadCustomerDocument).toHaveBeenCalledWith('doc-1', 'pdf'));
    fireEvent.click(screen.getByTestId('customer-document-download-html-doc-1'));
    await waitFor(() => expect(api.downloadCustomerDocument).toHaveBeenCalledWith('doc-1', 'html'));
    expect(api.downloadCustomerDocument).toHaveBeenCalledTimes(2);
  });

  it('shows a localized error when a customer document download fails (e.g. 404 for unpublished ids)', async () => {
    const { AuthApiError } = await import('../src/auth/api');
    vi.mocked(api.downloadCustomerDocument).mockRejectedValueOnce(new AuthApiError(404, 'document_not_found', 'Document not found.'));
    renderCustomer(<DocumentsOrderPanel orderId="order-1" scope="customer" can={() => false} />, 'zh-CN');
    fireEvent.click(await screen.findByTestId('customer-document-download-pdf-doc-1'));
    const err = await screen.findByTestId('customer-documents-download-error');
    expect(err.textContent).not.toContain('Document not found.');
    expect(err.textContent!.length).toBeGreaterThan(0);
  });

  it('does not render raw internal document fields or internal download endpoints for customers', async () => {
    renderCustomer(<DocumentsOrderPanel orderId="order-1" scope="customer" can={() => true} />, 'fr');
    expect(await screen.findByTestId('customer-documents-panel')).toBeTruthy();
    expect(screen.queryByTestId('documents-customs-print')).toBeNull();
    expect(screen.queryByTestId('documents-edit-open-doc-1')).toBeNull();
    expect(screen.queryByTestId('documents-download-pdf-doc-1')).toBeNull();
    const text = document.body.textContent ?? '';
    expect(text).not.toContain('storageKey');
    expect(text).not.toContain('DISPATCH_ERROR');
  });
});

describe('CustomerAfterSalesPanel · P28 public progress', () => {
  it('shows localized public progress without liability or internal fields', async () => {
    renderCustomer(<CustomerAfterSalesPanel orderId="order-1" />, 'zh-CN');
    expect(await screen.findByTestId('customer-after-sales-panel')).toBeTruthy();
    expect(screen.getByTestId('customer-after-sales-case-case-1').textContent).toContain('处理中');
    expect(screen.getByTestId('customer-after-sales-case-case-1').textContent).toContain('已处理数量: 1 PCS');
    const text = document.body.textContent ?? '';
    expect(text).not.toContain('IN_PROGRESS');
    expect(text).not.toContain('liability');
    expect(text).not.toContain('责任方');
  });

  it('submits a public after-sales request', async () => {
    vi.mocked(api.createCustomerAfterSales).mockResolvedValue([]);
    renderCustomer(<CustomerAfterSalesPanel orderId="order-1" />, 'en');
    await screen.findByTestId('customer-after-sales-panel');
    fireEvent.click(screen.getByTestId('customer-after-sales-open'));
    await screen.findByTestId('customer-after-sales-summary');
    fireEvent.change(screen.getByTestId('customer-after-sales-summary'), { target: { value: 'Box was crushed on arrival' } });
    fireEvent.change(screen.getByTestId('customer-after-sales-sku-0'), { target: { value: 'SKU-A' } });
    fireEvent.change(screen.getByTestId('customer-after-sales-qty-0'), { target: { value: '2' } });
    fireEvent.click(screen.getByTestId('customer-after-sales-submit'));
    await waitFor(() => expect(api.createCustomerAfterSales).toHaveBeenCalledTimes(1));
    const [orderId, input] = vi.mocked(api.createCustomerAfterSales).mock.calls[0];
    expect(orderId).toBe('order-1');
    expect(input.summary).toBe('Box was crushed on arrival');
    expect(input.lines).toEqual([expect.objectContaining({ skuCode: 'SKU-A', issueType: 'DAMAGED', issueQuantity: 2 })]);
    expect(input.idempotencyKey).toMatch(/^customer-after-sales-/);
    expect(await screen.findByTestId('customer-after-sales-notice')).toBeTruthy();
  });

  it('shows the empty state and keeps the registration form valid', async () => {
    vi.mocked(api.listCustomerAfterSales).mockResolvedValue([]);
    renderCustomer(<CustomerAfterSalesPanel orderId="order-1" />, 'fr');
    expect(await screen.findByTestId('customer-after-sales-empty')).toBeTruthy();
    expect(screen.getByTestId('customer-after-sales-empty').textContent).toContain('Aucune demande après-vente');
    fireEvent.click(screen.getByTestId('customer-after-sales-open'));
    await screen.findByTestId('customer-after-sales-summary');
    fireEvent.click(screen.getByTestId('customer-after-sales-submit'));
    expect(await screen.findByTestId('customer-after-sales-form-error')).toBeTruthy();
    expect(api.createCustomerAfterSales).not.toHaveBeenCalled();
  });
});
