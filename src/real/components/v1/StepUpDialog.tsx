import React, { useEffect, useId, useRef, useState } from 'react';
import { KeyRound, LoaderCircle, ShieldCheck } from 'lucide-react';
import { ModalShell } from './ModalShell';
import { useInternalLanguage } from '../../internalLanguage';

export type StepUpMethod = 'totp' | 'recovery-code' | 'password';

export interface StepUpActionMeta {
  /** Human label of the protected action, e.g. “Approve refund”. */
  actionLabel: string;
  /** Target such as order number, customer or SKU. */
  targetLabel: string;
  summary?: React.ReactNode;
  reasonRequired?: boolean;
  reasonLabel?: string;
  reasonMaxLength?: number;
  riskNote?: string;
}

export interface StepUpVerifyInput {
  method: StepUpMethod;
  secret?: string;
  code?: string;
  password?: string;
  reason: string;
}

export interface StepUpDialogProps {
  open: boolean;
  meta: StepUpActionMeta;
  /** Server-provided allowed methods; defaults to TOTP + recovery code. */
  methods?: StepUpMethod[];
  expiresInSeconds?: number;
  busy?: boolean;
  error?: string;
  reason: string;
  onReasonChange: (value: string) => void;
  onCancel: () => void;
  onVerify: (input: StepUpVerifyInput) => Promise<void>;
  testId?: string;
}

/**
 * Step-up re-authentication dialog (P09 contract). The component only renders
 * the challenge UI; the caller owns the challenge endpoint and exchanges the
 * short-lived, one-time token server-side. No token is persisted here.
 */
export const StepUpDialog: React.FC<StepUpDialogProps> = ({
  open,
  meta,
  methods,
  expiresInSeconds,
  busy = false,
  error,
  reason,
  onReasonChange,
  onCancel,
  onVerify,
  testId = 'step-up-dialog',
}) => {
  const { t } = useInternalLanguage();
  const titleId = useId();
  const descriptionId = useId();
  const codeRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const available = methods && methods.length ? methods : (['totp', 'recovery-code'] as StepUpMethod[]);
  const [method, setMethod] = useState<StepUpMethod>(available[0]);
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [localError, setLocalError] = useState('');

  useEffect(() => {
    if (!open) return;
    setCode('');
    setPassword('');
    setLocalError('');
    setMethod(available[0]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const methodLabel = (value: StepUpMethod) =>
    value === 'totp'
      ? t('Authenticator code', '验证器动态码')
      : value === 'recovery-code'
        ? t('Recovery code', '恢复码')
        : t('Account password', '账户密码');

  const reasonRequired = meta.reasonRequired !== false;
  const trimmedReason = reason.trim();
  const canSubmit =
    !busy &&
    (!reasonRequired || trimmedReason.length > 0) &&
    (method === 'password' ? password.length > 0 : code.trim().length > 0);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setLocalError('');
    if (reasonRequired && !trimmedReason) {
      setLocalError(t('Enter a reason for this action.', '请填写本次操作原因。'));
      return;
    }
    if (method === 'password') {
      if (!password) {
        setLocalError(t('Enter your account password.', '请输入账户密码。'));
        return;
      }
      await onVerify({ method, password, reason: trimmedReason });
      return;
    }
    const normalized = code.trim();
    if (method === 'totp' && !/^\d{6}$/.test(normalized)) {
      setLocalError(t('Enter the 6-digit authenticator code.', '请输入 6 位验证器动态码。'));
      return;
    }
    if (!normalized) {
      setLocalError(t('Enter your recovery code.', '请输入恢复码。'));
      return;
    }
    await onVerify({ method, code: normalized, reason: trimmedReason });
  };

  const shownError = localError || error;

  return (
    <ModalShell
      open={open}
      onClose={() => {
        if (!busy) onCancel();
      }}
      labelledBy={titleId}
      describedBy={descriptionId}
      testId={testId}
      closeOnOverlay={false}
      initialFocusRef={
        available.includes('totp') || available.includes('recovery-code') ? codeRef : passwordRef
      }
    >
      <div className="flex items-start gap-3">
        <div className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-[var(--orange-pale)] text-[var(--orange-deep)]">
          <ShieldCheck className="h-4 w-4" aria-hidden="true" />
        </div>
        <div className="min-w-0 flex-1">
          <h2 id={titleId} className="text-base font-extrabold text-[var(--ink)]">
            {t('Confirm this high-risk action', '请再次验证身份以继续')}
          </h2>
          <div id={descriptionId} className="mt-1.5 text-xs leading-relaxed text-[var(--muted)]">
            <div>
              {t('Action', '操作')}: <strong className="text-[var(--ink)]">{meta.actionLabel}</strong>
            </div>
            <div>
              {t('Target', '对象')}: <strong className="text-[var(--ink)]">{meta.targetLabel}</strong>
            </div>
            {meta.summary && <div className="mt-1">{meta.summary}</div>}
            {meta.riskNote && <div className="mt-1 text-amber-900">{meta.riskNote}</div>}
          </div>
        </div>
      </div>

      <form className="mt-4 space-y-3" onSubmit={event => void submit(event)} data-testid={`${testId}-form`}>
        {available.length > 1 && (
          <div role="radiogroup" aria-label={t('Verification method', '验证方式')} className="flex flex-wrap gap-1.5">
            {available.map(option => (
              <button
                key={option}
                type="button"
                role="radio"
                aria-checked={method === option}
                onClick={() => {
                  setMethod(option);
                  setLocalError('');
                }}
                className={`min-h-[36px] rounded-lg border px-3 text-[11px] font-bold ${
                  method === option
                    ? 'border-[var(--ink)] bg-[var(--ink)] text-white'
                    : 'border-slate-300 bg-white text-[var(--ink-soft)]'
                }`}
              >
                {methodLabel(option)}
              </button>
            ))}
          </div>
        )}

        {method === 'password' ? (
          <label className="block text-[11px] font-bold text-[var(--ink-soft)]">
            {t('Account password', '账户密码')}
            <input
              ref={passwordRef}
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={event => setPassword(event.target.value)}
              disabled={busy}
              className="fo-input mt-1"
              data-testid={`${testId}-password`}
            />
          </label>
        ) : (
          <label className="block text-[11px] font-bold text-[var(--ink-soft)]">
            {method === 'totp' ? t('6-digit authenticator code', '6 位验证器动态码') : t('Recovery code', '恢复码')}
            <input
              ref={codeRef}
              type="text"
              inputMode={method === 'totp' ? 'numeric' : 'text'}
              autoComplete="one-time-code"
              maxLength={method === 'totp' ? 6 : 64}
              value={code}
              onChange={event => setCode(event.target.value)}
              disabled={busy}
              className="fo-input mt-1 font-mono tracking-widest"
              data-testid={`${testId}-code`}
            />
          </label>
        )}

        <label className="block text-[11px] font-bold text-[var(--ink-soft)]">
          {meta.reasonLabel ?? t('Reason (recorded in audit)', '操作原因（写入审计）')}
          {reasonRequired && <span className="text-rose-700"> *</span>}
          <textarea
            value={reason}
            onChange={event => onReasonChange(event.target.value)}
            maxLength={meta.reasonMaxLength ?? 500}
            rows={2}
            disabled={busy}
            className="fo-input mt-1 min-h-[64px] resize-y"
            data-testid={`${testId}-reason`}
          />
        </label>

        {expiresInSeconds ? (
          <p className="text-[10px] text-[var(--muted)]">
            {t(
              `This verification is valid for ${Math.max(1, Math.round(expiresInSeconds / 60))} minute(s) and can be used once.`,
              `本次验证有效期为 ${Math.max(1, Math.round(expiresInSeconds / 60))} 分钟，且仅可使用一次。`
            )}
          </p>
        ) : null}

        {shownError && (
          <div
            role="alert"
            data-testid={`${testId}-error`}
            className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800"
          >
            {shownError}
          </div>
        )}

        <div className="flex flex-col-reverse gap-2 pt-1 sm:flex-row sm:justify-end">
          <button
            type="button"
            onClick={onCancel}
            disabled={busy}
            data-testid={`${testId}-cancel`}
            className="min-h-[42px] rounded-[10px] border border-slate-300 bg-white px-4 text-xs font-bold disabled:opacity-50"
          >
            {t('Cancel', '取消')}
          </button>
          <button
            type="submit"
            disabled={!canSubmit}
            aria-busy={busy || undefined}
            data-testid={`${testId}-submit`}
            className="fo-btn-primary inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-[10px] px-4 text-xs font-bold disabled:opacity-50"
          >
            {busy ? (
              <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            {t('Verify and continue', '验证并继续')}
          </button>
        </div>
      </form>
    </ModalShell>
  );
};
