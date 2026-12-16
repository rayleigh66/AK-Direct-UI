import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Copy,
  Download,
  KeyRound,
  LogOut,
  Printer,
  RefreshCw,
  ShieldCheck,
  Smartphone,
} from 'lucide-react';
import { InlineAlert, LoadingState } from './states';
import { securityText, type SecurityLocale } from './customerSecurityMessages';

/**
 * Sign-in MFA screens used by RealAuthGate (P09). Internal users get bilingual
 * English / Chinese labels; customers get the four-language copy from
 * customerSecurityMessages.ts.
 */
export function authText(
  bilingual: boolean,
  locale: SecurityLocale,
  en: string,
  zh: string,
  params?: Record<string, string | number>
): string {
  if (bilingual) {
    const resolvedEn = params ? securityText('en', en, params) : en;
    return `${resolvedEn} / ${zh}`;
  }
  return securityText(locale, en, params);
}

const inputClass =
  'w-full h-12 px-3 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-[#ff681e]';

const primaryButtonClass =
  'w-full h-12 rounded-xl bg-[#ff681e] text-white text-sm font-bold hover:bg-[#ed5610] disabled:opacity-50 inline-flex items-center justify-center gap-2';

const secondaryButtonClass =
  'w-full h-11 rounded-xl border border-slate-300 text-sm font-semibold hover:bg-slate-50 disabled:opacity-50 inline-flex items-center justify-center gap-2';

/* -------------------------------------------------------------------------- */
/* Challenge (verify an existing enrollment)                                  */
/* -------------------------------------------------------------------------- */

export interface MfaChallengeScreenProps {
  bilingual: boolean;
  locale: SecurityLocale;
  busy: boolean;
  error: string;
  onSubmit: (input: { code?: string; recoveryCode?: string }) => Promise<void> | void;
  onBack: () => void;
}

export const MfaChallengeScreen: React.FC<MfaChallengeScreenProps> = ({
  bilingual,
  locale,
  busy,
  error,
  onSubmit,
  onBack,
}) => {
  const [mode, setMode] = useState<'totp' | 'recovery'>('totp');
  const [code, setCode] = useState('');
  const [recoveryCode, setRecoveryCode] = useState('');
  const [localError, setLocalError] = useState('');
  const codeRef = useRef<HTMLInputElement>(null);
  const recoveryRef = useRef<HTMLInputElement>(null);
  const displayedError = localError || error;

  useEffect(() => {
    const timer = window.setTimeout(() => {
      if (mode === 'totp') codeRef.current?.focus({ preventScroll: true });
      else recoveryRef.current?.focus({ preventScroll: true });
    }, 0);
    return () => window.clearTimeout(timer);
  }, [mode]);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    if (mode === 'totp') {
      const digits = code.replace(/\D/g, '');
      if (digits.length !== 6) {
        setLocalError(authText(bilingual, locale, 'Enter the 6-digit verification code.', '请输入 6 位验证码。'));
        codeRef.current?.focus();
        return;
      }
      setLocalError('');
      await onSubmit({ code: digits });
      return;
    }
    const normalized = recoveryCode.trim().toUpperCase();
    if (!normalized) {
      setLocalError(authText(bilingual, locale, 'Enter a recovery code.', '请输入恢复码。'));
      recoveryRef.current?.focus();
      return;
    }
    setLocalError('');
    await onSubmit({ recoveryCode: normalized });
  };

  return (
    <section
      data-testid="real-auth-mfa-challenge"
      aria-labelledby="mfa-challenge-heading"
      className="bg-white border border-slate-200 rounded-2xl p-6 sm:p-8 shadow-sm space-y-5"
    >
      <div className="flex items-center gap-3">
        <div className="w-11 h-11 rounded-xl bg-[#fff1e8] text-[#ff681e] grid place-items-center">
          <Smartphone className="w-5 h-5" aria-hidden="true" />
        </div>
        <div>
          <h1 id="mfa-challenge-heading" className="text-lg font-bold">
            {authText(bilingual, locale, 'Two-step verification', '两步验证')}
          </h1>
          <p className="text-xs text-slate-500">
            {mode === 'totp'
              ? authText(
                  bilingual,
                  locale,
                  'Enter the 6-digit code from your authenticator app.',
                  '请输入身份验证器应用中的 6 位验证码。'
                )
              : authText(
                  bilingual,
                  locale,
                  'Enter one of your saved recovery codes. Each code can be used once.',
                  '请输入已保存的恢复码，每个恢复码只能使用一次。'
                )}
          </p>
        </div>
      </div>

      <form onSubmit={submit} className="space-y-4" noValidate>
        {mode === 'totp' ? (
          <label className="block text-xs font-semibold text-slate-700">
            {authText(bilingual, locale, 'Verification code', '验证码')}
            <input
              ref={codeRef}
              type="text"
              inputMode="numeric"
              pattern="[0-9]*"
              autoComplete="one-time-code"
              maxLength={6}
              value={code}
              onChange={event => setCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
              placeholder="000000"
              required
              data-testid="mfa-code-input"
              className={`${inputClass} mt-1 font-mono tracking-[0.4em]`}
            />
          </label>
        ) : (
          <label className="block text-xs font-semibold text-slate-700">
            {authText(bilingual, locale, 'Recovery code', '恢复码')}
            <input
              ref={recoveryRef}
              type="text"
              value={recoveryCode}
              onChange={event => setRecoveryCode(event.target.value)}
              placeholder="XXXX-XXXX-XXXX-XXXX"
              autoComplete="off"
              spellCheck={false}
              required
              data-testid="mfa-recovery-input"
              className={`${inputClass} mt-1 font-mono uppercase tracking-wider`}
            />
            <span className="mt-1 block text-[11px] font-normal text-slate-400">
              {authText(bilingual, locale, 'Recovery code format: XXXX-XXXX-XXXX-XXXX', '恢复码格式：XXXX-XXXX-XXXX-XXXX')}
            </span>
          </label>
        )}

        {displayedError && (
          <div
            role="alert"
            data-testid="mfa-error"
            className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800"
          >
            {displayedError}
          </div>
        )}

        <button type="submit" disabled={busy} data-testid="mfa-verify-submit" className={primaryButtonClass}>
          {busy ? (
            <>
              <RefreshCw className="w-4 h-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
              {authText(bilingual, locale, 'Verifying…', '正在验证…')}
            </>
          ) : (
            authText(bilingual, locale, 'Verify', '验证')
          )}
        </button>

        <button
          type="button"
          onClick={() => {
            setMode(current => (current === 'totp' ? 'recovery' : 'totp'));
            setLocalError('');
          }}
          data-testid="mfa-method-recovery"
          className="w-full min-h-[42px] rounded-xl text-xs font-semibold text-slate-600 underline underline-offset-2 hover:text-slate-900"
        >
          {mode === 'totp'
            ? authText(bilingual, locale, 'Use a recovery code', '使用恢复码')
            : authText(bilingual, locale, 'Use an authenticator code', '使用身份验证器验证码')}
        </button>
      </form>

      <div className="border-t border-slate-100 pt-4">
        <button
          type="button"
          onClick={onBack}
          disabled={busy}
          data-testid="mfa-back-to-login"
          className="inline-flex min-h-[42px] items-center gap-2 rounded-xl px-2 text-xs font-semibold text-slate-600 hover:text-slate-900 disabled:opacity-50"
        >
          <LogOut className="w-4 h-4" aria-hidden="true" />
          {authText(bilingual, locale, 'Back to sign in', '返回登录')}
        </button>
      </div>
    </section>
  );
};

/* -------------------------------------------------------------------------- */
/* Enrollment (first-time mandatory internal setup)                           */
/* -------------------------------------------------------------------------- */

export interface MfaEnrollScreenProps {
  bilingual: boolean;
  locale: SecurityLocale;
  enrollment: { secret: string; otpauthUri: string; expiresAt?: string } | null;
  loading: boolean;
  busy: boolean;
  error: string;
  onVerify: (code: string) => Promise<void> | void;
  onBack: () => void;
  onRetryStart: () => void;
}

function formatTime(iso: string | undefined): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  try {
    return new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' }).format(date);
  } catch {
    return '';
  }
}

export const MfaEnrollScreen: React.FC<MfaEnrollScreenProps> = ({
  bilingual,
  locale,
  enrollment,
  loading,
  busy,
  error,
  onVerify,
  onBack,
  onRetryStart,
}) => {
  const [code, setCode] = useState('');
  const [localError, setLocalError] = useState('');
  const [copied, setCopied] = useState<'secret' | 'uri' | null>(null);
  const codeRef = useRef<HTMLInputElement>(null);
  const displayedError = localError || error;
  const expiresLabel = formatTime(enrollment?.expiresAt);

  useEffect(() => {
    if (enrollment) {
      const timer = window.setTimeout(() => codeRef.current?.focus({ preventScroll: true }), 0);
      return () => window.clearTimeout(timer);
    }
    return undefined;
  }, [enrollment]);

  const copy = async (kind: 'secret' | 'uri', value: string) => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(value);
        setCopied(kind);
        window.setTimeout(() => setCopied(null), 1800);
      }
    } catch {
      /* clipboard is optional; the value stays visible for manual copy */
    }
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy || !enrollment) return;
    const digits = code.replace(/\D/g, '');
    if (digits.length !== 6) {
      setLocalError(authText(bilingual, locale, 'Enter the 6-digit verification code.', '请输入 6 位验证码。'));
      codeRef.current?.focus();
      return;
    }
    setLocalError('');
    await onVerify(digits);
  };

  return (
    <section
      data-testid="real-auth-mfa-enroll"
      aria-labelledby="mfa-enroll-heading"
      className="bg-white border border-slate-200 rounded-2xl p-6 sm:p-8 shadow-sm space-y-5"
    >
      <div className="flex items-center gap-3">
        <div className="w-11 h-11 rounded-xl bg-[#fff1e8] text-[#ff681e] grid place-items-center">
          <ShieldCheck className="w-5 h-5" aria-hidden="true" />
        </div>
        <div>
          <h1 id="mfa-enroll-heading" className="text-lg font-bold">
            {authText(bilingual, locale, 'Set up two-step verification', '设置两步验证')}
          </h1>
          <p className="text-xs text-slate-500">
            {authText(
              bilingual,
              locale,
              'Internal accounts must use two-step verification. Set it up now to continue.',
              '内部账户必须使用两步验证，请立即完成设置后继续。'
            )}
          </p>
        </div>
      </div>

      {loading ? (
        <LoadingState
          variant="section"
          label={authText(bilingual, locale, 'Preparing setup…', '正在准备绑定…')}
          testId="mfa-enroll-loading"
        />
      ) : !enrollment ? (
        <div className="space-y-3">
          {displayedError && (
            <div
              role="alert"
              data-testid="mfa-enroll-error"
              className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800"
            >
              {displayedError}
            </div>
          )}
          <button type="button" onClick={onRetryStart} data-testid="mfa-enroll-retry" className={secondaryButtonClass}>
            <RefreshCw className="w-4 h-4" aria-hidden="true" />
            {authText(bilingual, locale, 'Try again', '重试')}
          </button>
        </div>
      ) : (
        <>
          <p className="text-xs leading-relaxed text-slate-600">
            {authText(
              bilingual,
              locale,
              'Open your authenticator app, then enter this key manually or copy the setup link. This key is shown only once; do not share it.',
              '请打开身份验证器应用，手动输入此密钥或复制设置链接。密钥仅显示一次，请勿分享。'
            )}
          </p>
          <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-3">
            <div className="flex items-center gap-2 text-[11px] font-semibold text-slate-500">
              <KeyRound className="w-3.5 h-3.5" aria-hidden="true" />
              {authText(bilingual, locale, 'Setup key', '设置密钥')}
              {expiresLabel && (
                <span className="ml-auto font-normal text-slate-400">
                  {authText(bilingual, locale, 'Expires at', '有效期至')} {expiresLabel}
                </span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <code
                data-testid="mfa-enroll-secret"
                className="min-w-0 flex-1 break-all rounded-lg bg-white px-2.5 py-2 font-mono text-sm font-semibold tracking-wider text-slate-900"
              >
                {enrollment.secret}
              </code>
              <button
                type="button"
                onClick={() => void copy('secret', enrollment.secret)}
                data-testid="mfa-enroll-copy-secret"
                className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                {copied === 'secret' ? <Check className="w-3.5 h-3.5" aria-hidden="true" /> : <Copy className="w-3.5 h-3.5" aria-hidden="true" />}
                {copied === 'secret'
                  ? authText(bilingual, locale, 'Copied.', '已复制。')
                  : authText(bilingual, locale, 'Copy key', '复制密钥')}
              </button>
            </div>
            <details className="text-[11px] text-slate-500">
              <summary className="cursor-pointer font-semibold">
                {authText(bilingual, locale, 'Setup link', '设置链接')}
              </summary>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <code
                  data-testid="mfa-enroll-otpauth-uri"
                  className="min-w-0 flex-1 break-all rounded-lg bg-white px-2.5 py-2 font-mono text-[10px] text-slate-600"
                >
                  {enrollment.otpauthUri}
                </code>
                <button
                  type="button"
                  onClick={() => void copy('uri', enrollment.otpauthUri)}
                  className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                >
                  {copied === 'uri' ? <Check className="w-3.5 h-3.5" aria-hidden="true" /> : <Copy className="w-3.5 h-3.5" aria-hidden="true" />}
                  {copied === 'uri'
                    ? authText(bilingual, locale, 'Copied.', '已复制。')
                    : authText(bilingual, locale, 'Copy link', '复制链接')}
                </button>
              </div>
            </details>
          </div>

          <form onSubmit={submit} className="space-y-4" noValidate>
            <label className="block text-xs font-semibold text-slate-700">
              {authText(bilingual, locale, 'Verification code', '验证码')}
              <input
                ref={codeRef}
                type="text"
                inputMode="numeric"
                pattern="[0-9]*"
                autoComplete="one-time-code"
                maxLength={6}
                value={code}
                onChange={event => setCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="000000"
                required
                data-testid="mfa-enroll-code-input"
                className={`${inputClass} mt-1 font-mono tracking-[0.4em]`}
              />
              <span className="mt-1 block text-[11px] font-normal text-slate-400">
                {authText(
                  bilingual,
                  locale,
                  'Enter the 6-digit code from your app to finish setup.',
                  '请输入应用中的 6 位验证码以完成设置。'
                )}
              </span>
            </label>

            {displayedError && (
              <div
                role="alert"
                data-testid="mfa-enroll-error"
                className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800"
              >
                {displayedError}
              </div>
            )}

            <button type="submit" disabled={busy} data-testid="mfa-enroll-verify-submit" className={primaryButtonClass}>
              {busy ? (
                <>
                  <RefreshCw className="w-4 h-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
                  {authText(bilingual, locale, 'Finishing setup…', '正在完成设置…')}
                </>
              ) : (
                authText(bilingual, locale, 'Enable two-step verification', '启用两步验证')
              )}
            </button>
          </form>

          <div className="border-t border-slate-100 pt-4">
            <button
              type="button"
              onClick={onBack}
              disabled={busy}
              data-testid="mfa-enroll-back-to-login"
              className="inline-flex min-h-[42px] items-center gap-2 rounded-xl px-2 text-xs font-semibold text-slate-600 hover:text-slate-900 disabled:opacity-50"
            >
              <LogOut className="w-4 h-4" aria-hidden="true" />
              {authText(bilingual, locale, 'Back to sign in', '返回登录')}
            </button>
          </div>
        </>
      )}
    </section>
  );
};

/* -------------------------------------------------------------------------- */
/* One-time recovery codes                                                    */
/* -------------------------------------------------------------------------- */

export interface RecoveryCodesScreenProps {
  bilingual: boolean;
  locale: SecurityLocale;
  codes: string[];
  /** Called after the user confirms the codes are saved; codes must be cleared by the caller. */
  onContinue: () => void;
  onBack?: () => void;
}

export const RecoveryCodesScreen: React.FC<RecoveryCodesScreenProps> = ({
  bilingual,
  locale,
  codes,
  onContinue,
  onBack,
}) => {
  const [saved, setSaved] = useState(false);
  const [copied, setCopied] = useState(false);
  const [downloadError, setDownloadError] = useState('');

  useEffect(() => {
    setSaved(false);
    setCopied(false);
    setDownloadError('');
  }, [codes]);

  const copyAll = async () => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(codes.join('\n'));
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1800);
      }
    } catch {
      /* clipboard is optional */
    }
  };

  const download = () => {
    try {
      const content = [
        'AOKING Direct — recovery codes',
        'Each code can be used only once. Store this file offline and do not share it.',
        '',
        ...codes,
        '',
      ].join('\n');
      const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
      if (typeof URL.createObjectURL !== 'function') {
        setDownloadError(authText(bilingual, locale, 'Download is not available in this browser. Copy the codes instead.', '当前浏览器不支持下载，请改为复制。'));
        return;
      }
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = 'aoking-recovery-codes.txt';
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      setDownloadError(authText(bilingual, locale, 'Download failed. Copy the codes instead.', '下载失败，请改为复制。'));
    }
  };

  return (
    <section
      data-testid="recovery-codes-panel"
      aria-labelledby="recovery-codes-heading"
      className="bg-white border border-slate-200 rounded-2xl p-6 sm:p-8 shadow-sm space-y-5"
    >
      <div className="flex items-center gap-3">
        <div className="w-11 h-11 rounded-xl bg-amber-50 text-amber-700 grid place-items-center">
          <ShieldCheck className="w-5 h-5" aria-hidden="true" />
        </div>
        <div>
          <h1 id="recovery-codes-heading" className="text-lg font-bold">
            {authText(bilingual, locale, 'Save your recovery codes', '保存恢复码')}
          </h1>
          <p className="text-xs text-slate-500">
            {authText(
              bilingual,
              locale,
              'If you lose access to your authenticator and your recovery codes, contact your administrator.',
              '如果无法使用身份验证器且恢复码已丢失，请联系管理员。'
            )}
          </p>
        </div>
      </div>

      <InlineAlert tone="warning" testId="recovery-codes-warning">
        {authText(
          bilingual,
          locale,
          'These recovery codes are shown only once. Each code can be used once. Store them offline; do not screenshot or share them.',
          '恢复码仅显示一次，每个恢复码只能使用一次。请离线妥善保存，不要截图或分享给他人。'
        )}
      </InlineAlert>

      <ul
        data-testid="recovery-codes-list"
        className="grid grid-cols-1 gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3 sm:grid-cols-2"
      >
        {codes.map((code, index) => (
          <li key={`${code}-${index}`}>
            <code
              data-testid={`recovery-code-${index}`}
              className="block rounded-lg bg-white px-3 py-2 text-center font-mono text-sm font-semibold tracking-wider text-slate-900"
            >
              {code}
            </code>
          </li>
        ))}
      </ul>

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => void copyAll()}
          data-testid="recovery-codes-copy"
          className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50"
        >
          {copied ? <Check className="w-4 h-4" aria-hidden="true" /> : <Copy className="w-4 h-4" aria-hidden="true" />}
          {copied
            ? authText(bilingual, locale, 'Copied.', '已复制。')
            : authText(bilingual, locale, 'Copy codes', '复制恢复码')}
        </button>
        <button
          type="button"
          onClick={download}
          data-testid="recovery-codes-download"
          className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50"
        >
          <Download className="w-4 h-4" aria-hidden="true" />
          {authText(bilingual, locale, 'Download codes', '下载恢复码')}
        </button>
        <button
          type="button"
          onClick={() => window.print?.()}
          data-testid="recovery-codes-print"
          className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50"
        >
          <Printer className="w-4 h-4" aria-hidden="true" />
          {authText(bilingual, locale, 'Print', '打印')}
        </button>
      </div>
      {downloadError && (
        <div role="alert" className="text-xs text-rose-700">
          {downloadError}
        </div>
      )}

      <label className="flex min-h-[44px] cursor-pointer items-start gap-2.5 rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs font-semibold text-slate-800">
        <input
          type="checkbox"
          checked={saved}
          onChange={event => setSaved(event.target.checked)}
          data-testid="recovery-codes-saved"
          className="mt-0.5 h-4 w-4 accent-[#ff681e]"
        />
        <span>
          {authText(bilingual, locale, 'I have saved these codes', '我已保存这些恢复码')}
          <span className="mt-0.5 block text-[11px] font-normal text-slate-500">
            {authText(
              bilingual,
              locale,
              'You will not be able to view them again after continuing.',
              '继续后将无法再次查看这些恢复码。'
            )}
          </span>
        </span>
      </label>

      <button
        type="button"
        onClick={onContinue}
        disabled={!saved}
        data-testid="recovery-codes-continue"
        className={primaryButtonClass}
      >
        <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
        {authText(bilingual, locale, 'Continue', '继续')}
      </button>

      {onBack && (
        <button
          type="button"
          onClick={onBack}
          className="w-full min-h-[42px] rounded-xl text-xs font-semibold text-slate-500 underline underline-offset-2 hover:text-slate-800"
        >
          {authText(bilingual, locale, 'Back to sign in', '返回登录')}
        </button>
      )}
    </section>
  );
};
