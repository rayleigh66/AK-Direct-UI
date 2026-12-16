// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('../src/real/RealWorkspace', () => ({
  RealWorkspace: ({ user }: { user: { username: string } }) => (
    <div data-testid="workspace-stub">{user.username}</div>
  ),
}));

vi.mock('../src/auth/api', async () => {
  const actual = await vi.importActual<typeof import('../src/auth/api')>('../src/auth/api');
  return {
    ...actual,
    getSessionState: vi.fn(),
    beginLogin: vi.fn(),
    startMfaEnrollment: vi.fn(),
    verifyMfaEnrollment: vi.fn(),
    verifyMfa: vi.fn(),
    recoverMfa: vi.fn(),
    changePassword: vi.fn(),
    dismissPasswordReminder: vi.fn(),
    logout: vi.fn(),
    saveCustomerLocale: vi.fn(),
  };
});

import { RealAuthGate } from '../src/auth/RealAuthGate';
import * as authApi from '../src/auth/api';
import { AuthApiError } from '../src/auth/api';


function expectText(element: Element | null, matcher: string | RegExp) {
  expect(element).toBeTruthy();
  const value = element?.textContent ?? '';
  if (typeof matcher === 'string') expect(value).toContain(matcher);
  else expect(value).toMatch(matcher);
}
function expectDisabled(element: Element | null) {
  expect(element).toBeTruthy();
  expect((element as HTMLButtonElement).disabled).toBe(true);
}
function expectEnabled(element: Element | null) {
  expect(element).toBeTruthy();
  expect((element as HTMLButtonElement).disabled).toBe(false);
}



const internalUser = {
  id: 'u-internal',
  type: 'internal' as const,
  username: 'ops@aoking.example',
  displayName: 'Ops Admin',
  roles: ['admin'],
  permissions: ['notifications.read', 'rbac.manage'],
  mustChangePassword: false,
};

const customerUser = {
  id: 'u-customer',
  type: 'customer' as const,
  username: 'AK000123A',
  displayName: 'AK000123A',
  companyId: 'c1',
  roles: ['customer'],
  permissions: ['customer.self'],
  preferredLocale: null,
  mustChangePassword: false,
};

const verifiedMfa = { required: true, enrolled: true, verified: true, state: 'verified' as const };

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  vi.mocked(authApi.getSessionState).mockResolvedValue(null);
  vi.mocked(authApi.logout).mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
});

describe('RealAuthGate P09 MFA sign-in', () => {
  it('restores a pending internal session, asks for the TOTP code and enters the workspace after verification', async () => {
    vi.mocked(authApi.getSessionState).mockResolvedValue({
      user: null,
      mfa: { required: true, enrolled: true, verified: false, state: 'verify_required', userType: 'internal' },
    });
    vi.mocked(authApi.verifyMfa).mockResolvedValue({ user: internalUser, mfa: verifiedMfa });

    render(<RealAuthGate />);
    const challenge = await screen.findByTestId('real-auth-mfa-challenge');
    expect(challenge).toBeTruthy();
    expect(screen.queryByTestId('real-auth-login')).toBeNull();

    fireEvent.change(screen.getByTestId('mfa-code-input'), { target: { value: '123456' } });
    fireEvent.click(screen.getByTestId('mfa-verify-submit'));

    expectText(await screen.findByTestId('workspace-stub'), 'ops@aoking.example');
    expect(authApi.verifyMfa).toHaveBeenCalledWith({ code: '123456' });
  });

  it('rejects a recovery-code sign-in with the recovery error and stays on the challenge', async () => {
    vi.mocked(authApi.getSessionState).mockResolvedValue({
      user: null,
      mfa: { required: true, enrolled: true, verified: false, state: 'verify_required', userType: 'customer' },
    });
    vi.mocked(authApi.recoverMfa).mockRejectedValueOnce(
      new AuthApiError(401, 'invalid_mfa_code', 'Invalid recovery code.')
    );

    render(<RealAuthGate />);
    await screen.findByTestId('real-auth-mfa-challenge');
    fireEvent.click(screen.getByTestId('mfa-method-recovery'));
    fireEvent.change(screen.getByTestId('mfa-recovery-input'), { target: { value: 'AAAA-BBBB-CCCC-DDDD' } });
    fireEvent.click(screen.getByTestId('mfa-verify-submit'));

    expectText(await screen.findByTestId('mfa-error'), /recovery code is invalid/i);
    expect(screen.getByTestId('real-auth-mfa-challenge')).toBeTruthy();
    expect(authApi.recoverMfa).toHaveBeenCalledWith('AAAA-BBBB-CCCC-DDDD');
  });

  it('completes first-time enrollment, shows recovery codes once and requires acknowledgement', async () => {
    vi.mocked(authApi.beginLogin).mockResolvedValue({
      kind: 'mfa_required',
      mfa: { required: true, enrolled: false, verified: false, state: 'enrollment_required', userType: 'internal' },
    });
    vi.mocked(authApi.startMfaEnrollment).mockResolvedValue({
      secret: 'JBSWY3DPEHPK3PXP',
      otpauthUri: 'otpauth://totp/AOKING%20Direct:ops%40aoking.example?secret=JBSWY3DPEHPK3PXP&issuer=AOKING%20Direct',
      expiresAt: new Date(Date.now() + 900_000).toISOString(),
    });
    vi.mocked(authApi.verifyMfaEnrollment).mockResolvedValue({
      user: { ...internalUser, mustChangePassword: true },
      mfa: verifiedMfa,
      recoveryCodes: ['AAAA-BBBB-CCCC-DDDD', 'EEEE-FFFF-GGGG-HHHH'],
      recoveryCodesRemaining: 10,
    });
    vi.mocked(authApi.dismissPasswordReminder).mockResolvedValue(internalUser);

    render(<RealAuthGate />);
    await screen.findByTestId('real-auth-login');
    fireEvent.change(screen.getByLabelText(/Username or email/i), { target: { value: 'ops@aoking.example' } });
    fireEvent.change(screen.getByLabelText(/^Password/i), { target: { value: 'InitialPass123!' } });
    fireEvent.click(screen.getByTestId('real-auth-login-submit'));

    // Enrollment screen: the one-time key is shown, then a valid code is submitted.
    const enroll = await screen.findByTestId('real-auth-mfa-enroll');
    expect(enroll).toBeTruthy();
    expectText(await screen.findByTestId('mfa-enroll-secret'), 'JBSWY3DPEHPK3PXP');
    fireEvent.change(screen.getByTestId('mfa-enroll-code-input'), { target: { value: '123456' } });
    fireEvent.click(screen.getByTestId('mfa-enroll-verify-submit'));

    // Recovery codes are displayed once; continue is gated behind the acknowledgement.
    expect(await screen.findByTestId('recovery-codes-panel')).toBeTruthy();
    expectText(screen.getByTestId('recovery-code-0'), 'AAAA-BBBB-CCCC-DDDD');
    expectText(screen.getByTestId('recovery-code-1'), 'EEEE-FFFF-GGGG-HHHH');
    expectDisabled(screen.getByTestId('recovery-codes-continue'));
    fireEvent.click(screen.getByTestId('recovery-codes-saved'));
    expectEnabled(screen.getByTestId('recovery-codes-continue'));
    fireEvent.click(screen.getByTestId('recovery-codes-continue'));

    // P02.1 first-login reminder follows MFA; 2FA verified → 12-character policy.
    expect(await screen.findByTestId('real-auth-change-password')).toBeTruthy();
    expectText(screen.getByTestId('password-policy-hint'), /At least 12 characters/i);
    fireEvent.click(screen.getByTestId('skip-password-reminder'));
    expect(await screen.findByTestId('workspace-stub')).toBeTruthy();
    expect(authApi.dismissPasswordReminder).toHaveBeenCalledTimes(1);
  });

  it('shows the 15-character policy for a customer without 2FA on the first-login reminder', async () => {
    vi.mocked(authApi.beginLogin).mockResolvedValue({
      kind: 'authenticated',
      user: { ...customerUser, mustChangePassword: true },
      mfa: { required: false, enrolled: false, verified: false, state: 'not_required' },
    });
    vi.mocked(authApi.changePassword).mockRejectedValue(
      new AuthApiError(400, 'weak_password', 'Password must be at least 15 characters.', { requiredMinLength: 15 })
    );

    render(<RealAuthGate />);
    await screen.findByTestId('real-auth-login');
    fireEvent.change(screen.getByLabelText(/Username or email/i), { target: { value: 'AK000123A' } });
    fireEvent.change(screen.getByLabelText(/^Password/i), { target: { value: 'TempPass123!' } });
    fireEvent.click(screen.getByTestId('real-auth-login-submit'));

    expect(await screen.findByTestId('real-auth-change-password')).toBeTruthy();
    expectText(screen.getByTestId('password-policy-hint'), /At least 15 characters/i);

    // Client-side policy blocks a 13-character password before any request.
    fireEvent.change(screen.getByLabelText(/^Current password/i), { target: { value: 'TempPass123!' } });
    fireEvent.change(screen.getByLabelText(/^New password/i), { target: { value: 'ShortPass1234' } });
    fireEvent.change(screen.getByLabelText(/^Confirm new password/i), { target: { value: 'ShortPass1234' } });
    fireEvent.click(screen.getByRole('button', { name: /Save password/i }));
    expectText(await screen.findByTestId('password-reminder-error'), /at least 15 characters/i);
    expect(authApi.changePassword).not.toHaveBeenCalled();
  });

  it('keeps the pre-login language for a new customer account without a saved preference (P02.2 F4)', async () => {
    vi.mocked(authApi.beginLogin).mockResolvedValue({
      kind: 'authenticated',
      user: customerUser,
      mfa: { required: false, enrolled: false, verified: false, state: 'not_required' },
    });

    render(<RealAuthGate />);
    await screen.findByTestId('real-auth-login');
    fireEvent.change(screen.getByTestId('customer-language'), { target: { value: 'es' } });
    expectText(screen.getByTestId('real-auth-login-submit'), 'Iniciar sesión');
    fireEvent.change(screen.getByLabelText(/Usuario o correo electrónico/i), { target: { value: 'AK000123A' } });
    fireEvent.change(screen.getByLabelText(/^Contraseña/i), { target: { value: 'TempPass123!' } });
    fireEvent.click(screen.getByTestId('real-auth-login-submit'));

    expect(await screen.findByTestId('workspace-stub')).toBeTruthy();
    await waitFor(() => expect(document.documentElement.lang).toBe('es'));
  });

  it('returns to the sign-in form from a pending challenge and clears the pending session', async () => {
    vi.mocked(authApi.getSessionState).mockResolvedValue({
      user: null,
      mfa: { required: true, enrolled: true, verified: false, state: 'verify_required', userType: 'internal' },
    });
    render(<RealAuthGate />);
    await screen.findByTestId('real-auth-mfa-challenge');
    fireEvent.click(screen.getByTestId('mfa-back-to-login'));
    expect(await screen.findByTestId('real-auth-login')).toBeTruthy();
    expect(authApi.logout).toHaveBeenCalledTimes(1);
  });
});
