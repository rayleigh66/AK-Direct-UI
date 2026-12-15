import React, { useState } from 'react';
import { useCustomerLanguage } from '../../i18n/customerLanguage';
import { ShieldCheck } from 'lucide-react';
import { changePassword, type AuthUserDto } from '../../auth/api';
import { useInternalLanguage } from '../internalLanguage';

export const AccountSettingsView: React.FC<{ user: AuthUserDto; onUserChange: (user: AuthUserDto) => void }> = ({ user, onUserChange }) => {
  const { language } = useInternalLanguage();
  const zh = user.type === 'internal' && language === 'zh';
  const customer = useCustomerLanguage();
  const t = (en: string, cn: string) => user.type === 'customer' ? customer.t(en) : zh ? cn : en;
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const submit = async (event: React.FormEvent) => {
    event.preventDefault(); setError(''); setSaved(false);
    if (next !== confirm) { setError(t('New passwords do not match.', '两次新密码不一致。')); return; }
    setBusy(true);
    try {
      const updated = await changePassword(current, next);
      setCurrent(''); setNext(''); setConfirm(''); setSaved(true); onUserChange(updated);
    } catch (err) { setError(err instanceof Error ? err.message : t('Password change failed.', '密码修改失败。')); }
    finally { setBusy(false); }
  };
  const inputClass = 'mt-1 block w-full h-11 rounded-xl border border-[var(--line)] px-3 text-sm focus:outline-none focus:ring-2 focus:ring-[#ff681e]';
  return <section data-testid="account-settings" className="mx-auto max-w-2xl space-y-4">
    <h1 className="text-xl font-bold">{t('Account settings', '账户设置')}</h1>
    <div className="rounded-2xl border border-[var(--line)] bg-white p-5 space-y-4">
      <div><div className="text-xs text-[var(--muted)]">{t('Signed in as', '当前账户')}</div><div className="font-semibold">{user.username}</div></div>
      {user.mustChangePassword && <div data-testid="initial-password-reminder" className="flex gap-2 rounded-xl bg-amber-50 border border-amber-200 p-3 text-sm text-amber-900"><ShieldCheck className="h-5 w-5 shrink-0"/>{t('You are still using your initial password. We recommend changing it.', '您仍在使用初始密码，建议尽快修改。')}</div>}
      <h2 className="font-semibold">{t('Change password', '修改密码')}</h2>
      <form onSubmit={submit} className="space-y-3">
        <label className="block text-xs font-semibold">{t('Current password', '当前密码')}<input type="password" autoComplete="current-password" required value={current} onChange={e=>setCurrent(e.target.value)} className={inputClass}/></label>
        <label className="block text-xs font-semibold">{t('New password', '新密码')}<input type="password" autoComplete="new-password" required value={next} onChange={e=>setNext(e.target.value)} className={inputClass}/></label>
        <p className="text-xs text-[var(--muted)]">{t('At least 12 characters with a letter and a number.', '至少12个字符，包含字母及数字。')}</p>
        <label className="block text-xs font-semibold">{t('Confirm new password', '确认新密码')}<input type="password" autoComplete="new-password" required value={confirm} onChange={e=>setConfirm(e.target.value)} className={inputClass}/></label>
        {error && <p role="alert" className="text-sm text-rose-700">{user.type === 'customer' ? customer.t(error) : error}</p>}
        {saved && <p role="status" className="text-sm text-emerald-700">{t('Password updated.', '密码已更新。')}</p>}
        <button type="submit" disabled={busy} className="rounded-xl bg-[#151515] px-5 py-3 text-sm font-semibold text-white disabled:opacity-50">{busy ? t('Saving…','保存中…') : t('Save password','保存密码')}</button>
      </form>
    </div>
  </section>;
};
