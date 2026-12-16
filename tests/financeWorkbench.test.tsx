// @vitest-environment jsdom
/**
 * P18–P23 finance frontend tests (task-18).
 *
 * Covers: permission gating, settlement queue + settle confirmation, fee
 * approval decision, receipt recording with private voucher upload, and the
 * admin step-up flow for refund approval (StepUpProvider + binding).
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
    getOrderLedger: vi.fn(),
    getReconciliation: vi.fn(),
    listFeeApprovals: vi.fn(),
    listReceipts: vi.fn(),
    listBankAccounts: vi.fn(),
    listRefunds: vi.fn(),
    listReversals: vi.fn(),
    listReviews: vi.fn(),
    listAnomalies: vi.fn(),
    listRiskFreezes: vi.fn(),
    listOfflinePurchases: vi.fn(),
    listFinanceExports: vi.fn(),
    downloadFinanceExport: vi.fn(),
    settleOrder: vi.fn(),
    decideFeeApproval: vi.fn(),
    createFeeApproval: vi.fn(),
    recordReceipt: vi.fn(),
    uploadPrivateAttachment: vi.fn(),
    createBankAccount: vi.fn(),
    updateBankAccount: vi.fn(),
    downloadReceiptVoucher: vi.fn(),
    downloadFeeEvidence: vi.fn(),
    downloadRefundVoucher: vi.fn(),
    decideRefund: vi.fn(),
    executeRefund: vi.fn(),
    createRefund: vi.fn(),
    createReversal: vi.fn(),
    decideReversal: vi.fn(),
    executeReversal: vi.fn(),
    createReview: vi.fn(),
    closeReview: vi.fn(),
    createAnomaly: vi.fn(),
    resolveAnomaly: vi.fn(),
    releaseRiskFreeze: vi.fn(),
  };
});

import { FinanceWorkbenchView } from '../src/real/views/v1Finance/FinanceWorkbenchView';
import { FinanceOrderPanel } from '../src/real/views/v1Finance/FinanceOrderPanel';
import { stepUp } from '../src/auth/api';
import * as api from '../src/real/api/v1Finance';
import type { FinanceOrderLedgerDto, ReconciliationRowDto } from '../src/real/typesV1Finance';

const mockedStepUp = vi.mocked(stepUp);

const ADMIN_PERMS = [
  'finance.read',
  'finance.bank_accounts.manage',
  'finance.receipt.write',
  'finance.reconcile',
  'finance.fee.approve',
  'finance.refund.request',
  'finance.refund.approve',
  'finance.refund.execute',
  'finance.reversal.approve',
  'finance.review',
  'finance.export',
  'offline_purchase.request',
  'offline_purchase.approve',
];

const canAdmin = (permission: string) => ADMIN_PERMS.includes(permission);
const canNone = () => false;

function readyRow(overrides: Partial<ReconciliationRowDto> = {}): ReconciliationRowDto {
  return {
    orderId: 'order-1',
    orderNo: 'OD2612000001',
    companyId: 'company-1',
    companyName: 'Acme Trading',
    customerName: 'Acme Trading',
    orderTotalCents: 100000,
    effectiveGoodsCashCents: 99750,
    approvedUnappliedFeeCents: 250,
    coverageCents: 100000,
    outstandingCents: 0,
    pendingOverpaymentCents: 0,
    refundedCents: 0,
    financialState: 'PAID_PENDING_RECONCILE',
    riskState: 'NORMAL',
    ...overrides,
  };
}

function renderWithProviders(ui: React.ReactElement) {
  return render(
    <InternalLanguageProvider userKey="finance-test">
      <StepUpProvider>{ui}</StepUpProvider>
    </InternalLanguageProvider>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api.getOrderLedger).mockResolvedValue({
    orderId: 'order-1',
    orderNo: 'OD2612000001',
    orderTotalCents: 100000,
    financialState: 'PAID_PENDING_RECONCILE',
    riskState: 'NORMAL',
    purchaseEntries: [],
    performanceEntries: [],
    receipts: [],
    settlements: [],
    refunds: [],
    reversals: [],
  } as FinanceOrderLedgerDto);
  vi.mocked(api.getReconciliation).mockResolvedValue({ rows: [readyRow()], totals: { orderCount: 1, orderTotalCents: 100000, effectiveGoodsCashCents: 99750, outstandingCents: 0 } });
  vi.mocked(api.listFeeApprovals).mockResolvedValue([]);
  vi.mocked(api.listReceipts).mockResolvedValue([]);
  vi.mocked(api.listBankAccounts).mockResolvedValue([
    { id: 'bank-1', code: 'HSBC-USD', displayName: 'HSBC USD', bankName: 'HSBC', accountMasked: '•••• 1234', accountLast4: '1234', currency: 'USD', active: true },
  ]);
  vi.mocked(api.listRefunds).mockResolvedValue([]);
  vi.mocked(api.listReversals).mockResolvedValue([]);
  vi.mocked(api.listReviews).mockResolvedValue([]);
  vi.mocked(api.listAnomalies).mockResolvedValue([]);
  vi.mocked(api.listRiskFreezes).mockResolvedValue([]);
  vi.mocked(api.listOfflinePurchases).mockResolvedValue([]);
  vi.mocked(api.listFinanceExports).mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
});

describe('FinanceWorkbenchView · permissions & navigation', () => {
  it('shows an access notice when the user holds no finance permission', () => {
    renderWithProviders(<FinanceWorkbenchView can={canNone} />);
    expect(screen.getByTestId('finance-workbench-denied')).toBeTruthy();
    expect(screen.getByTestId('finance-access-denied')).toBeTruthy();
    expect(api.getReconciliation).not.toHaveBeenCalled();
  });

  it('filters sub-tabs by permission (refund requester only sees refunds + offline)', async () => {
    const canRequestOnly = (permission: string) => ['finance.refund.request', 'offline_purchase.request'].includes(permission);
    renderWithProviders(<FinanceWorkbenchView can={canRequestOnly} />);
    expect(screen.getByTestId('finance-subtab-refunds')).toBeTruthy();
    expect(screen.getByTestId('finance-subtab-offline')).toBeTruthy();
    expect(screen.queryByTestId('finance-subtab-reconcile')).toBeNull();
    expect(screen.queryByTestId('finance-subtab-receipts')).toBeNull();
    expect(screen.queryByTestId('finance-subtab-ledger')).toBeNull();
    expect(screen.queryByTestId('finance-subtab-exports')).toBeNull();
    expect(screen.queryByTestId('finance-reconcile-panel')).toBeNull();
  });

  it('read-only finance users see read tabs and masked bank accounts only', async () => {
    const canReadOnly = (permission: string) => ['finance.read', 'finance.bank_accounts.manage'].includes(permission);
    renderWithProviders(<FinanceWorkbenchView can={canReadOnly} />);
    await waitFor(() => expect(api.getReconciliation).toHaveBeenCalled());
    expect(screen.getByTestId('finance-subtab-reconcile')).toBeTruthy();
    expect(screen.getByTestId('finance-subtab-receipts')).toBeTruthy();
    expect(screen.getByTestId('finance-subtab-ledger')).toBeTruthy();
    expect(screen.getByTestId('finance-subtab-exports')).toBeTruthy();
    fireEvent.click(screen.getByTestId('finance-subtab-receipts'));
    await waitFor(() => expect(api.listReceipts).toHaveBeenCalled());
    expect(screen.getByTestId('finance-receipts-panel')).toBeTruthy();
    // masked bank account, never a full number
    expect(await screen.findByText('•••• 1234')).toBeTruthy();
    // no record button without finance.receipt.write
    expect(screen.queryByTestId('finance-receipt-record-open')).toBeNull();
  });
});

describe('FinanceWorkbenchView · settlement & fees', () => {
  it('renders the reconciliation row and settles an eligible order with an idempotency key', async () => {
    vi.mocked(api.settleOrder).mockResolvedValue({
      id: 'settlement-1',
      orderId: 'order-1',
      orderNo: 'OD2612000001',
      settlementSeq: 1,
      orderTotalCents: 100000,
      goodsCashCents: 99750,
      approvedFeeCents: 250,
      totalCoveredCents: 100000,
      overpaymentPendingCents: 0,
      status: 'ACTIVE',
      settledAt: '2026-12-15T10:00:00.000Z',
    });

    renderWithProviders(<FinanceWorkbenchView can={canAdmin} />);
    const row = await screen.findByTestId('finance-reconcile-row-order-1');
    expect(within(row).getByText('OD2612000001')).toBeTruthy();
    expect(within(row).getByText('$1,000.00')).toBeTruthy();
    expect(within(row).getByText('$997.50')).toBeTruthy();
    // ready row exposes the settle action
    fireEvent.click(screen.getByTestId('finance-settle-open-order-1'));
    expect(await screen.findByTestId('finance-settle-dialog')).toBeTruthy();
    fireEvent.click(screen.getByTestId('finance-settle-confirm'));
    await waitFor(() => expect(api.settleOrder).toHaveBeenCalledTimes(1));
    const [orderId, input, scope] = vi.mocked(api.settleOrder).mock.calls[0];
    expect(orderId).toBe('order-1');
    expect(input.idempotencyKey).toMatch(/^settle-/);
    expect(scope).toBe('admin');
    expect(await screen.findByTestId('finance-reconcile-notice')).toBeTruthy();
    await waitFor(() => expect(api.getReconciliation).toHaveBeenCalledTimes(2));
  });

  it('disables settlement and lists blockers when the order is not fully covered', async () => {
    vi.mocked(api.getReconciliation).mockResolvedValue({
      rows: [readyRow({ effectiveGoodsCashCents: 60000, approvedUnappliedFeeCents: 0, coverageCents: 60000, outstandingCents: 40000, financialState: 'PARTIALLY_PAID' })],
    });
    renderWithProviders(<FinanceWorkbenchView can={canAdmin} />);
    await screen.findByTestId('finance-reconcile-row-order-1');
    expect(screen.queryByTestId('finance-settle-open-order-1')).toBeNull();
  });

  it('approves a pending fee request and refreshes the queue', async () => {
    vi.mocked(api.listFeeApprovals).mockResolvedValue([
      {
        id: 'fee-1',
        orderId: 'order-1',
        orderNo: 'OD2612000001',
        amountCents: 250,
        reason: 'Bank wire fee difference',
        status: 'PENDING',
        requestedByLabel: 'Sales A',
        requestedAt: '2026-12-14T08:00:00.000Z',
      },
    ]);
    vi.mocked(api.decideFeeApproval).mockResolvedValue({
      id: 'fee-1',
      orderId: 'order-1',
      amountCents: 250,
      reason: 'Bank wire fee difference',
      status: 'APPROVED',
      requestedAt: '2026-12-14T08:00:00.000Z',
    });

    renderWithProviders(<FinanceWorkbenchView can={canAdmin} />);
    fireEvent.click(await screen.findByTestId('finance-fee-approve-fee-1'));
    expect(await screen.findByTestId('finance-fee-decision-dialog')).toBeTruthy();
    fireEvent.click(screen.getByTestId('finance-fee-decision-dialog-confirm'));
    await waitFor(() => expect(api.decideFeeApproval).toHaveBeenCalledTimes(1));
    const [id, decision, note, key] = vi.mocked(api.decideFeeApproval).mock.calls[0];
    expect(id).toBe('fee-1');
    expect(decision).toBe('APPROVE');
    expect(note).toBeUndefined();
    expect(key).toMatch(/^fee-decision-/);
  });
});

describe('FinanceWorkbenchView · receipts', () => {
  const canReceipts = (permission: string) => ['finance.read', 'finance.receipt.write', 'finance.bank_accounts.manage'].includes(permission);

  it('records a receipt with auto-allocation and an uploaded private voucher', async () => {
    vi.mocked(api.getReconciliation).mockResolvedValue({
      rows: [readyRow({ effectiveGoodsCashCents: 0, approvedUnappliedFeeCents: 0, coverageCents: 0, outstandingCents: 100000, financialState: 'UNPAID' })],
    });
    vi.mocked(api.uploadPrivateAttachment).mockResolvedValue({
      storageKey: 'private/receipts/abc.pdf',
      mimeType: 'application/pdf',
      byteSize: 2048,
      sha256: 'a'.repeat(64),
    });
    vi.mocked(api.recordReceipt).mockResolvedValue({
      id: 'receipt-1',
      orderId: 'order-1',
      orderNo: 'OD2612000001',
      bankAccountId: 'bank-1',
      bankReference: 'TX-9988',
      payerName: 'Acme Trading',
      amountCents: 102000,
      currency: 'USD',
      receivedAt: '2026-12-15T09:00:00.000Z',
      status: 'ACTIVE',
      allocation: { goodsAmountCents: 100000, overpaymentCents: 2000 },
    });

    renderWithProviders(<FinanceWorkbenchView can={canReceipts} />);
    fireEvent.click(await screen.findByTestId('finance-subtab-receipts'));
    fireEvent.click(await screen.findByTestId('finance-receipt-record-open'));
    expect(await screen.findByTestId('finance-receipt-record-dialog')).toBeTruthy();

    fireEvent.change(screen.getByTestId('receipt-order-select'), { target: { value: 'order-1' } });
    fireEvent.change(screen.getByTestId('finance-receipt-bank-account'), { target: { value: 'bank-1' } });
    fireEvent.change(screen.getByTestId('finance-receipt-bank-ref'), { target: { value: 'TX-9988' } });
    fireEvent.change(screen.getByTestId('finance-receipt-payer'), { target: { value: 'Acme Trading' } });
    fireEvent.change(screen.getByTestId('finance-receipt-amount'), { target: { value: '1020.00' } });

    // auto-allocation preview: goods 1000.00 + overpay 20.00
    expect(screen.getByTestId('finance-receipt-auto-preview').textContent).toContain('$1,000.00');
    expect(screen.getByTestId('finance-receipt-auto-preview').textContent).toContain('$20.00');

    const file = new File(['%PDF-1.4 test'], 'receipt.pdf', { type: 'application/pdf' });
    fireEvent.change(screen.getByTestId('finance-receipt-voucher-input'), { target: { files: [file] } });
    await waitFor(() => expect(api.uploadPrivateAttachment).toHaveBeenCalledTimes(1));
    expect(await screen.findByTestId('finance-receipt-voucher-clear')).toBeTruthy();

    fireEvent.click(screen.getByTestId('finance-receipt-record-submit'));
    await waitFor(() => expect(api.recordReceipt).toHaveBeenCalledTimes(1));
    const [input] = vi.mocked(api.recordReceipt).mock.calls[0];
    expect(input.orderId).toBe('order-1');
    expect(input.bankAccountId).toBe('bank-1');
    expect(input.amountCents).toBe(102000);
    expect(input.allocation).toBeUndefined(); // auto-allocation left to the server
    expect(input.voucher.storageKey).toBe('private/receipts/abc.pdf');
    expect(input.idempotencyKey).toMatch(/^receipt-/);
    expect(await screen.findByTestId('finance-receipts-notice')).toBeTruthy();
  });

  it('rejects a manual allocation whose goods + overpayment does not equal the receipt amount', async () => {
    renderWithProviders(<FinanceWorkbenchView can={canReceipts} />);
    fireEvent.click(await screen.findByTestId('finance-subtab-receipts'));
    fireEvent.click(await screen.findByTestId('finance-receipt-record-open'));
    await screen.findByTestId('finance-receipt-record-dialog');
    fireEvent.change(screen.getByTestId('receipt-order-select'), { target: { value: 'order-1' } });
    fireEvent.change(screen.getByTestId('finance-receipt-bank-account'), { target: { value: 'bank-1' } });
    fireEvent.change(screen.getByTestId('finance-receipt-bank-ref'), { target: { value: 'TX-1' } });
    fireEvent.change(screen.getByTestId('finance-receipt-payer'), { target: { value: 'Acme' } });
    fireEvent.change(screen.getByTestId('finance-receipt-amount'), { target: { value: '1000.00' } });
    fireEvent.click(screen.getByTestId('finance-receipt-manual-toggle'));
    fireEvent.change(screen.getByTestId('finance-receipt-goods'), { target: { value: '900.00' } });
    fireEvent.change(screen.getByTestId('finance-receipt-overpay'), { target: { value: '50.00' } });
    fireEvent.click(screen.getByTestId('finance-receipt-record-submit'));
    expect(await screen.findByTestId('finance-receipt-record-error')).toBeTruthy();
    expect(api.recordReceipt).not.toHaveBeenCalled();
  });
});

describe('FinanceWorkbenchView · refund approval with step-up', () => {
  it('requires re-authentication and passes the bound step-up token to the refund decision', async () => {
    const canRefund = (permission: string) => ['finance.read', 'finance.refund.approve', 'finance.refund.execute'].includes(permission);
    vi.mocked(api.listRefunds).mockResolvedValue([
      {
        id: 'refund-1',
        orderId: 'order-1',
        orderNo: 'OD2612000001',
        refundKind: 'OVERPAYMENT',
        amountCents: 2000,
        reason: 'Overpayment refund',
        status: 'PENDING',
        requestedByLabel: 'Sales A',
        requestedAt: '2026-12-14T08:00:00.000Z',
      },
    ]);
    mockedStepUp.mockResolvedValue({
      stepUpToken: 'step-up-token-1',
      expiresAt: '2026-12-15T10:10:00.000Z',
      action: 'REFUND_APPROVE',
      target: 'refund:refund-1',
      actionDigest: 'digest',
    });
    vi.mocked(api.decideRefund).mockResolvedValue({
      id: 'refund-1',
      orderId: 'order-1',
      refundKind: 'OVERPAYMENT',
      amountCents: 2000,
      reason: 'Overpayment refund',
      status: 'APPROVED',
      requestedAt: '2026-12-14T08:00:00.000Z',
    });

    renderWithProviders(<FinanceWorkbenchView can={canRefund} initialTab="refunds" />);
    fireEvent.click(await screen.findByTestId('finance-refund-approve-refund-1'));
    expect(await screen.findByTestId('finance-refund-decision-dialog')).toBeTruthy();
    fireEvent.click(screen.getByTestId('finance-refund-decision-dialog-confirm'));

    // StepUpProvider dialog opens because the form dialog unmounts during step-up.
    const password = await screen.findByTestId('step-up-password');
    fireEvent.change(password, { target: { value: 'CurrentPass!2345' } });
    fireEvent.change(screen.getByTestId('step-up-code'), { target: { value: '123456' } });
    fireEvent.click(screen.getByTestId('step-up-submit'));

    await waitFor(() => expect(mockedStepUp).toHaveBeenCalledTimes(1));
    expect(mockedStepUp.mock.calls[0][0]).toMatchObject({
      password: 'CurrentPass!2345',
      action: 'REFUND_APPROVE',
      target: 'refund:refund-1',
      params: { decision: 'approve' },
      code: '123456',
    });
    await waitFor(() => expect(api.decideRefund).toHaveBeenCalledTimes(1));
    const [id, decision, note, key, token] = vi.mocked(api.decideRefund).mock.calls[0];
    expect(id).toBe('refund-1');
    expect(decision).toBe('APPROVE');
    expect(note).toBeUndefined();
    expect(key).toMatch(/^refund-decision-/);
    expect(token).toBe('step-up-token-1');
    expect(await screen.findByTestId('finance-refunds-notice')).toBeTruthy();
  });

  it('keeps the refund form open with an error when the step-up credential is wrong', async () => {
    const canRefund = (permission: string) => ['finance.read', 'finance.refund.approve'].includes(permission);
    vi.mocked(api.listRefunds).mockResolvedValue([
      {
        id: 'refund-2',
        orderId: 'order-1',
        orderNo: 'OD2612000001',
        refundKind: 'GOODS',
        amountCents: 5000,
        reason: 'Damaged goods',
        status: 'PENDING',
        requestedAt: '2026-12-14T08:00:00.000Z',
      },
    ]);
    const { AuthApiError } = await import('../src/auth/api');
    mockedStepUp.mockRejectedValue(new AuthApiError(401, 'invalid_credentials', 'The password is incorrect.'));

    renderWithProviders(<FinanceWorkbenchView can={canRefund} initialTab="refunds" />);
    fireEvent.click(await screen.findByTestId('finance-refund-approve-refund-2'));
    fireEvent.click(await screen.findByTestId('finance-refund-decision-dialog-confirm'));
    await screen.findByTestId('step-up-password');
    fireEvent.change(screen.getByTestId('step-up-password'), { target: { value: 'wrong-password' } });
    fireEvent.change(screen.getByTestId('step-up-code'), { target: { value: '000000' } });
    fireEvent.click(screen.getByTestId('step-up-submit'));
    // Step-up dialog stays open with a retryable error; no decision call was made.
    expect(await screen.findByTestId('step-up-error')).toBeTruthy();
    expect(api.decideRefund).not.toHaveBeenCalled();
  });
});

describe('FinanceOrderPanel · order-drawer panel', () => {
  it('renders the finance summary, receipts, fees and the risk gate for an order', async () => {
    vi.mocked(api.getOrderLedger).mockResolvedValue({
      orderId: 'order-1',
      orderNo: 'OD2612000001',
      orderTotalCents: 100000,
      financialState: 'PAID_PENDING_RECONCILE',
      riskState: 'NORMAL',
      orderStatus: 'CONFIRMED',
      receipts: [
        {
          id: 'receipt-1',
          orderId: 'order-1',
          bankAccountId: 'bank-1',
          bankReference: 'TX-1001',
          payerName: 'Acme Trading',
          amountCents: 99750,
          currency: 'USD',
          receivedAt: '2026-12-14T08:00:00.000Z',
          status: 'ACTIVE',
          allocation: { goodsAmountCents: 99750, overpaymentCents: 0 },
        },
      ],
      settlements: [],
      refunds: [],
      reversals: [],
      purchaseEntries: [],
      performanceEntries: [],
    } as FinanceOrderLedgerDto);
    vi.mocked(api.getReconciliation).mockResolvedValue({ rows: [readyRow()] });
    vi.mocked(api.listFeeApprovals).mockResolvedValue([
      {
        id: 'fee-1',
        orderId: 'order-1',
        orderNo: 'OD2612000001',
        amountCents: 250,
        reason: 'Bank fee',
        status: 'APPROVED',
        requestedByLabel: 'Sales A',
        requestedAt: '2026-12-14T08:00:00.000Z',
      },
    ]);

    renderWithProviders(<FinanceOrderPanel orderId="order-1" scope="admin" can={canAdmin} />);
    expect(await screen.findByTestId('finance-order-panel')).toBeTruthy();
    expect(screen.getByTestId('finance-order-summary')).toBeTruthy();
    expect(screen.getByTestId('finance-sum-outstanding').textContent).toContain('$0.00');
    expect(screen.getByTestId('finance-sum-gate').textContent).toContain('Blocked');
    expect(await screen.findByTestId('finance-order-receipt-receipt-1')).toBeTruthy();
    expect(screen.getByText('TX-1001')).toBeTruthy();
    expect(screen.getByTestId('finance-order-fee-fee-1')).toBeTruthy();
    expect(screen.getByText('Bank fee')).toBeTruthy();
    // Eligible for settlement (coverage == receivable, no active settlement)
    expect(screen.getByTestId('finance-order-settle-open')).toBeTruthy();
  });

  it('shows the overpayment warning and blocks dispatch for an overpaid pending-refund order', async () => {
    vi.mocked(api.getOrderLedger).mockResolvedValue({
      orderId: 'order-1',
      orderNo: 'OD2612000001',
      orderTotalCents: 100000,
      financialState: 'OVERPAID_PENDING_REFUND',
      riskState: 'NORMAL',
      receipts: [],
      settlements: [{ id: 's1', orderId: 'order-1', settlementSeq: 1, orderTotalCents: 100000, goodsCashCents: 100000, approvedFeeCents: 0, totalCoveredCents: 100000, overpaymentPendingCents: 2000, status: 'ACTIVE', settledAt: '2026-12-15T08:00:00.000Z' }],
      refunds: [],
      reversals: [],
      purchaseEntries: [],
      performanceEntries: [],
    } as FinanceOrderLedgerDto);
    vi.mocked(api.getReconciliation).mockResolvedValue({
      rows: [readyRow({ financialState: 'OVERPAID_PENDING_REFUND', effectiveGoodsCashCents: 100000, approvedUnappliedFeeCents: 0, coverageCents: 100000, pendingOverpaymentCents: 2000, activeSettlementId: 's1' })],
    });

    renderWithProviders(<FinanceOrderPanel orderId="order-1" scope="admin" can={canAdmin} />);
    expect(await screen.findByTestId('finance-order-overpay-alert')).toBeTruthy();
    expect(screen.getByTestId('finance-order-overpay-alert').textContent).toContain('$20.00');
    expect(screen.getByTestId('finance-sum-gate').textContent).toContain('Blocked');
    expect(screen.queryByTestId('finance-order-settle-open')).toBeNull();
  });
});

describe('FinanceOrderPanel · fee approver without finance.read', () => {
  it('shows a limited fee-approval panel and never calls the read-scoped ledger endpoint', async () => {
    const canFeeOnly = (permission: string) => ['finance.fee.approve'].includes(permission);
    vi.mocked(api.listFeeApprovals).mockResolvedValue([
      {
        id: 'fee-9',
        orderId: 'order-1',
        orderNo: 'OD2612000001',
        amountCents: 250,
        reason: 'Bank fee',
        status: 'PENDING',
        requestedByLabel: 'Sales A',
        requestedAt: '2026-12-14T08:00:00.000Z',
      },
    ]);
    vi.mocked(api.decideFeeApproval).mockResolvedValue({
      id: 'fee-9',
      orderId: 'order-1',
      amountCents: 250,
      reason: 'Bank fee',
      status: 'APPROVED',
      requestedAt: '2026-12-14T08:00:00.000Z',
    });

    renderWithProviders(<FinanceOrderPanel orderId="order-1" scope="admin" can={canFeeOnly} />);
    expect(await screen.findByTestId('finance-order-panel-limited')).toBeTruthy();
    expect(screen.getByTestId('finance-order-limited-note')).toBeTruthy();
    expect(api.getOrderLedger).not.toHaveBeenCalled();
    expect(api.getReconciliation).not.toHaveBeenCalled();
    expect(api.listRefunds).not.toHaveBeenCalled();
    expect(api.listFeeApprovals).toHaveBeenCalledWith({ orderId: 'order-1' });

    fireEvent.click(await screen.findByTestId('finance-order-fee-approve-fee-9'));
    await screen.findByTestId('finance-fee-decision-dialog');
    fireEvent.click(screen.getByTestId('finance-fee-decision-dialog-confirm'));
    await waitFor(() => expect(api.decideFeeApproval).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.decideFeeApproval).mock.calls[0][0]).toBe('fee-9');
  });
});

describe('Refund requesters without finance.read (default sales/manager refund.request)', () => {
  it('lets an order-drawer refund requester submit a refund without calling read-only finance endpoints', async () => {
    const canRequestOnly = (permission: string) => ['finance.refund.request'].includes(permission);
    vi.mocked(api.createRefund).mockResolvedValue({
      id: 'refund-new',
      orderId: 'order-1',
      orderNo: 'OD2612000001',
      refundKind: 'OVERPAYMENT',
      amountCents: 2000,
      reason: 'Overpayment refund',
      status: 'PENDING',
      requestedAt: '2026-12-15T10:00:00.000Z',
    });
    renderWithProviders(<FinanceOrderPanel orderId="order-1" scope="sales" can={canRequestOnly} />);
    expect(await screen.findByTestId('finance-order-panel-limited')).toBeTruthy();
    expect(api.getOrderLedger).not.toHaveBeenCalled();
    expect(api.getReconciliation).not.toHaveBeenCalled();
    expect(api.listFeeApprovals).not.toHaveBeenCalled();
    expect(api.listRefunds).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('finance-order-request-refund'));
    await screen.findByTestId('finance-refund-request-dialog');
    // No order picker: the order is fixed to the drawer order.
    expect(screen.queryByTestId('refund-order-select')).toBeNull();
    fireEvent.change(screen.getByTestId('finance-refund-kind'), { target: { value: 'OVERPAYMENT' } });
    fireEvent.change(screen.getByTestId('finance-refund-amount'), { target: { value: '20.00' } });
    fireEvent.change(screen.getByTestId('finance-refund-reason'), { target: { value: 'Overpayment refund' } });
    fireEvent.click(screen.getByTestId('finance-refund-request-submit'));

    await waitFor(() => expect(api.createRefund).toHaveBeenCalledTimes(1));
    const [input, scope] = vi.mocked(api.createRefund).mock.calls[0];
    expect(input).toMatchObject({ orderId: 'order-1', refundKind: 'OVERPAYMENT', amountCents: 2000, reason: 'Overpayment refund' });
    expect(input.idempotencyKey).toMatch(/^refund-/);
    expect(scope).toBe('sales');
    expect(await screen.findByTestId('finance-order-notice')).toBeTruthy();
  });

  it('shows a limited refunds tab for a requester-only user instead of an error wall', async () => {
    const canRequestOnly = (permission: string) => ['finance.refund.request'].includes(permission);
    renderWithProviders(<FinanceWorkbenchView can={canRequestOnly} initialTab="refunds" />);
    expect(await screen.findByTestId('finance-refunds-list-limited')).toBeTruthy();
    expect(api.listRefunds).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('finance-refund-request-open'));
    expect(await screen.findByTestId('finance-refund-request-no-orders')).toBeTruthy();
  });
});

/* ========================================================================== */
/* P23 export runtime fix (deterministic fileName, expiry/scope errors)       */
/* ========================================================================== */

describe('P23 finance exports · deterministic file name, expiry and error handling', () => {
  const baseExport = (overrides: Record<string, unknown> = {}) => ({
    id: 'exp-1',
    reportType: 'FINANCE_RECONCILIATION',
    format: 'CSV',
    scope: 'ALL',
    status: 'completed',
    rowCount: 5,
    byteSize: 2048,
    fileName: 'finance-finance-reconciliation-exp-1.csv',
    createdAt: '2026-12-16T06:00:00.000Z',
    completedAt: '2026-12-16T06:00:05.000Z',
    expiresAt: '2099-12-17T06:00:00.000Z',
    downloadPath: '/api/admin/finance/exports/exp-1/download',
    ...overrides,
  });

  it('shows the backend-derived file name, hides downloads for expired exports and downloads with the server path', async () => {
    vi.mocked(api.listFinanceExports).mockResolvedValue([
      baseExport(),
      baseExport({ id: 'exp-2', status: 'expired', fileName: 'finance-finance-reconciliation-exp-2.csv', expiresAt: '2020-01-01T00:00:00.000Z' }),
      baseExport({ id: 'exp-3', status: 'completed', fileName: 'finance-finance-detail-exp-3.xlsx', reportType: 'FINANCE_DETAIL', format: 'XLSX', expiresAt: '2020-01-01T00:00:00.000Z', downloadPath: '/api/admin/finance/exports/exp-3/download' }),
    ] as never);
    vi.mocked(api.downloadFinanceExport).mockResolvedValue(undefined);
    renderWithProviders(<FinanceWorkbenchView can={canAdmin} initialTab="exports" />);
    expect(await screen.findByTestId('finance-exports-table')).toBeTruthy();
    expect(screen.getByTestId('finance-export-file-exp-1').textContent).toBe('finance-finance-reconciliation-exp-1.csv');
    // Status-expired row and time-expired row both lose the download action.
    expect(screen.getByTestId('finance-export-expired-exp-2')).toBeTruthy();
    expect(screen.queryByTestId('finance-export-download-exp-2')).toBeNull();
    expect(screen.getByTestId('finance-export-expired-exp-3')).toBeTruthy();
    expect(screen.queryByTestId('finance-export-download-exp-3')).toBeNull();
    expect(screen.getByTestId('finance-export-file-name-note').textContent).toContain('deterministic');
    fireEvent.click(screen.getByTestId('finance-export-download-exp-1'));
    await waitFor(() => expect(api.downloadFinanceExport).toHaveBeenCalledWith('exp-1', '/api/admin/finance/exports/exp-1/download'));
  });

  it('maps 410 export_expired to a clear message and reloads the export list', async () => {
    const { AuthApiError } = await import('../src/auth/api');
    vi.mocked(api.listFinanceExports).mockResolvedValue([baseExport()] as never);
    vi.mocked(api.downloadFinanceExport).mockRejectedValue(new AuthApiError(410, 'export_expired', 'This export has expired; create a new export.'));
    renderWithProviders(<FinanceWorkbenchView can={canAdmin} initialTab="exports" />);
    fireEvent.click(await screen.findByTestId('finance-export-download-exp-1'));
    expect(await screen.findByText(/This export has expired\. Create a new export\./)).toBeTruthy();
    await waitFor(() => expect(vi.mocked(api.listFinanceExports).mock.calls.length).toBeGreaterThanOrEqual(2));
  });

  it('maps 403 export_scope_changed without exposing storage paths', async () => {
    const { AuthApiError } = await import('../src/auth/api');
    vi.mocked(api.listFinanceExports).mockResolvedValue([baseExport()] as never);
    vi.mocked(api.downloadFinanceExport).mockRejectedValue(new AuthApiError(403, 'export_scope_changed', 'Your export scope changed; create a new export.'));
    renderWithProviders(<FinanceWorkbenchView can={canAdmin} initialTab="exports" />);
    fireEvent.click(await screen.findByTestId('finance-export-download-exp-1'));
    expect(await screen.findByText(/data scope changed/i)).toBeTruthy();
    expect(document.body.textContent ?? '').not.toContain('private/');
  });
});

/* ========================================================================== */
/* P24/P29 dispatch anomalies in finance review                                */
/* ========================================================================== */

describe('P24/P29 finance anomaly source and resolve guidance', () => {
  const dispatchAnomaly = {
    id: 'anom-9',
    orderId: 'order-1',
    orderNo: 'OD2612000001',
    title: 'Dispatch anomaly (SHORT_SHIPMENT)',
    description: 'Dispatch anomaly on order OD2612000001',
    severity: 'HIGH',
    status: 'OPEN',
    sourceType: 'FROZEN_DISPATCH',
    detectedAt: '2026-12-15T10:00:00.000Z',
  };

  it('shows the source label (not the raw enum) in the order panel and warns that resolving does not execute the correction', async () => {
    vi.mocked(api.listAnomalies).mockResolvedValue([dispatchAnomaly] as never);
    renderWithProviders(<FinanceOrderPanel orderId="order-1" scope="admin" can={canAdmin} />);
    const card = await screen.findByTestId('finance-order-anomaly-anom-9');
    expect(card.textContent).toContain('Dispatch anomaly (fulfilment)');
    expect(card.textContent).not.toContain('FROZEN_DISPATCH');
    fireEvent.click(screen.getByTestId('finance-order-anomaly-resolve-anom-9'));
    const note = await screen.findByTestId('finance-anomaly-resolve-dispatch-note');
    expect(note.textContent).toContain('auto-resolved');
    expect(note.textContent).toContain('does NOT execute the corrective stock movement');
  });

  it('adds a source column in the reviews queue and the FROZEN_DISPATCH resolve note', async () => {
    vi.mocked(api.listAnomalies).mockResolvedValue([dispatchAnomaly] as never);
    renderWithProviders(<FinanceWorkbenchView can={canAdmin} initialTab="reviews" />);
    expect(await screen.findByTestId('finance-anomalies-table')).toBeTruthy();
    expect(await screen.findByText('Dispatch anomaly (fulfilment)')).toBeTruthy();
    fireEvent.click(await screen.findByTestId('finance-anomaly-resolve-anom-9'));
    expect(await screen.findByTestId('finance-anomaly-resolve-dispatch-note')).toBeTruthy();
  });
});
