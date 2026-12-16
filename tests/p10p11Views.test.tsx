// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('../src/real/api/v1Ops', async () => {
  const actual = await vi.importActual<typeof import('../src/real/api/v1Ops')>('../src/real/api/v1Ops');
  return {
    ...actual,
    listAdminEmployees: vi.fn(),
    createAdminEmployee: vi.fn(),
    updateAdminEmployee: vi.fn(),
    setAdminEmployeeStatus: vi.fn(),
    resetAdminEmployeePassword: vi.fn(),
    resetAdminEmployeeMfa: vi.fn(),
    getRbacCatalog: vi.fn(),
    changeUserRole: vi.fn(),
    changeUserPermission: vi.fn(),
    listAdminCustomerRequests: vi.fn(),
    listSalesCustomerRequests: vi.fn(),
    decideCustomerAccountRequest: vi.fn(),
    submitCustomerRequest: vi.fn(),
    listCompanyOptionsForAdmin: vi.fn(),
    listCompanyOptionsForSales: vi.fn(),
    assignCompanySalesperson: vi.fn(),
    listSalesAssignmentHistory: vi.fn(),
    setCustomerCompanyStatus: vi.fn(),
    listSalespersonOptions: vi.fn(),
    listOrdersForDeletion: vi.fn(),
    createOrderDeleteRequest: vi.fn(),
    listSalesOrderDeleteRequests: vi.fn(),
    listAdminOrderDeleteRequests: vi.fn(),
    decideOrderDeleteRequest: vi.fn(),
    adminDirectOrderDelete: vi.fn(),
    getAdminUserSecurity: vi.fn(),
  };
});

vi.mock('../src/real/api', async () => {
  const actual = await vi.importActual<typeof import('../src/real/api')>('../src/real/api');
  return {
    ...actual,
    getPendingOrderImpact: vi.fn(),
    grantBuyerAuthorization: vi.fn(),
    listBuyerAuthorizations: vi.fn(),
    listConfirmerAccountCompanies: vi.fn(),
    revokeBuyerAuthorization: vi.fn(),
  };
});

vi.mock('../src/auth/api', async () => {
  const actual = await vi.importActual<typeof import('../src/auth/api')>('../src/auth/api');
  return { ...actual, stepUp: vi.fn() };
});

import { TeamView } from '../src/real/views/v1Ops/TeamView';
import { CustomerRequestsView } from '../src/real/views/v1Ops/CustomerRequestsView';
import { OrderDeletionView } from '../src/real/views/v1Ops/OrderDeletionView';
import { StepUpProvider } from '../src/real/components/v1Ops/StepUpProvider';
import { InternalLanguageProvider } from '../src/real/internalLanguage';
import * as opsApi from '../src/real/api/v1Ops';
import * as realApi from '../src/real/api';
import * as authApi from '../src/auth/api';
import { AuthApiError } from '../src/auth/api';
import type { AdminEmployeeDto } from '../src/real/typesV1Ops';

function expectText(element: Element | null, matcher: string | RegExp) {
  expect(element).toBeTruthy();
  const value = element?.textContent ?? '';
  if (typeof matcher === 'string') expect(value).toContain(matcher);
  else expect(value).toMatch(matcher);
}

const adminUser = {
  id: 'admin-1',
  type: 'internal' as const,
  username: 'admin@aoking.example',
  displayName: 'Admin',
  roles: ['admin'],
  permissions: ['accounts.manage_sales', 'rbac.manage', 'security.manage', 'orders.delete.request', 'orders.delete.approve', 'orders.read_all', 'notifications.read'],
  mustChangePassword: false,
};
const managerUser = {
  ...adminUser,
  id: 'manager-1',
  roles: ['business_admin'],
  permissions: ['accounts.manage_sales', 'customers.approve', 'customers.request', 'customers.assign', 'customers.suspend', 'customers.read_all', 'orders.delete.request', 'orders.delete.approve', 'orders.read_all', 'orders.manage_confirmers', 'notifications.read'],
};
const salesUser = {
  ...adminUser,
  id: 'sales-1',
  roles: ['sales'],
  permissions: ['customers.request', 'customers.profile.write', 'orders.delete.request', 'sales.read_assigned'],
};

const employees: AdminEmployeeDto[] = [
  { id: 'emp-1', name: 'Ada Admin', email: 'ada@aoking.example', roles: ['admin'], status: 'active', mfaEnrolled: true, mustChangePassword: false },
  { id: 'emp-2', name: 'Sam Sales', email: 'sam@aoking.example', roles: ['sales'], status: 'active', mfaEnrolled: true, mustChangePassword: false, directPermissions: ['inventory.read'], permissions: ['sales.write', 'inventory.read'] },
];

function renderWithProviders(node: React.ReactNode) {
  return render(
    <InternalLanguageProvider userKey="test">
      <StepUpProvider>{node}</StepUpProvider>
    </InternalLanguageProvider>
  );
}

function mockStepUp(action: string, target: string) {
  vi.mocked(authApi.stepUp).mockResolvedValue({
    stepUpToken: 'step-token',
    expiresAt: new Date(Date.now() + 300_000).toISOString(),
    action,
    target,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  vi.mocked(opsApi.listAdminEmployees).mockResolvedValue(employees);
  vi.mocked(opsApi.getRbacCatalog).mockResolvedValue({
    roles: [
      { id: 'admin', name: 'Highest administrator', permissions: ['rbac.manage'] },
      { id: 'business_admin', name: 'Business manager', permissions: ['accounts.manage_sales'] },
      { id: 'sales', name: 'Sales', permissions: ['sales.write'] },
      { id: 'auditor', name: 'Auditor', permissions: ['audit.read'] },
    ],
    permissions: [
      { id: 'audit.read', description: 'Read audit logs' },
      { id: 'inventory.read', description: 'Read inventory' },
    ],
  });
  vi.mocked(opsApi.listSalespersonOptions).mockResolvedValue([
    { id: 'sales-1', name: 'Sam Sales', email: 'sam@aoking.example' },
    { id: 'sales-2', name: 'Nina Sales', email: 'nina@aoking.example' },
  ]);
  vi.mocked(opsApi.listAdminCustomerRequests).mockResolvedValue([]);
  vi.mocked(opsApi.listSalesCustomerRequests).mockResolvedValue([]);
  vi.mocked(opsApi.listAdminOrderDeleteRequests).mockResolvedValue([]);
  vi.mocked(opsApi.listSalesOrderDeleteRequests).mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
});

/* -------------------------------------------------------------------------- */
/* TeamView (P10 employees & RBAC)                                            */
/* -------------------------------------------------------------------------- */

describe('TeamView', () => {
  it('restricts a business manager to sales accounts and hides RBAC/MFA-reset controls', async () => {
    renderWithProviders(<TeamView user={managerUser} />);
    expect(await screen.findByTestId('team-view')).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId('team-manage-emp-2')).toBeTruthy());
    expectText(screen.getByTestId('team-manager-scope'), /only manage sales accounts/i);
    // The admin account is outside a manager's management scope.
    expect((screen.getByTestId('team-manage-emp-1') as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByTestId('team-manage-emp-2'));
    expect(await screen.findByTestId('team-manage-body')).toBeTruthy();
    expect(screen.getByTestId('team-rbac-readonly')).toBeTruthy();
    expect(screen.queryByTestId('team-action-reset-mfa')).toBeNull();
  });

  it('lets an admin create a sales account with step-up and shows the one-time password once', async () => {
    mockStepUp('EMPLOYEE_MANAGE', 'employee:new');
    vi.mocked(opsApi.createAdminEmployee).mockResolvedValue({
      user: { id: 'emp-3', name: 'New Sales', email: 'new@aoking.example', roles: ['sales'], status: 'active', mfaEnrolled: false, mustChangePassword: true },
      temporaryPassword: 'Temp-Pass-998877',
    });
    renderWithProviders(<TeamView user={adminUser} />);
    fireEvent.click(await screen.findByTestId('team-create'));
    fireEvent.change(screen.getByTestId('team-create-name'), { target: { value: 'New Sales' } });
    fireEvent.change(screen.getByTestId('team-create-email'), { target: { value: 'New@Aoking.Example' } });
    fireEvent.click(screen.getByTestId('team-create-submit'));

    expect(await screen.findByTestId('step-up-dialog')).toBeTruthy();
    fireEvent.change(screen.getByTestId('step-up-password'), { target: { value: 'AdminPass123!' } });
    fireEvent.change(screen.getByTestId('step-up-code'), { target: { value: '123456' } });
    fireEvent.click(screen.getByTestId('step-up-submit'));

    await waitFor(() =>
      expect(authApi.stepUp).toHaveBeenCalledWith({
        password: 'AdminPass123!',
        action: 'EMPLOYEE_MANAGE',
        target: 'employee:new',
        params: { email: 'new@aoking.example', role: 'sales' },
        code: '123456',
      })
    );
    await waitFor(() => expect(opsApi.createAdminEmployee).toHaveBeenCalledWith({ name: 'New Sales', email: 'new@aoking.example', role: 'sales' }, 'step-token'));
    expectText(await screen.findByTestId('credential-password'), 'Temp-Pass-998877');
    expect((screen.getByTestId('credential-close') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId('credential-saved'));
    fireEvent.click(screen.getByTestId('credential-close'));
    await waitFor(() => expect(screen.queryByTestId('credential-dialog')).toBeNull());
  });

  it('suspends an employee via confirm + reason prefilled into step-up; role grant uses RBAC_MANAGE params', async () => {
    mockStepUp('EMPLOYEE_MANAGE', 'internal_user:emp-2');
    vi.mocked(opsApi.setAdminEmployeeStatus).mockResolvedValue({
      user: { ...employees[1], status: 'suspended' },
    });
    renderWithProviders(<TeamView user={adminUser} />);
    fireEvent.click(await screen.findByTestId('team-manage-emp-2'));
    await screen.findByTestId('team-manage-body');

    fireEvent.click(screen.getByTestId('team-action-suspend'));
    expect(await screen.findByTestId('team-confirm-dialog')).toBeTruthy();
    fireEvent.change(screen.getByTestId('team-confirm-reason'), { target: { value: 'Left the company' } });
    fireEvent.click(screen.getByTestId('team-confirm-dialog-confirm'));

    expect(await screen.findByTestId('step-up-dialog')).toBeTruthy();
    // Reason was already collected, so it is prefilled in the step-up dialog.
    expect((screen.getByTestId('step-up-reason') as HTMLTextAreaElement).value).toBe('Left the company');
    fireEvent.change(screen.getByTestId('step-up-password'), { target: { value: 'AdminPass123!' } });
    fireEvent.change(screen.getByTestId('step-up-code'), { target: { value: '654321' } });
    fireEvent.click(screen.getByTestId('step-up-submit'));

    await waitFor(() =>
      expect(authApi.stepUp).toHaveBeenCalledWith({
        password: 'AdminPass123!',
        action: 'EMPLOYEE_MANAGE',
        target: 'internal_user:emp-2',
        params: { operation: 'SUSPEND' },
        code: '654321',
      })
    );
    await waitFor(() =>
      expect(opsApi.setAdminEmployeeStatus).toHaveBeenCalledWith('emp-2', { status: 'suspended', reason: 'Left the company' }, 'step-token')
    );

    // Role grant (RBAC_MANAGE) — the diff binds changeType + targetId.
    mockStepUp('RBAC_MANAGE', 'internal_user:emp-2');
    vi.mocked(opsApi.changeUserRole).mockResolvedValue({
      user: { ...employees[1], roles: ['sales', 'auditor'] },
      changed: true,
    });
    fireEvent.click(await screen.findByTestId('team-role-toggle-auditor'));
    expect(await screen.findByTestId('step-up-dialog')).toBeTruthy();
    fireEvent.change(screen.getByTestId('step-up-password'), { target: { value: 'AdminPass123!' } });
    fireEvent.change(screen.getByTestId('step-up-code'), { target: { value: '111222' } });
    fireEvent.change(screen.getByTestId('step-up-reason'), { target: { value: 'Audit support' } });
    fireEvent.click(screen.getByTestId('step-up-submit'));

    await waitFor(() =>
      expect(authApi.stepUp).toHaveBeenLastCalledWith({
        password: 'AdminPass123!',
        action: 'RBAC_MANAGE',
        target: 'internal_user:emp-2',
        params: { changeType: 'ROLE_GRANT', targetId: 'auditor' },
        code: '111222',
      })
    );
    await waitFor(() =>
      expect(opsApi.changeUserRole).toHaveBeenCalledWith('emp-2', { roleId: 'auditor', action: 'grant', reason: 'Audit support' }, 'step-token')
    );
  });
});

/* -------------------------------------------------------------------------- */
/* CustomerRequestsView (P10/P11 customer governance)                         */
/* -------------------------------------------------------------------------- */

const pendingRequest = {
  id: 'req-1',
  companyId: 'company-1',
  accountLetter: 'B',
  contactName: 'Li Wei',
  contactEmail: 'li@acme.example',
  note: 'Second buyer account',
  status: 'PENDING' as const,
  requestedByLabel: 'Sam Sales',
  requestedAt: '2026-12-15T08:00:00.000Z',
};

const companyOptions = [
  { id: 'company-1', customerCode: 'C000001', shortName: 'Acme Trading', status: 'active', assignedSalesUserId: 'sales-1' },
  { id: 'company-2', customerCode: 'C000002', shortName: 'Beta Imports', status: 'suspended', assignedSalesUserId: 'sales-2' },
];

describe('CustomerRequestsView', () => {
  it('approves an account-opening request with step-up, then delivers the temporary password once', async () => {
    mockStepUp('CUSTOMER_APPROVE', 'customer_account_request:req-1');
    vi.mocked(opsApi.listAdminCustomerRequests).mockResolvedValue([pendingRequest]);
    vi.mocked(opsApi.listCompanyOptionsForAdmin).mockResolvedValue(companyOptions);
    vi.mocked(opsApi.decideCustomerAccountRequest).mockResolvedValue({
      request: { ...pendingRequest, status: 'APPROVED', decidedByLabel: 'Manager', decidedAt: '2026-12-15T09:00:00.000Z' },
      account: { id: 'cu-1', username: 'C000001B', accountLetter: 'B' },
      temporaryPassword: 'Customer-Temp-778899',
    });

    renderWithProviders(<CustomerRequestsView user={managerUser} />);
    await waitFor(() => expect(screen.getByTestId('customer-request-approve-req-1')).toBeTruthy());
    expectText(screen.getByTestId('customer-requests-table'), /Acme Trading/);
    fireEvent.click(screen.getByTestId('customer-request-approve-req-1'));
    expect(await screen.findByTestId('step-up-dialog')).toBeTruthy();
    fireEvent.change(screen.getByTestId('step-up-password'), { target: { value: 'ManagerPass123!' } });
    fireEvent.change(screen.getByTestId('step-up-code'), { target: { value: '123456' } });
    fireEvent.click(screen.getByTestId('step-up-submit'));

    await waitFor(() =>
      expect(opsApi.decideCustomerAccountRequest).toHaveBeenCalledWith('req-1', { decision: 'approve' }, 'step-token')
    );
    expectText(await screen.findByTestId('credential-password'), 'Customer-Temp-778899');
    expectText(screen.getByTestId('credential-username'), 'C000001B');
    fireEvent.click(screen.getByTestId('credential-saved'));
    fireEvent.click(screen.getByTestId('credential-close'));
  });

  it('requires a rejection reason and does not require step-up for a rejection', async () => {
    vi.mocked(opsApi.listAdminCustomerRequests).mockResolvedValue([pendingRequest]);
    vi.mocked(opsApi.listCompanyOptionsForAdmin).mockResolvedValue(companyOptions);
    vi.mocked(opsApi.decideCustomerAccountRequest).mockResolvedValue({
      request: { ...pendingRequest, status: 'REJECTED', decisionNote: 'Contact email missing' },
    });
    renderWithProviders(<CustomerRequestsView user={managerUser} />);
    fireEvent.click(await screen.findByTestId('customer-request-reject-req-1'));
    expect(await screen.findByTestId('customer-request-reject-dialog')).toBeTruthy();
    // Confirm is disabled until a reason is typed.
    expect((screen.getByTestId('customer-request-reject-dialog-confirm') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByTestId('customer-request-reject-note'), { target: { value: 'Contact email missing' } });
    fireEvent.click(screen.getByTestId('customer-request-reject-dialog-confirm'));
    await waitFor(() =>
      expect(opsApi.decideCustomerAccountRequest).toHaveBeenCalledWith('req-1', { decision: 'reject', note: 'Contact email missing' })
    );
    expect(authApi.stepUp).not.toHaveBeenCalled();
    expectText(await screen.findByTestId('customer-requests-notice'), /rejected/i);
  });

  it('lets sales submit and resubmit an account request (no self-registration)', async () => {
    vi.mocked(opsApi.listSalesCustomerRequests).mockResolvedValue([]);
    vi.mocked(opsApi.listCompanyOptionsForSales).mockResolvedValue([companyOptions[0]]);
    vi.mocked(opsApi.submitCustomerRequest).mockResolvedValue({ ...pendingRequest, id: 'req-2', accountLetter: 'C' });

    renderWithProviders(<CustomerRequestsView user={salesUser} />);
    fireEvent.click(await screen.findByTestId('customer-request-new'));
    expect(await screen.findByTestId('customer-request-submit-modal')).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId('customer-request-company').querySelectorAll('option').length).toBeGreaterThan(1));
    fireEvent.change(screen.getByTestId('customer-request-company'), { target: { value: 'company-1' } });
    fireEvent.change(screen.getByTestId('customer-request-letter'), { target: { value: 'c' } });
    fireEvent.change(screen.getByTestId('customer-request-contact'), { target: { value: 'Chen' } });
    fireEvent.change(screen.getByTestId('customer-request-email'), { target: { value: 'chen@acme.example' } });
    fireEvent.change(screen.getByTestId('customer-request-note'), { target: { value: 'New buyer' } });
    fireEvent.click(screen.getByTestId('customer-request-submit'));

    await waitFor(() =>
      expect(opsApi.submitCustomerRequest).toHaveBeenCalledWith({
        companyId: 'company-1',
        accountLetter: 'C',
        contactName: 'Chen',
        contactEmail: 'chen@acme.example',
        note: 'New buyer',
      })
    );
    expectText(await screen.findByTestId('customer-requests-notice'), /submitted for approval/i);
  });

  it('transfers ownership and suspends a company with the pending-order impact confirmation', async () => {
    vi.mocked(opsApi.listCompanyOptionsForAdmin).mockResolvedValue(companyOptions);
    vi.mocked(opsApi.listSalesAssignmentHistory).mockResolvedValue([
      { id: 'h-1', previousSalesUserId: null, newSalesUserId: 'sales-1', changedByLabel: 'Admin', reason: 'Initial assignment', createdAt: '2026-12-10T08:00:00.000Z' },
    ]);
    vi.mocked(opsApi.assignCompanySalesperson).mockResolvedValue({ ...companyOptions[0], assignedSalesUserId: 'sales-2' });
    vi.mocked(realApi.getPendingOrderImpact).mockResolvedValue({
      kind: 'company_suspend',
      targetId: 'company-1',
      affectedOrders: [
        { id: 'order-1', orderNo: 'OD2612150001', companyCode: 'C000001', companyName: 'Acme Trading', referenceTotalCents: 100000 },
      ],
      impactToken: 'impact-token-1',
    } as never);
    vi.mocked(opsApi.setCustomerCompanyStatus).mockResolvedValue({ ...companyOptions[0], status: 'suspended' });

    renderWithProviders(<CustomerRequestsView user={managerUser} />);
    fireEvent.click(await screen.findByTestId('customer-requests-tab-governance'));
    await waitFor(() => expect(screen.getByTestId('company-transfer-company-1')).toBeTruthy());

    // Transfer: new owner + history + impact explanation.
    fireEvent.click(screen.getByTestId('company-transfer-company-1'));
    expect(await screen.findByTestId('company-transfer-modal')).toBeTruthy();
    await waitFor(() => expectText(screen.getByTestId('transfer-history'), /Sam Sales/));
    expectText(screen.getByTestId('transfer-impact'), /former owner loses access/i);
    fireEvent.change(screen.getByTestId('company-transfer-sales'), { target: { value: 'sales-2' } });
    fireEvent.change(screen.getByTestId('company-transfer-reason'), { target: { value: 'Reorganisation' } });
    fireEvent.click(screen.getByTestId('company-transfer-submit'));
    await waitFor(() =>
      expect(opsApi.assignCompanySalesperson).toHaveBeenCalledWith('company-1', { salesUserId: 'sales-2', reason: 'Reorganisation' })
    );

    // Suspend: pending orders require explicit confirmation + impact token.
    fireEvent.click(await screen.findByTestId('company-suspend-company-1'));
    expect(await screen.findByTestId('company-status-confirm')).toBeTruthy();
    expect(await screen.findByTestId('status-impact-orders')).toBeTruthy();
    expectText(screen.getByTestId('status-impact-orders'), /OD2612150001/);
    fireEvent.change(screen.getByTestId('company-status-reason'), { target: { value: 'Risk review' } });
    fireEvent.click(screen.getByTestId('company-status-confirm-confirm'));
    await waitFor(() =>
      expect(opsApi.setCustomerCompanyStatus).toHaveBeenCalledWith('company-1', {
        status: 'suspended',
        reason: 'Risk review',
        confirmAffectedOrders: true,
        impactToken: 'impact-token-1',
      })
    );
  });

  it('manages independent buyer-confirmation authorisations (grant/revoke, no step-up)', async () => {
    vi.mocked(realApi.listConfirmerAccountCompanies).mockResolvedValue([
      {
        companyId: 'company-1',
        customerCode: 'C000001',
        shortName: 'Acme Trading',
        accounts: [
          { customerUserId: 'cu-1', username: 'C000001A', accountLetter: 'A', status: 'active', activeAuthorizationId: 'auth-1' },
          { customerUserId: 'cu-2', username: 'C000001B', accountLetter: 'B', status: 'active', activeAuthorizationId: null },
        ],
      },
    ]);
    vi.mocked(realApi.listBuyerAuthorizations).mockResolvedValue([
      { id: 'auth-1', companyId: 'company-1', customerUserId: 'cu-1', username: 'C000001A', accountLetter: 'A', status: 'active', version: 1, authorizedByLabel: 'Admin', authorizedAt: '2026-12-14T08:00:00.000Z', revokedByLabel: null, revokedAt: null, revokeReason: null },
    ]);
    vi.mocked(realApi.grantBuyerAuthorization).mockResolvedValue({
      id: 'auth-2', companyId: 'company-1', customerUserId: 'cu-2', username: 'C000001B', accountLetter: 'B', status: 'active', version: 1, authorizedByLabel: 'Admin', authorizedAt: '2026-12-15T09:00:00.000Z', revokedByLabel: null, revokedAt: null, revokeReason: null,
    });
    vi.mocked(realApi.revokeBuyerAuthorization).mockResolvedValue({
      authorization: { id: 'auth-1', companyId: 'company-1', customerUserId: 'cu-1', username: 'C000001A', accountLetter: 'A', status: 'revoked', version: 2, authorizedByLabel: 'Admin', authorizedAt: '2026-12-14T08:00:00.000Z', revokedByLabel: 'Manager', revokedAt: '2026-12-15T09:01:00.000Z', revokeReason: 'No longer a buyer' },
      invalidatedAcceptances: 1,
    });

    renderWithProviders(<CustomerRequestsView user={managerUser} />);
    fireEvent.click(await screen.findByTestId('customer-requests-tab-confirmers'));
    expect(await screen.findByTestId('confirmers-explainer')).toBeTruthy();
    // Wait for both accounts and authorisations to load before asserting the
    // independent per-account controls (two sequential requests can resolve in
    // either order under load).
    await waitFor(() => expect(screen.getByTestId('confirmer-row-cu-2')).toBeTruthy());
    await waitFor(() => expect(screen.getByTestId('confirmer-revoke-cu-1')).toBeTruthy());
    expect(screen.getByTestId('confirmer-grant-cu-2')).toBeTruthy();

    fireEvent.click(screen.getByTestId('confirmer-grant-cu-2'));
    await waitFor(() => expect(realApi.grantBuyerAuthorization).toHaveBeenCalled());
    expect(vi.mocked(realApi.grantBuyerAuthorization).mock.calls[0][0]).toBe('company-1');
    expect(vi.mocked(realApi.grantBuyerAuthorization).mock.calls[0][1]).toBe('cu-2');
    expect(typeof vi.mocked(realApi.grantBuyerAuthorization).mock.calls[0][2]).toBe('string');

    fireEvent.click(screen.getByTestId('confirmer-revoke-cu-1'));
    expect(await screen.findByTestId('confirmer-revoke-dialog')).toBeTruthy();
    fireEvent.change(screen.getByTestId('confirmer-revoke-reason'), { target: { value: 'No longer a buyer' } });
    fireEvent.click(screen.getByTestId('confirmer-revoke-dialog-confirm'));
    await waitFor(() =>
      expect(realApi.revokeBuyerAuthorization).toHaveBeenCalledWith('auth-1', 'No longer a buyer', expect.any(String))
    );
    expect(authApi.stepUp).not.toHaveBeenCalled();
  });
});

/* -------------------------------------------------------------------------- */
/* OrderDeletionView (P11 logical delete / archive)                           */
/* -------------------------------------------------------------------------- */

const deleteOrders = [
  { id: 'order-1', orderNo: 'OD2612150001', status: 'CANCELLED', company: { id: 'company-1', customerCode: 'C000001', shortName: 'Acme Trading' } },
  { id: 'order-2', orderNo: 'OD2612150002', status: 'SHIPPED', company: { id: 'company-1', customerCode: 'C000001', shortName: 'Acme Trading' } },
];

const pendingDeleteRequest = {
  id: 'dr-1',
  orderId: 'order-1',
  orderNo: 'OD2612150001',
  requestKind: 'DELETE' as const,
  reason: 'Duplicate test order',
  orderStatusSnapshot: 'CANCELLED',
  status: 'PENDING' as const,
  requestedByUserId: 'sales-1',
  requestedByLabel: 'Sam Sales',
  requestedAt: '2026-12-15T08:30:00.000Z',
  privilegedDirect: false,
};

describe('OrderDeletionView', () => {
  it('approves a pending request with step-up + reason and executes the approval once', async () => {
    mockStepUp('ORDER_DELETE', 'order_delete_request:dr-1');
    vi.mocked(opsApi.listAdminOrderDeleteRequests).mockResolvedValue([pendingDeleteRequest]);
    vi.mocked(opsApi.decideOrderDeleteRequest).mockResolvedValue({
      request: { ...pendingDeleteRequest, status: 'EXECUTED', decidedByLabel: 'Manager', decidedAt: '2026-12-15T09:00:00.000Z', executedByLabel: 'Manager', executedAt: '2026-12-15T09:00:00.000Z' },
    });
    renderWithProviders(<OrderDeletionView user={managerUser} />);
    await waitFor(() => expect(screen.getByTestId('delete-request-approve-dr-1')).toBeTruthy());
    expectText(screen.getByTestId('delete-queue-table'), /OD2612150001/);
    fireEvent.click(screen.getByTestId('delete-request-approve-dr-1'));
    expect(await screen.findByTestId('step-up-dialog')).toBeTruthy();
    fireEvent.change(screen.getByTestId('step-up-password'), { target: { value: 'ManagerPass123!' } });
    fireEvent.change(screen.getByTestId('step-up-code'), { target: { value: '123456' } });
    fireEvent.change(screen.getByTestId('step-up-reason'), { target: { value: 'Approved after checking evidence' } });
    fireEvent.click(screen.getByTestId('step-up-submit'));

    await waitFor(() =>
      expect(authApi.stepUp).toHaveBeenCalledWith({
        password: 'ManagerPass123!',
        action: 'ORDER_DELETE',
        target: 'order_delete_request:dr-1',
        params: { decision: 'approve' },
        code: '123456',
      })
    );
    await waitFor(() =>
      expect(opsApi.decideOrderDeleteRequest).toHaveBeenCalledWith('dr-1', { decision: 'approve', note: 'Approved after checking evidence' }, 'step-token')
    );
    expectText(await screen.findByTestId('order-deletion-notice'), /logically deleted|approved/i);
  });

  it('rejects a request only with a reason and leaves the order unchanged', async () => {
    vi.mocked(opsApi.listAdminOrderDeleteRequests).mockResolvedValue([pendingDeleteRequest]);
    vi.mocked(opsApi.decideOrderDeleteRequest).mockResolvedValue({
      request: { ...pendingDeleteRequest, status: 'REJECTED', decisionNote: 'Order still has active funds' },
    });
    renderWithProviders(<OrderDeletionView user={managerUser} />);
    fireEvent.click(await screen.findByTestId('delete-request-reject-dr-1'));
    expect(await screen.findByTestId('delete-reject-dialog')).toBeTruthy();
    expect((screen.getByTestId('delete-reject-dialog-confirm') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByTestId('delete-reject-note'), { target: { value: 'Order still has active funds' } });
    fireEvent.click(screen.getByTestId('delete-reject-dialog-confirm'));
    await waitFor(() =>
      expect(opsApi.decideOrderDeleteRequest).toHaveBeenCalledWith('dr-1', { decision: 'reject', note: 'Order still has active funds' })
    );
    expect(authApi.stepUp).not.toHaveBeenCalled();
  });

  it('lets sales submit a request and shows blockers when the order is not eligible', async () => {
    vi.mocked(opsApi.listOrdersForDeletion).mockResolvedValue(deleteOrders);
    vi.mocked(opsApi.createOrderDeleteRequest).mockRejectedValue(
      new AuthApiError(409, 'order_not_deletable', 'Order not deletable.', { blockers: ['dispatch_exists: order has dispatch facts'] })
    );
    renderWithProviders(<OrderDeletionView user={salesUser} />);
    await waitFor(() => expect(screen.getByTestId('delete-request-form')).toBeTruthy());
    fireEvent.change(screen.getByTestId('delete-request-order'), { target: { value: 'order-2' } });
    fireEvent.change(screen.getByTestId('delete-request-kind'), { target: { value: 'DELETE' } });
    fireEvent.change(screen.getByTestId('delete-request-reason'), { target: { value: 'Customer asked to remove' } });
    fireEvent.click(screen.getByTestId('delete-request-submit'));

    expect(await screen.findByTestId('delete-blockers')).toBeTruthy();
    expectText(screen.getByTestId('delete-blockers'), /dispatch_exists/);
    expectText(screen.getByTestId('delete-request-error'), /does not meet/i);
    expect(opsApi.createOrderDeleteRequest).toHaveBeenCalledWith('order-2', { kind: 'DELETE', reason: 'Customer asked to remove' });
  });

  it('supports the admin direct action (step-up) and the archived/read-only list', async () => {
    mockStepUp('ORDER_DELETE', 'order:order-1');
    vi.mocked(opsApi.listOrdersForDeletion).mockResolvedValue(deleteOrders);
    vi.mocked(opsApi.adminDirectOrderDelete).mockResolvedValue({
      request: { ...pendingDeleteRequest, id: 'dr-direct', status: 'EXECUTED', privilegedDirect: true, decidedByLabel: 'Admin', decidedAt: '2026-12-15T09:00:00.000Z', executedByLabel: 'Admin', executedAt: '2026-12-15T09:00:00.000Z' },
      order: { id: 'order-1' },
    });
    renderWithProviders(<OrderDeletionView user={adminUser} />);
    fireEvent.click(await screen.findByTestId('order-deletion-tab-direct'));
    await waitFor(() => expect(screen.getByTestId('delete-direct-form')).toBeTruthy());
    await waitFor(() => expect(screen.getByTestId('direct-order').querySelectorAll('option').length).toBeGreaterThan(1));
    fireEvent.change(screen.getByTestId('direct-order'), { target: { value: 'order-1' } });
    fireEvent.change(screen.getByTestId('direct-kind'), { target: { value: 'DELETE' } });
    fireEvent.change(screen.getByTestId('direct-reason'), { target: { value: 'Duplicate test order' } });
    fireEvent.click(screen.getByTestId('delete-direct-submit'));
    expect(await screen.findByTestId('step-up-dialog')).toBeTruthy();
    // Reason typed in the form is prefilled into the step-up dialog.
    expect((screen.getByTestId('step-up-reason') as HTMLTextAreaElement).value).toBe('Duplicate test order');
    fireEvent.change(screen.getByTestId('step-up-password'), { target: { value: 'AdminPass123!' } });
    fireEvent.change(screen.getByTestId('step-up-code'), { target: { value: '123456' } });
    fireEvent.click(screen.getByTestId('step-up-submit'));

    await waitFor(() =>
      expect(authApi.stepUp).toHaveBeenCalledWith({
        password: 'AdminPass123!',
        action: 'ORDER_DELETE',
        target: 'order:order-1',
        params: { kind: 'DELETE' },
        code: '123456',
      })
    );
    await waitFor(() =>
      expect(opsApi.adminDirectOrderDelete).toHaveBeenCalledWith('order-1', { kind: 'DELETE', reason: 'Duplicate test order' }, 'step-token')
    );
    expectText(await screen.findByTestId('order-deletion-notice'), /logically deleted directly/i);

    // Archived list (read-only evidence): deleted orders are shown separately.
    vi.mocked(opsApi.listOrdersForDeletion).mockResolvedValue([
      { ...deleteOrders[0], softDeletedAt: '2026-12-15T09:00:00.000Z', softDeleteReason: 'Duplicate test order' },
      { ...deleteOrders[1], archivedAt: '2026-12-15T09:05:00.000Z', archiveReason: 'Historical archive' },
    ]);
    fireEvent.click(screen.getByTestId('order-deletion-tab-archived'));
    await waitFor(() => expect(screen.getByTestId('archived-row-order-1')).toBeTruthy());
    expectText(screen.getByTestId('archived-table'), /OD2612150002/);
    expectText(screen.getByTestId('archived-table'), /Duplicate test order/);
  });
});
