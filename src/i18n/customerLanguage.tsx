import React, { createContext, useContext, useState } from 'react';
import { Globe } from 'lucide-react';
import { customerText, normalizeCustomerLocale, type CustomerLocale } from './customerMessages';

interface LocaleContext {
  locale: CustomerLocale;
  choose: (locale: CustomerLocale) => void | Promise<void>;
  busy?: boolean;
  active?: boolean;
  error?: boolean;
}
const Context = createContext<LocaleContext | null>(null);
const noop = () => {};
export function CustomerLanguageProvider({ children, ...value }: LocaleContext & {children: React.ReactNode}) {
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
export function useCustomerLanguage() {
  const context = useContext(Context);
  const locale = context?.locale ?? 'en';
  return { ...context, active: context !== null && context.active !== false, locale, choose: context?.choose ?? noop, t: (english: string) => customerText(locale, english) };
}
/** Session-scoped preview language preference; independent from customer accounts and the login page. */
export const PREVIEW_LOCALE_STORAGE_KEY = 'aoking.preview.locale';

function readPreviewLocale(): CustomerLocale {
  try {
    return normalizeCustomerLocale(window.sessionStorage.getItem(PREVIEW_LOCALE_STORAGE_KEY));
  } catch {
    return 'en';
  }
}

export function PreviewLanguageProvider({ children }: {children: React.ReactNode}) {
  const [locale, setLocale] = useState<CustomerLocale>(readPreviewLocale);
  const choose = (next: CustomerLocale) => {
    setLocale(next);
    try {
      window.sessionStorage.setItem(PREVIEW_LOCALE_STORAGE_KEY, next);
    } catch {
      /* preview preference is a convenience only; never write customer account preferences */
    }
  };
  return <CustomerLanguageProvider locale={locale} choose={choose}>{children}</CustomerLanguageProvider>;
}
export function CustomerLanguageSelect() {
  const { locale, choose, busy, error, t } = useCustomerLanguage();
  return <div className="flex flex-col gap-1">
    <label className="flex min-h-[42px] items-center gap-1 rounded-xl border border-[var(--line)] bg-white px-2 text-xs text-slate-700">
      <Globe className="h-4 w-4 shrink-0" aria-hidden="true" />
      <select aria-label={t('Language')} data-testid="customer-language" value={locale} disabled={busy}
        onChange={event => void choose(normalizeCustomerLocale(event.target.value))} className="max-w-[120px] bg-transparent py-2 outline-offset-2">
        <option value="en" lang="en">English</option>
        <option value="zh-CN" lang="zh-CN">简体中文</option>
        <option value="es" lang="es">Español</option>
        <option value="fr" lang="fr">Français</option>
      </select>
    </label>
    {error && <span role="alert" className="max-w-[160px] text-[10px] text-rose-700">{t('Language could not be saved. Please retry.')}</span>}
  </div>;
}
