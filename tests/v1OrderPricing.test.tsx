// @vitest-environment jsdom
/**
 * P15 order pricing display (task-32):
 *  - order / plan / confirmation lines show the effective engine price, the
 *    price source, base/tier/promotion/floor/exception context and breakdown;
 *  - BELOW_FLOOR approval state (pending / rejected / superseded / approved);
 *  - immutable confirmation snapshot + final lines;
 *  - new P15 error codes are localized (internal) and customer-safe (no floor
 *    or approval internals leak into the four-language customer drawer);
 *  - legacy 4B-05 orders without the additive fields keep rendering.
 */
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AuthApiError } from '../src/auth/api';
import type { CustomerOrderDto, InternalOrderDto } from '../src/real/types';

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

vi.mock('../src/auth/api', async importOriginal => ({
  ...(await importOriginal<typeof import('../src/auth/api')>()),
  stepUp: vi.fn(),
}));

vi.mock('../src/real/api/v1Pricing', async importOriginal => ({
  ...(await importOriginal<typeof import('../src/real/api/v1Pricing')>()),
  adminProxySavePlan: vi.fn(),
  adminProxyConfirmOrder: vi.fn(),
  adminProxyRequestExtension: vi.fn(),
  adminProxyRequestRelease: vi.fn(),
  decidePriceApprovalV1: vi.fn(),
}));

import { OrdersView } from '../src/real/views/OrdersView';
import { InternalLanguageProvider } from '../src/real/internalLanguage';
import { CustomerLanguageProvider } from '../src/i18n/customerLanguage';
import { StepUpProvider } from '../src/real/components/v1Ops';
import * as api from '../src/real/api';

const stamp = '2026-12-01T08:00:00.000Z';

/* ------------------------------------------------------------------ */
/* Fixtures                                                            */
/* ------------------------------------------------------------------ */

const orderLine = {
  id: 'line-1',
  lineNumber: 1,
  skuId: 'sku-1',
  productId: 'prod-1',
  productCode: 'AK-100',
  productTitle: '台灯',
  productTitleEn: 'Desk Lamp',
  skuCode: 'AK-1',
  colorName: '黑色',
  colorNameEn: 'Black',
  colorHex: '#111111',
  quantity: 10,
  baseUnitPriceCents: 5000,
  tierDiscountBps: 1000,
  tierUnitPriceCents: 4500,
  promotionId: null,
  promotionUnitPriceCents: null,
  referenceUnitPriceCents: 4500,
  lineReferenceCents: 45000,
  priceSource: 'tier_discount',
  blockedPolicy: false,
  pricingVersion: 'pricing-engine-v1',
};

const planLine = {
  lineNumber: 1,
  skuId: 'sku-1',
  productId: 'prod-1',
  productCode: 'AK-100',
  productTitle: '台灯',
  productTitleEn: 'Desk Lamp',
  skuCode: 'AK-1',
  colorName: '黑色',
  colorNameEn: 'Black',
  colorHex: '#111111',
  quantity: 10,
  referenceUnitPriceCents: 5000,
  unitPriceCents: 3000,
  lineTotalCents: 30000,
  priceChanged: true,
  baseUnitPriceCents: 5000,
  priceSource: 'manual_override',
  manualOverride: true,
  tierDiscountBps: 1000,
  tierUnitPriceCents: 4500,
  promotionId: null,
  promotionUnitPriceCents: null,
  belowFloor: true,
  floorPriceCents: 3600,
  floorExceptionId: null,
  breakdown: {
    baseUnitPriceCents: 5000,
    tierDiscountBps: 1000,
    tierUnitPriceCents: 4500,
    effectiveUnitPriceCents: 3000,
    floorPriceCents: 3600,
    belowFloor: true,
    priceSource: 'manual_override',
  },
};

const pricingSnapshot = {
  id: 'snap-1',
  planId: 'plan-2',
  planVersion: 2,
  pricingMode: 'v1_engine',
  engineVersion: 'v1',
  roundingMode: 'HALF_UP',
  tierId: 'tier-1',
  tierDiscountBps: 1000,
  promotionIds: [],
  exceptionIds: [],
  belowFloor: true,
  computedTotalCents: 30000,
  priceFingerprint: 'a'.repeat(64),
  createdAt: stamp,
};

function internalOrder(overrides: Record<string, unknown> = {}): InternalOrderDto {
  const base: Record<string, unknown> = {
    id: 'o1',
    orderNo: 'ORD-2026-001',
    status: 'PENDING_CONFIRMATION',
    statusLabel: 'Pending confirmation',
    revision: 3,
    lines: [orderLine],
    referenceTotalCents: 45000,
    finalTotalCents: null,
    pricingMode: 'v1_engine',
    pricingVersion: 'pricing-engine-v1',
    isReferenceQuote: true,
    priceNote: 'Prices shown include your tier discount and active promotions. Final prices are confirmed by sales before the order is confirmed.',
    shippingMethod: 'Sea',
    destinationCountryAlpha3: 'USA',
    expectedShipDate: '2026-12-30',
    shippingRequirements: '',
    customerVisibleNote: '',
    submittedAt: stamp,
    updatedAt: stamp,
    cancelledAt: null,
    cancelReason: null,
    cancellationKind: null,
    currentPlan: {
      id: 'plan-2',
      version: 2,
      status: 'SUBMITTED',
      planDigest: 'digest-2',
      quantityTotal: 10,
      totalCents: 30000,
      requiresPriceApproval: true,
      priceApprovalStatus: 'PENDING',
      acceptanceReady: false,
      canAccept: false,
      canReject: false,
      lines: [planLine],
      acceptance: null,
      createdAt: stamp,
      pricingMode: 'v1_engine',
      pricingSnapshotId: 'snap-1',
      belowFloor: true,
      createdByLabel: 'sales1',
      priceApproval: {
        id: 'appr-1',
        status: 'PENDING',
        kind: 'BELOW_FLOOR',
        belowFloorSkuIds: ['sku-1'],
        requestedByLabel: 'sales1',
        requestedAt: stamp,
        decidedByLabel: null,
        decidedAt: null,
        decisionNote: null,
      },
    },
    planHistory: [],
    acceptance: null,
    canAcceptPlan: false,
    canRejectPlan: false,
    buyerAuthorized: true,
    confirmation: null,
    history: [],
    company: { id: 'c1', customerCode: 'CUST-1', shortName: 'Acme Trading' },
    submittedByUsername: 'buyer1',
    assignedSalesUserId: 'sales-1',
    currentAssignedSalesUserId: 'sales-1',
    pendingPriceApproval: true,
    pendingExtensionRequest: false,
    pendingReleaseRequest: false,
    belowFloor: true,
    pricingSnapshot,
    lastPrivilegedOperation: null,
  };
  return { ...base, ...overrides } as unknown as InternalOrderDto;
}

function customerOrder(overrides: Record<string, unknown> = {}): CustomerOrderDto {
  const base: Record<string, unknown> = {
    id: 'co1',
    orderNo: 'ORD-2026-101',
    status: 'PENDING_CONFIRMATION',
    statusLabel: 'Pending confirmation',
    revision: 2,
    lines: [orderLine],
    referenceTotalCents: 45000,
    finalTotalCents: null,
    pricingMode: 'v1_engine',
    pricingVersion: 'pricing-engine-v1',
    isReferenceQuote: true,
    priceNote: 'Prices shown include your tier discount and active promotions. Final prices are confirmed by sales before the order is confirmed.',
    shippingMethod: 'Sea',
    destinationCountryAlpha3: 'USA',
    expectedShipDate: '2026-12-30',
    shippingRequirements: '',
    customerVisibleNote: '',
    submittedAt: stamp,
    updatedAt: stamp,
    cancelledAt: null,
    cancelReason: null,
    cancellationKind: null,
    currentPlan: {
      id: 'cplan-2',
      version: 2,
      status: 'SUBMITTED',
      planDigest: 'cdigest-2',
      quantityTotal: 10,
      totalCents: 30000,
      requiresPriceApproval: true,
      priceApprovalStatus: 'PENDING',
      acceptanceReady: false,
      canAccept: false,
      canReject: false,
      lines: [
        {
          ...planLine,
          // Customer DTO never includes floor/exception/breakdown internals.
          floorPriceCents: undefined,
          floorExceptionId: undefined,
          breakdown: undefined,
        },
      ],
      acceptance: null,
      createdAt: stamp,
      pricingMode: 'v1_engine',
      pricingSnapshotId: 'snap-c1',
      belowFloor: true,
    },
    planHistory: [],
    acceptance: null,
    canAcceptPlan: false,
    canRejectPlan: false,
    buyerAuthorized: true,
    confirmation: null,
    history: [],
  };
  return { ...base, ...overrides } as unknown as CustomerOrderDto;
}

const salesUsers = [{ id: 'sales-1', name: 'Sales One', email: 'sales1@example.com' }];

function renderInternal(scope: 'sales' | 'admin', userKey: string, language: 'en' | 'zh' = 'en') {
  window.localStorage.setItem(`aoking.internal.language.${userKey}`, language);
  return render(
    <InternalLanguageProvider userKey={userKey}>
      <StepUpProvider>
        <OrdersView scope={scope} />
      </StepUpProvider>
    </InternalLanguageProvider>
  );
}

function renderCustomer(locale: 'en' | 'fr' | 'zh-CN' | 'es', node: React.ReactNode = <OrdersView scope="customer" />) {
  return render(
    <InternalLanguageProvider userKey={`v1-order-pricing-customer-${locale}`}>
      <CustomerLanguageProvider locale={locale} choose={vi.fn()}>
        {node}
      </CustomerLanguageProvider>
    </InternalLanguageProvider>
  );
}

async function renderAndOpenInternal(
  scope: 'sales' | 'admin',
  order: InternalOrderDto,
  userKey: string,
  language: 'en' | 'zh' = 'en'
) {
  vi.mocked(api.listAdminOrders).mockResolvedValue([order]);
  vi.mocked(api.getAdminOrder).mockResolvedValue(order);
  vi.mocked(api.listSalesOrders).mockResolvedValue([order]);
  vi.mocked(api.getSalesOrder).mockResolvedValue(order);
  vi.mocked(api.listSalesUsers).mockResolvedValue(salesUsers);
  vi.mocked(api.listSalesWarehouses).mockResolvedValue([]);
  renderInternal(scope, userKey, language);
  fireEvent.click(await screen.findByTestId('internal-order-card'));
  return screen.findByTestId('order-detail');
}

beforeEach(() => {
  vi.resetAllMocks();
  window.localStorage.clear();
  vi.mocked(api.listAdminOrders).mockResolvedValue([]);
  vi.mocked(api.listSalesOrders).mockResolvedValue([]);
  vi.mocked(api.listCustomerOrders).mockResolvedValue([]);
  vi.mocked(api.listSalesUsers).mockResolvedValue(salesUsers);
  vi.mocked(api.listSalesWarehouses).mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
});

/* ------------------------------------------------------------------ */
/* Tests                                                               */
/* ------------------------------------------------------------------ */

describe('P15 order pricing display (internal)', () => {
  it('shows effective price, price source, floor/below-floor/approval context and breakdown', async () => {
    const detail = await renderAndOpenInternal('admin', internalOrder(), 'v1-order-pricing-admin');

    // Order overview line: engine effective reference price + source + base comparison.
    const lineSource = within(detail).getByTestId('order-line-source-AK-1');
    expect(lineSource.textContent).toContain('Tier discount');
    expect(within(detail).getByTestId('order-line-unit-AK-1').textContent).toContain('$45.00');
    expect(within(detail).getByTestId('order-line-total-AK-1').textContent).toContain('$450.00');
    expect(within(detail).getByTestId('order-line-base-AK-1').textContent).toContain('$50.00');
    expect(within(detail).getByTestId('order-line-base-AK-1').textContent).toContain('$45.00');
    expect(within(detail).getByTestId('order-line-tier-AK-1').textContent).toContain('10.00%');
    // OrderLineDto carries no breakdown (only plan/internal snapshot lines do);
    // the plan line below is the detailed view.
    expect(within(detail).queryByTestId('order-line-breakdown-AK-1')).toBeNull();

    // Pricing mode + immutable snapshot metadata on the overview.
    expect(within(detail).getByTestId('order-pricing-mode').textContent).toContain('Engine pricing');
    expect(within(detail).getByTestId('order-pricing-snapshot').textContent).toContain('snap-1');
    expect(within(detail).getByTestId('order-pricing-meta').textContent).toContain(
      'never rewritten'
    );

    // Plan line: manual override below floor, source, floor, base/tier, changed badge, breakdown.
    expect(within(detail).getByTestId('plan-line-source-AK-1').textContent).toContain(
      'Manual override'
    );
    expect(within(detail).getByTestId('plan-line-below-floor-AK-1').textContent).toContain(
      'Below floor'
    );
    expect(within(detail).getByTestId('plan-line-floor-AK-1').textContent).toContain('$36.00');
    expect(within(detail).getByTestId('plan-line-manual-AK-1').textContent).toContain(
      'Manual override'
    );
    const planBase = within(detail).getByTestId('plan-line-base-AK-1').textContent ?? '';
    expect(planBase).toContain('$50.00');
    expect(planBase).toContain('10.00%');
    expect(planBase).toContain('$30.00');
    expect(within(detail).getByTestId('plan-line-breakdown-AK-1').textContent).toContain(
      'Floor price'
    );

    // BELOW_FLOOR approval state: kind badge, below-floor SKU codes, highest-admin + step-up rule.
    expect(within(detail).getByTestId('plan-approval-kind').textContent).toContain(
      'Below-floor approval'
    );
    expect(within(detail).getByTestId('plan-below-floor-badge').textContent).toContain('Below floor');
    const pending = within(detail).getByTestId('price-approval-pending-note');
    expect(pending.textContent).toContain('BELOW_FLOOR');
    expect(pending.textContent).toContain('pricing.exception.approve');
    expect(pending.textContent).toContain('orders.approve_price');
    expect(pending.textContent).toContain('step-up');
    expect(within(pending).getByTestId('plan-below-floor-skus').textContent).toContain('AK-1');
    expect(pending.textContent).toContain('sales1');

    // Drawer header badges.
    expect(within(detail).getByTestId('order-plan').getAttribute('data-testid')).toBe('order-plan');
  });

  it('localizes the pricing display and BELOW_FLOOR messaging in Chinese', async () => {
    const detail = await renderAndOpenInternal('admin', internalOrder(), 'v1-order-pricing-zh', 'zh');

    expect(within(detail).getByTestId('order-line-source-AK-1').textContent).toContain('等级折扣');
    expect(within(detail).getByTestId('plan-line-source-AK-1').textContent).toContain('人工改价');
    expect(within(detail).getByTestId('plan-approval-kind').textContent).toContain('低于底价审批');
    expect(within(detail).getByTestId('order-pricing-mode').textContent).toContain('引擎定价');
    expect(within(detail).getByTestId('order-pricing-meta').textContent).toContain('不会改写');
    expect(within(detail).getByTestId('plan-line-floor-AK-1').textContent).toContain('底价');
    const pending = within(detail).getByTestId('price-approval-pending-note');
    expect(pending.textContent).toContain('最高管理员');
    expect(pending.textContent).toContain('pricing.exception.approve');
    expect(pending.textContent).toContain('再次验证');
    expect(within(detail).getByTestId('plan-below-floor-skus').textContent).toContain('AK-1');
  });

  it('shows rejected BELOW_FLOOR and SUPERSEDED approval states with actionable hints', async () => {
    const rejected = internalOrder({
      currentPlan: {
        ...(internalOrder().currentPlan as unknown as Record<string, unknown>),
        status: 'REJECTED',
        priceApprovalStatus: 'REJECTED',
        priceApproval: {
          id: 'appr-1',
          status: 'REJECTED',
          kind: 'BELOW_FLOOR',
          belowFloorSkuIds: ['sku-1'],
          requestedByLabel: 'sales1',
          requestedAt: stamp,
          decidedByLabel: 'topadmin',
          decidedAt: stamp,
          decisionNote: 'Price too low; raise to floor or request an exception.',
        },
      },
    });
    const detail = await renderAndOpenInternal('admin', rejected, 'v1-order-pricing-rejected');
    const rejectedNote = within(detail).getByTestId('price-approval-rejected-note');
    expect(rejectedNote.textContent).toContain('BELOW_FLOOR price rejected');
    expect(rejectedNote.textContent).toContain('topadmin');
    expect(rejectedNote.textContent).toContain('scoped, time-limited floor-price exception');
    expect(rejectedNote.textContent).not.toContain('price-approval-pending-note');
    cleanup();

    const superseded = internalOrder({
      currentPlan: {
        ...(internalOrder().currentPlan as unknown as Record<string, unknown>),
        priceApprovalStatus: 'SUPERSEDED',
        priceApproval: {
          id: 'appr-0',
          status: 'SUPERSEDED',
          kind: 'PRICE_CHANGE',
          belowFloorSkuIds: [],
          requestedByLabel: 'sales1',
          requestedAt: stamp,
          decidedByLabel: null,
          decidedAt: null,
          decisionNote: null,
        },
      },
    });
    const detail2 = await renderAndOpenInternal('admin', superseded, 'v1-order-pricing-superseded');
    const supersededNote = within(detail2).getByTestId('price-approval-superseded-note');
    expect(supersededNote.textContent).toContain('SUPERSEDED');
    expect(supersededNote.textContent).toContain('Save a new plan version');
  });

  it('shows the immutable confirmation snapshot and locked final lines', async () => {
    const finalLine = {
      ...planLine,
      floorExceptionId: 'exc-1',
      belowFloor: false,
      priceSource: 'promotion',
      manualOverride: false,
      unitPriceCents: 3200,
      lineTotalCents: 32000,
      baseUnitPriceCents: 5000,
      baseReferenceUnitPriceCents: 5000,
      promotionId: 'promo-1',
      promotionUnitPriceCents: 3200,
      breakdown: {
        baseUnitPriceCents: 5000,
        promotionId: 'promo-1',
        promotionUnitPriceCents: 3200,
        effectiveUnitPriceCents: 3200,
        floorPriceCents: 3600,
        floorExceptionId: 'exc-1',
        priceSource: 'promotion',
      },
    };
    const confirmed = internalOrder({
      status: 'CONFIRMED',
      currentPlan: {
        ...(internalOrder().currentPlan as unknown as Record<string, unknown>),
        status: 'CONFIRMED',
        priceApprovalStatus: 'APPROVED',
        pricingSnapshotId: 'snap-9',
      },
      belowFloor: true,
      pricingSnapshot: { ...pricingSnapshot, id: 'snap-9', belowFloor: true },
      confirmation: {
        confirmedAt: stamp,
        finalTotalCents: 32000,
        finalLines: [finalLine],
        pricingSnapshotId: 'snap-9',
        belowFloor: true,
        confirmedByLabel: 'sales1',
        reservation: {
          id: 'res-1',
          version: 1,
          status: 'ACTIVE',
          effectiveStatus: 'ACTIVE',
          overdue: false,
          confirmedAt: stamp,
          expiresAt: '2026-12-10T08:00:00.000Z',
          hardDeadlineAt: '2026-12-12T08:00:00.000Z',
          totalExtensionHours: 0,
          releasedAt: null,
          releaseReason: null,
        },
      },
    });
    const detail = await renderAndOpenInternal('admin', confirmed, 'v1-order-pricing-confirmed');

    expect(within(detail).getByTestId('confirmation-snapshot').textContent).toContain('snap-9');
    expect(within(detail).getByTestId('confirmation-pricing-mode').textContent).toContain(
      'Engine pricing'
    );
    expect(within(detail).getByTestId('confirmation-below-floor').textContent).toContain(
      'Below floor'
    );
    const note = within(detail).getByTestId('confirmation-snapshot-note').textContent ?? '';
    expect(note).toContain('immutable confirmation snapshot');
    expect(note).toContain('never rewrite');
    expect(note).toContain('never recalculated');

    const finalLines = within(detail).getByTestId('confirmation-final-lines');
    expect(within(finalLines).getByTestId('final-line-source-AK-1').textContent).toContain(
      'Promotion'
    );
    expect(within(finalLines).getByTestId('final-line-floor-AK-1').textContent).toContain('$36.00');
    expect(within(finalLines).getByTestId('final-line-exception-AK-1').textContent).toContain(
      'exc-1'
    );
    expect(within(finalLines).getByTestId('final-unit-AK-1').textContent).toContain('$32.00');
    expect(within(finalLines).getByTestId('final-total-AK-1').textContent).toContain('$320.00');
    expect(within(finalLines).getByTestId('final-line-breakdown-AK-1').textContent).toContain(
      'Promotion unit price'
    );
  });

  it('shows blockedPolicy fallback and renders the real nested engine breakdown shape', async () => {
    const nestedBreakdown = {
      engineVersion: 'v1',
      pricingMode: 'v1_engine',
      evaluatedAt: stamp,
      reference: {
        unitPriceCents: 5000,
        baseUnitPriceCents: 5000,
        priceSource: 'tier_discount',
        tierDiscountBps: 1000,
        tierUnitPriceCents: 4500,
        promotionId: null,
        promotionUnitPriceCents: null,
        blockedPolicy: false,
        computedUnitPriceCents: 4500,
      },
      manual: { override: false, unitPriceCents: 5000 },
      floor: {
        floorPriceCents: 5100,
        belowFloor: false,
        exceptionId: null,
        assessmentStatus: 'fallback_base',
        blockers: ['below_floor_price'],
      },
      confirmation: {
        pricingMode: 'v1_engine',
        pricingSnapshotId: 'snap-n',
        belowFloorSkuIds: [],
        floorExceptionIds: [],
      },
    };
    const blocked = internalOrder({
      lines: [
        {
          ...orderLine,
          baseUnitPriceCents: 5000,
          tierDiscountBps: 1000,
          tierUnitPriceCents: 4500,
          referenceUnitPriceCents: 5000,
          lineReferenceCents: 50000,
          priceSource: 'base_price',
          blockedPolicy: true,
        },
      ],
      currentPlan: {
        ...(internalOrder().currentPlan as unknown as Record<string, unknown>),
        totalCents: 50000,
        priceApprovalStatus: 'NOT_REQUIRED',
        requiresPriceApproval: false,
        belowFloor: false,
        priceApproval: null,
        lines: [
          {
            ...planLine,
            unitPriceCents: 5000,
            referenceUnitPriceCents: 5000,
            lineTotalCents: 50000,
            priceChanged: false,
            priceSource: 'base_price',
            manualOverride: false,
            belowFloor: false,
            floorPriceCents: 5100,
            floorExceptionId: null,
            breakdown: nestedBreakdown,
          },
        ],
      },
    });
    const detail = await renderAndOpenInternal('sales', blocked, 'v1-order-pricing-blocked');

    expect(within(detail).getByTestId('order-line-source-AK-1').textContent).toContain('Base price');
    expect(within(detail).getByTestId('order-line-blocked-AK-1').textContent).toContain(
      'fell back to base price'
    );
    expect(within(detail).getByTestId('order-line-unit-AK-1').textContent).toContain('$50.00');
    // Nested engine breakdown renders localized section rows.
    const breakdown = within(detail).getByTestId('plan-line-breakdown-AK-1').textContent ?? '';
    expect(breakdown).toContain('Reference · Base unit price');
    expect(breakdown).toContain('$50.00');
    expect(breakdown).toContain('Reference · Tier discount');
    expect(breakdown).toContain('10%');
    expect(breakdown).toContain('Floor check · Floor price');
    expect(breakdown).toContain('$51.00');
    expect(breakdown).toContain('Floor check · Blocker');
    expect(breakdown).toContain('below_floor_price');
    expect(breakdown).toContain('Confirmation · Snapshot');
    expect(breakdown).toContain('snap-n');
    // Plan line still shows the direct floor badge + base→effective explanation.
    expect(within(detail).getByTestId('plan-line-floor-AK-1').textContent).toContain('$51.00');
    cleanup();

    // Final lines from the real backend carry floor/exception only through the
    // nested breakdown: the reader must still detect below-floor + exception.
    const finalFromBreakdown = {
      ...planLine,
      unitPriceCents: 3000,
      lineTotalCents: 30000,
      priceSource: 'manual_override',
      manualOverride: true,
      floorPriceCents: undefined,
      floorExceptionId: undefined,
      belowFloor: undefined,
      breakdown: {
        engineVersion: 'v1',
        reference: { baseUnitPriceCents: 5000, tierDiscountBps: 1000, tierUnitPriceCents: 4500 },
        manual: { override: true, unitPriceCents: 3000 },
        floor: { floorPriceCents: 3600, belowFloor: true, exceptionId: 'exc-9' },
      },
    };
    const confirmed = internalOrder({
      status: 'CONFIRMED',
      belowFloor: true,
      currentPlan: {
        ...(internalOrder().currentPlan as unknown as Record<string, unknown>),
        status: 'CONFIRMED',
        priceApprovalStatus: 'APPROVED',
        pricingSnapshotId: 'snap-f',
      },
      pricingSnapshot: { ...pricingSnapshot, id: 'snap-f' },
      confirmation: {
        confirmedAt: stamp,
        finalTotalCents: 30000,
        finalLines: [finalFromBreakdown],
        confirmedByLabel: 'sales1',
        reservation: null,
      },
    });
    const detail2 = await renderAndOpenInternal(
      'admin',
      confirmed,
      'v1-order-pricing-final-nested'
    );
    const finalLines = within(detail2).getByTestId('confirmation-final-lines');
    expect(within(finalLines).getByTestId('final-line-floor-AK-1').textContent).toContain('$36.00');
    expect(
      within(finalLines).getByTestId('final-line-below-floor-AK-1').textContent
    ).toContain('Below floor');
    expect(within(finalLines).getByTestId('final-line-exception-AK-1').textContent).toContain(
      'exc-9'
    );
    expect(within(finalLines).getByTestId('final-line-source-AK-1').textContent).toContain(
      'Manual override'
    );
  });

  it('keeps legacy 4B-05 orders rendering without P15 fields', async () => {
    const legacy = internalOrder({
      pricingMode: 'base_reference',
      pricingVersion: '4b04-base-price-v1',
      pricingSnapshot: null,
      belowFloor: false,
      lines: [
        {
          ...orderLine,
          baseUnitPriceCents: 4500,
          referenceUnitPriceCents: 4500,
          lineReferenceCents: 45000,
          priceSource: 'base_price',
          tierDiscountBps: null,
          tierUnitPriceCents: null,
          promotionId: null,
          promotionUnitPriceCents: null,
          blockedPolicy: false,
        },
      ],
      currentPlan: {
        ...(internalOrder().currentPlan as unknown as Record<string, unknown>),
        totalCents: 45000,
        requiresPriceApproval: false,
        priceApprovalStatus: 'NOT_REQUIRED',
        pricingMode: 'base_reference',
        pricingSnapshotId: null,
        belowFloor: false,
        priceApproval: null,
        lines: [
          {
            ...planLine,
            unitPriceCents: 4500,
            lineTotalCents: 45000,
            priceChanged: false,
            baseUnitPriceCents: 4500,
            priceSource: 'base_price',
            manualOverride: false,
            tierDiscountBps: null,
            tierUnitPriceCents: null,
            belowFloor: false,
            floorPriceCents: null,
            floorExceptionId: null,
            breakdown: {},
          },
        ],
      },
    });
    const detail = await renderAndOpenInternal('sales', legacy, 'v1-order-pricing-legacy');

    expect(within(detail).getByTestId('order-line-source-AK-1').textContent).toContain('Base price');
    expect(within(detail).getByTestId('plan-line-source-AK-1').textContent).toContain('Base price');
    expect(within(detail).queryByTestId('plan-below-floor-badge')).toBeNull();
    expect(within(detail).queryByTestId('price-approval-pending-note')).toBeNull();
    expect(within(detail).queryByTestId('plan-line-below-floor-AK-1')).toBeNull();
    expect(within(detail).queryByTestId('order-pricing-snapshot')).toBeNull();
    // Legacy manual price changes still show the plan editor + changed badge.
    expect(within(detail).getByTestId('sales-plan-editor')).toBeTruthy();
  });

  it('maps floor_price_reapproval_required (top-level details) on confirm without losing SKU codes', async () => {
    const accepted = internalOrder({
      currentPlan: {
        ...(internalOrder().currentPlan as unknown as Record<string, unknown>),
        status: 'ACCEPTED',
        priceApprovalStatus: 'APPROVED',
        acceptanceReady: true,
        canAccept: false,
        canReject: false,
        acceptance: {
          id: 'acc-1',
          outcome: 'ACCEPTED',
          decidedAt: stamp,
          customerUsername: 'buyer1',
        },
      },
      acceptance: {
        id: 'acc-1',
        outcome: 'ACCEPTED',
        decidedAt: stamp,
        customerUsername: 'buyer1',
      },
      pendingPriceApproval: false,
    });
    vi.mocked(api.confirmSalesOrder).mockRejectedValue(
      new AuthApiError(
        409,
        'floor_price_reapproval_required',
        'The current effective price is below the floor price and no matching approval covers it.',
        {
          belowFloorSkuIds: ['sku-1'],
          skuCodes: ['AK-1'],
          approvalKind: 'BELOW_FLOOR',
          lines: [{ skuId: 'sku-1', skuCode: 'AK-1', unitPriceCents: 3000, floorPriceCents: 3600 }],
          pendingApprovalIds: [],
        }
      )
    );
    const detail = await renderAndOpenInternal('sales', accepted, 'v1-order-pricing-error');
    fireEvent.click(within(detail).getByTestId('sales-confirm-submit'));
    const error = await screen.findByTestId('order-drawer-error');
    expect(error.textContent).toContain('below the floor price');
    expect(error.textContent).toContain('BELOW_FLOOR');
    expect(error.textContent).toContain('Affected SKU(s): AK-1');
    expect(error.textContent).toContain('highest administrator');
    expect(api.confirmSalesOrder).toHaveBeenCalledTimes(1);
  });
});

describe('P15 order pricing display (customer, no internal leaks)', () => {
  it('shows effective prices in English without exposing floor, exception, approval or breakdown internals', async () => {
    vi.mocked(api.listCustomerOrders).mockResolvedValue([customerOrder()]);
    vi.mocked(api.getCustomerOrder).mockResolvedValue(customerOrder());
    renderCustomer('en');
    fireEvent.click(await screen.findByTestId('customer-order-card'));
    const detail = await screen.findByTestId('order-detail');

    expect(within(detail).getByTestId('order-line-unit-AK-1').textContent).toContain('$45.00');
    expect(within(detail).getByTestId('order-line-total-AK-1').textContent).toContain('$450.00');
    // The customer sees the generic "waiting for approval" copy, never BELOW_FLOOR internals.
    expect(within(detail).getByTestId('price-approval-pending-note').textContent).toContain(
      'A business administrator must approve this price change'
    );

    const text = detail.textContent ?? '';
    for (const forbidden of [
      /below floor/i,
      /BELOW_FLOOR/,
      /Manual override/,
      /Floor exception/,
      /floor price/i,
      /highest administrator/i,
      /pricing\.exception/i,
      /Price breakdown/,
      /Snapshot/,
      /tier discount/i,
      /Price source/,
    ]) {
      expect(text).not.toMatch(forbidden);
    }
    expect(detail.querySelector('[data-below-floor="true"]')).toBeNull();
    expect(detail.querySelector('[data-price-source]')).toBeNull();
  });

  it('maps floor_price_reapproval_required to safe localized copy on buyer acceptance (fr)', async () => {
    const ready = customerOrder({
      canAcceptPlan: true,
      canRejectPlan: true,
      currentPlan: {
        ...(customerOrder().currentPlan as unknown as Record<string, unknown>),
        status: 'SUBMITTED',
        priceApprovalStatus: 'NOT_REQUIRED',
        requiresPriceApproval: false,
        acceptanceReady: true,
        canAccept: true,
        canReject: true,
      },
    });
    vi.mocked(api.listCustomerOrders).mockResolvedValue([ready]);
    vi.mocked(api.getCustomerOrder).mockResolvedValue(ready);
    vi.mocked(api.decidePlanAcceptance).mockRejectedValue(
      new AuthApiError(409, 'floor_price_reapproval_required', 'The floor changed.', {
        belowFloorSkuIds: ['sku-1'],
        skuCodes: ['AK-1'],
        approvalKind: 'BELOW_FLOOR',
      })
    );
    renderCustomer('fr');
    fireEvent.click(await screen.findByTestId('customer-order-card'));
    await screen.findByTestId('order-detail');
    fireEvent.click(screen.getByTestId('order-plan-accept'));

    const alerts = await screen.findAllByRole('alert');
    const alertText = alerts.map(el => el.textContent ?? '').find(t => t.includes('Le prix')) ?? '';
    expect(alertText).toContain('Le prix d’un ou plusieurs articles a changé');
    // No internal floor/approval details leak into the customer error.
    expect(alertText).not.toContain('AK-1');
    expect(alertText).not.toContain('BELOW_FLOOR');
    expect(alertText).not.toContain('floor');
    expect(alertText).not.toContain('pricing.exception');
  });
});
