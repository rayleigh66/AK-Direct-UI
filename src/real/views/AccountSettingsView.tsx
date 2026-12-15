import React, { useState } from 'react';
import { useCustomerLanguage } from '../../i18n/customerLanguage';
import { ShieldCheck } from 'lucide-react';
import { changePassword, type AuthUserDto } from '../../auth/api';
import { customerErrorMessage } from '../../i18n/customerErrors';
import { useInternalLanguage } from '../internalLanguage';
import { errorCode, errorDetails, opsErrorMessage } from '../components/v1Ops/errors';
import { passwordPolicyCopy } from '../components/v1Ops/passwordPolicy';
import { AccountSecurityPanel } from './v1Ops/AccountSecurityPanel';
import { useMyMfaState } from './v1Ops/useMyMfa';

export const AccountSettingsView: React.FC<{ user: AuthUserDto; onUserChange: (user: AuthUserDto) => void }> = ({ user, onUserChange }) => {
  const { language } = useInternalLanguage();
  const zh = user.type === 'internal' && language === 'zh';
  const customer = useCustomerLanguage();
  const t = (en: string, cn: string) => user.type === 'customer' ? customer.t(en) : zh ? cn : en;
  const internal = user.type === 'internal';
  const { mfa } = useMyMfaState();
  const policy = passwordPolicyCopy({
    internal,
    locale: customer.locale,
    mfaActive: internal
      ? true
      : mfa
        ? mfa.state === 'verified' || (mfa.enrolled === true && mfa.verified === true)
        : false,
  });
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const submit = async (event: React.FormEvent) => {
    event.preventDefault(); setError(''); setSaved(false);
    if (next !== confirm) {
      setError(t('New passwords do not match.', '两次新密码不一致。'));
      return;
    }
    if (next.length < policy.minLength) { setError(policy.tooShort); return; }
    setBusy(true);
    try {
      const updated = await changePassword(current, next);
      setCurrent(''); setNext(''); setConfirm(''); setSaved(true); onUserChange(updated);
    } catch (err) {
      if (internal) {
        const code = errorCode(err);
        const required = Number(errorDetails(err).requiredMinLength);
        if (code === 'weak_password' && (required === 12 || required === 15)) {
          setError(
            required === 15
              ? 'Password must be at least 15 characters. / 未启用两步验证时，密码至少需要 15 个字符。'
              : 'Password must be at least 12 characters. / 密码至少需要 12 个字符。'
          );
        } else {
          setError(opsErrorMessage(err, (en, cn) => (zh ? cn ?? en : en)));
        }
      } else {
        setError(customerErrorMessage(err, customer.locale, 'Password change failed.'));
      }
    } finally { setBusy(false); }
  };
  const inputClass = 'mt-1 block w-full h-11 rounded-xl border border-[var(--line)] px-3 text-sm focus:outline-none focus:ring-2 focus:ring-[#ff681e]';
  return <section data-testid="account-settings" className="mx-auto max-w-2xl space-y-4">
    <h1 className="text-xl font-bold">{t('Account settings', '账户设置')}</h1>
    <div className="rounded-2xl border border-[var(--line)] bg-white p-5 space-y-4">
      <div><div className="text-xs text-[var(--muted)]">{t('Signed in as', '当前账户')}</div><div className="font-semibold">{user.username}</div></div>
      {user.mustChangePassword && <div data-testid="initial-password-reminder" className="flex gap-2 rounded-xl bg-amber-50 border border-amber-200 p-3 text-sm text-amber-900"><ShieldCheck className="h-5 w-5 shrink-0"/>{t('You are still using your initial password. We recommend changing it.', '您仍在使用初始密码，建议尽快修改。')}</div>}
      <h2 className="font-semibold">{t('Change password', '修改密码')}</h2>
      <form onSubmit={submit} className="space-y-3">
        <label className="block text-xs font-semibold">{t('Current password', '当前密码')}<input type="password" autoComplete="current-password" required value={current} onChange={e=>setCurrent(e.target.value)} className={inputClass} data-testid="account-current-password"/></label>
        <label className="block text-xs font-semibold">{t('New password', '新密码')}<input type="password" autoComplete="new-password" required value={next} onChange={e=>setNext(e.target.value)} className={inputClass} data-testid="account-new-password"/></label>
        <p className="text-xs text-[var(--muted)]" data-testid="account-password-policy">
          {internal
            ? policy.hint
            : policy.minLength === 12
              ? customer.t('At least 12 characters with a letter and a number.')
              : policy.hint}
        </p>
        <p className="text-[11px] text-[var(--muted)]">{policy.ruleHint}</p>
        <label className="block text-xs font-semibold">{t('Confirm new password', '确认新密码')}<input type="password" autoComplete="new-password" required value={confirm} onChange={e=>setConfirm(e.target.value)} className={inputClass} data-testid="account-confirm-password"/></label>
        {error && <p role="alert" className="text-sm text-rose-700" data-testid="account-password-error">{error}</p>}
        {saved && <p role="status" className="text-sm text-emerald-700">{t('Password updated.', '密码已更新。')}</p>}
        <button type="submit" disabled={busy} className="rounded-xl bg-[#151515] px-5 py-3 text-sm font-semibold text-white disabled:opacity-50">{busy ? t('Saving…','保存中…') : t('Save password','保存密码')}</button>
      </form>
    </div>
    <AccountSecurityPanel user={user} onUserChange={onUserChange} />
  </section>;
};
