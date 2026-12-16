// @vitest-environment jsdom
/**
 * P15 BELOW_FLOOR approval UI (task-32):
 *  - the price queue surfaces approval kind + below-floor SKUs; detail shows
 *    the requested plan pricing, floor snapshot, proxy identity and invalid
 *    (SUPERSEDED / expired) state;
 *  - BELOW_FLOOR decisions are admin-only (`pricing.exception.approve`), need
 *    a decision reason and a bound step-up (`FLOOR_EXCEPTION_APPROVE`,
 *    `order:<id>`, `{ operation:'BELOW_FLOOR_DECISION', approvalId, decision,
 *    note, expectedPlanVersion }`); body note equals the bound note;
 *  - ordinary PRICE_CHANGE decisions keep the old flow without step-up;
 *  - permission gating and step-up cancellation write nothing;
 *  - Chinese UI copy is localized.
 */
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ApprovalDetailDto, InternalOrderDto } from '../src/real/types';

vi.mock('../src/real/RealWorkspace', () => ({
  ErrorBlock: ({ message }: { message: string }) => <div role="alert">{message}</div>,
  LoadingBlock: ({ label }: { label?: string }) => <div>{label ?? ''}</div>,
}));

vi.mock('../src/real/api', () => ({
  decideExtensionApproval: vi.fn(),
  decidePriceApproval: vi.fn(),
  decideReleaseApproval: vi.fn(),
  getOrderApproval: vi.fn(),
  grantBuyerAuthorization: vi.fn(),
  listBuyerAuthorizations: vi.fn(),
  listConfirmerAccountCompanies: vi.fn(),
  listOrderApprovals: vi.fn(),
  revokeBuyerAuthorization: vi.fn(),
  runExpiryScan: vi.fn(),
}));

vi.mock('../src/auth/api', async importOriginal => ({
  ...(await importOriginal<typeof import('../src/auth/api')>()),
  stepUp: vi.fn(),
}));

vi.mock('../src/real/api/v1Pricing', async importOriginal => ({
  ...(await importOriginal<typeof import('../src/real/api/v1Pricing')>()),
  decidePriceApprovalV1: vi.fn(),
}));

import { ApprovalsView } from '../src/real/views/ApprovalsView';
import { InternalLanguageProvider } from '../src/real/internalLanguage';
import { StepUpProvider } from '../src/real/components/v1Ops';
import * as api from '../src/real/api';
import * as v1PricingApi from '../src/real/api/v1Pricing';
import * as authApi from '../src/auth/api';

const stamp = '2026-12-01T08:00:00.000Z';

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
  tierDiscountBps: null,
  tierUnitPriceCents: null,
  promotionId: null,
  promotionUnitPriceCents: null,
  referenceUnitPriceCents: 5000,
  lineReferenceCents: 50000,
  priceSource: 'base_price',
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
    effectiveUnitPriceCents: 3000,
    floorPriceCents: 3600,
    belowFloor: true,
    priceSource: 'manual_override',
  },
};

function requestPlan() {
  return {
    id: 'plan-2',
    plan_version: 2,
    status: 'SUBMITTED',
    plan_digest: 'digest-2',
    price_fingerprint: 'b'.repeat(64),
    price_epoch: 2,
    total_cents: 30000,
    quantity_total: 10,
    pricing_mode: 'v1_engine',
    pricing_snapshot_id: 'snap-1',
    below_floor: true,
    lines: [planLine],
  };
}

function makeOrder(overrides: Record<string, unknown> = {}): InternalOrderDto {
  const base: Record<string, unknown> = {
    id: 'o1',
    orderNo: 'ORD-2026-001',
    status: 'PENDING_CONFIRMATION',
    statusLabel: 'Pending confirmation',
    revision: 3,
    lines: [orderLine],
    referenceTotalCents: 50000,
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
    pricingSnapshot: {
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
      priceFingerprint: 'b'.repeat(64),
      createdAt: stamp,
    },
    lastPrivilegedOperation: null,
  };
  return { ...base, ...overrides } as unknown as InternalOrderDto;
}

function belowFloorDetail(overrides: Record<string, unknown> = {}): ApprovalDetailDto {
  return {
    type: 'price',
    request: {
      id: 'appr-1',
      orderId: 'o1',
      requestedPlanId: 'plan-2',
      requestedPlanVersion: 2,
      status: 'PENDING',
      kind: 'BELOW_FLOOR',
      belowFloorSkuIds: ['sku-1'],
      pricingSnapshotId: 'snap-1',
      floorSnapshot: {
        evaluatedAt: stamp,
        floors: { 'sku-1': 3600 },
        belowFloorSkuIds: ['sku-1'],
        exceptions: [],
      },
      requestedByLabel: 'sales1',
      requestedAt: stamp,
      stepUpRequiredForDecision: true,
      requestedPlan: requestPlan(),
    },
    order: makeOrder(),
    ...overrides,
  } as unknown as ApprovalDetailDto;
}

function priceChangeDetail(): ApprovalDetailDto {
  return {
    type: 'price',
    request: {
      id: 'appr-2',
      orderId: 'o1',
      requestedPlanVersion: 2,
      status: 'PENDING',
      kind: 'PRICE_CHANGE',
      belowFloorSkuIds: [],
      floorSnapshot: {},
      requestedByLabel: 'sales1',
      requestedAt: stamp,
      requestedPlan: {
        ...requestPlan(),
        below_floor: false,
        total_cents: 45000,
        lines: [
          {
            ...planLine,
            unitPriceCents: 4500,
            lineTotalCents: 45000,
            priceChanged: false,
            priceSource: 'tier_discount',
            manualOverride: false,
            belowFloor: false,
            floorPriceCents: null,
            breakdown: {},
          },
        ],
      },
    },
    order: makeOrder({
      currentPlan: {
        ...(makeOrder().currentPlan as unknown as Record<string, unknown>),
        priceApproval: {
          id: 'appr-2',
          status: 'PENDING',
          kind: 'PRICE_CHANGE',
          belowFloorSkuIds: [],
          requestedByLabel: 'sales1',
          requestedAt: stamp,
        },
      },
    }),
    ...{},
  } as unknown as ApprovalDetailDto;
}

const belowFloorRow = {
  id: 'appr-1',
  type: 'price' as const,
  orderId: 'o1',
  orderNo: 'ORD-2026-001',
  companyCode: 'CUST-1',
  companyShortName: 'Acme Trading',
  status: 'PENDING' as const,
  requestedAt: stamp,
  requestedByLabel: 'sales1',
  summary: 'Below-floor · Plan v2 · USD 300.00',
  kind: 'BELOW_FLOOR',
  belowFloorSkuIds: ['sku-1'],
};

function renderView(props: Partial<React.ComponentProps<typeof ApprovalsView>> = {}, userKey = 'v1-below-floor-en') {
  return render(
    <InternalLanguageProvider userKey={userKey}>
      <StepUpProvider>
        <ApprovalsView
          canApprovePrice={false}
          canApproveBelowFloor
          canApproveExtension={false}
          canApproveRelease={false}
          canManageConfirmers={false}
          {...props}
        />
      </StepUpProvider>
    </InternalLanguageProvider>
  );
}

async function renderAndOpenBelowFloor(
  detail: ApprovalDetailDto = belowFloorDetail(),
  props: Partial<React.ComponentProps<typeof ApprovalsView>> = {},
  userKey = 'v1-below-floor-en',
  language: 'en' | 'zh' = 'en',
  rows: unknown[] = [belowFloorRow]
) {
  window.localStorage.setItem(`aoking.internal.language.${userKey}`, language);
  vi.mocked(api.listOrderApprovals).mockResolvedValue(rows as never);
  vi.mocked(api.getOrderApproval).mockResolvedValue(detail);
  vi.mocked(api.listConfirmerAccountCompanies).mockResolvedValue([]);
  vi.mocked(api.listBuyerAuthorizations).mockResolvedValue([]);
  renderView(props, userKey);
  fireEvent.click(await screen.findByTestId('approval-row'));
  await screen.findByTestId('approval-detail');
  return screen.getByTestId('approval-detail');
}

async function completeStepUp() {
  const dialog = await screen.findByTestId('step-up-dialog');
  fireEvent.change(within(dialog).getByTestId('step-up-password'), {
    target: { value: 'Password123!' },
  });
  fireEvent.change(within(dialog).getByTestId('step-up-code'), { target: { value: '123456' } });
  const submit = within(dialog).getByTestId('step-up-submit') as HTMLButtonElement;
  await waitFor(() => expect(submit.disabled).toBe(false));
  fireEvent.click(submit);
}

beforeEach(() => {
  vi.resetAllMocks();
  window.localStorage.clear();
  // jsdom has no matchMedia; SideDrawer checks prefers-reduced-motion on open.
  if (!window.matchMedia) {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: (query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: () => undefined,
        removeListener: () => undefined,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        dispatchEvent: () => false,
      }),
    });
  }
  vi.mocked(api.listOrderApprovals).mockResolvedValue([]);
  vi.mocked(api.listConfirmerAccountCompanies).mockResolvedValue([]);
  vi.mocked(api.listBuyerAuthorizations).mockResolvedValue([]);
  vi.mocked(authApi.stepUp).mockResolvedValue({
    stepUpToken: 'approval-token-1',
    expiresAt: '2026-12-01T08:05:00.000Z',
    action: 'FLOOR_EXCEPTION_APPROVE',
    target: 'order:o1',
  } as Awaited<ReturnType<typeof authApi.stepUp>>);
  vi.mocked(v1PricingApi.decidePriceApprovalV1).mockResolvedValue({
    order: makeOrder(),
    approval: {
      id: 'appr-1',
      status: 'APPROVED',
      kind: 'BELOW_FLOOR',
      belowFloorSkuIds: ['sku-1'],
      decidedByLabel: 'topadmin',
      decidedAt: stamp,
      decidedPlanVersion: 2,
      decisionNote: 'Approved for launch promotion',
    },
  });
});

afterEach(() => {
  cleanup();
});

describe('BELOW_FLOOR price approvals', () => {
  it('shows the BELOW_FLOOR queue metadata, requested-plan pricing, floor snapshot and proxy identity', async () => {
    const detail = await renderAndOpenBelowFloor(
      belowFloorDetail({
        order: makeOrder({
          lastPrivilegedOperation: {
            eventType: 'PROXY_OPERATION',
            actorId: 'admin-1',
            actorLabel: 'topadmin',
            onBehalfOfUserId: 'sales-1',
            onBehalfOfLabel: 'Sales One · sales1@example.com',
            reason: 'Salesperson offline; admin saved the below-floor plan',
            at: stamp,
          },
        }),
      })
    );

    // The price queue is reachable with pricing.exception.approve alone.
    expect(screen.getByTestId('approval-tab-price')).toBeTruthy();
    // Queue rows carry the approval kind + affected SKU count.
    const row = screen.getByTestId('approval-row');
    expect(row.getAttribute('data-approval-kind')).toBe('BELOW_FLOOR');
    expect(within(row).getByTestId('approval-row-below-floor').textContent).toContain('Below floor');
    expect(within(row).getByTestId('approval-row-below-floor-count').textContent).toContain(
      '1 below-floor SKU'
    );

    const note = within(detail).getByTestId('approval-below-floor-note');
    expect(note.textContent).toContain('BELOW_FLOOR');
    expect(note.textContent).toContain('pricing.exception.approve');
    expect(note.textContent).toContain('step-up');
    expect(note.textContent).toContain('FLOOR_EXCEPTION_APPROVE');
    expect(within(note).getByTestId('approval-below-floor-skus').textContent).toContain('AK-1');

    // Requested plan lines show manual override + below floor + floor + breakdown.
    const plan = within(detail).getByTestId('approval-request-plan');
    expect(within(plan).getByTestId('approval-plan-line-source-AK-1').textContent).toContain(
      'Manual override'
    );
    expect(within(plan).getByTestId('approval-plan-line-below-floor-AK-1').textContent).toContain(
      'Below floor'
    );
    expect(within(plan).getByTestId('approval-plan-line-floor-AK-1').textContent).toContain(
      '$36.00'
    );
    expect(within(plan).getByTestId('approval-plan-line-manual-AK-1').textContent).toContain(
      'Manual override'
    );
    expect(within(plan).getByTestId('approval-plan-unit-AK-1').textContent).toContain('$30.00');
    expect(within(plan).getByTestId('approval-plan-line-breakdown-AK-1').textContent).toContain(
      'Effective unit price'
    );

    // Floor snapshot at request time.
    const snapshot = within(detail).getByTestId('approval-floor-snapshot');
    expect(snapshot.textContent).toContain('AK-1 · floor $36.00');
    expect(snapshot.textContent).toContain('Below floor at request time');
    expect(snapshot.textContent).toContain('AK-1');

    // P11 proxy identity from the order's lastPrivilegedOperation.
    const proxy = within(detail).getByTestId('approval-proxy-identity');
    expect(proxy.textContent).toContain('topadmin');
    expect(proxy.textContent).toContain('Sales One · sales1@example.com');
    expect(proxy.textContent).toContain('Salesperson offline; admin saved the below-floor plan');

    // BELOW_FLOOR action labels/step-up hint; no decision note yet.
    expect(within(detail).getByTestId('approval-approve').textContent).toContain(
      'Approve below-floor'
    );
    expect(within(detail).getByTestId('approval-reject').textContent).toContain('Reject');
  });

  it('requires a reason and binds the exact BELOW_FLOOR step-up params before approving', async () => {
    const detail = await renderAndOpenBelowFloor();
    const note = 'Approved for launch promotion';

    // No reason: blocked locally, no step-up and no API call.
    fireEvent.click(within(detail).getByTestId('approval-approve'));
    const error = await within(detail).findByTestId('approval-detail-error');
    expect(error.textContent).toContain('Enter a decision reason/note');
    expect(authApi.stepUp).not.toHaveBeenCalled();
    expect(v1PricingApi.decidePriceApprovalV1).not.toHaveBeenCalled();

    fireEvent.change(within(detail).getByTestId('approval-note'), { target: { value: `  ${note}  ` } });
    fireEvent.click(within(detail).getByTestId('approval-approve'));

    // StepUpDialog opens before any decision request is sent.
    expect(v1PricingApi.decidePriceApprovalV1).not.toHaveBeenCalled();
    await completeStepUp();

    await waitFor(() =>
      expect(v1PricingApi.decidePriceApprovalV1).toHaveBeenCalledTimes(1)
    );
    expect(v1PricingApi.decidePriceApprovalV1).toHaveBeenCalledWith('appr-1', {
      decision: 'APPROVED',
      note,
      expectedPlanVersion: 2,
      idempotencyKey: expect.any(String),
      stepUpToken: 'approval-token-1',
    });
    const call = vi.mocked(v1PricingApi.decidePriceApprovalV1).mock.calls[0];
    const body = call[1] as { note: string; expectedPlanVersion: number; idempotencyKey: string };
    // The note bound into the step-up params is exactly the trimmed body note
    // and the plan version sent to the server.
    expect(authApi.stepUp).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'FLOOR_EXCEPTION_APPROVE',
        target: 'order:o1',
        params: {
          operation: 'BELOW_FLOOR_DECISION',
          approvalId: 'appr-1',
          decision: 'APPROVED',
          note,
          expectedPlanVersion: 2,
        },
        password: 'Password123!',
        code: '123456',
      })
    );
    expect(body.note).toBe(note);
    expect(body.expectedPlanVersion).toBe(2);
    expect(typeof body.idempotencyKey).toBe('string');

    const notice = await screen.findByText(/BELOW_FLOOR price approved/);
    expect(notice.textContent).toContain('highest administrator');
    await waitFor(() => expect(screen.queryByTestId('approval-detail')).toBeNull());
    expect(api.listOrderApprovals).toHaveBeenCalledTimes(2);
  });

  it('uses the same bound step-up for a BELOW_FLOOR rejection and reports the rejected outcome', async () => {
    vi.mocked(v1PricingApi.decidePriceApprovalV1).mockResolvedValue({
      order: makeOrder(),
      approval: {
        id: 'appr-1',
        status: 'REJECTED',
        kind: 'BELOW_FLOOR',
        belowFloorSkuIds: ['sku-1'],
        decidedByLabel: 'topadmin',
        decidedAt: stamp,
        decidedPlanVersion: 2,
        decisionNote: 'Below floor; raise the price',
      },
    });
    const detail = await renderAndOpenBelowFloor();
    const note = 'Below floor; raise the price';
    fireEvent.change(within(detail).getByTestId('approval-note'), { target: { value: note } });
    fireEvent.click(within(detail).getByTestId('approval-reject'));
    await completeStepUp();

    await waitFor(() =>
      expect(v1PricingApi.decidePriceApprovalV1).toHaveBeenCalledWith(
        'appr-1',
        expect.objectContaining({
          decision: 'REJECTED',
          note,
          expectedPlanVersion: 2,
          stepUpToken: 'approval-token-1',
        })
      )
    );
    expect(authApi.stepUp).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'FLOOR_EXCEPTION_APPROVE',
        target: 'order:o1',
        params: expect.objectContaining({
          operation: 'BELOW_FLOOR_DECISION',
          approvalId: 'appr-1',
          decision: 'REJECTED',
          note,
          expectedPlanVersion: 2,
        }),
      })
    );
    const notice = await screen.findByText(/BELOW_FLOOR price rejected/);
    expect(notice.textContent).toContain('returned to sales');
  });

  it('keeps ordinary PRICE_CHANGE approval on the legacy no-step-up path', async () => {
    vi.mocked(api.decidePriceApproval).mockResolvedValue({
      order: makeOrder(),
      approval: {
        id: 'appr-2',
        status: 'APPROVED',
        kind: 'PRICE_CHANGE',
        belowFloorSkuIds: [],
        decidedByLabel: 'manager',
        decidedAt: stamp,
        decidedPlanVersion: 2,
        decisionNote: null,
      },
    } as unknown as Awaited<ReturnType<typeof api.decidePriceApproval>>);
    const detail = await renderAndOpenBelowFloor(
      priceChangeDetail(),
      { canApprovePrice: true, canApproveBelowFloor: false },
      'v1-below-floor-price-change',
      'en',
      [
        {
          ...belowFloorRow,
          id: 'appr-2',
          summary: 'Plan v2 · USD 450.00',
          kind: 'PRICE_CHANGE',
          belowFloorSkuIds: [],
        },
      ]
    );

    expect(within(detail).queryByTestId('approval-below-floor-note')).toBeNull();
    expect(within(detail).getByTestId('approval-detail-kind').textContent).toContain(
      'Price change approval'
    );
    expect(within(detail).getByTestId('approval-approve').textContent).toContain('Approve');
    fireEvent.click(within(detail).getByTestId('approval-approve'));

    await waitFor(() => expect(api.decidePriceApproval).toHaveBeenCalledTimes(1));
    expect(api.decidePriceApproval).toHaveBeenCalledWith(
      'appr-2',
      expect.objectContaining({ decision: 'APPROVED', expectedPlanVersion: 2 })
    );
    expect(authApi.stepUp).not.toHaveBeenCalled();
    expect(v1PricingApi.decidePriceApprovalV1).not.toHaveBeenCalled();
  });

  it('gates BELOW_FLOOR decisions by permission and shows SUPERSEDED state without allowing a decision', async () => {
    // Manager with orders.approve_price only: can review BELOW_FLOOR, cannot decide it.
    const detail = await renderAndOpenBelowFloor(
      belowFloorDetail(),
      { canApprovePrice: true, canApproveBelowFloor: false },
      'v1-below-floor-manager'
    );
    expect(within(detail).getByTestId('approval-below-floor-permission-note').textContent).toContain(
      'pricing.exception.approve'
    );
    expect((within(detail).getByTestId('approval-approve') as HTMLButtonElement).disabled).toBe(true);
    expect((within(detail).getByTestId('approval-reject') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(detail).getByTestId('approval-approve'));
    expect(authApi.stepUp).not.toHaveBeenCalled();
    expect(v1PricingApi.decidePriceApprovalV1).not.toHaveBeenCalled();
    cleanup();

    // SUPERSEDED request: explicit invalid-state hint, buttons disabled even for top admin.
    cleanup();
    const detail2 = await renderAndOpenBelowFloor(
      belowFloorDetail({
        request: {
          ...(belowFloorDetail().request as Record<string, unknown>),
          id: 'appr-old',
          status: 'SUPERSEDED',
        },
      }),
      { canApprovePrice: true, canApproveBelowFloor: true },
      'v1-below-floor-superseded',
      'en',
      [{ ...belowFloorRow, id: 'appr-old', status: 'PENDING' }]
    );
    const expired = within(detail2).getByTestId('approval-expired-note');
    expect(expired.textContent).toContain('SUPERSEDED');
    expect(expired.textContent).toContain('cannot be decided');
    expect((within(detail2).getByTestId('approval-approve') as HTMLButtonElement).disabled).toBe(
      true
    );
  });

  it('writes nothing when the BELOW_FLOOR step-up is cancelled and localizes the UI in Chinese', async () => {
    const detail = await renderAndOpenBelowFloor(
      belowFloorDetail(),
      { canApprovePrice: true, canApproveBelowFloor: true },
      'v1-below-floor-zh',
      'zh'
    );
    expect(within(detail).getByTestId('approval-below-floor-note').textContent).toContain('最高管理员');
    expect(within(detail).getByTestId('approval-below-floor-note').textContent).toContain(
      'FLOOR_EXCEPTION_APPROVE'
    );
    expect(within(detail).getByTestId('approval-approve').textContent).toContain('批准低于底价');
    expect(within(detail).getByTestId('approval-plan-line-source-AK-1').textContent).toContain(
      '人工改价'
    );
    expect(within(detail).getByTestId('approval-plan-line-below-floor-AK-1').textContent).toContain(
      '低于底价'
    );

    fireEvent.change(within(detail).getByTestId('approval-note'), {
      target: { value: '同意低于底价' },
    });
    fireEvent.click(within(detail).getByTestId('approval-approve'));
    const dialog = await screen.findByTestId('step-up-dialog');
    fireEvent.click(within(dialog).getByTestId('step-up-cancel'));

    await waitFor(() => expect(screen.queryByTestId('step-up-dialog')).toBeNull());
    expect(v1PricingApi.decidePriceApprovalV1).not.toHaveBeenCalled();
    expect(api.decidePriceApproval).not.toHaveBeenCalled();
    expect(screen.getByTestId('approval-detail')).toBeTruthy();
    expect(screen.queryByTestId('approval-detail-error')).toBeNull();
  });
});
