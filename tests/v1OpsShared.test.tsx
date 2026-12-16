// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('../src/auth/api', async () => {
  const actual = await vi.importActual<typeof import('../src/auth/api')>('../src/auth/api');
  return { ...actual, stepUp: vi.fn() };
});

import * as authApi from '../src/auth/api';
import { AuthApiError } from '../src/auth/api';
import { buildV1DeepLink, isSafeDeepLink, parseV1DeepLink, resolveNotificationTarget } from '../src/real/components/v1Ops/deepLink';
import { DataTable } from '../src/real/components/v1Ops/DataTable';
import { ConfirmDialog } from '../src/real/components/v1Ops/ConfirmDialog';
import { CredentialDeliveryDialog } from '../src/real/components/v1Ops/CredentialDeliveryDialog';
import { StepUpProvider, useStepUp, isStepUpCancelled, StepUpUnavailableError } from '../src/real/components/v1Ops/StepUpProvider';
import { StatusBadge } from '../src/real/components/v1Ops/StatusBadge';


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



beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
});

describe('V1 deep links', () => {
  it('builds ID-only same-origin order and notification links', () => {
    expect(buildV1DeepLink({ tab: 'orders', order: 'order-1' })).toBe('/?tab=orders&order=order-1');
    expect(buildV1DeepLink({ tab: 'notifications', notification: 'n-1' })).toBe('/?tab=notifications&notification=n-1');
    expect(buildV1DeepLink({ tab: 'workbench' })).toBe('/?tab=workbench');
    expect(buildV1DeepLink({ tab: 'orders', order: 'bad order!' })).toBe('/?tab=orders');
  });

  it('parses a path/search/full same-origin URL and rejects tokens or external links', () => {
    expect(parseV1DeepLink('/?tab=orders&order=abc-123')).toMatchObject({ tab: 'orders', orderId: 'abc-123', notificationId: null });
    expect(parseV1DeepLink('?tab=notifications&notification=n1')).toMatchObject({ tab: 'notifications', notificationId: 'n1' });
    expect(parseV1DeepLink('https://evil.example/?tab=orders')).toMatchObject({ tab: null, orderId: null });
    expect(parseV1DeepLink('/?tab=orders&token=secret')).toMatchObject({ tab: 'orders' });
    expect(parseV1DeepLink('/?tab=orders&token=secret').params).toEqual({});
    expect(isSafeDeepLink('//evil.example/x')).toBe(false);
    expect(isSafeDeepLink('javascript:alert(1)')).toBe(false);
    expect(isSafeDeepLink('/?tab=orders&order=o1')).toBe(true);
    expect(isSafeDeepLink('/?tab=orders&token=abc')).toBe(false);
    expect(resolveNotificationTarget('/?tab=orders&order=o1')).toEqual({ tab: 'orders', orderId: 'o1', notificationId: null });
    expect(resolveNotificationTarget('https://evil.example')).toBeNull();
  });
});

describe('StatusBadge', () => {
  it('maps known enums to labels and tones and falls back to the raw value', () => {
    const { rerender } = render(<StatusBadge value="PENDING" testId="badge" />);
    expectText(screen.getByTestId('badge'), 'Pending');
    expect(screen.getByTestId('badge').getAttribute('data-status-value')).toBe('PENDING');
    rerender(<StatusBadge value="mystery" label="Custom" tone="info" testId="badge" />);
    expectText(screen.getByTestId('badge'), 'Custom');
    rerender(<StatusBadge value="mystery" testId="badge" />);
    expectText(screen.getByTestId('badge'), 'mystery');
  });
});

describe('DataTable', () => {
  it('renders rows, supports row open and an empty state', () => {
    type Row = { id: string; name: string; role: string };
    const onOpen = vi.fn();
    const { rerender } = render(
      <DataTable<Row>
        caption="Employees"
        testId="table"
        rowKey={row => row.id}
        rowTestId={row => `row-${row.id}`}
        onRowOpen={onOpen}
        columns={[
          { key: 'name', header: 'Name', render: row => row.name },
          { key: 'role', header: 'Role', render: row => row.role },
        ]}
        rows={[{ id: '1', name: 'Ada', role: 'admin' }]}
      />
    );
    expectText(screen.getByTestId('row-1'), 'Ada');
    fireEvent.click(screen.getByTestId('row-1'));
    expect(onOpen).toHaveBeenCalledWith({ id: '1', name: 'Ada', role: 'admin' });

    rerender(
      <DataTable<Row>
        caption="Employees"
        testId="table"
        rowKey={row => row.id}
        columns={[{ key: 'name', header: 'Name', render: row => row.name }]}
        rows={[]}
        empty={<div data-testid="custom-empty">Nothing here</div>}
      />
    );
    expect(screen.getByTestId('custom-empty')).toBeTruthy();
  });
});

describe('ConfirmDialog', () => {
  it('shows an in-dialog error without closing, and confirms/cancels', async () => {
    const onConfirm = vi.fn().mockResolvedValue(undefined);
    const onCancel = vi.fn();
    const { rerender } = render(
      <ConfirmDialog
        open
        title="Suspend account"
        description="This revokes sessions."
        confirmLabel="Suspend"
        tone="danger"
        error="Something failed."
        onConfirm={onConfirm}
        onCancel={onCancel}
        testId="confirm"
      />
    );
    expectText(screen.getByRole('alertdialog'), 'Suspend account');
    expectText(screen.getByTestId('confirm-error'), 'Something failed.');
    fireEvent.click(screen.getByTestId('confirm-confirm'));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId('confirm-cancel'));
    expect(onCancel).toHaveBeenCalledTimes(1);

    rerender(
      <ConfirmDialog
        open
        title="Disabled"
        confirmLabel="Go"
        confirmDisabled
        onConfirm={onConfirm}
        onCancel={onCancel}
        testId="confirm"
      />
    );
    expectDisabled(screen.getByTestId('confirm-confirm'));
  });
});

describe('CredentialDeliveryDialog', () => {
  it('shows the one-time password once and requires acknowledgement before closing', () => {
    const onClose = vi.fn();
    render(
      <CredentialDeliveryDialog
        open
        username="sales@aoking.example"
        password="Temp-Pass-123456"
        title="Employee created"
        onClose={onClose}
        testId="cred"
      />
    );
    expectText(screen.getByTestId('credential-password'), 'Temp-Pass-123456');
    expectText(screen.getByTestId('credential-username'), 'sales@aoking.example');
    expectDisabled(screen.getByTestId('credential-close'));
    fireEvent.click(screen.getByTestId('credential-saved'));
    fireEvent.click(screen.getByTestId('credential-close'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('StepUpProvider / StepUpDialog', () => {
  function Harness({ onDone, onError }: { onDone: (value: unknown) => void; onError: (error: unknown) => void }) {
    const stepUp = useStepUp();
    return (
      <button
        type="button"
        data-testid="go"
        onClick={() => {
          void stepUp
            .run({
              action: 'ORDER_DELETE',
              target: 'order:o1',
              params: { kind: 'ARCHIVE' },
              meta: { actionLabel: 'Archive order', targetLabel: 'OD-1', reasonRequired: true },
              execute: async ({ stepUpToken, reason }) => {
                onDone({ stepUpToken, reason });
                return { ok: true };
              },
            })
            .catch(onError);
        }}
      >
        go
      </button>
    );
  }

  it('issues a step-up token, passes it to execute and closes the dialog', async () => {
    vi.mocked(authApi.stepUp).mockResolvedValue({
      stepUpToken: 'tok-1',
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
      action: 'ORDER_DELETE',
      target: 'order:o1',
    });
    const onDone = vi.fn();
    const onError = vi.fn();
    render(
      <StepUpProvider>
        <Harness onDone={onDone} onError={onError} />
      </StepUpProvider>
    );
    fireEvent.click(screen.getByTestId('go'));
    expect(await screen.findByTestId('step-up-dialog')).toBeTruthy();
    fireEvent.change(screen.getByTestId('step-up-password'), { target: { value: 'CurrentPass123!' } });
    fireEvent.change(screen.getByTestId('step-up-code'), { target: { value: '123456' } });
    fireEvent.change(screen.getByTestId('step-up-reason'), { target: { value: 'Customer requested removal' } });
    fireEvent.click(screen.getByTestId('step-up-submit'));

    await waitFor(() => expect(onDone).toHaveBeenCalledWith({ stepUpToken: 'tok-1', reason: 'Customer requested removal' }));
    expect(authApi.stepUp).toHaveBeenCalledWith({
      password: 'CurrentPass123!',
      action: 'ORDER_DELETE',
      target: 'order:o1',
      params: { kind: 'ARCHIVE' },
      code: '123456',
    });
    await waitFor(() => expect(screen.queryByTestId('step-up-dialog')).toBeNull());
    expect(onError).not.toHaveBeenCalled();
  });

  it('keeps the dialog open on an invalid code and lets the user retry', async () => {
    vi.mocked(authApi.stepUp)
      .mockRejectedValueOnce(new AuthApiError(401, 'invalid_mfa_code', 'Invalid code.'))
      .mockResolvedValueOnce({ stepUpToken: 'tok-2', expiresAt: new Date().toISOString(), action: 'ORDER_DELETE', target: 'order:o1' });
    const onDone = vi.fn();
    const onError = vi.fn();
    render(
      <StepUpProvider>
        <Harness onDone={onDone} onError={onError} />
      </StepUpProvider>
    );
    fireEvent.click(screen.getByTestId('go'));
    await screen.findByTestId('step-up-dialog');
    fireEvent.change(screen.getByTestId('step-up-password'), { target: { value: 'CurrentPass123!' } });
    fireEvent.change(screen.getByTestId('step-up-code'), { target: { value: '000000' } });
    fireEvent.change(screen.getByTestId('step-up-reason'), { target: { value: 'Reason text' } });
    fireEvent.click(screen.getByTestId('step-up-submit'));
    expectText(await screen.findByTestId('step-up-error'), /verification code or recovery code/i);
    expect(screen.getByTestId('step-up-dialog')).toBeTruthy();

    fireEvent.change(screen.getByTestId('step-up-code'), { target: { value: '654321' } });
    fireEvent.click(screen.getByTestId('step-up-submit'));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith({ stepUpToken: 'tok-2', reason: 'Reason text' }));
    expect(authApi.stepUp).toHaveBeenLastCalledWith(expect.objectContaining({ code: '654321' }));
  });

  it('rejects with StepUpCancelledError when cancelled (no side effect)', async () => {
    const onDone = vi.fn();
    let captured: unknown = null;
    function CancelHarness() {
      const stepUp = useStepUp();
      return (
        <button
          type="button"
          data-testid="go"
          onClick={() => {
            void stepUp
              .run({
                action: 'ORDER_DELETE',
                target: 'order:o2',
                params: { kind: 'DELETE' },
                meta: { actionLabel: 'Delete order', targetLabel: 'OD-2' },
                execute: async () => onDone(),
              })
              .catch(error => {
                captured = error;
              });
          }}
        >
          go
        </button>
      );
    }
    render(
      <StepUpProvider>
        <CancelHarness />
      </StepUpProvider>
    );
    fireEvent.click(screen.getByTestId('go'));
    await screen.findByTestId('step-up-dialog');
    fireEvent.click(screen.getByTestId('step-up-cancel'));
    await waitFor(() => expect(captured).toBeTruthy());
    expect(isStepUpCancelled(captured)).toBe(true);
    expect(onDone).not.toHaveBeenCalled();
    expect(authApi.stepUp).not.toHaveBeenCalled();
  });

  it('fails safely when no provider is mounted', async () => {
    let captured: unknown = null;
    function Bare() {
      const stepUp = useStepUp();
      return (
        <button
          type="button"
          data-testid="bare"
          onClick={() => {
            void stepUp.run({ action: 'X', target: 'y:z', meta: { actionLabel: 'x', targetLabel: 'y' }, execute: async () => undefined }).catch(error => {
              captured = error;
            });
          }}
        >
          bare
        </button>
      );
    }
    render(<Bare />);
    fireEvent.click(screen.getByTestId('bare'));
    await waitFor(() => expect(captured).toBeInstanceOf(StepUpUnavailableError));
  });

  it('submits a recovery code when the recovery mode is chosen', async () => {
    vi.mocked(authApi.stepUp).mockResolvedValue({ stepUpToken: 'tok-3', expiresAt: new Date().toISOString(), action: 'ORDER_DELETE', target: 'order:o1' });
    const onDone = vi.fn();
    render(
      <StepUpProvider>
        <Harness onDone={onDone} onError={vi.fn()} />
      </StepUpProvider>
    );
    fireEvent.click(screen.getByTestId('go'));
    await screen.findByTestId('step-up-dialog');
    fireEvent.click(screen.getByTestId('step-up-use-recovery'));
    fireEvent.change(screen.getByTestId('step-up-password'), { target: { value: 'CurrentPass123!' } });
    fireEvent.change(screen.getByTestId('step-up-recovery'), { target: { value: 'AAAA-BBBB-CCCC-DDDD' } });
    fireEvent.change(screen.getByTestId('step-up-reason'), { target: { value: 'Recovery reason' } });
    fireEvent.click(screen.getByTestId('step-up-submit'));
    await waitFor(() =>
      expect(authApi.stepUp).toHaveBeenCalledWith({
        password: 'CurrentPass123!',
        action: 'ORDER_DELETE',
        target: 'order:o1',
        params: { kind: 'ARCHIVE' },
        recoveryCode: 'AAAA-BBBB-CCCC-DDDD',
      })
    );
  });
});
