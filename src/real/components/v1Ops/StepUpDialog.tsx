import React, { useEffect, useId, useRef, useState } from 'react';
import { KeyRound, RefreshCw, ShieldCheck } from 'lucide-react';
import { useInternalLanguage } from '../../internalLanguage';
import { InlineAlert } from './states';
import { Modal } from './Modal';

export interface StepUpActionMeta {
  /** Business label of the action, e.g. "Approve refund" / "批准退款". */
  actionLabel: string;
  /** Object of the action, e.g. order number, customer, employee. */
  targetLabel: string;
  /** Money / scope / irreversible consequences. */
  summary?: React.ReactNode;
  reasonRequired?: boolean;
  reasonLabel?: string;
  reasonMaxLength?: number;
  /** Extra warning shown above the form. */
  riskNote?: string;
}

export type StepUpMethod = 'totp' | 'recovery-code' | 'password';

export interface StepUpVerifyInput {
  method: StepUpMethod;
  password: string;
  /** 6-digit TOTP code (when method is totp). */
  code?: string;
  /** One-time recovery code (when method is recovery-code). */
  recoveryCode?: string;
  reason: string;
}

export interface StepUpDialogProps {
  open: boolean;
  meta: StepUpActionMeta;
  /**
   * Second-factor methods offered. The current password is always collected
   * because the server re-verifies it on every step-up issuance.
   */
  methods?: StepUpMethod[];
  expiresInSeconds?: number;
  busy?: boolean;
  /** Error from the parent (invalid code, expired, rate limited...). */
  error?: string;
  reason: string;
  onReasonChange: (value: string) => void;
  onCancel: () => void;
  onVerify: (input: StepUpVerifyInput) => Promise<void>;
  testId?: string;
}

/**
 * Re-authentication dialog for high-risk actions (R08-Q04). The parent issues
 * the step-up challenge via `POST /api/auth/mfa/step-up` and retries the
 * original operation once; this component only collects the current password,
 * second factor and (when required) the business reason. Errors keep the
 * dialog open for a retry; cancelling has no side effect.
 */
export const StepUpDialog: React.FC<StepUpDialogProps> = ({
  open,
  meta,
  methods = ['password', 'totp', 'recovery-code'],
  expiresInSeconds = 300,
  busy = false,
  error,
  reason,
  onReasonChange,
  onCancel,
  onVerify,
  testId = 'step-up-dialog',
}) => {
  const { t } = useInternalLanguage();
  const [mode, setMode] = useState<'totp' | 'recovery'>('totp');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [recoveryCode, setRecoveryCode] = useState('');
  const [localError, setLocalError] = useState('');
  const passwordRef = useRef<HTMLInputElement>(null);
  const reasonId = useId();
  const codeId = useId();
  const recoveryId = useId();
  const passwordId = useId();

  const canTotp = methods.includes('totp');
  const canRecovery = methods.includes('recovery-code');
  const useRecoveryMode = mode === 'recovery' && canRecovery;
  const minutes = Math.max(1, Math.round(expiresInSeconds / 60));
  const reasonRequired = meta.reasonRequired === true;
  const reasonMax = meta.reasonMaxLength ?? 500;
  const displayedError = localError || error;

  useEffect(() => {
    if (!open) return;
    setMode('totp');
    setPassword('');
    setCode('');
    setRecoveryCode('');
    setLocalError('');
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => passwordRef.current?.focus({ preventScroll: true }), 0);
    return () => window.clearTimeout(timer);
  }, [open]);

  const submit = async () => {
    if (busy) return;
    const trimmedPassword = password;
    const trimmedCode = code.replace(/\s+/g, '');
    const trimmedRecovery = recoveryCode.trim().toUpperCase();
    if (!trimmedPassword) {
      setLocalError(t('Enter your current password.', '请输入当前密码。'));
      passwordRef.current?.focus();
      return;
    }
    if (canTotp && canRecovery && useRecoveryMode) {
      if (!trimmedRecovery) {
        setLocalError(t('Enter a recovery code.', '请输入恢复码。'));
        return;
      }
    } else if (canTotp || canRecovery) {
      if (canTotp && !/^\d{6}$/.test(trimmedCode)) {
        setLocalError(t('Enter the 6-digit verification code.', '请输入 6 位验证码。'));
        return;
      }
      if (!canTotp && !trimmedRecovery) {
        setLocalError(t('Enter a recovery code.', '请输入恢复码。'));
        return;
      }
    }
    if (reasonRequired && !reason.trim()) {
      setLocalError(t('Enter a reason for this action.', '请输入操作原因。'));
      return;
    }
    setLocalError('');
    if (canTotp && canRecovery && useRecoveryMode) {
      await onVerify({ method: 'recovery-code', password: trimmedPassword, recoveryCode: trimmedRecovery, reason: reason.trim() });
      return;
    }
    if (canTotp) {
      await onVerify({ method: 'totp', password: trimmedPassword, code: trimmedCode, reason: reason.trim() });
      return;
    }
    if (canRecovery) {
      await onVerify({ method: 'recovery-code', password: trimmedPassword, recoveryCode: trimmedRecovery, reason: reason.trim() });
      return;
    }
    await onVerify({ method: 'password', password: trimmedPassword, reason: reason.trim() });
  };

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    void submit();
  };

  return (
    <Modal
      open={open}
      onClose={() => {
        if (!busy) onCancel();
      }}
      title={t('Re-authenticate to continue', '再次认证以继续')}
      description={t(
        'This is a high-risk action. Confirm your identity with your current password and second factor. The verification is valid for this action only and expires shortly.',
        '此操作风险较高，请使用当前密码与第二因素确认身份。本次认证仅对当前操作有效，并将在短时间后过期。'
      )}
      size="md"
      busy={busy}
      closeOnEscape={!busy}
      closeOnOverlay={false}
      initialFocusRef={passwordRef}
      testId={testId}
      footer={
        <>
          <button
            type="button"
            onClick={onCancel}
            disabled={busy}
            data-testid="step-up-cancel"
            className="fo-btn min-h-[42px] disabled:opacity-50"
          >
            {t('Cancel', '取消')}
          </button>
          <button
            type="button"
            onClick={() => void submit()}
            disabled={busy}
            data-testid="step-up-submit"
            className="fo-btn fo-btn-primary inline-flex min-h-[42px] items-center gap-1.5 disabled:opacity-50"
          >
            {busy ? (
              <RefreshCw className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />
            ) : (
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            {busy ? t('Verifying…', '正在验证…') : t('Verify and continue', '验证并继续')}
          </button>
        </>
      }
    >
      <form id={`${testId}-form`} onSubmit={handleSubmit} className="space-y-3.5" noValidate>
        <div className="rounded-xl border border-[var(--line)] bg-[var(--subtle-bg)] p-3">
          <div className="flex items-start gap-2.5">
            <KeyRound className="mt-0.5 h-4 w-4 shrink-0 text-[var(--orange-deep)]" aria-hidden="true" />
            <div className="min-w-0 flex-1 text-xs">
              <div className="font-bold text-[var(--ink)]">{meta.actionLabel}</div>
              <div className="mt-0.5 text-[var(--muted)]">
                {t('Target', '对象')}: <span className="font-semibold text-[var(--ink-soft)]">{meta.targetLabel}</span>
              </div>
              {meta.summary && <div className="mt-1.5 leading-relaxed text-[var(--ink-soft)]">{meta.summary}</div>}
              <div className="mt-1.5 text-[11px] text-[var(--muted)]">
                {minutes === 1
                  ? t('Valid for about 1 minute, for this action only.', '有效期约 1 分钟，仅用于本次操作。')
                  : t(`Valid for about ${minutes} minutes, for this action only.`, `有效期约 ${minutes} 分钟，仅用于本次操作。`)}
              </div>
            </div>
          </div>
        </div>

        {meta.riskNote && (
          <InlineAlert tone="warning" testId="step-up-risk-note">
            {meta.riskNote}
          </InlineAlert>
        )}

        <div className="space-y-1.5">
          <label htmlFor={passwordId} className="block text-xs font-semibold">
            {t('Current password', '当前密码')}
          </label>
          <input
            ref={passwordRef}
            id={passwordId}
            type="password"
            value={password}
            onChange={event => setPassword(event.target.value)}
            autoComplete="current-password"
            required
            data-testid="step-up-password"
            className="fo-input"
          />
        </div>

        {(canTotp || canRecovery) && (
          <div className="space-y-2">
            {canTotp && canRecovery && (
              <div className="flex gap-1.5" role="group" aria-label={t('Second factor method', '第二因素方式')}>
                <button
                  type="button"
                  onClick={() => {
                    setMode('totp');
                    setLocalError('');
                  }}
                  aria-pressed={!useRecoveryMode}
                  data-testid="step-up-use-totp"
                  className={`min-h-[36px] rounded-lg px-3 text-[11px] font-bold ${
                    !useRecoveryMode
                      ? 'bg-[var(--nav-active-bg)] text-white'
                      : 'border border-[var(--line)] bg-white text-[var(--muted)]'
                  }`}
                >
                  {t('Authenticator code', '身份验证器验证码')}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMode('recovery');
                    setLocalError('');
                  }}
                  aria-pressed={useRecoveryMode}
                  data-testid="step-up-use-recovery"
                  className={`min-h-[36px] rounded-lg px-3 text-[11px] font-bold ${
                    useRecoveryMode
                      ? 'bg-[var(--nav-active-bg)] text-white'
                      : 'border border-[var(--line)] bg-white text-[var(--muted)]'
                  }`}
                >
                  {t('Use recovery code', '使用恢复码')}
                </button>
              </div>
            )}
            {useRecoveryMode ? (
              <div className="space-y-1.5">
                <label htmlFor={recoveryId} className="block text-xs font-semibold">
                  {t('Recovery code', '恢复码')}
                </label>
                <input
                  id={recoveryId}
                  type="text"
                  value={recoveryCode}
                  onChange={event => setRecoveryCode(event.target.value)}
                  placeholder="XXXX-XXXX-XXXX-XXXX"
                  autoComplete="off"
                  spellCheck={false}
                  data-testid="step-up-recovery"
                  className="fo-input font-mono uppercase tracking-wider"
                />
                <div className="text-[11px] text-[var(--muted)]">
                  {t('Each recovery code can be used only once.', '每个恢复码只能使用一次。')}
                </div>
              </div>
            ) : (
              <div className="space-y-1.5">
                <label htmlFor={codeId} className="block text-xs font-semibold">
                  {t('Verification code', '验证码')}
                </label>
                <input
                  id={codeId}
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  maxLength={6}
                  value={code}
                  onChange={event => setCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
                  placeholder="000000"
                  autoComplete="one-time-code"
                  data-testid="step-up-code"
                  className="fo-input font-mono tracking-[0.35em]"
                />
                <div className="text-[11px] text-[var(--muted)]">
                  {t('Enter the 6-digit code from your authenticator app.', '请输入身份验证器中的 6 位验证码。')}
                </div>
              </div>
            )}
          </div>
        )}

        {reasonRequired && (
          <div className="space-y-1.5">
            <label htmlFor={reasonId} className="block text-xs font-semibold">
              {meta.reasonLabel ?? t('Reason', '原因')}
              <span className="ml-1 text-rose-600" aria-hidden="true">
                *
              </span>
            </label>
            <textarea
              id={reasonId}
              value={reason}
              onChange={event => onReasonChange(event.target.value)}
              maxLength={reasonMax}
              rows={3}
              required
              data-testid="step-up-reason"
              className="fo-input min-h-[76px] resize-y"
            />
            <div className="text-right text-[10px] text-[var(--muted)]">
              {reason.length}/{reasonMax}
            </div>
          </div>
        )}

        {displayedError && (
          <InlineAlert tone="danger" live="assertive" testId="step-up-error">
            {displayedError}
          </InlineAlert>
        )}
      </form>
    </Modal>
  );
};
