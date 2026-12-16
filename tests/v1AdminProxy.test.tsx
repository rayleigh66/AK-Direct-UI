// @vitest-environment jsdom
/**
 * P11 privileged admin proxy UI (task-32):
 *  - only admin + `orders.operate_on_behalf` sees the on-behalf controls; the
 *    default admin view stays read-only;
 *  - the real operator / proxied salesperson / reason are always visible, and
 *    a required reason + bound step-up (`ORDER_OPERATE_ON_BEHALF`,
 *    `order:<id>`, params = request body minus stepUpToken) gate every write;
 *  - save plan / confirm / extension / release call the admin proxy endpoints
 *    and never offer buyer plan acceptance or rejection;
 *  - cancelled step-up writes nothing and reports it;
 *  - `lastPrivilegedOperation` and history proxy details are rendered and new
 *    proxy error codes are localized.
 */
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AuthApiError } from '../src/auth/api';
import type { InternalOrderDto, WarehouseDto } from '../src/real/types';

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
import { StepUpProvider } from '../src/real/components/v1Ops';
import * as api from '../src/real/api';
import * as v1PricingApi from '../src/real/api/v1Pricing';
import * as authApi from '../src/auth/api';

const stamp = '2026-12-01T08:00:00.000Z';
const salesUsers = [{ id: 'sales-1', name: 'Sales One', email: 'sales1@example.com' }];
const salesLabel = 'Sales One · sales1@example.com';
const warehouse: WarehouseDto = {
  id: 'wh-1',
  code: 'WH1',
  name: '主仓',
  nameEn: 'Main warehouse',
  active: true,
  createdAt: stamp,
  updatedAt: stamp,
};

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
  baseUnitPriceCents: 4500,
  tierDiscountBps: null,
  tierUnitPriceCents: null,
  promotionId: null,
  promotionUnitPriceCents: null,
  referenceUnitPriceCents: 4500,
  lineReferenceCents: 45000,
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
  referenceUnitPriceCents: 4500,
  unitPriceCents: 4500,
  lineTotalCents: 45000,
  priceChanged: false,
  baseUnitPriceCents: 4500,
  priceSource: 'base_price',
  manualOverride: false,
  tierDiscountBps: null,
  tierUnitPriceCents: null,
  promotionId: null,
  promotionUnitPriceCents: null,
  belowFloor: false,
  floorPriceCents: null,
  floorExceptionId: null,
  breakdown: {},
};

function makePlan(overrides: Record<string, unknown> = {}) {
  return {
    id: 'plan-2',
    version: 2,
    status: 'ACCEPTED',
    planDigest: 'digest-2',
    quantityTotal: 10,
    totalCents: 45000,
    requiresPriceApproval: false,
    priceApprovalStatus: 'NOT_REQUIRED',
    acceptanceReady: true,
    canAccept: false,
    canReject: false,
    lines: [planLine],
    acceptance: { id: 'acc-1', outcome: 'ACCEPTED', decidedAt: stamp, customerUsername: 'buyer1' },
    createdAt: stamp,
    pricingMode: 'v1_engine',
    pricingSnapshotId: 'snap-1',
    belowFloor: false,
    createdByLabel: 'Sales One',
    priceApproval: null,
    ...overrides,
  };
}

function makeOrder(overrides: Record<string, unknown> = {}): InternalOrderDto {
  const plan = makePlan({
    status: 'SUBMITTED',
    acceptanceReady: false,
    acceptance: null,
  });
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
    currentPlan: plan,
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
    pendingPriceApproval: false,
    pendingExtensionRequest: false,
    pendingReleaseRequest: false,
    belowFloor: false,
    pricingSnapshot: null,
    lastPrivilegedOperation: null,
  };
  return { ...base, ...overrides } as unknown as InternalOrderDto;
}

function acceptedOrder(overrides: Record<string, unknown> = {}): InternalOrderDto {
  const plan = makePlan();
  return makeOrder({
    currentPlan: plan,
    acceptance: { id: 'acc-1', outcome: 'ACCEPTED', decidedAt: stamp, customerUsername: 'buyer1' },
    ...overrides,
  });
}

function renderAdmin(userKey: string, canOperateOnBehalf: boolean) {
  return render(
    <InternalLanguageProvider userKey={userKey}>
      <StepUpProvider>
        <OrdersView scope="admin" canOperateOnBehalf={canOperateOnBehalf} />
      </StepUpProvider>
    </InternalLanguageProvider>
  );
}

async function openAdminOrder(order: InternalOrderDto, userKey: string, canOperateOnBehalf = true) {
  vi.mocked(api.listAdminOrders).mockResolvedValue([order]);
  vi.mocked(api.getAdminOrder).mockResolvedValue(order);
  vi.mocked(api.listSalesUsers).mockResolvedValue(salesUsers);
  vi.mocked(api.listSalesWarehouses).mockResolvedValue([warehouse]);
  renderAdmin(userKey, canOperateOnBehalf);
  fireEvent.click(await screen.findByTestId('internal-order-card'));
  return screen.findByTestId('order-detail');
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
  vi.mocked(api.listAdminOrders).mockResolvedValue([]);
  vi.mocked(api.listSalesOrders).mockResolvedValue([]);
  vi.mocked(api.listCustomerOrders).mockResolvedValue([]);
  vi.mocked(api.listSalesUsers).mockResolvedValue(salesUsers);
  vi.mocked(api.listSalesWarehouses).mockResolvedValue([warehouse]);
  vi.mocked(authApi.stepUp).mockResolvedValue({
    stepUpToken: 'proxy-token-1',
    expiresAt: '2026-12-01T08:05:00.000Z',
    action: 'ORDER_OPERATE_ON_BEHALF',
    target: 'order:o1',
  } as Awaited<ReturnType<typeof authApi.stepUp>>);
});

afterEach(() => {
  cleanup();
});

describe('P11 admin on-behalf proxy UI', () => {
  it('shows the proxy identity bundle, last privileged operation and history badge without buyer controls', async () => {
    const lastPrivilegedOperation = {
      eventType: 'PROXY_OPERATION',
      actorId: 'admin-1',
      actorLabel: 'topadmin',
      onBehalfOfUserId: 'sales-1',
      onBehalfOfLabel: salesLabel,
      reason: 'Salesperson offline; owner asked admin to save the plan',
      at: stamp,
    };
    const order = makeOrder({
      lastPrivilegedOperation,
      history: [
        {
          eventType: 'PROXY_OPERATION',
          fromStatus: 'PENDING_CONFIRMATION',
          toStatus: 'PENDING_CONFIRMATION',
          reason: lastPrivilegedOperation.reason,
          createdAt: stamp,
          actorType: 'internal',
          actorLabel: 'topadmin',
          details: {
            proxy: true,
            privileged: true,
            operatorLabel: 'topadmin',
            onBehalfOfLabel: salesLabel,
            reason: lastPrivilegedOperation.reason,
          },
        },
      ],
    });
    const detail = await openAdminOrder(order, 'v1-proxy-identity');

    const banner = within(detail).getByTestId('proxy-mode-banner');
    expect(banner.textContent).toContain('Admin on-behalf operation mode');
    expect(banner.textContent).toContain('Real operator: current administrator');
    expect(banner.textContent).toContain(`On behalf of: ${salesLabel}`);
    expect(banner.textContent).toContain('cannot accept or reject a plan on behalf of the buyer');
    expect(banner.textContent).toContain('step-up re-authentication');

    const last = within(detail).getByTestId('last-proxy-operation');
    expect(last.textContent).toContain('topadmin');
    expect(last.textContent).toContain(salesLabel);
    expect(last.textContent).toContain(lastPrivilegedOperation.reason);

    const badge = within(detail).getByTestId('history-proxy-badge');
    expect(badge.textContent).toContain('Admin on-behalf');
    expect(badge.textContent).toContain('topadmin');
    expect(badge.textContent).toContain('on behalf of');
    expect(badge.textContent).toContain(lastPrivilegedOperation.reason);

    // Admin proxy may save/confirm/request extension, but can never accept or
    // reject a plan for the buyer.
    expect(within(detail).getByTestId('sales-plan-editor')).toBeTruthy();
    expect(within(detail).getByTestId('proxy-plan-reason')).toBeTruthy();
    expect(within(detail).queryByTestId('order-plan-accept')).toBeNull();
    expect(within(detail).queryByTestId('order-plan-reject')).toBeNull();
  });

  it('requires an on-behalf reason and binds step-up to the full body when saving a plan', async () => {
    const savedOrder = makeOrder({
      revision: 4,
      currentPlan: makePlan({ version: 3 }),
    });
    vi.mocked(v1PricingApi.adminProxySavePlan).mockResolvedValue({
      order: savedOrder,
      plan: { version: 3, priceApprovalStatus: 'NOT_REQUIRED' },
      proxy: {
        operatorUserId: 'admin-1',
        operatorLabel: 'topadmin',
        onBehalfOfUserId: 'sales-1',
        onBehalfOfLabel: salesLabel,
        reason: 'Salesperson offline; owner asked admin to save the plan',
        privileged: true,
      },
    });
    const detail = await openAdminOrder(makeOrder(), 'v1-proxy-save-plan');
    const reason = 'Salesperson offline; owner asked admin to save the plan';

    // Without a reason: blocked locally, no step-up, no request.
    fireEvent.click(within(detail).getByTestId('sales-plan-save'));
    let error = await screen.findByTestId('order-drawer-error');
    expect(error.textContent).toContain('Enter the on-behalf operation reason');
    expect(authApi.stepUp).not.toHaveBeenCalled();
    expect(v1PricingApi.adminProxySavePlan).not.toHaveBeenCalled();

    fireEvent.change(within(detail).getByTestId('proxy-plan-reason'), {
      target: { value: reason },
    });
    fireEvent.click(within(detail).getByTestId('sales-plan-save'));

    // The shared StepUpDialog opens; nothing is written before verification.
    expect(v1PricingApi.adminProxySavePlan).not.toHaveBeenCalled();
    await completeStepUp();

    await waitFor(() => expect(v1PricingApi.adminProxySavePlan).toHaveBeenCalledTimes(1));
    const [orderId, body, token] = vi.mocked(v1PricingApi.adminProxySavePlan).mock.calls[0];
    expect(orderId).toBe('o1');
    expect(token).toBe('proxy-token-1');
    expect(body).toMatchObject({
      expectedRevision: 3,
      expectedPlanVersion: 2,
      reason,
      lines: [{ skuId: 'sku-1', quantity: 10, unitPriceCents: 4500 }],
    });
    expect(typeof body.idempotencyKey).toBe('string');

    expect(authApi.stepUp).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'ORDER_OPERATE_ON_BEHALF',
        target: 'order:o1',
        params: {
          expectedRevision: 3,
          expectedPlanVersion: 2,
          lines: [{ skuId: 'sku-1', quantity: 10, unitPriceCents: 4500 }],
          reason,
          idempotencyKey: (body as { idempotencyKey: string }).idempotencyKey,
        },
        password: 'Password123!',
        code: '123456',
      })
    );
    // Params are exactly the body minus stepUpToken (no token leaks into params).
    expect(Object.keys(vi.mocked(authApi.stepUp).mock.calls[0][0].params ?? {})).not.toContain(
      'stepUpToken'
    );

    const notice = await screen.findByTestId('order-drawer-notice');
    expect(notice.textContent).toContain('saved via admin on-behalf operation');
    expect(notice.textContent).toContain('topadmin');
    expect(notice.textContent).toContain(salesLabel);
    expect(notice.textContent).toContain(reason);
    expect(notice.textContent).toContain('audit');
    expect(within(detail).getByTestId('order-plan').textContent).toContain('v3');
    expect(screen.queryByTestId('order-drawer-error')).toBeNull();
  });

  it('confirms an accepted order on behalf with allocations, reason and bound step-up', async () => {
    const confirmedOrder = acceptedOrder({
      status: 'CONFIRMED',
      revision: 4,
      confirmation: {
        confirmedAt: stamp,
        finalTotalCents: 45000,
        finalLines: [planLine],
        confirmedByLabel: 'topadmin',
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
    vi.mocked(v1PricingApi.adminProxyConfirmOrder).mockResolvedValue({
      order: confirmedOrder,
      proxy: {
        operatorUserId: 'admin-1',
        operatorLabel: 'topadmin',
        onBehalfOfUserId: 'sales-1',
        onBehalfOfLabel: salesLabel,
        reason: 'Buyer accepted; salesperson unavailable, admin confirming to secure stock',
        privileged: true,
      },
    });
    const detail = await openAdminOrder(acceptedOrder(), 'v1-proxy-confirm');
    const reason = 'Buyer accepted; salesperson unavailable, admin confirming to secure stock';

    fireEvent.click(within(detail).getByTestId('sales-confirm-submit'));
    const error = await screen.findByTestId('order-drawer-error');
    expect(error.textContent).toContain('Enter the on-behalf operation reason');
    expect(authApi.stepUp).not.toHaveBeenCalled();

    fireEvent.change(within(detail).getByTestId('proxy-confirm-reason'), {
      target: { value: reason },
    });
    fireEvent.click(within(detail).getByTestId('sales-confirm-submit'));
    await completeStepUp();

    await waitFor(() => expect(v1PricingApi.adminProxyConfirmOrder).toHaveBeenCalledTimes(1));
    const [orderId, body, token] = vi.mocked(v1PricingApi.adminProxyConfirmOrder).mock.calls[0];
    expect(orderId).toBe('o1');
    expect(token).toBe('proxy-token-1');
    expect(body).toMatchObject({
      expectedRevision: 3,
      expectedPlanVersion: 2,
      planDigest: 'digest-2',
      acceptanceId: 'acc-1',
      allocations: [{ skuId: 'sku-1', warehouseId: 'wh-1', quantity: 10 }],
      reason,
    });
    expect(authApi.stepUp).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'ORDER_OPERATE_ON_BEHALF',
        target: 'order:o1',
        params: body,
      })
    );
    const notice = await screen.findByTestId('order-drawer-notice');
    expect(notice.textContent).toContain('confirmed and stock reserved via admin on-behalf operation');
    expect(notice.textContent).toContain('topadmin');
    expect(notice.textContent).toContain(salesLabel);
    expect(notice.textContent).toContain(reason);
    expect(within(detail).getByTestId('order-confirmation')).toBeTruthy();
  });

  it('keeps administrators without orders.operate_on_behalf read-only and hides proxy controls', async () => {
    const detail = await openAdminOrder(makeOrder(), 'v1-proxy-readonly', false);
    expect(within(detail).queryByTestId('proxy-mode-banner')).toBeNull();
    expect(within(detail).queryByTestId('sales-plan-editor')).toBeNull();
    expect(within(detail).queryByTestId('sales-plan-save')).toBeNull();
    expect(within(detail).queryByTestId('proxy-plan-reason')).toBeNull();
    expect(within(detail).queryByTestId('sales-confirm')).toBeNull();
    expect(detail.textContent).toContain('Administrator supervision is read-only');
  });

  it('keeps the read-only supervision note for cancelled orders even when the proxy permission is present', async () => {
    const cancelled = makeOrder({
      status: 'CANCELLED',
      currentPlan: null,
      cancelledAt: stamp,
      cancelReason: 'Customer cancelled before confirmation.',
    });
    // No draft actions exist for a cancelled order: no proxy banner, old note stays
    // (keeps existing admin supervision E2E expectations intact).
    const detail = await openAdminOrder(cancelled, 'v1-proxy-cancelled', true);
    expect(within(detail).queryByTestId('proxy-mode-banner')).toBeNull();
    expect(within(detail).queryByTestId('sales-plan-editor')).toBeNull();
    expect(within(detail).queryByTestId('sales-reservation-actions')).toBeNull();
    expect(detail.textContent).toContain('Administrator supervision is read-only');
  });

  it('writes nothing when the proxy step-up is cancelled and surfaces proxy error codes', async () => {
    const detail = await openAdminOrder(makeOrder(), 'v1-proxy-cancel');
    const reason = 'Salesperson offline; owner asked admin to save the plan';
    fireEvent.change(within(detail).getByTestId('proxy-plan-reason'), {
      target: { value: reason },
    });
    fireEvent.click(within(detail).getByTestId('sales-plan-save'));
    const dialog = await screen.findByTestId('step-up-dialog');
    fireEvent.click(within(dialog).getByTestId('step-up-cancel'));

    await waitFor(() => expect(screen.queryByTestId('step-up-dialog')).toBeNull());
    expect(v1PricingApi.adminProxySavePlan).not.toHaveBeenCalled();
    const notice = await screen.findByTestId('order-drawer-notice');
    expect(notice.textContent).toContain('Re-authentication cancelled');
    expect(notice.textContent).toContain('nothing was written');
    expect(screen.queryByTestId('order-drawer-error')).toBeNull();
    expect((within(detail).getByTestId('sales-plan-save') as HTMLButtonElement).disabled).toBe(
      false
    );
    cleanup();

    // A server-side rejection (e.g. reason missing / proxy forbidden) maps to
    // the localized proxy error copy and keeps the drawer open with details.
    vi.mocked(v1PricingApi.adminProxySavePlan).mockRejectedValue(
      new AuthApiError(403, 'admin_proxy_forbidden', 'orders.operate_on_behalf is required.')
    );
    const detail2 = await openAdminOrder(makeOrder(), 'v1-proxy-error');
    fireEvent.change(within(detail2).getByTestId('proxy-plan-reason'), {
      target: { value: reason },
    });
    fireEvent.click(within(detail2).getByTestId('sales-plan-save'));
    await completeStepUp();
    const error = await screen.findByTestId('order-drawer-error');
    expect(error.textContent).toContain('orders.operate_on_behalf');
    expect(error.textContent).not.toContain('SQLSTATE');
  });

  it('requests a reservation extension on behalf with the same body-bound step-up', async () => {
    const reservation = {
      id: 'res-1',
      version: 2,
      status: 'ACTIVE',
      effectiveStatus: 'ACTIVE',
      overdue: true,
      confirmedAt: stamp,
      expiresAt: '2026-12-10T08:00:00.000Z',
      hardDeadlineAt: '2026-12-12T08:00:00.000Z',
      totalExtensionHours: 0,
      releasedAt: null,
      releaseReason: null,
    };
    const confirmed = acceptedOrder({
      status: 'CONFIRMED',
      confirmation: {
        confirmedAt: stamp,
        finalTotalCents: 45000,
        finalLines: [planLine],
        confirmedByLabel: 'sales1',
        reservation,
      },
    });
    vi.mocked(v1PricingApi.adminProxyRequestExtension).mockResolvedValue({
      order: confirmed,
      request: { id: 'ext-1', status: 'PENDING' },
      proxy: {
        operatorUserId: 'admin-1',
        operatorLabel: 'topadmin',
        onBehalfOfUserId: 'sales-1',
        onBehalfOfLabel: salesLabel,
        reason: 'Reservation overdue; salesperson unreachable, admin requesting 24h extension',
        privileged: true,
      },
    });
    const detail = await openAdminOrder(confirmed, 'v1-proxy-extension');
    const reason = 'Reservation overdue; salesperson unreachable, admin requesting 24h extension';

    expect(within(detail).getByTestId('proxy-reservation-note').textContent).toContain(
      'On-behalf reservation operation'
    );
    fireEvent.change(within(detail).getByTestId('extension-hours'), { target: { value: '24' } });
    fireEvent.change(within(detail).getByTestId('extension-reason'), {
      target: { value: reason },
    });
    fireEvent.click(within(detail).getByTestId('extension-submit'));
    await completeStepUp();

    await waitFor(() =>
      expect(v1PricingApi.adminProxyRequestExtension).toHaveBeenCalledTimes(1)
    );
    const [orderId, body, token] = vi.mocked(v1PricingApi.adminProxyRequestExtension).mock.calls[0];
    expect(orderId).toBe('o1');
    expect(token).toBe('proxy-token-1');
    expect(body).toMatchObject({
      expectedRevision: 3,
      expectedReservationVersion: 2,
      additionalHours: 24,
      reason,
    });
    expect(authApi.stepUp).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'ORDER_OPERATE_ON_BEHALF',
        target: 'order:o1',
        params: body,
      })
    );
    const notice = await screen.findByTestId('order-drawer-notice');
    expect(notice.textContent).toContain('Extension request submitted for approval via admin on-behalf');
    expect(notice.textContent).toContain(salesLabel);
  });
});
