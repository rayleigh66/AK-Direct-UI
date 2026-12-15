// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('../src/real/api/v1Ops', async () => {
  const actual = await vi.importActual<typeof import('../src/real/api/v1Ops')>('../src/real/api/v1Ops');
  return {
    ...actual,
    listAdminEmployees: vi.fn(),
    getRbacCatalog: vi.fn(),
    listAuditLogRows: vi.fn(),
    getAdminUserSecurity: vi.fn(),
    resetAdminEmployeeMfa: vi.fn(),
    revokeAdminUserSessions: vi.fn(),
  };
});

vi.mock('../src/auth/api', async () => {
  const actual = await vi.importActual<typeof import('../src/auth/api')>('../src/auth/api');
  return {
    ...actual,
    getSessionState: vi.fn(),
    listMySessions: vi.fn(),
    stepUp: vi.fn(),
  };
});

import { SecurityCenterView } from '../src/real/views/v1Ops/SecurityCenterView';
import { StepUpProvider } from '../src/real/components/v1Ops/StepUpProvider';
import { InternalLanguageProvider } from '../src/real/internalLanguage';
import * as opsApi from '../src/real/api/v1Ops';
import * as authApi from '../src/auth/api';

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
  permissions: ['accounts.manage_sales', 'security.manage', 'rbac.manage', 'audit.read', 'notifications.read'],
  mustChangePassword: false,
};

const employees = [
  {
    id: 'emp-1',
    name: 'Ada Admin',
    email: 'ada@aoking.example',
    roles: ['admin'],
    status: 'active' as const,
    mfaEnrolled: true,
    mustChangePassword: false,
    lastLoginAt: '2026-12-15T09:00:00.000Z',
  },
  {
    id: 'emp-2',
    name: 'Sam Sales',
    email: 'sam@aoking.example',
    roles: ['sales'],
    status: 'active' as const,
    mfaEnrolled: false,
    mustChangePassword: true,
  },
];

function renderView() {
  return render(
    <InternalLanguageProvider userKey="admin@aoking.example">
      <StepUpProvider>
        <SecurityCenterView user={adminUser} />
      </StepUpProvider>
    </InternalLanguageProvider>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  vi.mocked(authApi.getSessionState).mockResolvedValue({
    user: adminUser,
    mfa: { required: true, enrolled: true, verified: true, state: 'verified' },
  });
  vi.mocked(authApi.listMySessions).mockResolvedValue([
    {
      id: 'sess-current-1',
      current: true,
      createdAt: '2026-12-15T08:00:00.000Z',
      lastSeenAt: '2026-12-15T09:30:00.000Z',
      absoluteExpiresAt: '2026-12-15T20:00:00.000Z',
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/120.0',
    },
  ]);
  vi.mocked(opsApi.listAdminEmployees).mockResolvedValue(employees);
  vi.mocked(opsApi.getRbacCatalog).mockResolvedValue({
    roles: [
      { id: 'admin', name: 'Highest administrator', permissions: ['rbac.manage', 'security.manage'] },
      { id: 'sales', name: 'Sales', permissions: ['sales.write'] },
    ],
    permissions: [
      { id: 'rbac.manage', description: 'Grant/revoke roles and permissions' },
      { id: 'sales.write', description: 'Sales order writes' },
    ],
  });
  vi.mocked(opsApi.listAuditLogRows).mockResolvedValue([
    {
      id: 'audit-1',
      actorLabel: 'Admin',
      actorRole: 'admin',
      action: 'auth.mfa.enroll',
      targetType: 'internal_user',
      targetId: 'emp-1',
      details: { note: 'enrolled' },
      createdAt: '2026-12-15T09:10:00.000Z',
      privileged: false,
    },
  ]);
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
});

describe('SecurityCenterView (P09/P35)', () => {
  it('shows my security (2FA status + current session) and organisation 2FA coverage', async () => {
    renderView();
    expect(screen.getByTestId('security-center')).toBeTruthy();
    // My security panel loads MFA state and active sessions.
    await waitFor(() => expectText(screen.getByTestId('two-factor-status'), /2FA enabled/i));
    expect(screen.getByTestId('sessions-card')).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId('session-row-current')).toBeTruthy());
    expectText(screen.getByTestId('session-current-badge'), /This device/i);

    // Organisation security: coverage counts and employee table.
    fireEvent.click(screen.getByTestId('security-tab-org'));
    await waitFor(() => expect(opsApi.listAdminEmployees).toHaveBeenCalled());
    await waitFor(() => expectText(screen.getByTestId('org-mfa-missing-count'), '1'));
    expectText(screen.getByTestId('org-mfa-enrolled-count'), '1');
    expectText(screen.getByTestId('org-mfa-missing-warning'), /not completed two-step verification/i);
    await waitFor(() => expect(screen.getByTestId('rbac-matrix')).toBeTruthy());
    expectText(screen.getByTestId('rbac-role-sales'), /sales.write/);
  });

  it('resets an employee’s 2FA through confirm + reason + step-up, then refreshes and reports success', async () => {
    vi.mocked(authApi.stepUp).mockResolvedValue({
      stepUpToken: 'step-token-1',
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
      action: 'MFA_RESET',
      target: 'internal_user:emp-2',
    });
    vi.mocked(opsApi.resetAdminEmployeeMfa).mockResolvedValue({ status: 'ok', revokedSessions: 2, revokedRecoveryCodes: 5 });

    renderView();
    fireEvent.click(screen.getByTestId('security-tab-org'));
    const resetButton = await screen.findByTestId('mfa-reset-emp-2');
    fireEvent.click(resetButton);
    expect(await screen.findByTestId('security-confirm-dialog')).toBeTruthy();
    // Reason is required before continuing to re-authentication.
    fireEvent.click(screen.getByTestId('security-confirm-dialog-confirm'));
    expectText(await screen.findByTestId('security-confirm-dialog-error'), /Enter a reason/i);

    fireEvent.change(screen.getByTestId('security-confirm-reason'), { target: { value: 'Verified identity by phone' } });
    fireEvent.click(screen.getByTestId('security-confirm-dialog-confirm'));
    expect(await screen.findByTestId('step-up-dialog')).toBeTruthy();
    fireEvent.change(screen.getByTestId('step-up-password'), { target: { value: 'AdminPass123!' } });
    fireEvent.change(screen.getByTestId('step-up-code'), { target: { value: '123456' } });
    fireEvent.click(screen.getByTestId('step-up-submit'));

    await waitFor(() =>
      expect(authApi.stepUp).toHaveBeenCalledWith({
        password: 'AdminPass123!',
        action: 'MFA_RESET',
        target: 'internal_user:emp-2',
        params: { operation: 'MFA_RESET' },
        code: '123456',
      })
    );
    await waitFor(() =>
      expect(opsApi.resetAdminEmployeeMfa).toHaveBeenCalledWith('emp-2', { reason: 'Verified identity by phone' }, 'step-token-1')
    );
    await waitFor(() => expectText(screen.getByTestId('security-notice'), /Two-step verification was reset/i));
    expect(screen.queryByTestId('security-confirm-dialog')).toBeNull();
    expect(screen.queryByTestId('step-up-dialog')).toBeNull();
  });

  it('opens the audit log tab (append-only, read-only) and filters loaded entries', async () => {
    renderView();
    fireEvent.click(screen.getByTestId('security-tab-audit'));
    await waitFor(() => expect(opsApi.listAuditLogRows).toHaveBeenCalled());
    expect(await screen.findByTestId('audit-row-audit-1')).toBeTruthy();
    expectText(screen.getByTestId('audit-row-audit-1'), /auth.mfa.enroll/);
    fireEvent.change(screen.getByTestId('audit-filter'), { target: { value: 'nothing-matches' } });
    expect(await screen.findByTestId('audit-table-empty')).toBeTruthy();
    // No edit/delete affordance exists for audit entries.
    expect(screen.queryByRole('button', { name: /delete/i })).toBeNull();
  });

  it('shows the alert/channel placeholder without any fake configuration switches', async () => {
    renderView();
    fireEvent.click(screen.getByTestId('security-tab-alerts'));
    expect(await screen.findByTestId('alerts-placeholder')).toBeTruthy();
    expectText(screen.getByTestId('alerts-placeholder'), /P33\/P34/);
    expect(screen.queryByTestId('security-open-audit')).toBeTruthy();
  });

  it('shows the employee security view from the server (no secrets, sessions and recovery counts)', async () => {
    vi.mocked(opsApi.getAdminUserSecurity).mockResolvedValue({
      user: { id: 'emp-2', name: 'Sam Sales', email: 'sam@aoking.example', roles: ['sales'] },
      mfa: { state: 'active', enrolledAt: '2026-12-14T08:00:00.000Z', lastUsedStep: 100 },
      recoveryCodes: { remaining: 8, used: 2, revoked: 0 },
      sessions: [
        { id: 'sess-emp-2', current: false, mfaVerified: true, createdAt: '2026-12-15T03:00:00.000Z', lastSeenAt: '2026-12-15T04:00:00.000Z' },
      ],
    });
    renderView();
    fireEvent.click(screen.getByTestId('security-tab-org'));
    fireEvent.click(await screen.findByTestId('security-view-emp-2'));
    expect(await screen.findByTestId('employee-security-body')).toBeTruthy();
    await waitFor(() => expectText(screen.getByTestId('employee-security-body'), /Remaining: 8/));
    expectText(screen.getByTestId('employee-security-body'), /sess-emp/);
    expect(screen.getByTestId('employee-security-body').textContent ?? '').not.toMatch(/ciphertext|secret_ciphertext/i);
  });
});
