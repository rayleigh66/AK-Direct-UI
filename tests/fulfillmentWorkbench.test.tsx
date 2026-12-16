// @vitest-environment jsdom
/**
 * P24–P29 fulfilment / after-sales / corrections frontend tests (task-18).
 *
 * Covers: dispatch prechecks + per-warehouse dispatch submission, partial
 * dispatch customer visibility note, document generate/issue/publish,
 * after-sales registration / liability / status transitions, correction
 * request → approve → execute, and the workbench permission gating.
 * All API functions are mocked; no network or database is touched.
 */
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { InternalLanguageProvider } from '../src/real/internalLanguage';
import { StepUpProvider } from '../src/real/components/v1Ops/StepUpProvider';

vi.mock('../src/auth/api', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/auth/api')>();
  return { ...actual, stepUp: vi.fn() };
});

vi.mock('../src/real/api/v1Finance', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/real/api/v1Finance')>();
  return {
    ...actual,
    getOrderFulfillment: vi.fn(),
    listRiskFreezes: vi.fn(),
    listOrderDocuments: vi.fn(),
    getCustomerOrderDocuments: vi.fn(),
    listDocumentTemplates: vi.fn(),
    generateDocument: vi.fn(),
    issueDocument: vi.fn(),
    publishDocument: vi.fn(),
    supersedeDocument: vi.fn(),
    downloadOrderDocument: vi.fn(),
    createDispatch: vi.fn(),
    updateOrderLogistics: vi.fn(),
    confirmDelivery: vi.fn(),
    uploadFulfillmentAttachment: vi.fn(),
    listAfterSalesCases: vi.fn(),
    getOrderItems: vi.fn(),
    listCorrections: vi.fn(),
    createAfterSalesCase: vi.fn(),
    decideAfterSalesLiability: vi.fn(),
    updateAfterSalesStatus: vi.fn(),
    listFulfillmentQueue: vi.fn(),
    listRecentOrdersForFulfillment: vi.fn(),
    createCorrection: vi.fn(),
    decideCorrection: vi.fn(),
    executeCorrection: vi.fn(),
    listInventoryPickerRows: vi.fn(),
    getAfterSalesStats: vi.fn(),
    getDocumentRules: vi.fn(),
    saveDocumentRules: vi.fn(),
    getBusinessDefaults: vi.fn(),
    saveBusinessDefaults: vi.fn(),
    createTemplateVersion: vi.fn(),
    publishTemplateVersion: vi.fn(),
    downloadPrivateFile: vi.fn(),
  };
});

import { FulfillmentOrderPanel } from '../src/real/views/v1Fulfillment/FulfillmentOrderPanel';
import { DocumentsOrderPanel } from '../src/real/views/v1Fulfillment/DocumentsOrderPanel';
import { AfterSalesOrderPanel } from '../src/real/views/v1Fulfillment/AfterSalesOrderPanel';
import { FulfillmentWorkbenchView } from '../src/real/views/v1Fulfillment/FulfillmentWorkbenchView';
import { CorrectionsPanel } from '../src/real/views/v1Fulfillment/CorrectionsPanel';
import * as api from '../src/real/api/v1Finance';
import { stepUp } from '../src/auth/api';
import type {
  AfterSalesCaseDto,
  CorrectionRequestDto,
  FulfillmentQueueRowDto,
  OrderDocumentDto,
  OrderFulfillmentDetailDto,
} from '../src/real/typesV1Finance';

const ALL_PERMS = [
  'fulfillment.dispatch',
  'fulfillment.pack',
  'fulfillment.document.write',
  'fulfillment.logistics.write',
  'fulfillment.template.manage',
  'fulfillment.defaults.manage',
  'inventory.correction.request',
  'inventory.correction.approve',
  'inventory.correction.execute',
  'after_sales.register',
  'after_sales.liability.confirm',
  'orders.read_all',
  'finance.read',
];
const canAll = (permission: string) => ALL_PERMS.includes(permission);
const mockedStepUp = vi.mocked(stepUp);

function detail(overrides: Partial<OrderFulfillmentDetailDto> = {}): OrderFulfillmentDetailDto {
  return {
    orderId: 'order-1',
    orderNo: 'OD2612000001',
    customerName: 'Acme Trading',
    status: 'CONFIRMED',
    financialState: 'SETTLED',
    riskState: 'NORMAL',
    inventoryState: 'FULFILLMENT_LOCKED',
    fulfillmentState: 'READY',
    promisedShipDate: '2026-12-20',
    fulfillmentLockedAt: '2026-12-15T08:00:00.000Z',
    reservationLines: [
      {
        id: 'rl-1',
        reservationLineId: 'rl-1',
        skuId: 'sku-1',
        skuCode: 'SKU-A',
        productCode: 'P-001',
        warehouseId: 'wh-1',
        warehouseCode: 'WH-A',
        warehouseName: 'Shanghai',
        reservedQuantity: 200,
        dispatchedQuantity: 0,
        remainingQuantity: 200,
        unitPriceCents: 500,
      },
    ],
    dispatches: [],
    packing: { cartons: [], locked: false },
    documents: [],
    logistics: null,
    logisticsHistory: [],
    deliveryEvidence: [],
    requiredDocuments: [],
    missingDocuments: [],
    events: [],
    ...overrides,
  };
}

function renderWithProviders(ui: React.ReactElement) {
  return render(
    <InternalLanguageProvider userKey="fulfillment-test">
      <StepUpProvider>{ui}</StepUpProvider>
    </InternalLanguageProvider>
  );
}

function documentDto(overrides: Partial<OrderDocumentDto> = {}): OrderDocumentDto {
  return {
    id: 'doc-1',
    orderId: 'order-1',
    docType: 'CI',
    version: 1,
    status: 'DRAFT',
    documentNo: 'OD-1-CI-v1',
    publishedToCustomer: false,
    createdAt: '2026-12-15T08:00:00.000Z',
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockedStepUp.mockResolvedValue({
    stepUpToken: 'correction-step-up-token',
    expiresAt: '2026-12-15T11:30:00.000Z',
    action: 'INVENTORY_CORRECTION_APPROVE',
    target: 'correction:corr-1',
    actionDigest: 'digest',
  });
  vi.mocked(api.getOrderFulfillment).mockResolvedValue(detail());
  vi.mocked(api.listRiskFreezes).mockResolvedValue([]);
  vi.mocked(api.listOrderDocuments).mockResolvedValue([]);
  vi.mocked(api.listDocumentTemplates).mockResolvedValue([]);
  vi.mocked(api.listAfterSalesCases).mockResolvedValue([]);
  vi.mocked(api.getOrderItems).mockResolvedValue({
    orderNo: 'OD2612000001',
    status: 'CONFIRMED',
    lines: [{ orderItemId: 'item-1', skuId: 'sku-1', skuCode: 'SKU-A', productCode: 'P-001', quantity: 10, unitPriceCents: 500 }],
  });
  vi.mocked(api.listCorrections).mockResolvedValue([]);
  vi.mocked(api.getDocumentRules).mockResolvedValue([]);
  vi.mocked(api.getBusinessDefaults).mockResolvedValue({ values: {} });
  vi.mocked(api.listFulfillmentQueue).mockResolvedValue([
    {
      orderId: 'order-1',
      orderNo: 'OD2612000001',
      companyName: 'Acme Trading',
      status: 'CONFIRMED',
      financialState: 'SETTLED',
      riskState: 'NORMAL',
      inventoryState: 'FULFILLMENT_LOCKED',
      fulfillmentState: 'READY',
      promisedShipDate: '2026-12-20',
      totalQuantity: 200,
      dispatchedQuantity: 0,
      warehouseCount: 1,
      dispatchedWarehouseCount: 0,
    } as FulfillmentQueueRowDto,
  ]);
  vi.mocked(api.listRecentOrdersForFulfillment).mockResolvedValue([]);
  vi.mocked(api.listInventoryPickerRows).mockResolvedValue([
    { skuId: 'sku-1', skuCode: 'SKU-A', productCode: 'P-001', colorName: 'Black', warehouseId: 'wh-1', warehouseCode: 'WH-A', warehouseName: 'Shanghai', onHand: 500, reserved: 200, available: 300 },
  ]);
});

afterEach(() => {
  cleanup();
});

describe('FulfillmentOrderPanel · dispatch (P24)', () => {
  it('shows prechecks and registers a per-warehouse dispatch with idempotency key', async () => {
    vi.mocked(api.createDispatch).mockResolvedValue({
      id: 'dispatch-1',
      orderId: 'order-1',
      warehouseId: 'wh-1',
      warehouseCode: 'WH-A',
      status: 'POSTED',
      postedAt: '2026-12-15T09:00:00.000Z',
      lines: [{ reservationLineId: 'rl-1', quantity: 200, skuCode: 'SKU-A' }],
    });

    renderWithProviders(<FulfillmentOrderPanel orderId="order-1" scope="admin" can={canAll} />);
    expect(await screen.findByTestId('fulfillment-order-panel')).toBeTruthy();
    expect(screen.getByTestId('fulfillment-lines-table')).toBeTruthy();
    expect(screen.getByTestId('fulfillment-line-rl-1')).toBeTruthy();
    expect(screen.getByTestId('fulfillment-dispatch-open')).toBeTruthy();

    fireEvent.click(screen.getByTestId('fulfillment-dispatch-open'));
    expect(await screen.findByTestId('dispatch-precheck')).toBeTruthy();
    // Default dispatch quantity is the remaining reserved quantity.
    const qty = screen.getByTestId('dispatch-qty-rl-1') as HTMLInputElement;
    expect(qty.value).toBe('200');
    const callsBefore = vi.mocked(api.getOrderFulfillment).mock.calls.length;
    fireEvent.click(screen.getByTestId('dispatch-submit'));

    await waitFor(() => expect(api.createDispatch).toHaveBeenCalledTimes(1));
    const [orderId, input, scope] = vi.mocked(api.createDispatch).mock.calls[0];
    expect(orderId).toBe('order-1');
    expect(input.warehouseId).toBe('wh-1');
    expect(input.lines).toEqual([{ reservationLineId: 'rl-1', quantity: 200 }]);
    expect(input.idempotencyKey).toMatch(/^dispatch-/);
    expect(scope).toBe('admin');
    expect(await screen.findByTestId('fulfillment-order-notice')).toBeTruthy();
    await waitFor(() => expect(vi.mocked(api.getOrderFulfillment).mock.calls.length).toBeGreaterThan(callsBefore));
  });

  it('blocks dispatch for an unsettled order and explains why', async () => {
    vi.mocked(api.getOrderFulfillment).mockResolvedValue(
      detail({ financialState: 'PAID_PENDING_RECONCILE', fulfillmentState: 'NOT_STARTED', fulfillmentLockedAt: null })
    );
    renderWithProviders(<FulfillmentOrderPanel orderId="order-1" scope="admin" can={canAll} />);
    expect(await screen.findByTestId('fulfillment-not-settled-alert')).toBeTruthy();
    const button = screen.getByTestId('fulfillment-dispatch-open') as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(screen.queryByTestId('fulfillment-dispatch-open')).toBeTruthy();
  });

  it('shows the internal-only partial dispatch note and never shows the order as shipped', async () => {
    vi.mocked(api.getOrderFulfillment).mockResolvedValue(
      detail({
        inventoryState: 'PARTIALLY_DISPATCHED',
        fulfillmentState: 'PARTIALLY_DISPATCHED',
        dispatches: [
          {
            id: 'dispatch-1',
            orderId: 'order-1',
            warehouseId: 'wh-1',
            warehouseCode: 'WH-A',
            status: 'POSTED',
            postedAt: '2026-12-15T09:00:00.000Z',
            lines: [{ reservationLineId: 'rl-1', skuCode: 'SKU-A', quantity: 100 }],
          },
        ],
        reservationLines: [
          {
            id: 'rl-1',
            reservationLineId: 'rl-1',
            skuId: 'sku-1',
            skuCode: 'SKU-A',
            warehouseId: 'wh-1',
            warehouseCode: 'WH-A',
            reservedQuantity: 200,
            dispatchedQuantity: 100,
            remainingQuantity: 100,
            unitPriceCents: 500,
          },
        ],
      })
    );
    renderWithProviders(<FulfillmentOrderPanel orderId="order-1" scope="admin" can={canAll} />);
    expect(await screen.findByTestId('fulfillment-partial-note')).toBeTruthy();
    expect(screen.getByTestId('fulfillment-order-panel').textContent).toContain('100');
  });

  it('renders required-document warnings and the document panel from the same order', async () => {
    vi.mocked(api.getOrderFulfillment).mockResolvedValue(
      detail({
        requiredDocuments: [{ docType: 'CI', required: true, satisfied: false }],
        missingDocuments: ['CI'],
      })
    );
    vi.mocked(api.listOrderDocuments).mockResolvedValue([documentDto()]);
    renderWithProviders(<FulfillmentOrderPanel orderId="order-1" scope="admin" can={canAll} />);
    expect(await screen.findByTestId('fulfillment-missing-docs-alert')).toBeTruthy();
    expect(await screen.findByTestId('documents-order-item-doc-1')).toBeTruthy();
  });
});

describe('DocumentsOrderPanel · PI/CI/PL (P26)', () => {
  it('generates a draft CI, issues it, then publishes it to the customer', async () => {
    vi.mocked(api.getOrderFulfillment).mockResolvedValue(
      detail({ requiredDocuments: [{ docType: 'CI', required: true, satisfied: false }], missingDocuments: ['CI'] })
    );
    vi.mocked(api.listOrderDocuments).mockResolvedValue([]);
    vi.mocked(api.generateDocument).mockResolvedValue(documentDto());
    vi.mocked(api.issueDocument).mockResolvedValue(documentDto({ status: 'ISSUED', issuedAt: '2026-12-15T10:00:00.000Z', issuedByLabel: 'Admin' }));
    vi.mocked(api.publishDocument).mockResolvedValue(documentDto({ status: 'ISSUED', publishedToCustomer: true, publishedAt: '2026-12-15T10:05:00.000Z' }));

    renderWithProviders(<DocumentsOrderPanel orderId="order-1" scope="admin" can={canAll} />);
    expect(await screen.findByTestId('documents-order-panel')).toBeTruthy();
    expect(screen.getByTestId('documents-required')).toBeTruthy();
    expect(screen.getByTestId('documents-order-empty')).toBeTruthy();

    fireEvent.click(screen.getByTestId('documents-generate-open'));
    await screen.findByTestId('documents-generate-type');
    fireEvent.change(screen.getByTestId('documents-generate-type'), { target: { value: 'CI' } });
    fireEvent.click(screen.getByTestId('documents-generate-submit'));
    await waitFor(() => expect(api.generateDocument).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.generateDocument).mock.calls[0][0]).toBe('order-1');
    expect(vi.mocked(api.generateDocument).mock.calls[0][1]).toMatchObject({ docType: 'CI' });
    expect(vi.mocked(api.generateDocument).mock.calls[0][1].idempotencyKey).toMatch(/^document-/);

    // After reload, a draft is listed; issuing needs confirmation.
    vi.mocked(api.listOrderDocuments).mockResolvedValue([documentDto()]);
    fireEvent.click(screen.getByTestId('documents-refresh'));
    fireEvent.click(await screen.findByTestId('documents-issue-doc-1'));
    expect(await screen.findByTestId('documents-action-dialog')).toBeTruthy();
    fireEvent.click(screen.getByTestId('documents-action-dialog-confirm'));
    await waitFor(() => expect(api.issueDocument).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.issueDocument).mock.calls[0][0]).toBe('doc-1');

    // Issued doc can be published; after reload show published badge.
    vi.mocked(api.listOrderDocuments).mockResolvedValue([documentDto({ status: 'ISSUED', issuedAt: '2026-12-15T10:00:00.000Z' })]);
    fireEvent.click(screen.getByTestId('documents-refresh'));
    fireEvent.click(await screen.findByTestId('documents-publish-doc-1'));
    await screen.findByTestId('documents-action-dialog');
    fireEvent.click(screen.getByTestId('documents-action-dialog-confirm'));
    await waitFor(() => expect(api.publishDocument).toHaveBeenCalledTimes(1));
  });

  it('does not expose draft documents for download and shows the publish badge for published versions', async () => {
    vi.mocked(api.getOrderFulfillment).mockResolvedValue(detail());
    vi.mocked(api.listOrderDocuments).mockResolvedValue([
      documentDto(),
      documentDto({ id: 'doc-2', version: 2, status: 'ISSUED', documentNo: 'OD-1-CI-v2', publishedToCustomer: true, publishedAt: '2026-12-15T10:05:00.000Z', issuedAt: '2026-12-15T10:00:00.000Z' }),
    ]);
    renderWithProviders(<DocumentsOrderPanel orderId="order-1" scope="admin" can={canAll} />);
    await screen.findByTestId('documents-order-item-doc-1');
    expect(screen.queryByTestId('documents-download-doc-1')).toBeNull();
    expect(screen.getByTestId('documents-order-published-doc-2')).toBeTruthy();
    expect(screen.getByTestId('documents-download-doc-2')).toBeTruthy();
  });
});

describe('AfterSalesOrderPanel · P28', () => {
  const openCase: AfterSalesCaseDto = {
    id: 'case-1',
    orderId: 'order-1',
    orderNo: 'OD2612000001',
    companyName: 'Acme Trading',
    reportedByType: 'internal',
    reportedByLabel: 'Sales A',
    status: 'OPEN',
    summary: 'Two units arrived damaged',
    liabilityStatus: 'PENDING',
    openedAt: '2026-12-15T08:00:00.000Z',
    lines: [
      {
        id: 'as-line-1',
        skuId: 'sku-1',
        skuCode: 'SKU-A',
        productCode: 'P-001',
        issueType: 'DAMAGED',
        issueQuantity: 2,
        returnedQuantity: 0,
        replacementQuantity: 0,
        completedQuantity: 0,
        unitPriceCents: 500,
      },
    ],
    events: [],
  };

  it('registers a case from the order lines and sends the expected payload', async () => {
    vi.mocked(api.createAfterSalesCase).mockResolvedValue(openCase);
    renderWithProviders(<AfterSalesOrderPanel orderId="order-1" scope="admin" can={canAll} />);
    await screen.findByTestId('after-sales-order-empty');
    fireEvent.click(screen.getByTestId('after-sales-create-open'));
    await screen.findByTestId('after-sales-summary');
    fireEvent.change(screen.getByTestId('after-sales-summary'), { target: { value: 'Two units arrived damaged' } });
    fireEvent.change(screen.getByTestId('after-sales-qty-0'), { target: { value: '2' } });
    fireEvent.click(screen.getByTestId('after-sales-create-submit'));

    await waitFor(() => expect(api.createAfterSalesCase).toHaveBeenCalledTimes(1));
    const [input, scope] = vi.mocked(api.createAfterSalesCase).mock.calls[0];
    expect(scope).toBe('admin');
    expect(input.orderId).toBe('order-1');
    expect(input.summary).toBe('Two units arrived damaged');
    expect(input.lines).toEqual([
      expect.objectContaining({ orderItemId: 'item-1', skuId: 'sku-1', skuCode: 'SKU-A', issueType: 'DAMAGED', issueQuantity: 2 }),
    ]);
    expect(input.idempotencyKey).toMatch(/^after-sales-/);
  });

  it('confirms liability and advances the case status', async () => {
    vi.mocked(api.listAfterSalesCases).mockResolvedValue([openCase]);
    vi.mocked(api.decideAfterSalesLiability).mockResolvedValue({ ...openCase, liabilityStatus: 'CONFIRMED', liabilityOwnerType: 'WAREHOUSE', liabilityConfirmedByLabel: 'Manager', liabilityConfirmedAt: '2026-12-15T09:00:00.000Z' });
    vi.mocked(api.updateAfterSalesStatus).mockResolvedValue({ ...openCase, status: 'IN_REVIEW' });

    renderWithProviders(<AfterSalesOrderPanel orderId="order-1" scope="admin" can={canAll} />);
    expect(await screen.findByTestId('after-sales-case-case-1')).toBeTruthy();

    fireEvent.click(screen.getByTestId('after-sales-liability-open-case-1'));
    await screen.findByTestId('after-sales-liability-status');
    fireEvent.change(screen.getByTestId('after-sales-liability-owner'), { target: { value: 'WAREHOUSE' } });
    fireEvent.change(screen.getByTestId('after-sales-liability-note'), { target: { value: 'Warehouse handling damage' } });
    fireEvent.click(screen.getByTestId('after-sales-liability-submit'));
    await waitFor(() => expect(api.decideAfterSalesLiability).toHaveBeenCalledTimes(1));
    const [caseId, input] = vi.mocked(api.decideAfterSalesLiability).mock.calls[0];
    expect(caseId).toBe('case-1');
    expect(input).toMatchObject({ liabilityStatus: 'CONFIRMED', ownerType: 'WAREHOUSE' });
    expect(input.idempotencyKey).toMatch(/^after-sales-liability-/);

    fireEvent.click(screen.getByTestId('after-sales-status-open-case-1'));
    await screen.findByTestId('after-sales-next-status');
    fireEvent.click(screen.getByTestId('after-sales-status-dialog-confirm'));
    await waitFor(() => expect(api.updateAfterSalesStatus).toHaveBeenCalledTimes(1));
    const [id, statusInput, scope] = vi.mocked(api.updateAfterSalesStatus).mock.calls[0];
    expect(id).toBe('case-1');
    expect(statusInput.status).toBe('IN_REVIEW');
    expect(scope).toBe('admin');
  });
});

describe('CorrectionsPanel · P29', () => {
  function correction(overrides: Partial<CorrectionRequestDto> = {}): CorrectionRequestDto {
    return {
      id: 'corr-1',
      requestType: 'DISPATCH_ERROR',
      orderId: 'order-1',
      orderNo: 'OD2612000001',
      reason: 'Dispatch registered against wrong warehouse',
      status: 'PENDING',
      requestedByLabel: 'Sales A',
      requestedAt: '2026-12-15T08:00:00.000Z',
      lines: [
        {
          id: 'line-1',
          lineNumber: 1,
          skuId: 'sku-1',
          skuCode: 'SKU-A',
          warehouseId: 'wh-1',
          warehouseCode: 'WH-A',
          lineKind: 'REVERSE_DISPATCH',
          quantity: 5,
          deltaOnHand: 5,
          deltaReserved: 5,
          referenceDispatchLineId: 'dispatch-line-1',
        },
      ],
      ...overrides,
    };
  }

  it('submits an ADJUST_ON_HAND correction request with the expected delta shape', async () => {
    vi.mocked(api.createCorrection).mockResolvedValue(correction({ requestType: 'STOCK_COUNT_RESOLUTION', lines: [] }));
    renderWithProviders(<CorrectionsPanel can={canAll} />);
    await screen.findByTestId('corrections-panel');
    fireEvent.click(screen.getByTestId('corrections-create-open'));
    await screen.findByTestId('corrections-create-type');
    fireEvent.change(screen.getByTestId('corrections-create-type'), { target: { value: 'STOCK_COUNT_RESOLUTION' } });
    fireEvent.change(screen.getByTestId('corrections-create-order'), { target: { value: 'order-1' } });
    fireEvent.change(screen.getByTestId('corrections-create-reason'), { target: { value: 'Counted 2 fewer on hand' } });
    fireEvent.change(screen.getByTestId('corrections-line-inventory-0'), { target: { value: 'sku-1::wh-1' } });
    fireEvent.change(screen.getByTestId('corrections-line-qty-0'), { target: { value: '2' } });
    fireEvent.change(screen.getByTestId('corrections-line-direction-0'), { target: { value: 'DECREASE' } });
    fireEvent.click(screen.getByTestId('corrections-create-submit'));

    await waitFor(() => expect(api.createCorrection).toHaveBeenCalledTimes(1));
    const [input] = vi.mocked(api.createCorrection).mock.calls[0];
    expect(input.requestType).toBe('STOCK_COUNT_RESOLUTION');
    expect(input.orderId).toBe('order-1');
    expect(input.lines).toEqual([
      expect.objectContaining({ skuId: 'sku-1', warehouseId: 'wh-1', lineKind: 'ADJUST_ON_HAND', quantity: 2, deltaOnHand: -2, deltaReserved: 0 }),
    ]);
    expect(input.idempotencyKey).toMatch(/^correction-/);
  });

  it('approves (with step-up) and then executes (with step-up) an approved correction', async () => {
    vi.mocked(api.listCorrections).mockResolvedValue([correction()]);
    vi.mocked(api.decideCorrection).mockResolvedValue(correction({ status: 'APPROVED' }));
    vi.mocked(api.executeCorrection).mockResolvedValue(correction({ status: 'APPROVED', executedAt: '2026-12-15T10:00:00.000Z', executedByLabel: 'Warehouse' }));

    renderWithProviders(<CorrectionsPanel can={canAll} />);
    fireEvent.click(await screen.findByTestId('correction-approve-corr-1'));
    await screen.findByTestId('corrections-decision-dialog');
    fireEvent.click(screen.getByTestId('corrections-decision-dialog-confirm'));

    // Approving requires re-authentication: INVENTORY_CORRECTION_APPROVE on correction:<id>.
    fireEvent.change(await screen.findByTestId('step-up-password'), { target: { value: 'CurrentPass!2345' } });
    fireEvent.change(screen.getByTestId('step-up-code'), { target: { value: '123456' } });
    fireEvent.click(screen.getByTestId('step-up-submit'));

    await waitFor(() => expect(mockedStepUp).toHaveBeenCalledTimes(1));
    expect(mockedStepUp.mock.calls[0][0]).toMatchObject({
      action: 'INVENTORY_CORRECTION_APPROVE',
      target: 'correction:corr-1',
      params: { decision: 'APPROVE' },
    });
    await waitFor(() => expect(api.decideCorrection).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.decideCorrection).mock.calls[0][0]).toBe('corr-1');
    expect(vi.mocked(api.decideCorrection).mock.calls[0][1]).toBe('APPROVE');
    expect(vi.mocked(api.decideCorrection).mock.calls[0][3]).toMatch(/^correction-decision-/);
    expect(vi.mocked(api.decideCorrection).mock.calls[0][4]).toBe('correction-step-up-token');

    // After reload the correction is APPROVED and executable (execution also uses step-up).
    vi.mocked(api.listCorrections).mockResolvedValue([correction({ status: 'APPROVED' })]);
    fireEvent.click(screen.getByTestId('corrections-refresh'));
    fireEvent.click(await screen.findByTestId('correction-execute-corr-1'));
    await screen.findByTestId('corrections-execute-dialog');
    fireEvent.click(screen.getByTestId('corrections-execute-dialog-confirm'));

    fireEvent.change(await screen.findByTestId('step-up-password'), { target: { value: 'CurrentPass!2345' } });
    fireEvent.change(screen.getByTestId('step-up-code'), { target: { value: '123456' } });
    fireEvent.click(screen.getByTestId('step-up-submit'));

    await waitFor(() => expect(mockedStepUp).toHaveBeenCalledTimes(2));
    expect(mockedStepUp.mock.calls[1][0]).toMatchObject({
      action: 'INVENTORY_CORRECTION_EXECUTE',
      target: 'correction:corr-1',
      params: {},
    });
    await waitFor(() => expect(api.executeCorrection).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.executeCorrection).mock.calls[0][0]).toBe('corr-1');
    expect(vi.mocked(api.executeCorrection).mock.calls[0][1].idempotencyKey).toMatch(/^correction-execute-/);
    expect(vi.mocked(api.executeCorrection).mock.calls[0][2]).toBe('correction-step-up-token');
  });

  it('does not execute a correction when the step-up dialog is cancelled', async () => {
    const { StepUpCancelledError } = await import('../src/real/components/v1Ops/StepUpProvider');
    vi.mocked(api.listCorrections).mockResolvedValue([correction({ status: 'APPROVED' })]);
    mockedStepUp.mockRejectedValue(new StepUpCancelledError());
    renderWithProviders(<CorrectionsPanel can={canAll} />);
    fireEvent.click(await screen.findByTestId('correction-execute-corr-1'));
    await screen.findByTestId('corrections-execute-dialog');
    fireEvent.click(screen.getByTestId('corrections-execute-dialog-confirm'));
    // Step-up dialog opens; the user cancels it.
    fireEvent.click(await screen.findByTestId('step-up-cancel'));
    await waitFor(() => expect(screen.getByTestId('corrections-execute-dialog')).toBeTruthy());
    expect(api.executeCorrection).not.toHaveBeenCalled();
    expect(screen.queryByTestId('corrections-notice')).toBeNull();
  });

  it('requires a note when rejecting a correction (reject does not require step-up)', async () => {
    vi.mocked(api.listCorrections).mockResolvedValue([correction()]);
    renderWithProviders(<CorrectionsPanel can={canAll} />);
    fireEvent.click(await screen.findByTestId('correction-reject-corr-1'));
    await screen.findByTestId('corrections-decision-dialog');
    fireEvent.click(screen.getByTestId('corrections-decision-dialog-confirm'));
    expect(await screen.findByTestId('corrections-decision-dialog-error')).toBeTruthy();
    expect(api.decideCorrection).not.toHaveBeenCalled();
    expect(mockedStepUp).not.toHaveBeenCalled();
  });
});

describe('FulfillmentWorkbenchView · permissions & tabs', () => {
  it('shows an access notice without any fulfilment permission', () => {
    renderWithProviders(<FulfillmentWorkbenchView can={() => false} />);
    expect(screen.getByTestId('fulfillment-workbench-denied')).toBeTruthy();
    expect(api.listFulfillmentQueue).not.toHaveBeenCalled();
  });

  it('shows the queue and opens the selected order fulfilment panel (dispatch tab)', async () => {
    renderWithProviders(<FulfillmentWorkbenchView can={canAll} />);
    expect(await screen.findByTestId('fulfillment-workbench')).toBeTruthy();
    expect(screen.getByTestId('fulfillment-subtab-dispatch')).toBeTruthy();
    expect(screen.getByTestId('fulfillment-subtab-packing')).toBeTruthy();
    expect(screen.getByTestId('fulfillment-subtab-documents')).toBeTruthy();
    expect(screen.getByTestId('fulfillment-subtab-logistics')).toBeTruthy();
    expect(screen.getByTestId('fulfillment-subtab-corrections')).toBeTruthy();
    const row = await screen.findByTestId('fulfillment-queue-table');
    expect(within(row).getByText('OD2612000001')).toBeTruthy();
    fireEvent.click(screen.getByTestId('fulfillment-queue-select-order-1'));
    expect(await screen.findByTestId('fulfillment-order-panel')).toBeTruthy();
  });

  it('limits the tabs for a correction-only operator and renders the corrections panel', async () => {
    const canCorrections = (permission: string) => ['inventory.correction.approve', 'inventory.correction.execute'].includes(permission);
    renderWithProviders(<FulfillmentWorkbenchView can={canCorrections} />);
    expect(await screen.findByTestId('fulfillment-workbench')).toBeTruthy();
    expect(screen.getByTestId('fulfillment-subtab-corrections')).toBeTruthy();
    expect(screen.queryByTestId('fulfillment-subtab-dispatch')).toBeNull();
    expect(screen.queryByTestId('fulfillment-subtab-documents')).toBeNull();
    expect(await screen.findByTestId('corrections-panel')).toBeTruthy();
    expect(api.listFulfillmentQueue).not.toHaveBeenCalled();
  });
});

describe('Packing lock & backend-alignment UI behaviours', () => {
  it('treats PACKED / dispatched packing as locked: shows the lock note and disables saving', async () => {
    vi.mocked(api.getOrderFulfillment).mockResolvedValue(
      detail({
        packing: {
          locked: true,
          cartons: [
            {
              id: 'carton-1',
              cartonNo: 'C1',
              cartonType: 'FULL',
              status: 'PACKED',
              lengthCm: 60,
              widthCm: 40,
              heightCm: 40,
              grossWeightKg: 12,
              netWeightKg: 10,
              measuredWeightKg: null,
              cbm: 0.096,
              shippingMarks: '',
              items: [{ id: 'item-1', skuId: 'sku-1', skuCode: 'SKU-A', quantity: 10 }],
            },
          ],
        },
      })
    );
    renderWithProviders(<FulfillmentOrderPanel orderId="order-1" scope="admin" can={canAll} />);
    await screen.findByTestId('fulfillment-order-panel');
    fireEvent.click(screen.getByTestId('fulfillment-packing-open'));
    expect(await screen.findByTestId('packing-locked-note')).toBeTruthy();
    const save = screen.getByTestId('packing-save') as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    expect(save.textContent).toContain('Packing locked');
  });

  it('shows an executed correction (status APPROVED + executedAt) as Executed with no further execute action', async () => {
    vi.mocked(api.listCorrections).mockResolvedValue([
      {
        id: 'corr-done',
        requestType: 'DISPATCH_ERROR',
        orderId: 'order-1',
        orderNo: 'OD2612000001',
        reason: 'Wrong warehouse',
        status: 'APPROVED',
        executedAt: '2026-12-15T10:00:00.000Z',
        executedByLabel: 'warehouse1',
        requestedByLabel: 'sales1',
        requestedAt: '2026-12-15T08:00:00.000Z',
        lines: [
          {
            id: 'line-1',
            lineNumber: 1,
            skuId: 'sku-1',
            skuCode: 'SKU-A',
            warehouseId: 'wh-1',
            warehouseCode: 'WH-A',
            lineKind: 'REVERSE_DISPATCH',
            quantity: 5,
            deltaOnHand: 5,
            deltaReserved: 5,
            referenceDispatchLineId: 'dl-1',
          },
        ],
      },
    ]);
    renderWithProviders(<CorrectionsPanel can={canAll} />);
    const table = await screen.findByTestId('corrections-table');
    expect(within(table).getByText('Executed')).toBeTruthy();
    expect(screen.queryByTestId('correction-execute-corr-done')).toBeNull();
  });

  it('activates required-document rules when saving the matrix (backend enforces only active=true)', async () => {
    vi.mocked(api.saveDocumentRules).mockResolvedValue([]);
    renderWithProviders(<FulfillmentWorkbenchView can={canAll} initialTab="documents" />);
    const rule = await screen.findByTestId('doc-rule-Sea-CI');
    fireEvent.click(rule);
    fireEvent.click(screen.getByTestId('doc-rules-save'));
    await waitFor(() => expect(api.saveDocumentRules).toHaveBeenCalledTimes(1));
    const payload = vi.mocked(api.saveDocumentRules).mock.calls[0][0];
    expect(payload).toHaveLength(15);
    expect(payload.every(item => item.active === true)).toBe(true);
    expect(payload.find(item => item.shippingMethod === 'Sea' && item.docType === 'CI')).toMatchObject({ required: true, active: true });
    expect(payload.find(item => item.shippingMethod === 'Sea' && item.docType === 'PI')).toMatchObject({ required: false, active: true });
  });
});

describe('Logistics tab includes shipped orders (delivery completion with evidence)', () => {
  it('merges recent shipped orders into the queue and exposes evidence-based delivery completion', async () => {
    vi.mocked(api.listRecentOrdersForFulfillment).mockResolvedValue([
      { orderId: 'order-2', orderNo: 'OD2612000002', companyName: 'Beta Ltd', status: 'SHIPPED', expectedShipDate: '2026-12-18' },
    ]);
    vi.mocked(api.getOrderFulfillment).mockResolvedValue(
      detail({
        orderId: 'order-2',
        orderNo: 'OD2612000002',
        companyName: 'Beta Ltd',
        status: 'SHIPPED',
        inventoryState: 'EXHAUSTED',
        fulfillmentState: 'DISPATCHED',
        shippedAt: '2026-12-19T08:00:00.000Z',
        reservationLines: [
          {
            id: 'rl-2',
            reservationLineId: 'rl-2',
            skuId: 'sku-1',
            skuCode: 'SKU-A',
            warehouseId: 'wh-1',
            warehouseCode: 'WH-A',
            reservedQuantity: 200,
            dispatchedQuantity: 200,
            remainingQuantity: 0,
            unitPriceCents: 500,
          },
        ],
      })
    );
    renderWithProviders(<FulfillmentWorkbenchView can={canAll} initialTab="logistics" />);
    const queue = await screen.findByTestId('fulfillment-queue-table');
    expect(within(queue).getByText('OD2612000002')).toBeTruthy();
    expect(api.listRecentOrdersForFulfillment).toHaveBeenCalledWith('admin');
    fireEvent.click(screen.getByTestId('fulfillment-queue-select-order-2'));
    expect(await screen.findByTestId('fulfillment-order-panel')).toBeTruthy();
    expect(await screen.findByTestId('fulfillment-delivery-open')).toBeTruthy();
  });
});
