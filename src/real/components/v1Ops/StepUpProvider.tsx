import React, { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react';
import { stepUp } from '../../../auth/api';
import { useInternalLanguage } from '../../internalLanguage';
import { StepUpDialog, type StepUpActionMeta, type StepUpVerifyInput } from './StepUpDialog';
import { isStepUpError, stepUpErrorMessage } from './errors';

export type { StepUpActionMeta, StepUpVerifyInput } from './StepUpDialog';

export interface StepUpExecuteContext {
  /** One-time step-up token; pass it as `X-Step-Up-Token` via `apiJson(..., { stepUpToken })`. */
  stepUpToken: string;
  /** ISO expiry of the issued token (normally ~5 minutes). */
  expiresAt?: string;
  /** Reason collected by the dialog (empty when the action does not require one). */
  reason: string;
}

export interface StepUpRequestOptions<T> {
  /** Registered step-up action, e.g. `ORDER_DELETE`, `RBAC_MANAGE`, `REFUND_APPROVE`. */
  action: string;
  /** Canonical target, e.g. `order:<uuid>`, `internal_user:<uuid>`, `employee:new`. */
  target: string;
  /** Decision parameters bound into the action digest (must match the server). */
  params?: unknown;
  meta: StepUpActionMeta;
  /** Prefill the reason field (e.g. a reason already typed in the parent form). */
  initialReason?: string;
  /** The protected operation; receives the token and retries exactly once. */
  execute: (context: StepUpExecuteContext) => Promise<T>;
}

export interface StepUpContextValue {
  /**
   * Opens the re-authentication dialog, issues a step-up token for
   * action/target/params and runs `execute` with it. Rejects with
   * `StepUpCancelledError` when the user cancels, or rethrows the operation
   * error when the protected call fails.
   */
  run<T>(options: StepUpRequestOptions<T>): Promise<T>;
  isConfirming: boolean;
  cancel: () => void;
}

export class StepUpCancelledError extends Error {
  constructor() {
    super('Step-up cancelled.');
    this.name = 'StepUpCancelledError';
  }
}

export class StepUpUnavailableError extends Error {
  constructor(message = 'StepUpProvider is not mounted.') {
    super(message);
    this.name = 'StepUpUnavailableError';
  }
}

export function isStepUpCancelled(error: unknown): error is StepUpCancelledError {
  return error instanceof StepUpCancelledError || (error instanceof Error && error.name === 'StepUpCancelledError');
}

interface PendingRequest {
  options: StepUpRequestOptions<unknown>;
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
}

const StepUpContext = createContext<StepUpContextValue | null>(null);

/**
 * Workspace-level provider for P09 step-up re-authentication. Mount once near
 * the workspace root (inside the internal language provider) so finance,
 * fulfilment, RBAC, deletion and other high-risk views can all reuse the same
 * dialog and token-issuance flow.
 */
export const StepUpProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { t } = useInternalLanguage();
  const [pending, setPending] = useState<PendingRequest | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const pendingRef = useRef<PendingRequest | null>(null);
  pendingRef.current = pending;

  const run = useCallback(<T,>(options: StepUpRequestOptions<T>): Promise<T> => {
    if (pendingRef.current) {
      return Promise.reject(new StepUpUnavailableError('Another re-authentication is already in progress.'));
    }
    return new Promise<T>((resolve, reject) => {
      setReason(options.initialReason ?? '');
      setError(undefined);
      setBusy(false);
      setPending({
        options: options as StepUpRequestOptions<unknown>,
        resolve: resolve as (value: unknown) => void,
        reject,
      });
    });
  }, []);

  const close = useCallback((outcome: { cancelled: true } | { error: unknown }) => {
    const current = pendingRef.current;
    pendingRef.current = null;
    setPending(null);
    setReason('');
    setError(undefined);
    setBusy(false);
    if (!current) return;
    if ('cancelled' in outcome) current.reject(new StepUpCancelledError());
    else current.reject(outcome.error);
  }, []);

  const cancel = useCallback(() => {
    if (busy) return;
    close({ cancelled: true });
  }, [busy, close]);

  const handleVerify = useCallback(
    async (input: StepUpVerifyInput) => {
      const current = pendingRef.current;
      if (!current || busy) return;
      setBusy(true);
      setError(undefined);
      let phase: 'issue' | 'execute' = 'issue';
      try {
        const issued = await stepUp({
          password: input.password,
          action: current.options.action,
          target: current.options.target,
          params: current.options.params ?? {},
          ...(input.code ? { code: input.code } : {}),
          ...(input.recoveryCode ? { recoveryCode: input.recoveryCode } : {}),
        });
        phase = 'execute';
        const result = await current.options.execute({
          stepUpToken: issued.stepUpToken,
          expiresAt: issued.expiresAt,
          reason: input.reason,
        });
        pendingRef.current = null;
        setPending(null);
        setReason('');
        setError(undefined);
        setBusy(false);
        current.resolve(result);
      } catch (caught) {
        setBusy(false);
        if (phase === 'issue' || isStepUpError(caught)) {
          // Credential/second-factor error or a stale step-up token: keep the
          // dialog open so the user can retry without re-entering everything.
          setError(stepUpErrorMessage(caught, t));
          return;
        }
        close({ error: caught });
      }
    },
    [busy, close, t]
  );

  const value = useMemo<StepUpContextValue>(
    () => ({ run, isConfirming: pending !== null, cancel }),
    [run, pending, cancel]
  );

  return (
    <StepUpContext.Provider value={value}>
      {children}
      {pending && (
        <StepUpDialog
          open
          meta={pending.options.meta}
          reason={reason}
          onReasonChange={setReason}
          busy={busy}
          error={error}
          onCancel={cancel}
          onVerify={handleVerify}
        />
      )}
    </StepUpContext.Provider>
  );
};

const FALLBACK: StepUpContextValue = {
  run: () => Promise.reject(new StepUpUnavailableError()),
  isConfirming: false,
  cancel: () => undefined,
};

/**
 * Access the shared step-up flow. Outside a `StepUpProvider` the hook stays
 * callable (rendering does not crash) but `run` rejects with
 * `StepUpUnavailableError`, which views surface as a normal error.
 */
export function useStepUp(): StepUpContextValue {
  return useContext(StepUpContext) ?? FALLBACK;
}
