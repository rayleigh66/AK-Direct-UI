/**
 * Contract tests for the P18–P29 API client normalisers and step-up bindings.
 *
 * The fixtures mirror the actual JSON payloads written by backend-finance
 * (`apps/api/src/finance/**`) and backend-ops (`apps/api/src/fulfillment/**`)
 * after their final landing, so envelope/field drift is caught without a
 * database or network. UI-level tests mock the client functions; this file
 * exercises the normalisation layer that sits between the HTTP payloads and
 * the views.
 */
import { describe, expect, it } from 'vitest';
import {
  financeStepUp,
  makeIdempotencyKey,
  normalizeAfterSalesOverdueScan,
  normalizeAfterSalesStats,
  normalizeCorrectionRequest,
  normalizeCustomerAfterSales,
  normalizeCustomerDocuments,
  normalizeCustomerLogistics,
  normalizeCustomerOrderFinance,
  normalizeCustomerTimeline,
  normalizeDispatchAnomalyList,
  normalizeFinanceExport,
  normalizeFulfillmentQueueRow,
  normalizeOfflinePurchase,
  normalizeOrderDocument,
  normalizeOrderFulfillmentDetail,
  normalizePacking,
  normalizeReconciliationRow,
  normalizeShipmentOverdueScan,
} from '../src/real/api/v1Finance';

describe('customer DTO envelopes (backend-ops / backend-finance final shapes)', () => {
  it('normalises `{ documents: [...] }` from GET /api/customer/orders/:id/documents (incl. P26 PDF metadata)', () => {
    const docs = normalizeCustomerDocuments({
      documents: [
        {
          id: 'doc-1',
          docType: 'CI',
          version: 1,
          documentNo: 'OD-1-CI-v1',
          status: 'ISSUED',
          issuedAt: '2026-12-15T08:00:00.000Z',
          publishedAt: '2026-12-15T08:05:00.000Z',
          snapshotDigest: 'abc123',
          mimeType: 'application/pdf',
          byteSize: 45678,
          fileName: 'OD-1-CI-v1.pdf',
        },
        { id: 'doc-2', docType: 'PL', version: 2, documentNo: 'OD-1-PL-v2', issuedAt: null, publishedAt: null },
      ],
    });
    expect(docs).toHaveLength(2);
    expect(docs[0]).toMatchObject({
      id: 'doc-1',
      docType: 'CI',
      version: 1,
      documentNo: 'OD-1-CI-v1',
      status: 'ISSUED',
      mimeType: 'application/pdf',
      byteSize: 45678,
      fileName: 'OD-1-CI-v1.pdf',
      snapshotDigest: 'abc123',
    });
    expect(docs[1].publishedAt).toBeNull();
    expect(docs[1].byteSize).toBeNull();
  });

  it('normalises `{ cases: [...] }` from GET /api/customer/after-sales and the order-scoped route', () => {
    const cases = normalizeCustomerAfterSales({
      cases: [
        {
          id: 'case-1',
          orderId: 'order-1',
          orderNo: 'OD2612000001',
          status: 'IN_PROGRESS',
          openedAt: '2026-12-15T09:00:00.000Z',
          closedAt: null,
          summary: 'Damaged carton',
          lines: [{ issueType: 'DAMAGED', issueQuantity: 2, completedQuantity: 1 }],
        },
      ],
    });
    expect(cases).toHaveLength(1);
    expect(cases[0]).toMatchObject({ id: 'case-1', status: 'IN_PROGRESS', orderNo: 'OD2612000001' });
    expect(cases[0].lines?.[0]).toEqual({ issueType: 'DAMAGED', issueQuantity: 2, completedQuantity: 1 });
  });

  it('normalises the public timeline `{ events: [{ node, eventType, occurredAt }], currentStage }`', () => {
    const timeline = normalizeCustomerTimeline({
      currentStage: 'SHIPPED',
      events: [
        { node: 'SUBMITTED', eventType: 'SUBMITTED', occurredAt: '2026-12-10T08:00:00.000Z' },
        { node: 'CONFIRMED', eventType: 'CONFIRMED', occurredAt: '2026-12-11T08:00:00.000Z' },
        { node: 'PAID', eventType: 'PAID', occurredAt: '2026-12-14T08:00:00.000Z' },
        { node: 'PREPARING', eventType: 'PREPARING', occurredAt: '2026-12-15T07:00:00.000Z' },
        { node: 'SHIPPED', eventType: 'SHIPPED', occurredAt: '2026-12-15T08:00:00.000Z' },
      ],
    });
    expect(timeline.currentStage).toBe('SHIPPED');
    expect(timeline.events.map(event => event.node)).toEqual(['SUBMITTED', 'CONFIRMED', 'PAID', 'PREPARING', 'SHIPPED']);
    expect(timeline.events[4].occurredAt).toBe('2026-12-15T08:00:00.000Z');
  });

  it('normalises the public logistics `{ logistics: {...promisedShipDate}, history }`', () => {
    const data = normalizeCustomerLogistics({
      logistics: {
        transportMode: 'Sea',
        carrier: 'COSCO',
        forwarder: 'Global Forwarder',
        trackingNo: 'COSU123456',
        trackingUrl: 'https://track.example.com/COSU123456',
        etaDate: '2027-01-10',
        status: 'IN_TRANSIT',
        promisedShipDate: '2026-12-20',
      },
      history: [{ version: 1, changedFields: ['carrier'], actorLabel: 'sales1', createdAt: '2026-12-15T08:00:00.000Z' }],
    });
    expect(data.logistics).toMatchObject({ transportMode: 'Sea', carrier: 'COSCO', trackingNo: 'COSU123456', status: 'IN_TRANSIT', etaDate: '2027-01-10' });
    expect(data.history).toHaveLength(1);
    expect(normalizeCustomerLogistics({ logistics: null, history: [] }).logistics).toBeNull();
  });

  it('normalises the public finance DTO `{ finance: {...} }` without internal fields', () => {
    const finance = normalizeCustomerOrderFinance({
      finance: {
        orderId: 'order-1',
        orderNo: 'OD2612000001',
        orderTotalCents: 100000,
        paidCents: 99750,
        outstandingCents: 250,
        overpaymentCents: 0,
        refundedGoodsCents: 2000,
        refundedOverpaymentCents: 0,
        paymentStatus: 'PARTIALLY_PAID',
        payments: [
          { id: 'pay-1', receivedAt: '2026-12-14T08:00:00.000Z', amountCents: 99750, goodsAmountCents: 99750, overpaymentCents: 0, status: 'ACTIVE', reversedAt: null, bankReference: 'SHOULD-BE-DROPPED' },
        ],
        refunds: [{ id: 'ref-1', refundKind: 'GOODS', amountCents: 2000, paidAt: '2026-12-15T09:00:00.000Z' }],
      },
    });
    expect(finance).toMatchObject({
      orderId: 'order-1',
      orderNo: 'OD2612000001',
      orderTotalCents: 100000,
      paidCents: 99750,
      refundedCents: 2000,
      outstandingCents: 250,
      status: 'PARTIALLY_PAID',
    });
    expect(finance.payments[0]).toMatchObject({ id: 'pay-1', date: '2026-12-14T08:00:00.000Z', amountCents: 99750, status: 'ACTIVE' });
    expect(finance.refunds[0]).toMatchObject({ id: 'ref-1', date: '2026-12-15T09:00:00.000Z', amountCents: 2000, refundKind: 'GOODS' });
    expect(JSON.stringify(finance)).not.toContain('SHOULD-BE-DROPPED');
    expect(JSON.stringify(finance)).not.toContain('bankReference');
  });
});

describe('fulfilment DTOs (backend-ops final shapes)', () => {
  const detailPayload = {
    order: {
      id: 'order-1',
      orderNo: 'OD2612000001',
      companyId: 'company-1',
      companyName: 'Acme Trading',
      customerName: 'buyer1',
      status: 'CONFIRMED',
      financialState: 'SETTLED',
      riskState: 'NORMAL',
      inventoryState: 'FULFILLMENT_LOCKED',
      fulfillmentState: 'READY',
      shippingMethod: 'Sea',
      promisedShipDate: '2026-12-20',
      expectedShipDate: '2026-12-25',
      shippedAt: null,
      deliveredAt: null,
      completedAt: null,
      finalTotalCents: 100000,
    },
    reservation: { id: 'res-1', status: 'ACTIVE', version: 1, fulfillmentLockedAt: '2026-12-15T08:00:00.000Z', releasedAt: null },
    reservationLines: [
      {
        reservationLineId: 'rl-1',
        id: 'rl-1',
        skuId: 'sku-1',
        skuCode: 'SKU-A',
        productCode: 'P-001',
        colorName: 'Black',
        warehouseId: 'wh-1',
        warehouseCode: 'WH-A',
        warehouseName: 'Shanghai',
        reservedQuantity: 200,
        dispatchedQuantity: 100,
        remainingQuantity: 100,
        unitPriceCents: 500,
      },
    ],
    lines: [
      {
        reservationLineId: 'rl-1',
        id: 'rl-1',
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
    dispatches: [
      {
        id: 'dispatch-1',
        warehouseId: 'wh-1',
        warehouseCode: 'WH-A',
        status: 'POSTED',
        postedByLabel: 'sales1',
        postedAt: '2026-12-15T09:00:00.000Z',
        note: '',
        lines: [{ id: 'dl-1', reservationLineId: 'rl-1', skuCode: 'SKU-A', quantity: 100 }],
      },
    ],
    packing: {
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
          shippingMarks: 'ACME',
          items: [{ id: 'item-1', skuId: 'sku-1', skuCode: 'SKU-A', quantity: 10 }],
        },
      ],
      locked: true,
    },
    documents: [
      {
        id: 'doc-1',
        orderId: 'order-1',
        docType: 'CI',
        version: 1,
        status: 'ISSUED',
        documentNo: 'OD-1-CI-v1',
        snapshotDigest: 'a'.repeat(64),
        issuedByLabel: 'sales1',
        issuedAt: '2026-12-15T08:30:00.000Z',
        publishedToCustomer: true,
        publishedAt: '2026-12-15T08:35:00.000Z',
        supersedesDocumentId: null,
        createdAt: '2026-12-15T08:20:00.000Z',
        note: null,
      },
    ],
    logistics: {
      transportMode: 'Sea',
      carrier: 'COSCO',
      forwarder: '',
      trackingNo: 'COSU1',
      trackingUrl: null,
      etaDate: '2027-01-10',
      status: 'IN_TRANSIT',
      version: 1,
      promisedShipDate: '2026-12-20',
      updatedByLabel: 'sales1',
      updatedAt: '2026-12-15T09:30:00.000Z',
    },
    logisticsHistory: [
      { version: 1, changedFields: ['carrier', 'trackingNo'], beforeData: {}, afterData: { carrier: 'COSCO' }, actorLabel: 'sales1', createdAt: '2026-12-15T09:30:00.000Z' },
    ],
    deliveryEvidence: [
      { id: 'ev-1', evidenceType: 'SIGNED_POD', confirmedByType: 'internal', actorLabel: 'sales1', note: '', capturedAt: '2026-12-18T08:00:00.000Z', createdAt: '2026-12-18T08:05:00.000Z' },
    ],
    requiredDocuments: [{ docType: 'CI', required: true, satisfied: true }],
    missingDocuments: [],
    events: [{ id: 'fe-1', eventType: 'DISPATCH_POSTED', warehouseName: 'Shanghai', actorLabel: 'sales1', createdAt: '2026-12-15T09:00:00.000Z', details: {} }],
    blockers: [],
  };

  it('normalises GET /api/admin/fulfillment/orders/:id (detail, packing, docs, logistics, evidence)', () => {
    const detail = normalizeOrderFulfillmentDetail(detailPayload);
    expect(detail).toMatchObject({
      orderId: 'order-1',
      orderNo: 'OD2612000001',
      companyName: 'Acme Trading',
      status: 'CONFIRMED',
      financialState: 'SETTLED',
      riskState: 'NORMAL',
      inventoryState: 'FULFILLMENT_LOCKED',
      fulfillmentState: 'READY',
      promisedShipDate: '2026-12-20',
      orderTotalCents: 100000,
      fulfillmentLockedAt: '2026-12-15T08:00:00.000Z',
      reservationId: 'res-1',
    });
    expect(detail.reservationLines).toHaveLength(1);
    expect(detail.reservationLines[0]).toMatchObject({ reservationLineId: 'rl-1', skuCode: 'SKU-A', reservedQuantity: 200, dispatchedQuantity: 100, remainingQuantity: 100 });
    expect(detail.dispatches[0]).toMatchObject({ id: 'dispatch-1', warehouseCode: 'WH-A', status: 'POSTED' });
    expect(detail.dispatches[0].lines?.[0]).toMatchObject({ id: 'dl-1', reservationLineId: 'rl-1', quantity: 100 });
    expect(detail.packing.locked).toBe(true);
    expect(detail.packing.cartons[0]).toMatchObject({ cartonNo: 'C1', cartonType: 'FULL', status: 'PACKED', cbm: 0.096 });
    expect(detail.packing.cartons[0].items[0]).toMatchObject({ skuId: 'sku-1', quantity: 10 });
    expect(detail.documents[0]).toMatchObject({ id: 'doc-1', docType: 'CI', status: 'ISSUED', publishedToCustomer: true, documentNo: 'OD-1-CI-v1' });
    expect(detail.logistics).toMatchObject({ carrier: 'COSCO', trackingNo: 'COSU1', status: 'IN_TRANSIT', etaDate: '2027-01-10' });
    expect(detail.logisticsHistory[0]).toMatchObject({ version: 1, changedFields: ['carrier', 'trackingNo'], actorLabel: 'sales1' });
    // Internal evidence always has a stored file even though the projection omits file metadata.
    expect(detail.deliveryEvidence[0]).toMatchObject({ id: 'ev-1', evidenceType: 'SIGNED_POD', confirmedByType: 'internal', hasFile: true });
    expect(detail.requiredDocuments).toEqual([{ docType: 'CI', required: true, satisfied: true, documentId: null, status: null }]);
    expect(detail.events?.[0]).toMatchObject({ id: 'fe-1', eventType: 'DISPATCH_POSTED', warehouseName: 'Shanghai', actorLabel: 'sales1' });
    expect(detail.blockers).toEqual([]);
  });

  it('normalises the dispatch queue row shape', () => {
    const row = normalizeFulfillmentQueueRow({
      orderId: 'order-1',
      orderNo: 'OD2612000001',
      companyId: 'company-1',
      companyName: 'Acme Trading',
      customerName: 'buyer1',
      status: 'CONFIRMED',
      financialState: 'SETTLED',
      riskState: 'NORMAL',
      inventoryState: 'FULFILLMENT_LOCKED',
      fulfillmentState: 'READY',
      promisedShipDate: '2026-12-20',
      expectedShipDate: '2026-12-25',
      totalQuantity: 200,
      dispatchedQuantity: 100,
      warehouseCount: 2,
      dispatchedWarehouseCount: 1,
      hasActiveFreeze: false,
      missingDocuments: ['CI'],
      blockers: ['missing_required_documents'],
    });
    expect(row).toMatchObject({
      orderId: 'order-1',
      orderNo: 'OD2612000001',
      companyName: 'Acme Trading',
      customerName: 'buyer1',
      totalQuantity: 200,
      dispatchedQuantity: 100,
      warehouseCount: 2,
      dispatchedWarehouseCount: 1,
      missingDocuments: ['CI'],
      blockers: ['missing_required_documents'],
    });
  });

  it('normalises GET .../packing `{ packing: { cartons, locked } }` and document DTOs', () => {
    const packing = normalizePacking({
      packing: {
        cartons: [
          { id: 'c-1', cartonNo: 'C1', cartonType: 'TAIL', status: 'DRAFT', lengthCm: null, widthCm: null, heightCm: null, grossWeightKg: null, netWeightKg: null, measuredWeightKg: null, cbm: null, shippingMarks: '', items: [{ id: 'i-1', skuId: 'sku-1', skuCode: 'SKU-A', quantity: 5 }] },
        ],
        locked: false,
      },
    });
    expect(packing.locked).toBe(false);
    expect(packing.cartons[0]).toMatchObject({ cartonNo: 'C1', cartonType: 'TAIL', status: 'DRAFT', lengthCm: null });
    expect(packing.cartons[0].items[0]).toMatchObject({ skuId: 'sku-1', quantity: 5 });
    const doc = normalizeOrderDocument({
      id: 'doc-2',
      orderId: 'order-1',
      docType: 'PL',
      version: 2,
      status: 'DRAFT',
      documentNo: 'OD-1-PL-v2',
      snapshotDigest: 'b'.repeat(64),
      issuedByLabel: null,
      issuedAt: null,
      publishedToCustomer: false,
      publishedAt: null,
      supersedesDocumentId: 'doc-1',
      createdAt: '2026-12-15T10:00:00.000Z',
      note: null,
    });
    expect(doc).toMatchObject({ id: 'doc-2', docType: 'PL', version: 2, status: 'DRAFT', publishedToCustomer: false, supersedesDocumentId: 'doc-1' });
  });

  it('normalises correction DTOs (size-less evidence object, execution keeps status APPROVED)', () => {
    const correction = normalizeCorrectionRequest({
      id: 'corr-1',
      requestType: 'DISPATCH_ERROR',
      orderId: 'order-1',
      orderNo: 'OD2612000001',
      afterSalesCaseId: null,
      discrepancyId: null,
      reason: 'Wrong warehouse',
      evidence: { mimeType: 'image/png', byteSize: null, sha256: 'c'.repeat(64) },
      status: 'APPROVED',
      requestedByLabel: 'sales1',
      requestedAt: '2026-12-15T08:00:00.000Z',
      decidedByLabel: 'manager1',
      decidedAt: '2026-12-15T09:00:00.000Z',
      decisionNote: 'ok',
      executedAt: '2026-12-15T10:00:00.000Z',
      executedByLabel: 'warehouse1',
      lines: [
        { id: 'line-1', lineNumber: 1, skuId: 'sku-1', skuCode: 'SKU-A', warehouseId: 'wh-1', warehouseCode: 'WH-A', lineKind: 'REVERSE_DISPATCH', quantity: 5, deltaOnHand: 5, deltaReserved: 5, referenceDispatchLineId: 'dl-1', referenceReservationLineId: null, referenceAfterSalesCaseLineId: null, referenceDiscrepancyId: null, note: '' },
      ],
    });
    expect(correction).toMatchObject({ id: 'corr-1', requestType: 'DISPATCH_ERROR', status: 'APPROVED', executedAt: '2026-12-15T10:00:00.000Z', executedByLabel: 'warehouse1' });
    expect(correction.evidence).toBeTruthy();
    expect(correction.evidence?.mimeType).toBe('image/png');
    expect(correction.evidence?.byteSize).toBeUndefined();
    expect(correction.lines[0]).toMatchObject({ lineKind: 'REVERSE_DISPATCH', quantity: 5, deltaOnHand: 5, deltaReserved: 5, referenceDispatchLineId: 'dl-1' });
  });

  it('normalises after-sales statistics including liability status rows', () => {
    const stats = normalizeAfterSalesStats({
      totals: { caseCount: 3, issueQuantity: 10, returnedQuantity: 4, replacementQuantity: 2, completedQuantity: 6 },
      bySku: [{ skuId: 'sku-1', skuCode: 'SKU-A', productCode: 'P-001', caseCount: 2, issueQuantity: 8, returnedQuantity: 4, replacementQuantity: 2, completedQuantity: 6 }],
      byType: [{ issueType: 'DAMAGED', caseCount: 2, issueQuantity: 8, returnedQuantity: 4, replacementQuantity: 0, completedQuantity: 4 }],
      bySales: [{ salesUserId: 'u-1', salesUserName: 'sales1', caseCount: 2, completedQuantity: 6 }],
      byLiability: [{ liabilityStatus: 'CONFIRMED', liabilityOwnerType: 'WAREHOUSE', caseCount: 1, completedQuantity: 2 }],
    });
    expect(stats.totals).toEqual({ caseCount: 3, issueQuantity: 10, returnedQuantity: 4, replacementQuantity: 2, completedQuantity: 6 });
    expect(stats.bySku?.[0]).toMatchObject({ skuCode: 'SKU-A', completedQuantity: 6 });
    expect(stats.byType?.[0]).toMatchObject({ issueType: 'DAMAGED', caseCount: 2 });
    expect(stats.bySales?.[0]).toMatchObject({ salesUserName: 'sales1', completedQuantity: 6 });
    expect(stats.byLiability?.[0]).toMatchObject({ liabilityStatus: 'CONFIRMED', liabilityOwnerType: 'WAREHOUSE', completedQuantity: 2 });
  });
});

describe('finance backend payloads (backend-finance final shapes)', () => {
  it('normalises a reconciliation row with plural fee/refund fields', () => {
    const row = normalizeReconciliationRow({
      orderId: 'order-1',
      orderNo: 'OD2612000001',
      companyId: 'company-1',
      customerCode: 'ACME',
      customerName: 'Acme Trading',
      orderStatus: 'CONFIRMED',
      financialState: 'OVERPAID_PENDING_REFUND',
      riskState: 'NORMAL',
      orderTotalCents: 100000,
      effectiveGoodsCashCents: 100000,
      approvedUnappliedFeesCents: 0,
      coverageCents: 100000,
      outstandingCents: 0,
      pendingOverpaymentCents: 2000,
      refundedGoodsCents: 500,
      refundedOverpaymentCents: 300,
      activeSettlementId: 'settlement-1',
      settledAt: '2026-12-15T08:00:00.000Z',
      receiptsCount: 2,
      lastReceiptAt: '2026-12-14T08:00:00.000Z',
    });
    expect(row).toMatchObject({
      orderId: 'order-1',
      customerName: 'Acme Trading',
      orderStatus: 'CONFIRMED',
      financialState: 'OVERPAID_PENDING_REFUND',
      approvedUnappliedFeeCents: 0,
      refundedCents: 800,
      refundedGoodsCents: 500,
      refundedOverpaymentCents: 300,
      pendingOverpaymentCents: 2000,
      activeSettlementId: 'settlement-1',
      receiptsCount: 2,
    });
  });

  it('normalises an offline purchase DTO (customerName / salesUserName / voucher)', () => {
    const purchase = normalizeOfflinePurchase({
      id: 'op-1',
      companyId: 'company-1',
      customerCode: 'ACME',
      customerName: 'Acme Trading',
      salesUserId: 'u-1',
      salesUserName: 'sales1',
      purchaseDate: '2026-12-01',
      amountCents: 50000,
      currency: 'USD',
      invoiceNo: 'INV-001',
      description: 'Offline order',
      status: 'APPROVED',
      requestedByLabel: 'sales1',
      requestedAt: '2026-12-02T08:00:00.000Z',
      decidedByLabel: 'manager1',
      decidedAt: '2026-12-03T08:00:00.000Z',
      decisionNote: null,
      voucher: { storageKey: 'private/vouchers/x.pdf', mimeType: 'application/pdf', byteSize: 100, sha256: 'd'.repeat(64) },
    });
    expect(purchase).toMatchObject({ id: 'op-1', companyId: 'company-1', companyName: 'Acme Trading', salesUserName: 'sales1', invoiceNo: 'INV-001', status: 'APPROVED' });
    expect(purchase.voucher?.mimeType).toBe('application/pdf');
  });

  it('builds the exact step-up bindings consumed by backend-finance / backend-ops', () => {
    expect(financeStepUp.refundDecision('refund-1', 'APPROVE')).toEqual({ action: 'REFUND_APPROVE', target: 'refund:refund-1', params: { decision: 'approve' } });
    expect(financeStepUp.refundDecision('refund-1', 'REJECT')).toEqual({ action: 'REFUND_APPROVE', target: 'refund:refund-1', params: { decision: 'reject' } });
    expect(financeStepUp.refundExecute('refund-1', 2000)).toEqual({ action: 'REFUND_EXECUTE', target: 'refund:refund-1', params: { amountCents: 2000 } });
    expect(financeStepUp.reversalDecision('rev-1', 'APPROVE')).toEqual({ action: 'REVERSAL_APPROVE', target: 'reversal:rev-1', params: { decision: 'approve' } });
    expect(financeStepUp.reversalExecute('rev-1', 'SETTLEMENT', 'settlement-1')).toEqual({
      action: 'REVERSAL_EXECUTE',
      target: 'reversal:rev-1',
      params: { targetType: 'SETTLEMENT', targetId: 'settlement-1' },
    });
  });

  it('generates idempotency keys within the backend 8–128 character window', () => {
    for (const prefix of ['receipt', 'fee', 'settle', 'refund', 'reversal', 'offline-purchase', 'correction', 'dispatch', 'document', 'bank-account']) {
      const key = makeIdempotencyKey(prefix);
      expect(key.length).toBeGreaterThanOrEqual(8);
      expect(key.length).toBeLessThanOrEqual(128);
      expect(key.startsWith(`${prefix}-`)).toBe(true);
    }
  });
});

/* ========================================================================== */
/* P23/P26/P24/P28 long-tail contract payloads (task-34)                       */
/* ========================================================================== */

describe('P26 document DTO metadata & P23 export payloads', () => {
  it('normalises DocumentDto increments (mimeType / byteSize / fileName / note) from backend', () => {
    const doc = normalizeOrderDocument({
      id: 'doc-1',
      orderId: 'order-1',
      docType: 'CI',
      version: 2,
      status: 'ISSUED',
      documentNo: 'OD-1-CI-v2',
      publishedToCustomer: true,
      issuedAt: '2026-12-15T10:00:00.000Z',
      snapshotDigest: 'digest',
      note: 'Edited draft note',
      mimeType: 'application/pdf',
      byteSize: 123456,
      fileName: 'OD-1-CI-v2.pdf',
    });
    expect(doc).toMatchObject({
      id: 'doc-1',
      status: 'ISSUED',
      note: 'Edited draft note',
      mimeType: 'application/pdf',
      byteSize: 123456,
      fileName: 'OD-1-CI-v2.pdf',
    });
    // Legacy HTML row still normalises its native format metadata.
    const legacy = normalizeOrderDocument({ id: 'doc-old', docType: 'PI', version: 1, status: 'ISSUED', mimeType: 'text/html', byteSize: 900, fileName: 'OD-OLD-PI-v1.html' });
    expect(legacy.mimeType).toBe('text/html');
    expect(legacy.fileName).toBe('OD-OLD-PI-v1.html');
  });

  it('normalises the P23 export row with deterministic fileName and downloadPath (backend runtime fix)', () => {
    const payload = {
      id: '12345678-aaaa-bbbb-cccc-1234567890ab',
      reportType: 'FINANCE_RECONCILIATION',
      format: 'CSV',
      scope: 'ALL',
      status: 'completed',
      params: {},
      rowCount: 12,
      fileByteSize: 3456,
      fileSha256: 'sha',
      fileName: 'finance-finance-reconciliation-12345678.csv',
      expiresAt: '2026-12-17T06:00:00.000Z',
      completedAt: '2026-12-16T06:00:01.000Z',
      createdAt: '2026-12-16T06:00:00.000Z',
      downloadPath: '/api/admin/finance/exports/12345678-aaaa-bbbb-cccc-1234567890ab/download',
    };
    const row = normalizeFinanceExport(payload);
    expect(row).toMatchObject({
      id: payload.id,
      reportType: 'FINANCE_RECONCILIATION',
      format: 'CSV',
      status: 'completed',
      rowCount: 12,
      byteSize: 3456,
      fileName: 'finance-finance-reconciliation-12345678.csv',
      expiresAt: '2026-12-17T06:00:00.000Z',
      downloadPath: '/api/admin/finance/exports/12345678-aaaa-bbbb-cccc-1234567890ab/download',
    });
    // Even without a stored params.fileName the backend now returns a derived name;
    // the client keeps whatever the server sends (no params mutation needed).
    const xlsx = normalizeFinanceExport({ ...payload, id: 'abcdefgh-0000-0000-0000-000000000000', reportType: 'FINANCE_DETAIL', format: 'XLSX', fileName: 'finance-finance-detail-abcdefgh.xlsx' });
    expect(xlsx.fileName).toBe('finance-finance-detail-abcdefgh.xlsx');
    expect(xlsx.byteSize).toBe(3456);
  });
});

describe('P24/P29 dispatch anomaly & loss payloads', () => {
  it('normalises GET /orders/:id/dispatch-anomalies `{ anomalies, losses }` records', () => {
    const list = normalizeDispatchAnomalyList({
      anomalies: [
        {
          recordId: 'rec-1',
          kind: 'ANOMALY',
          anomalyType: 'SHORT_SHIPMENT',
          severity: 'MEDIUM',
          reason: 'One carton short',
          estimatedLossCents: 25000,
          lines: [{ skuId: 'sku-1', skuCode: 'SKU-A', warehouseId: 'wh-1', warehouseCode: 'WH-A', lineKind: 'REVERSE_DISPATCH', quantity: 50, deltaOnHand: 50, deltaReserved: 50, referenceDispatchLineId: 'dl-1' }],
          correctionRequestId: 'corr-1',
          correction: { id: 'corr-1', status: 'PENDING', requestedAt: '2026-12-15T10:00:00.000Z', decidedByLabel: null, executedAt: null, executedByLabel: null },
          anomaly: { id: 'anom-1', status: 'OPEN', sourceType: 'FROZEN_DISPATCH', resolvedAt: null, resolutionNote: null },
          evidenceSha256: null,
          riskFreezeId: 'freeze-1',
          skuFreezeIds: ['sku-freeze-1'],
          recordedAt: '2026-12-15T10:00:00.000Z',
          recordedBy: 'manager',
          eventId: 'evt-1',
        },
      ],
      losses: [
        {
          recordId: 'rec-2',
          kind: 'LOSS',
          anomalyType: 'LOST_IN_TRANSIT',
          severity: 'HIGH',
          reason: 'Lost parcel',
          estimatedLossCents: 120000,
          lines: [{ lineKind: 'ADJUST_ON_HAND', skuCode: 'SKU-A', warehouseCode: 'WH-A', quantity: 2, deltaOnHand: -2, deltaReserved: 0 }],
          correction: { id: 'corr-2', status: 'EXECUTED', requestedAt: '2026-12-15T10:00:00.000Z', decidedByLabel: 'manager', executedAt: '2026-12-15T11:00:00.000Z', executedByLabel: 'warehouse' },
          anomaly: { id: 'anom-2', status: 'RESOLVED', sourceType: 'FROZEN_DISPATCH', resolvedAt: '2026-12-15T11:00:00.000Z', resolutionNote: 'Resolved by inventory correction corr-2' },
          accountingBoundary: 'Stock is written off only by the approved and independently executed inventory correction.',
          recordedAt: '2026-12-15T09:00:00.000Z',
          recordedBy: 'sales',
        },
      ],
    });
    expect(list.anomalies).toHaveLength(1);
    expect(list.losses).toHaveLength(1);
    expect(list.anomalies[0]).toMatchObject({
      recordId: 'rec-1',
      kind: 'ANOMALY',
      anomalyType: 'SHORT_SHIPMENT',
      estimatedLossCents: 25000,
      riskFreezeId: 'freeze-1',
      skuFreezeIds: ['sku-freeze-1'],
    });
    expect(list.anomalies[0].correction).toMatchObject({ id: 'corr-1', status: 'PENDING' });
    expect(list.anomalies[0].anomaly).toMatchObject({ id: 'anom-1', status: 'OPEN', sourceType: 'FROZEN_DISPATCH' });
    expect(list.anomalies[0].lines[0]).toMatchObject({ lineKind: 'REVERSE_DISPATCH', referenceDispatchLineId: 'dl-1', deltaOnHand: 50 });
    expect(list.losses[0].correction).toMatchObject({ status: 'EXECUTED', executedByLabel: 'warehouse' });
    expect(list.losses[0].accountingBoundary).toContain('Stock is written off only');
    // Tolerates missing envelopes without throwing.
    expect(normalizeDispatchAnomalyList(null)).toEqual({ anomalies: [], losses: [] });
  });
});

describe('P24/P28 overdue scan payloads', () => {
  it('normalises POST /api/admin/fulfillment/overdue-scan (dry-run preview shape)', () => {
    const result = normalizeShipmentOverdueScan({
      asOf: '2026-12-16T06:00:00.000Z',
      graceHours: 12,
      dryRun: true,
      scanned: 4,
      enqueued: 0,
      deduped: 0,
      orders: [
        { orderId: 'order-1', orderNo: 'OD2612000001', companyId: 'company-1', companyName: 'Acme Trading', status: 'CONFIRMED', financialState: 'SETTLED', fulfillmentState: 'READY', promisedShipDate: '2026-12-10', expectedShipDate: '2026-12-10', dueDate: '2026-12-10', daysOverdue: 6, hoursOverdue: 150 },
      ],
      customerConfirmation: { policy: 'LEGACY_CONSERVATIVE', definition: 'Completed orders; internal confirmation is not customer confirmation.', completedOrders: 2, customerConfirmedOrders: 1, internallyConfirmedOrders: 1, awaitingReceiptOrders: 1 },
      receiptOverdue: { thresholdDays: 7, count: 1, orders: [{ orderId: 'order-9', orderNo: 'OD2612000009', shippedAt: '2026-12-01T08:00:00.000Z', daysSinceShipped: 15 }] },
    });
    expect(result).toMatchObject({ dryRun: true, graceHours: 12, scanned: 4, enqueued: 0, deduped: 0 });
    expect(result.orders[0]).toMatchObject({ orderId: 'order-1', orderNo: 'OD2612000001', daysOverdue: 6, hoursOverdue: 150, dueDate: '2026-12-10' });
    expect(result.receiptOverdue).toMatchObject({ thresholdDays: 7, count: 1 });
    expect(result.receiptOverdue?.orders[0]).toMatchObject({ orderId: 'order-9', daysSinceShipped: 15 });
    expect(result.customerConfirmation).toMatchObject({ policy: 'LEGACY_CONSERVATIVE', completedOrders: 2, customerConfirmedOrders: 1, awaitingReceiptOrders: 1 });
  });

  it('normalises POST /api/admin/after-sales/overdue-scan (dry-run preview shape)', () => {
    const result = normalizeAfterSalesOverdueScan({
      asOf: '2026-12-16T06:00:00.000Z',
      olderThanDays: 7,
      dryRun: true,
      scanned: 2,
      enqueued: 0,
      deduped: 0,
      cases: [{ caseId: 'case-1', orderId: 'order-1', orderNo: 'OD2612000001', companyId: 'company-1', companyName: 'Acme Trading', status: 'OPEN', ageDays: 15, openedAt: '2026-12-01T08:00:00.000Z', summary: 'Damaged unit' }],
    });
    expect(result).toMatchObject({ olderThanDays: 7, dryRun: true, scanned: 2 });
    expect(result.cases[0]).toMatchObject({ caseId: 'case-1', orderNo: 'OD2612000001', ageDays: 15, status: 'OPEN' });
    expect(normalizeAfterSalesOverdueScan({})).toMatchObject({ scanned: 0, cases: [] });
  });
});
